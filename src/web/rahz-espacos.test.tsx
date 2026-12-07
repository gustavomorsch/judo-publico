import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { criarRoteador } from './rotas'

function jsonResposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderizarEm(rotaInicial: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const history = createMemoryHistory({ initialEntries: [rotaInicial] })
  const router = criarRoteador(history)
  const resultado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...resultado, router }
}

describe('telas /rahz/espacos e /rahz/espacos/novo (NUC.5)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('CA4: bloqueia quem não é operador em /rahz/espacos/novo e /rahz/espacos sem consultar /api/rahz/espacos', async () => {
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ error: { code: 'FORBIDDEN', message: 'Acesso restrito.' } }, 403)
      }
      return jsonResposta({ error: { code: 'NOT_FOUND', message: 'Não encontrado' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/espacos/novo')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/rahz/espacos'))).toBe(false)

    cleanup()
    renderizarEm('/rahz/espacos')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/rahz/espacos'))).toBe(false)
  })

  it('mostra erro acionável e lista vazia em /rahz/espacos e permite tentar de novo', async () => {
    let tentativasLista = 0
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ operador: true })
      }
      if (url === '/api/rahz/espacos') {
        tentativasLista += 1
        if (tentativasLista === 1) {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Falha' } }, 500)
        }
        return jsonResposta({ espacos: [] })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/espacos')

    expect(await screen.findByText('Não foi possível carregar os espaços')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum espaço criado ainda.')).toBeVisible()
  })

  it('CA1: preenche /rahz/espacos/novo (cor padrão #1D4ED8, fuso padrão America/Sao_Paulo, telefone e nome do dono opcionais) e mostra espaço na lista', async () => {
    const lista: Array<{
      id: string
      nome: string
      pacoteId: string
      pacoteVersao: string
      fuso: string
      criadoEm: string
    }> = []
    let corpoEnviado: Record<string, unknown> | null = null

    const fetchMock = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ operador: true })
      }
      if (url === '/api/rahz/espacos' && (!init?.method || init.method === 'GET')) {
        return jsonResposta({ espacos: lista })
      }
      if (url === '/api/rahz/espacos' && init?.method === 'POST') {
        corpoEnviado = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        const novo = {
          id: '019a0000-0000-7000-8000-000000009999',
          nome: String(corpoEnviado.nome),
          pacoteId: String(corpoEnviado.pacoteId),
          pacoteVersao: '1.0.0',
          fuso: String(corpoEnviado.fuso),
          criadoEm: '2026-11-27T15:00:00.000Z',
        }
        lista.unshift(novo)
        return jsonResposta({ espaco: novo, donoCriado: true }, 201)
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/espacos/novo')

    expect(await screen.findByRole('heading', { name: 'Novo espaço' })).toBeVisible()
    expect(screen.getByLabelText('Cor principal')).toHaveValue('#1D4ED8')
    expect(screen.getByLabelText('Fuso horário')).toHaveValue('America/Sao_Paulo')

    fireEvent.change(screen.getByLabelText('Nome do espaço'), { target: { value: 'Judô Teste' } })
    fireEvent.change(screen.getByLabelText('Telefone (opcional)'), { target: { value: '(21) 98888-7777' } })
    fireEvent.change(screen.getByLabelText('E-mail do dono'), { target: { value: 'dono-novo@demo.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar espaço' }))

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Espaços da Rahz' })).toBeVisible()
    })
    expect(screen.getByText('Judô Teste')).toBeVisible()
    expect(corpoEnviado).toEqual({
      nome: 'Judô Teste',
      pacoteId: 'artes-marciais',
      corPrincipal: '#1D4ED8',
      telefone: '(21) 98888-7777',
      donoEmail: 'dono-novo@demo.example',
      donoNome: null,
      fuso: 'America/Sao_Paulo',
    })
  })
})
