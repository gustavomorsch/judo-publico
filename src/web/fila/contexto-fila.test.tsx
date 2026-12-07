import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProvedorFila } from './contexto-fila'
import { criarArmazenamentoFilaEmMemoriaParaTeste, definirArmazenamentoFilaParaTeste, fecharBancoLocal, obterArmazenamentoFila } from './banco'
import { adicionarNaFila } from './motor'

afterEach(async () => { await fecharBancoLocal(); definirArmazenamentoFilaParaTeste(null); vi.restoreAllMocks() })
it('PRE.3 mantém o gatilho online enquanto a sessão e o espaço estão sendo revalidados', async () => {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  const item = await adicionarNaFila({ usuarioId: 'u', espacoId: 'e', tipo: 'presenca', dados: {} })
  await obterArmazenamentoFila().atualizarItem(item.id, { proximaTentativaEm: Date.now() + 60_000 })
  const rede = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ resultados: [{ id: item.id, situacao: 'aceito' }] })))
  const tela = render(<ProvedorFila usuarioId={null} espacoId={null}><span>Revalidando</span></ProvedorFila>)
  window.dispatchEvent(new Event('online'))
  tela.rerender(<ProvedorFila usuarioId="u" espacoId="e"><span>Pronto</span></ProvedorFila>)
  await waitFor(() => expect(rede).toHaveBeenCalledTimes(1))
  await waitFor(async () => expect(await obterArmazenamentoFila().listarTodosItens()).toEqual([]))
})
