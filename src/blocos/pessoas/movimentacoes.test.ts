import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import {
  AGORA_PAINEL,
  criarGrupo,
  criarPessoas,
  esvaziarEspacoA,
  HOJE_PAINEL,
  type GrupoCriado,
  type VinculoCriado,
} from '../../../tests/fixtures/painel-clientes.ts'
import { comTransacaoLeituraNoBanco, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { contarPessoasAtivasNoBanco, listarGruposAtivosDasPessoasNoBanco, listarMovimentacoesNoBanco } from './index.ts'

const DONO_A = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' } as const

describe('GES.3: entradas e saídas do mês', () => {
  let banco: BancoTeste
  let azul: GrupoCriado
  let verde: GrupoCriado

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_PAINEL })
  }, 30_000)
  afterAll(() => banco?.fechar())
  beforeEach(async () => {
    await esvaziarEspacoA(banco)
    azul = await criarGrupo(banco, { nome: 'Azul' })
    verde = await criarGrupo(banco, { nome: 'Verde' })
  })

  const ler = <T>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) => fn(tx as unknown as TransacaoNodePg))

  // Monta uma pessoa só e resume o mês. Em todo caso, a variação dos ativos tem de bater com entradas menos saídas.
  async function movimentar(vinculos: VinculoCriado[]) {
    const [pessoaId] = await criarPessoas(banco, [{ nome: 'Pessoa', vinculos }])
    return ler(async (tx) => {
      const { entradas, saidas } = await listarMovimentacoesNoBanco(tx, DEMO_IDS.espacoA, {
        inicio: '2026-11-01',
        fim: HOJE_PAINEL,
      })
      const ativos = await contarPessoasAtivasNoBanco(tx, DEMO_IDS.espacoA, HOJE_PAINEL)
      const naVespera = await contarPessoasAtivasNoBanco(tx, DEMO_IDS.espacoA, '2026-10-31')
      expect(ativos - naVespera).toBe(entradas.length - saidas.length)
      expect([...entradas, ...saidas].every((m) => m.pessoaId === pessoaId)).toBe(true)
      return {
        ativos,
        entradas: entradas.map(({ dia, retorno, gruposIds }) => ({ dia, retorno, gruposIds })),
        saidas: saidas.map(({ dia, motivo, gruposIds }) => ({ dia, motivo, gruposIds })),
      }
    })
  }
  const parado = { ativos: 1, entradas: [], saidas: [] }

  it('primeiro vínculo do mês é entrada, inclusive no primeiro dia e hoje', async () => {
    expect(await movimentar([{ grupo: azul, de: '2026-11-01' }])).toEqual({
      ativos: 1,
      entradas: [{ dia: '2026-11-01', retorno: false, gruposIds: [azul.id] }],
      saidas: [],
    })
    await esvaziarEspacoA(banco)
    expect((await movimentar([{ grupo: azul, de: HOJE_PAINEL }])).entradas).toHaveLength(1)
  })

  it('quem entrou em dois grupos no mesmo dia é uma entrada só', async () => {
    const { entradas } = await movimentar([
      { grupo: azul, de: '2026-11-03' },
      { grupo: verde, de: '2026-11-03' },
    ])
    expect(entradas).toHaveLength(1)
    expect(new Set(entradas[0]!.gruposIds)).toEqual(new Set([azul.id, verde.id]))
  })

  it('saída conta no dia em que a pessoa deixa de estar ativa, com o motivo', async () => {
    expect(await movimentar([{ grupo: azul, de: '2026-02-01', ate: '2026-11-10', motivo: 'financeiro' }])).toEqual({
      ativos: 0,
      entradas: [],
      saidas: [{ dia: '2026-11-10', motivo: 'financeiro', gruposIds: [azul.id] }],
    })
  })

  it('trocar de grupo não é entrada nem saída', async () => {
    expect(
      await movimentar([
        { grupo: azul, de: '2026-02-01', ate: '2026-11-10', motivo: 'troca_de_grupo' },
        { grupo: verde, de: '2026-11-10' },
      ]),
    ).toEqual(parado)
  })

  it('quem está em dois grupos e sai de um continua ativo e não é saída', async () => {
    expect(
      await movimentar([
        { grupo: azul, de: '2026-02-01', ate: '2026-11-10', motivo: 'horario' },
        { grupo: verde, de: '2026-03-01' },
      ]),
    ).toEqual(parado)
  })

  it('vínculo curto dentro de um mais longo não abre outra permanência', async () => {
    expect(
      await movimentar([
        { grupo: azul, de: '2026-02-01' },
        { grupo: verde, de: '2026-03-01', ate: '2026-04-01' },
        { grupo: verde, de: '2026-11-05' },
      ]),
    ).toEqual(parado)
  })

  it('quem saiu meses atrás e voltou é entrada marcada como retorno', async () => {
    expect(
      await movimentar([
        { grupo: azul, de: '2026-02-01', ate: '2026-06-01' },
        { grupo: azul, de: '2026-11-04' },
      ]),
    ).toEqual({ ativos: 1, entradas: [{ dia: '2026-11-04', retorno: true, gruposIds: [azul.id] }], saidas: [] })
  })

  it('sair e voltar no mesmo mês, com intervalo, é uma saída e uma entrada', async () => {
    expect(
      await movimentar([
        { grupo: azul, de: '2026-02-01', ate: '2026-11-03', motivo: 'horario' },
        { grupo: verde, de: '2026-11-12' },
      ]),
    ).toEqual({
      ativos: 1,
      entradas: [{ dia: '2026-11-12', retorno: true, gruposIds: [verde.id] }],
      saidas: [{ dia: '2026-11-03', motivo: 'horario', gruposIds: [azul.id] }],
    })
  })

  it('entrar e sair no mesmo mês é uma entrada e uma saída, e a variação fica em zero', async () => {
    const mes = await movimentar([{ grupo: azul, de: '2026-11-02', ate: '2026-11-09' }])
    expect([mes.ativos, mes.entradas.length, mes.saidas.length]).toEqual([0, 1, 1])
  })

  it('vínculo aberto e encerrado no mesmo dia não conta, nem sozinho nem como retorno', async () => {
    expect(await movimentar([{ grupo: azul, de: '2026-11-05', ate: '2026-11-05' }])).toEqual({ ...parado, ativos: 0 })
    await esvaziarEspacoA(banco)
    const { entradas } = await movimentar([
      { grupo: azul, de: '2026-05-05', ate: '2026-05-05' },
      { grupo: azul, de: '2026-11-05' },
    ])
    expect(entradas[0]!.retorno).toBe(false)
  })

  it('início e fim marcados para depois de hoje só contam no dia', async () => {
    expect(await movimentar([{ grupo: azul, de: '2026-02-01', ate: '2026-11-20' }])).toEqual(parado)
    await esvaziarEspacoA(banco)
    expect(await movimentar([{ grupo: azul, de: '2026-11-20' }])).toEqual({ ...parado, ativos: 0 })
  })

  it('dois vínculos que acabam juntos são uma saída, e o motivo real prevalece sobre o de troca', async () => {
    const { saidas } = await movimentar([
      { grupo: azul, de: '2026-02-01', ate: '2026-11-10', motivo: 'troca_de_grupo' },
      { grupo: verde, de: '2026-02-01', ate: '2026-11-10', motivo: 'financeiro' },
    ])
    expect(saidas).toHaveLength(1)
    expect(saidas[0]!.motivo).toBe('financeiro')
  })

  it('lista os grupos ativos hoje somente das pessoas pedidas', async () => {
    const [ana, bento] = await criarPessoas(banco, [
      { nome: 'Ana', vinculos: [{ grupo: azul, de: '2026-02-01', ate: HOJE_PAINEL }, { grupo: verde, de: '2026-02-01' }] },
      { nome: 'Bento', vinculos: [{ grupo: azul, de: '2026-02-01' }] },
    ])
    const mapa = await ler((tx) => listarGruposAtivosDasPessoasNoBanco(tx, DEMO_IDS.espacoA, HOJE_PAINEL, [ana!]))
    expect([...mapa]).toEqual([[ana, [verde.id]]])
    expect(mapa.has(bento!)).toBe(false)
  })
})
