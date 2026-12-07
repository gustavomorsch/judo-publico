import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BLOCOS, type TrocasDicionarioEspaco } from '@/pacotes/tipos'
import { criarRoteador } from './rotas'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function montar(opcoes?: {
  caminho?: string
  papel?: EspacoUsuario['papel']
  dicionarioInicial?: TrocasDicionarioEspaco
  falharPatch?: boolean
}) {
  let dicionario: TrocasDicionarioEspaco = { ...(opcoes?.dicionarioInicial ?? {}) }
  const estado = { falharPatch: opcoes?.falharPatch ?? false }
  const espacoBase: EspacoUsuario = {
    id: 'espaco-a',
    nome: 'Judô Exemplo',
    papel: opcoes?.papel ?? 'dono',
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario,
  }

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco: { ...espacoBase, dicionario: { ...dicionario } },
        membros: [],
        demoBlocos: true,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/hoje') {
      return json({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: espacoBase.nome, cartoes: [] })
    }
    if (url.startsWith('/api/nucleo/dicionario/') && init?.method === 'PATCH') {
      if (estado.falharPatch) {
        return json({ error: { code: 'INTERNAL', message: 'Erro ao salvar.' } }, 503)
      }
      const chave = decodeURIComponent(url.split('/').at(-1) ?? '') as keyof TrocasDicionarioEspaco
      const corpo = JSON.parse(String(init.body)) as
        | { restaurar: true }
        | { singular: string; plural: string; genero: 'm' | 'f' }
      if ('restaurar' in corpo) {
        const proximo = { ...dicionario }
        delete proximo[chave]
        dicionario = proximo
      } else {
        dicionario = { ...dicionario, [chave]: corpo }
      }
      return json({ dicionario })
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [opcoes?.caminho ?? '/configuracoes/nomes'] }),
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { fetchMock, estado, queryClient, router }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('Configurações > Nomes e rótulos dinâmicos (NUC.4)', () => {
  it('CA1 e CA2: mostra "Alunos" via t(), troca para "Estudantes", recupera erro e volta ao padrão do pacote', async () => {
    const { fetchMock, estado } = montar({ falharPatch: true })

    expect(await screen.findByRole('heading', { name: 'Configurações de nomes' })).toBeVisible()
    const lista = screen.getByRole('list', { name: 'Nomes do espaço' })
    expect(within(lista).getAllByRole('listitem')).toHaveLength(20)

    const itemCliente = lista.querySelector('[data-termo="cliente"]') as HTMLElement
    expect(itemCliente).not.toBeNull()
    expect(within(itemCliente).getByText('Alunos')).toBeVisible()
    expect(within(itemCliente).getByText('Nas telas: o aluno / os alunos')).toBeVisible()

    // Edita cliente para estudante / estudantes.
    fireEvent.click(within(itemCliente).getByRole('button', { name: 'Editar Cliente' }))
    fireEvent.change(within(itemCliente).getByLabelText('Singular'), { target: { value: 'estudante' } })
    fireEvent.change(within(itemCliente).getByLabelText('Plural'), { target: { value: 'estudantes' } })
    fireEvent.click(within(itemCliente).getByRole('button', { name: 'Salvar' }))

    // Erro mostra alerta com recuperação via Tentar de novo.
    expect(await screen.findByRole('alert')).toHaveTextContent('Erro ao salvar.')
    estado.falharPatch = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Cliente agora aparece como Estudantes.')
    expect(within(itemCliente).getByText('Estudantes')).toBeVisible()
    expect(within(itemCliente).getByText('Nas telas: o estudante / os estudantes')).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/nucleo/dicionario/cliente',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ singular: 'estudante', plural: 'estudantes', genero: 'm' }),
      }),
    )

    // Restaura para o padrão do pacote.
    fireEvent.click(within(itemCliente).getByRole('button', { name: 'Voltar ao padrão para Cliente' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Cliente voltou para o padrão do pacote (Alunos).',
    )
    expect(within(itemCliente).getByText('Alunos')).toBeVisible()
  })

  it('CA1 e CA2 nos blocos: /nucleo/blocos e menu usam os rótulos do dicionário', async () => {
    montar({
      caminho: '/nucleo/blocos',
      papel: 'rahz',
      dicionarioInicial: {
        cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
      },
    })

    expect(await screen.findByRole('heading', { name: 'Blocos do espaço' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desligar Estudantes' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desligar Chamada' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desligar Faixas' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desligar Professores' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desligar Agenda' })).toBeVisible()
  })

  it('CA3: equipe não vê o link no menu e é bloqueada em /configuracoes/nomes sem chamar PATCH', async () => {
    const { fetchMock } = montar({ caminho: '/hoje', papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Configurações > Nomes' })).not.toBeInTheDocument()

    montar({ caminho: '/configuracoes/nomes', papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/nucleo/dicionario/')),
      ).toHaveLength(0),
    )
  })
})
