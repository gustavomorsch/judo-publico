import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { BLOCOS } from '@/pacotes/tipos'
import type { PapelMembro } from '@/blocos/nucleo'
import { criarRoteador } from './rotas'
import { CENARIOS_PAPEIS } from '../../tests/fixtures/papeis.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'

function montar(caminho: string, papel: PapelMembro, dados?: RespostaEspacoAtivo, opcoes?: {
  statusTeste?: number; statusDados?: number; mensagem?: string; pausa?: Promise<void>
}) {
  const chamadas: string[] = []
  const estado = { statusTeste: 200, statusDados: 200, mensagem: 'Conteúdo de teste restrito ao dono', ...opcoes }
  let respostaEspaco: RespostaEspacoAtivo = dados ?? { espaco: { id: 'espaco-ficticio', nome: 'Espaço de teste', papel, blocosLigados: BLOCOS }, membros: [], demoBlocos: true }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    chamadas.push(url)
    const corpo = url === '/api/auth/sessao' ? { usuario: { id: 'usuario-ficticio', nome: 'Pessoa de teste' } }
      : url === '/api/espacos/ativo' ? respostaEspaco
        : url === '/api/hoje' ? { data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: respostaEspaco.espaco.nome, cartoes: [] }
          : url === '/api/teste/papeis' ? { disponivel: true }
            : { mensagem: estado.mensagem, marcacoes: [] }
    if (url.endsWith('/papeis/dono')) await estado.pausa
    return new Response(JSON.stringify(corpo), { status: url === '/api/teste/papeis' ? estado.statusTeste : url.endsWith('/papeis/dono') ? estado.statusDados : 200 })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  const resultado = render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>)
  return { chamadas, router, queryClient, estado, definirEspaco: (novo: RespostaEspacoAtivo) => { respostaEspaco = novo }, ...resultado }
}
afterEach(() => { vi.restoreAllMocks() })

it.each(['/demo/fila', '/demo/operacao', '/teste/papeis/dono'])('equipe nega acesso direto a %s sem montar conteúdo nem carregar dados restritos', async (caminho) => {
  const { chamadas } = montar(caminho, 'equipe')
  expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
  expect(chamadas.some((url) => url.startsWith('/api/fila/') || url.endsWith('/papeis/dono') || url.startsWith('/api/admin/'))).toBe(false)
})

it.each(['equipe', 'dono', 'rahz'] as const)('o menu reflete a matriz do papel %s sem restringir Hoje', async (papel) => {
  montar('/hoje', papel)
  expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
  await waitFor(() => expect(Boolean(screen.queryByRole('link', { name: 'Prova de acesso do dono' }))).toBe(papel !== 'equipe'))
  expect(Boolean(screen.queryByRole('link', { name: 'Demonstração da fila' }))).toBe(papel === 'rahz')
  expect(Boolean(screen.queryByRole('link', { name: 'Prova de operação' }))).toBe(papel === 'rahz')
})

it('dono carrega os dados da rota técnica só após a autorização', async () => {
  const { chamadas } = montar('/teste/papeis/dono', 'dono')
  expect(await screen.findByText('Conteúdo de teste restrito ao dono')).toBeVisible()
  expect(chamadas).toContain('/api/teste/papeis/dono')
})

it('não disponibiliza a página técnica quando o servidor responde 404, sem buscar seus dados', async () => {
  const { chamadas } = montar('/teste/papeis/dono', 'dono', undefined, { statusTeste: 404 })
  expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
  expect(chamadas).not.toContain('/api/teste/papeis/dono')
})

it('mostra carregando, erro recuperável e vazio sem confundir erro com ausência de dados', async () => {
  let liberar!: () => void
  const pausa = new Promise<void>((resolve) => { liberar = resolve })
  const { estado } = montar('/teste/papeis/dono', 'dono', undefined, { statusDados: 503, pausa })
  await waitFor(() => expect(screen.getByLabelText('Carregando prova de acesso')).toBeVisible())
  await act(async () => { liberar() })
  expect(await screen.findByRole('heading', { name: 'Não foi possível carregar a prova de acesso' })).toBeVisible()
  expect(screen.queryByText('Nenhum conteúdo de teste disponível.')).not.toBeInTheDocument()
  estado.statusDados = 200
  estado.mensagem = ''
  await act(async () => { screen.getByRole('button', { name: 'Tentar de novo' }).click() })
  expect(await screen.findByText('Nenhum conteúdo de teste disponível.')).toBeVisible()
})

it('revogação para equipe desmonta o conteúdo restrito e impede recarregar seus dados', async () => {
  const { router, queryClient, chamadas, definirEspaco } = montar('/teste/papeis/dono', 'dono')
  expect(await screen.findByText('Conteúdo de teste restrito ao dono')).toBeVisible()
  const anteriores = chamadas.filter((url) => url.endsWith('/papeis/dono')).length
  await act(async () => {
    definirEspaco({
      espaco: { id: 'espaco-ficticio', nome: 'Espaço de teste', papel: 'equipe' }, membros: [],
    })
    await queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] })
  })
  expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
  expect(screen.queryByText('Conteúdo de teste restrito ao dono')).not.toBeInTheDocument()
  expect(chamadas.filter((url) => url.endsWith('/papeis/dono'))).toHaveLength(anteriores)
  await act(async () => { await router.navigate({ to: '/hoje' }) })
  expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
  expect(screen.queryByRole('link', { name: 'Prova de acesso do dono' })).not.toBeInTheDocument()
})

it.each(Object.entries(CENARIOS_PAPEIS))('pior caso %s mantém nomes, papéis, vazio e navegação acessível', async (_nome, dados) => {
  montar('/membros', 'equipe', dados)
  expect(await screen.findByRole('heading', { name: 'Membros' })).toBeVisible()
  const membros = await screen.findByRole('region', { name: 'Membros do espaço' })
  await waitFor(() => expect(within(membros).queryAllByRole('listitem')).toHaveLength(dados.membros.length))
  expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
  if (!dados.membros.length) expect(within(membros).getByText('Nenhum membro encontrado neste espaço.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Trocar espaço' })).toBeVisible()
  expect(screen.queryByRole('link', { name: 'Prova de acesso do dono' })).not.toBeInTheDocument()
})
