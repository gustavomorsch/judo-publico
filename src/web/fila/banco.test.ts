import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
  lerContextoLocal,
  limparContextoLocal,
  limparEspacoAtivoLocal,
  pedirArmazenamentoPersistente,
  salvarEspacoAtivoLocal,
  salvarSessaoLocal,
} from './banco'
import { adicionarNaFila, contarItensNaoEnviadosUsuario } from './motor'

describe('banco local e contexto sem sinal (FUN.10)', () => {
  afterEach(async () => {
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('salva contexto_local sem dados pessoais extras e limparContextoLocal preserva a tabela fila', async () => {
    definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())

    await salvarSessaoLocal({ id: 'u-1', nome: 'Operador' })
    await salvarEspacoAtivoLocal(
      { id: 'u-1', nome: 'Operador' },
      { id: 'e-a', nome: 'Judô Exemplo', papel: 'rahz' },
    )

    expect(await lerContextoLocal()).toEqual({
      usuarioId: 'u-1',
      nome: 'Operador',
      espacoAtivo: { id: 'e-a', nome: 'Judô Exemplo', papel: 'rahz' },
    })

    await adicionarNaFila({
      tipo: 'demo-marcacao',
      espacoId: 'e-a',
      usuarioId: 'u-1',
      dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-21T15:00:00.000Z' },
    })

    // Limpar espaço ativo zera só espacoAtivo, mantendo a fila.
    await limparEspacoAtivoLocal()
    expect((await lerContextoLocal())?.espacoAtivo).toBeNull()
    expect(await contarItensNaoEnviadosUsuario('u-1')).toBe(1)

    // Sessão vencida (401) limpa contexto_local mas preserva os itens na fila.
    await limparContextoLocal()
    expect(await lerContextoLocal()).toBeNull()
    expect(await contarItensNaoEnviadosUsuario('u-1')).toBe(1)
  })

  it('persiste somente pacote e blocos, sem marca, telefone ou permissão de demonstração e sem apagar pendências', async () => {
    const armazenamento = criarArmazenamentoFilaEmMemoriaParaTeste()
    definirArmazenamentoFilaParaTeste(armazenamento)
    await adicionarNaFila({ tipo: 'demo-marcacao', espacoId: 'e-a', usuarioId: 'u-1', dados: { itemCodigo: 'demo-01' } })
    const espaco = {
      id: 'e-a', nome: 'Escola Exemplo', papel: 'rahz' as const,
      pacoteId: 'artes-marciais', pacoteVersao: '1.0.0', blocosLigados: ['nucleo', 'presenca'] as const,
      marca: { telefone: '+5521999999999' }, telefone: '+5521999999999', demoBlocos: true,
    }
    await salvarEspacoAtivoLocal({ id: 'u-1', nome: 'Operador' }, espaco)
    expect((await armazenamento.lerMeta<{ espacoAtivo: unknown }>('contexto_local'))?.espacoAtivo).toEqual({
      id: 'e-a', nome: 'Escola Exemplo', papel: 'rahz',
      pacoteId: 'artes-marciais', pacoteVersao: '1.0.0', blocosLigados: ['nucleo', 'presenca'],
    })
    await salvarEspacoAtivoLocal({ id: 'u-1', nome: 'Operador' }, { ...espaco, blocosLigados: ['nucleo'] })
    expect(await contarItensNaoEnviadosUsuario('u-1')).toBe(1)
    expect((await lerContextoLocal())?.espacoAtivo?.blocosLigados).toEqual(['nucleo'])
  })

  it('preserva disponibilidade validada para abrir offline e a revoga ao revalidar ambiente fechado', async () => {
    const usuario = { id: 'u-1', nome: 'Operador' }
    const espaco = { id: 'e-a', nome: 'Espaço', papel: 'rahz' as const, blocosLigados: ['nucleo', 'presenca'] as const }
    await salvarEspacoAtivoLocal(usuario, espaco, true)
    expect((await lerContextoLocal())?.demoBlocos).toBe(true)
    await salvarEspacoAtivoLocal(usuario, espaco, false)
    expect((await lerContextoLocal())?.demoBlocos).toBe(false)
  })

  it('chama navigator.storage.persist() sem quebrar quando o navegador recusa ou lança erro', async () => {
    const persistMock = vi.fn().mockRejectedValue(new Error('recusado'))
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persist: persistMock },
    })

    const resultado = await pedirArmazenamentoPersistente()
    expect(resultado).toBe(false)
    expect(persistMock).toHaveBeenCalledTimes(1)
  })
})
