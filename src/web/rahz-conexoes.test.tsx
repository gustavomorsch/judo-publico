import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import type { ConexaoWhatsappDto, RespostaConexoesRahz } from '../lib/whatsapp.ts'
import { criarRoteador } from './rotas'

const CAMINHO = `/api/rahz/espacos/${DEMO_IDS.espacoA}/conexoes`
const ligado: ConexaoWhatsappDto = {
  contaId: '200000000000001',
  numeroId: '100000000000001',
  numeroExibicao: '+55 11 90000-0001',
  teste: null,
}
const resposta = (whatsapp: ConexaoWhatsappDto | null): RespostaConexoesRahz => ({
  espaco: { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', fuso: 'America/Sao_Paulo' },
  whatsapp,
})
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })

type Pedido = { metodo: string; url: string; corpo: Record<string, unknown> | null }

function abrir(responder: (pedido: Pedido) => Response) {
  const pedidos: Pedido[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = String(entrada)
      if (url === '/api/auth/sessao') return json({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      if (url === '/api/rahz/acesso') return json({ operador: true })
      if (!url.startsWith(CAMINHO)) return json({}, 404)
      const pedido = {
        metodo: init?.method ?? 'GET',
        url,
        corpo: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      }
      pedidos.push(pedido)
      return responder(pedido)
    }),
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [`/rahz/espacos/${DEMO_IDS.espacoA}/conexoes`] }),
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { pedidos, queryClient }
}

describe('tela /rahz/espacos/:id/conexoes (COM.3)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('CA1: liga o número, mostra "WhatsApp ligado" com ele e não guarda o token', async () => {
    const { pedidos, queryClient } = abrir((p) => (p.metodo === 'PUT' ? json({ whatsapp: ligado }) : json(resposta(null))))
    expect(await screen.findByText(/Nenhum número ligado/)).toBeVisible()
    expect(screen.getByText(/\/webhooks\/whatsapp$/)).toBeVisible()

    fireEvent.change(screen.getByLabelText('ID do número'), { target: { value: ` ${ligado.numeroId} ` } })
    fireEvent.change(screen.getByLabelText('ID da conta'), { target: { value: ligado.contaId } })
    const token = screen.getByLabelText('Token')
    expect(token).toHaveAttribute('type', 'password')
    fireEvent.change(token, { target: { value: 'token-ficticio-da-tela' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ligar WhatsApp' }))

    expect(await screen.findByText('WhatsApp ligado')).toBeVisible()
    expect(screen.getByText(ligado.numeroExibicao)).toBeVisible()
    expect(pedidos.at(-1)?.corpo).toEqual({
      numeroId: ligado.numeroId,
      contaId: ligado.contaId,
      token: 'token-ficticio-da-tela',
    })
    await waitFor(() =>
      expect(
        JSON.stringify(queryClient.getMutationCache().getAll().map((m) => m.state.variables)),
      ).not.toContain('token-ficticio-da-tela'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Trocar número ou token' }))
    expect(screen.getByLabelText('Token')).toHaveValue('')
  })

  it('aponta o campo recusado e mantém o que foi digitado', async () => {
    abrir((p) =>
      p.metodo === 'PUT'
        ? json({ error: { code: 'VALIDATION_FAILED', message: 'x', details: { token: ['O token é inválido ou venceu.'] } } }, 400)
        : json(resposta(null)),
    )
    fireEvent.change(await screen.findByLabelText('ID do número'), { target: { value: ligado.numeroId } })
    fireEvent.click(screen.getByRole('button', { name: 'Ligar WhatsApp' }))
    expect(await screen.findByText('O token é inválido ou venceu.')).toBeVisible()
    expect(screen.getByLabelText('ID do número')).toHaveValue(ligado.numeroId)
    expect(screen.queryByText('WhatsApp ligado')).toBeNull()
  })

  it('envia o teste e explica o bloqueio 130497', async () => {
    const em = '2026-12-26T15:30:00.000Z'
    const { pedidos } = abrir((p) =>
      json(resposta(p.metodo === 'POST' ? { ...ligado, teste: { situacao: 'falhou', codigo: '130497', em } } : ligado)),
    )
    fireEvent.change(await screen.findByLabelText('Celular para o teste'), { target: { value: '(11) 90000-0077' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem de teste' }))
    expect(await screen.findByText(/A Meta bloqueou o envio deste número para o país do celular\. \(código 130497\)/)).toBeVisible()
    expect(screen.getByText('Último teste: 26/12/2026 12:30')).toBeVisible()
    expect(pedidos.at(-1)).toMatchObject({
      url: `${CAMINHO}/whatsapp/mensagem-teste`,
      corpo: { celular: '(11) 90000-0077', pedidoId: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    })
  })

  it('explica o que fazer quando o token guardado não pode mais ser lido', async () => {
    const teste = { situacao: 'falhou', codigo: 'CREDENCIAL_ILEGIVEL', em: '2026-12-26T15:30:00.000Z' } as const
    abrir(() => json(resposta({ ...ligado, teste })))
    expect(await screen.findByText(/não foi entregue.*chave de cifra do servidor mudou.*cole o token de novo/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Trocar número ou token' })).toBeVisible()
  })

  it('pede para entrar em suporte quando não há acesso ao espaço', async () => {
    abrir(() => json({ error: { code: 'SUPORTE_NECESSARIO', message: 'x' } }, 403))
    expect(await screen.findByRole('link', { name: 'Entrar em suporte' })).toHaveAttribute(
      'href',
      `/rahz/espacos/${DEMO_IDS.espacoA}/suporte`,
    )
    expect(screen.queryByLabelText('Token')).toBeNull()
  })

  it('mostra erro acionável, nunca como lista vazia, e permite tentar de novo', async () => {
    let falhar = true
    abrir(() => (falhar ? json({}, 500) : json(resposta(null))))
    expect(await screen.findByText(/Não foi possível carregar as conexões/)).toBeVisible()
    expect(screen.queryByText(/Nenhum número ligado/)).toBeNull()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText(/Nenhum número ligado/)).toBeVisible()
  })
})
