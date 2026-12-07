// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
} from './banco'
import { ProvedorFila } from './contexto-fila'
import { formatarTextoPrincipalFila, IndicadorFilaRodape } from './indicador'
import { adicionarNaFila, LIMITE_ITEM_PARADO_MS } from './motor'

describe('IndicadorFilaRodape e ProvedorFila (FUN.10)', () => {
  afterEach(async () => {
    cleanup()
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('formata os textos exatos do indicador de rodapé', () => {
    const horario = new Date(2026, 10, 21, 14, 30, 0).getTime()
    expect(formatarTextoPrincipalFila(0, null)).toBe('Tudo enviado')
    expect(formatarTextoPrincipalFila(5, null)).toBe('5 itens esperando envio')
    expect(formatarTextoPrincipalFila(1, horario)).toBe('1 item esperando envio · último envio 14:30')
    expect(formatarTextoPrincipalFila(3, horario)).toBe('3 itens esperando envio · último envio 14:30')
  })

  it('mostra pendências, aviso de mais de 24h, itens de outro espaço, recusados e envia no botão Enviar agora', async () => {
    const armazenamento = criarArmazenamentoFilaEmMemoriaParaTeste()
    definirArmazenamentoFilaParaTeste(armazenamento)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    const antigo = Date.now() - LIMITE_ITEM_PARADO_MS - 3_600_000
    const itemA = await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-a',
      usuarioId: 'user-1',
      dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: new Date(antigo).toISOString() },
      agora: antigo,
    })
    await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'espaco-b',
      usuarioId: 'user-1',
      dados: { itemCodigo: 'demo-02', marcado: true, marcadoEm: new Date().toISOString() },
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          resultados: [
            {
              id: itemA.id,
              situacao: 'recusado',
              codigo: 'ITEM_RECUSADO',
              mensagem: 'Item não pôde ser registrado.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    render(
      <ProvedorFila usuarioId="user-1" espacoId="espaco-a">
        <IndicadorFilaRodape ativo />
      </ProvedorFila>,
    )

    expect(await screen.findByText(/1 item esperando envio/)).toBeInTheDocument()
    expect(screen.getByText(/Há item parado há mais de 24 horas sem envio\./)).toBeInTheDocument()
    expect(screen.getByText(/Há 1 item de outro espaço esperando envio\./)).toBeInTheDocument()

    // Toca em "Enviar agora" e recebe recusado: exibe aviso e permite descartar.
    fireEvent.click(screen.getByRole('button', { name: /Enviar agora/ }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText(/1 item recusado pelo servidor\./)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByText('Item não pôde ser registrado.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Descartar recusados' }))
    await waitFor(() => {
      expect(screen.queryByText(/item recusado/)).not.toBeInTheDocument()
    })
  })
})
