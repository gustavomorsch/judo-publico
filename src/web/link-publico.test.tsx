import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { criarRoteador } from './rotas'

function montarLink(caminho: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { queryClient, router }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('tela pública /l/:token (NUC.10)', () => {
  it('limpa o token da barra de endereço com history.replaceState antes de chamar POST /api/publico/link e não consulta sessão', async () => {
    const token = 'tk' + 'a'.repeat(41)
    window.history.replaceState(null, '', `/l/${token}`)

    const ordem: string[] = []
    const replaceSpy = vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
      ordem.push(`replaceState:${String(args[2])}`)
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      ordem.push(`fetch:${init?.method ?? 'GET'}:${url}`)
      if (url === '/api/publico/link') {
        expect(init?.method).toBe('POST')
        expect(init?.body).toBe(JSON.stringify({ token }))
        return new Response(JSON.stringify({ valido: true, finalidade: 'teste' }), { status: 200 })
      }
      throw new Error(`URL inesperada: ${url}`)
    })

    montarLink(`/l/${token}`)

    expect(await screen.findByRole('heading', { name: 'Página de teste do link pessoal' })).toBeVisible()
    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/l')
    expect(ordem[0]).toBe('replaceState:/l')
    expect(ordem[1]).toBe('fetch:POST:/api/publico/link')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/auth/sessao'))).toHaveLength(0)
  })

  it('CA2: mostra exatamente "Link inválido ou expirado" para token revogado/inventado e também para /l sem token', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'LINK_INVALIDO', message: 'Link inválido ou expirado.' } }), {
        status: 404,
      }),
    )

    montarLink('/l/token-revogado-ou-inventado')
    expect(await screen.findByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible()

    montarLink('/l')
    expect((await screen.findAllByRole('heading', { name: 'Link inválido ou expirado' })).length).toBeGreaterThanOrEqual(1)
  })

  it('mostra aviso de limite em 429 e permite tentar de novo após erro 500 mantendo o token só em memória', async () => {
    let tentativas = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      tentativas += 1
      if (tentativas === 1) {
        return new Response(JSON.stringify({ error: { code: 'SERVICO_INDISPONIVEL' } }), { status: 503 })
      }
      if (tentativas === 2) {
        return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), { status: 429 })
      }
      return new Response(JSON.stringify({ valido: true, finalidade: 'teste' }), { status: 200 })
    })

    montarLink(`/l/${'tk' + 'r'.repeat(41)}`)
    expect(await screen.findByRole('heading', { name: 'Não foi possível abrir o link' })).toBeVisible()
    expect(window.location.pathname).toBe('/l')

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Muitas tentativas' })).toBeVisible()
  })
})
