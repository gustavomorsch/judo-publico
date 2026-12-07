import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConteudoAceiteLinkDto } from '@/lib/documentos'
import { criarRoteador } from './rotas'

const TOKEN = 'tk' + 'b'.repeat(41)

const CONTEUDO: ConteudoAceiteLinkDto = {
  escola: 'Judô Exemplo',
  criancas: [
    {
      id: 'c-ana',
      primeiroNome: 'Ana',
      pendentes: [{ termoVersaoId: 'v1', titulo: 'Consentimento para os dados da criança', versao: 1, texto: 'Autorizo a escola.\n\nPosso pedir para apagar.' }],
    },
    {
      id: 'c-bia',
      primeiroNome: 'Bia',
      pendentes: [{ termoVersaoId: 'v1', titulo: 'Consentimento para os dados da criança', versao: 1, texto: 'Autorizo a escola.\n\nPosso pedir para apagar.' }],
    },
  ],
}

function montar(responder: (url: string, corpo: Record<string, string>) => Response) {
  window.history.replaceState(null, '', `/l/${TOKEN}`)
  const chamadas: Array<Record<string, string>> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>
    if (url === '/api/publico/aceite') chamadas.push(corpo)
    return responder(url, corpo)
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [`/l/${TOKEN}`] }))} />
    </QueryClientProvider>,
  )
  return { chamadas }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('aceite pelo link (/l/:token, DOC.2)', () => {
  it('mostra a escola, o primeiro nome de cada criança e o texto; "Li e aceito" registra e mostra data e hora', async () => {
    const { chamadas } = montar((url) =>
      url === '/api/publico/link'
        ? new Response(JSON.stringify({ valido: true, finalidade: 'aceite', aceite: CONTEUDO }), { status: 200 })
        : new Response(JSON.stringify({ aceitoEm: '2026-11-19T17:30:00.000Z' }), { status: 200 }),
    )

    expect(await screen.findByRole('heading', { name: 'Termos para aceitar' })).toBeInTheDocument()
    expect(screen.getByText('Judô Exemplo')).toBeInTheDocument()
    const ana = screen.getByRole('region', { name: 'Ana' })
    expect(within(ana).getByRole('heading', { name: 'Consentimento para os dados da criança' })).toBeInTheDocument()
    expect(within(ana).getByText(/Autorizo a escola\./)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Bia' })).toBeInTheDocument()

    fireEvent.click(within(ana).getByRole('button', { name: 'Li e aceito: Consentimento para os dados da criança, por Ana' }))
    const registro = await within(ana).findByRole('status')
    expect(registro.textContent).toMatch(/^Aceite registrado em 19\/11\/2026 \d{2}:30$/)
    expect(chamadas).toEqual([{ token: TOKEN, criancaId: 'c-ana', termoVersaoId: 'v1' }])
    // A Bia continua pendente até o toque dela.
    expect(within(screen.getByRole('region', { name: 'Bia' })).getByRole('button', { name: /Li e aceito/ })).toBeInTheDocument()
    expect(screen.queryByText('Obrigado. Todos os termos deste link estão aceitos.')).not.toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('region', { name: 'Bia' })).getByRole('button', { name: /Li e aceito/ }))
    expect(await screen.findByText('Obrigado. Todos os termos deste link estão aceitos.')).toBeInTheDocument()
  })

  it('sem termos pendentes mostra "Tudo certo: nenhum termo pendente"', async () => {
    montar(() => new Response(JSON.stringify({ valido: true, finalidade: 'aceite', aceite: { escola: 'Judô Exemplo', criancas: [] } }), { status: 200 }))
    expect(await screen.findByText('Tudo certo: nenhum termo pendente')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Li e aceito/ })).not.toBeInTheDocument()
  })

  it('termo que mudou mostra o aviso no cartão; link que venceu no meio vira "Link inválido ou expirado"', async () => {
    let respostaAceite = new Response(JSON.stringify({ error: { code: 'ACEITE_INDISPONIVEL' } }), { status: 409 })
    montar((url) =>
      url === '/api/publico/link'
        ? new Response(JSON.stringify({ valido: true, finalidade: 'aceite', aceite: CONTEUDO }), { status: 200 })
        : respostaAceite,
    )
    const ana = await screen.findByRole('region', { name: 'Ana' })
    fireEvent.click(within(ana).getByRole('button', { name: /Li e aceito/ }))
    expect(await within(ana).findByRole('alert')).toHaveTextContent('Este termo não está mais disponível. Recarregue a página.')

    respostaAceite = new Response(JSON.stringify({ error: { code: 'LINK_INVALIDO' } }), { status: 404 })
    fireEvent.click(within(ana).getByRole('button', { name: /Li e aceito/ }))
    expect(await screen.findByRole('heading', { name: 'Link inválido ou expirado' })).toBeInTheDocument()
  })
})
