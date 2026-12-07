// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOMES_DEMO_FILA, TelaDemoFila } from './demo-fila'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
  IndicadorFilaRodape,
  ProvedorFila,
} from './fila'

describe('TelaDemoFila (FUN.10)', () => {
  afterEach(async () => {
    cleanup()
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('restringe o acesso a quem não tem papel rahz', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <TelaDemoFila espaco={{ id: 'e-a', nome: 'Judô Exemplo', papel: 'dono' }} modoSemRede={false} />
      </QueryClientProvider>,
    )

    expect(screen.getByRole('heading', { name: 'Acesso restrito a operadores' })).toBeInTheDocument()
    expect(screen.queryByText(NOMES_DEMO_FILA[0]!.nome)).not.toBeInTheDocument()
  })

  it('abre sem sinal para papel rahz, lista os 10 nomes fictícios e guarda 5 marcações na fila', async () => {
    definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ProvedorFila usuarioId="u-rahz" espacoId="e-a">
          <TelaDemoFila espaco={{ id: 'e-a', nome: 'Judô Exemplo', papel: 'rahz' }} modoSemRede />
          <IndicadorFilaRodape ativo />
        </ProvedorFila>
      </QueryClientProvider>,
    )

    expect(await screen.findByText(/Sem sinal\. As marcações ficam guardadas/)).toBeInTheDocument()
    expect(NOMES_DEMO_FILA).toHaveLength(10)

    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(NOMES_DEMO_FILA[i]!.nome) }))
    }

    await waitFor(() => {
      expect(screen.getByText('5 itens esperando envio')).toBeInTheDocument()
    })
  })
})
