import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BLOCOS } from '@/pacotes/tipos'
import { criarRoteador } from './rotas'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import { ControleBlocos } from './prova-blocos'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })
}

function montar(opcoes?: { papel?: EspacoUsuario['papel']; falhar?: boolean; pausa?: Promise<void>; dados?: RespostaEspacoAtivo }) {
  let espaco: EspacoUsuario = opcoes?.dados?.espaco ?? { id: 'espaco-a', nome: 'Escola Exemplo', papel: opcoes?.papel ?? 'rahz', blocosLigados: [...BLOCOS] }
  const estado = { falhar: opcoes?.falhar ?? false, pausa: opcoes?.pausa }
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/sessao') return json({ usuario: { id: 'usuario', nome: 'Operador' } })
    if (url === '/api/espacos/ativo') return json({ espaco, membros: [], demoBlocos: true } satisfies RespostaEspacoAtivo)
    if (url === '/api/hoje') return json({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] })
    if (url.startsWith('/api/nucleo/blocos/')) {
      await estado.pausa
      if (estado.falhar) return json({ error: { code: 'INTERNAL', message: 'Erro.' } }, 503)
      const bloco = url.split('/').at(-1)
      const { ligado } = JSON.parse(String(init?.body)) as { ligado: boolean }
      espaco = { ...espaco, blocosLigados: BLOCOS.filter((id) => id === bloco ? ligado : espaco.blocosLigados?.includes(id)) }
      return json({ blocosLigados: espaco.blocosLigados })
    }
    if (url === '/api/fila/demo-marcacao') return json({ marcacoes: [{ id: 'id-preservado', itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-26T14:00:00Z' }] })
    return json({}, 404)
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: ['/nucleo/blocos'] }))
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>)
  return { fetchMock, estado, router, queryClient }
}

afterEach(() => vi.restoreAllMocks())

describe('controle de blocos do núcleo', () => {
  it('resposta de alteração após sair da tela não reintroduz o espaço anterior nem suas consultas', async () => {
    let liberar!: (resposta: Response) => void
    const resposta = new Promise<Response>((resolve) => { liberar = resolve })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValue(resposta)
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const atualizar = vi.fn()
    const { unmount } = render(<QueryClientProvider client={queryClient}>
      <ControleBlocos espaco={CENARIOS_BLOCOS.muitos.espaco} aoAtualizar={atualizar} />
    </QueryClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Desligar Chamada' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    unmount()
    const outroEspaco = { ...CENARIOS_BLOCOS.um, espaco: { ...CENARIOS_BLOCOS.um.espaco, id: 'outro-espaco' } }
    queryClient.removeQueries()
    queryClient.setQueryData(['espaco-ativo', 'outro-espaco'], outroEspaco)
    await act(async () => { liberar(json({ blocosLigados: ['nucleo'] })) })
    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    expect(atualizar).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(['espaco-ativo', 'outro-espaco'])).toEqual(outroEspaco)
    expect(queryClient.getQueryData(['espaco-ativo', CENARIOS_BLOCOS.muitos.espaco.id])).toBeUndefined()
  })
  it.each(Object.entries(CENARIOS_BLOCOS))('controle no pior caso %s oferece exatamente sete blocos e mantém ações identificáveis', async (_nome, dados) => {
    montar({ dados })
    expect(await screen.findByRole('heading', { name: 'Blocos do espaço' })).toBeVisible()
    expect(screen.getAllByRole('listitem')).toHaveLength(BLOCOS.length)
    expect(screen.getByRole('button', { name: 'Núcleo obrigatório' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^(Ligar|Desligar) Chamada$/ })).toBeEnabled()
    expect(screen.getByText(`Ligue ou desligue blocos de ${dados.espaco.nome}. Desligar oculta o acesso, sem apagar dados.`)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
  })
  it('desligar e religar devolve Chamada ao menu e relê a mesma marcação do servidor', async () => {
    const { router, fetchMock } = montar()
    fireEvent.click(await screen.findByRole('button', { name: 'Desligar Chamada' }))
    expect(await screen.findByRole('button', { name: 'Ligar Chamada' })).toBeVisible()
    await act(async () => { await router.navigate({ to: '/hoje' }) })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Blocos do espaço' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ligar Chamada' }))
    expect(await screen.findByRole('button', { name: 'Desligar Chamada' })).toBeVisible()
    await act(async () => { await router.navigate({ to: '/hoje' }) })
    fireEvent.click(await screen.findByRole('link', { name: 'Chamada' }))
    expect(await screen.findByRole('button', { name: /Lucas Oliveira\s*Salvo no banco/ })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url, init]) => String(url) === '/api/fila/demo-marcacao' && init?.method === 'GET')).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/nucleo/blocos/presenca')).toHaveLength(2)
  })

  it.each(['dono', 'equipe'] as const)('papel %s não monta controle nem envia alterações', async (papel) => {
    const { fetchMock } = montar({ papel })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/nucleo/blocos/'))).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Desligar Chamada' })).not.toBeInTheDocument()
  })

  it('espera a resposta sem duplicar envio e recupera erro mantendo o estado anterior', async () => {
    let liberar!: () => void
    const pausa = new Promise<void>((resolve) => { liberar = resolve })
    const { estado, fetchMock } = montar({ falhar: true, pausa })
    const botao = await screen.findByRole('button', { name: 'Desligar Chamada' })
    fireEvent.click(botao)
    await waitFor(() => expect(botao).toBeDisabled())
    expect(botao).toHaveTextContent('Salvando...')
    fireEvent.click(botao)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/nucleo/blocos/'))).toHaveLength(1)
    await act(async () => { liberar() })
    expect(await screen.findByRole('alert')).toHaveTextContent('A configuração anterior foi mantida.')
    expect(screen.getByRole('button', { name: 'Desligar Chamada' })).toBeEnabled()
    estado.falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Ligar Chamada' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('rahz altera só o bloco solicitado, atualiza contexto e confirma preservação sem permitir desligar núcleo', async () => {
    const { fetchMock, queryClient } = montar()
    expect(await screen.findByRole('heading', { name: 'Blocos do espaço' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Núcleo obrigatório' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Desligar Chamada' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Bloco Chamada desligado. Os dados foram preservados.')
    expect(screen.getByRole('button', { name: 'Ligar Chamada' })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith('/api/nucleo/blocos/presenca', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ ligado: false }) }))
    await waitFor(() => expect(queryClient.getQueryData<RespostaEspacoAtivo>(['espaco-ativo', 'espaco-a'])?.espaco.blocosLigados).not.toContain('presenca'))
  })
})
