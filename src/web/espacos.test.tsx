import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { TelaEspacos } from './espacos'
import type { EspacoUsuario } from './espacos-api'

function renderizarTelaEspacos(aoSelecionarEspaco = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const raiz = createRootRoute({ component: () => <Outlet /> })
  const espacos = createRoute({
    getParentRoute: () => raiz,
    path: '/espacos',
    component: () => <TelaEspacos aoSelecionarEspaco={aoSelecionarEspaco} />,
  })
  const hoje = createRoute({
    getParentRoute: () => raiz,
    path: '/hoje',
    component: () => <h1>Hoje destino</h1>,
  })
  const router = createRouter({
    routeTree: raiz.addChildren([espacos, hoje]),
    history: createMemoryHistory({ initialEntries: ['/espacos'] }),
  })

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { router, queryClient, aoSelecionarEspaco }
}

describe('TelaEspacos (/espacos)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mostra estado carregando, erro com Tentar de novo e estado vazio', async () => {
    let resolverPrimeira: ((r: Response) => void) | undefined
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () => new Promise<Response>((resolver) => { resolverPrimeira = resolver }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ espacos: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

    renderizarTelaEspacos()
    expect(await screen.findByLabelText('Carregando espaços')).toBeVisible()

    resolverPrimeira!(
      new Response(JSON.stringify({ error: { code: 'SERVICO_INDISPONIVEL', message: 'Erro.' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar seus espaços' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Nenhum espaço disponível' })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('lista espaços incluindo pior caso de nome brasileiro longo, evita clique duplo e limpa cache na troca', async () => {
    const espacosLista: EspacoUsuario[] = [
      {
        id: DEMO_IDS.espacoA,
        nome: 'Associação Esportiva e Cultural de Judô Infantil São Francisco de Paula Ltda.',
        papel: 'dono',
      },
      {
        id: DEMO_IDS.espacoB,
        nome: 'Judô Filial Demo',
        papel: 'rahz',
      },
    ]

    let resolverPost: ((r: Response) => void) | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/espacos') {
        return new Response(JSON.stringify({ espacos: espacosLista }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/api/espacos/ativo' && init?.method === 'POST') {
        return new Promise<Response>((resolver) => { resolverPost = resolver })
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const { router, queryClient, aoSelecionarEspaco } = renderizarTelaEspacos()
    queryClient.setQueryData(['sessao'], { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' })
    queryClient.setQueryData(['espaco-ativo', DEMO_IDS.espacoA], { espaco: espacosLista[0], membros: [] })

    expect(await screen.findByRole('heading', { name: 'Escolher espaço' })).toBeVisible()
    expect(screen.getByText(espacosLista[0]!.nome)).toBeVisible()
    expect(screen.getByText('Judô Filial Demo')).toBeVisible()

    const botaoB = screen.getByRole('button', { name: /Judô Filial Demo/ })
    fireEvent.click(botaoB)

    await waitFor(() => {
      expect(botaoB).toBeDisabled()
      expect(screen.getByText('Abrindo...')).toBeVisible()
    })

    resolverPost!(
      new Response(JSON.stringify({ espaco: espacosLista[1] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    expect(await screen.findByRole('heading', { name: 'Hoje destino' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/hoje')
    expect(aoSelecionarEspaco).toHaveBeenCalledWith(espacosLista[1])
    expect(queryClient.getQueryData(['espaco-ativo', DEMO_IDS.espacoA])).toBeUndefined()
    expect(queryClient.getQueryData(['sessao'])).toEqual({ id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' })
  })

  it('mostra erro em português se a seleção devolver 403 e mantém a pessoa na tela', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/espacos') {
        return new Response(
          JSON.stringify({ espacos: [{ id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url === '/api/espacos/ativo' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const { router } = renderizarTelaEspacos()
    fireEvent.click(await screen.findByRole('button', { name: /Judô Exemplo/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Acesso negado ao espaço selecionado.')
    expect(router.state.location.pathname).toBe('/espacos')
  })
})
