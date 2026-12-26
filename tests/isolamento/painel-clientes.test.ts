import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { obterPainelClientes } from '../../src/blocos/gestao/index.ts'
import { comTransacaoLeituraNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

const AGORA = new Date('2026-02-15T15:00:00.000Z')

describe('isolamento do painel de clientes (GES.3)', () => {
  let banco: BancoTeste
  const abrir = (contexto: ContextoSessao) =>
    obterPainelClientes(
      (sessao, fn) => comTransacaoLeituraNoBanco(banco.db, sessao, (tx) => fn(tx as unknown as TransacaoNodePg)),
      contexto,
      { agora: () => AGORA },
    )

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })
    // Os dois espaços com alguém em risco, para o vazamento aparecer se existir.
    await banco.pglite.query(
      `update public.riscos set pontos = 9, sinais = '[{"tipo":"sem_presenca","pontos":9,"dias":14}]' where pessoa_id = any($1)`,
      [[DEMO_IDS.anaA, DEMO_IDS.filhoB1]],
    )
  }, 30_000)
  afterAll(() => banco?.fechar())

  it('dono e membro dos dois espaços veem só o espaço ativo', async () => {
    const { donoA, donoB, membroAmbosAtivoA, membroAmbosAtivoB } = CENARIO_DEMO
    const painel = async (contexto: ContextoSessao) => {
      const resultado = await abrir(contexto)
      if (!resultado.ok) throw new Error(resultado.message)
      return resultado.dados
    }
    const a = await painel(donoA)
    const b = await painel(donoB)
    const pessoasDe = (p: typeof a) => new Set([...p.entradas, ...p.risco!.pessoas].map((x) => x.pessoaId))

    expect(pessoasDe(a)).toContain(DEMO_IDS.anaA)
    expect(a.risco!.pessoas.map((p) => p.pessoaId)).toContain(DEMO_IDS.anaA)
    expect(pessoasDe(b)).toContain(DEMO_IDS.filhoB1)
    expect(b.risco!.pessoas.map((p) => p.pessoaId)).toEqual([DEMO_IDS.filhoB1])
    expect([...pessoasDe(a)].filter((id) => pessoasDe(b).has(id))).toEqual([])
    expect(a.locais!.map((l) => l.id)).not.toContain(DEMO_IDS.localB)
    expect(b.locais!.map((l) => l.id)).toEqual([DEMO_IDS.localB])

    expect(await painel(membroAmbosAtivoA)).toEqual(a)
    expect(await painel(membroAmbosAtivoB)).toEqual(b)
  })

  it('equipe recebe 403 e dono de B não abre o painel de A', async () => {
    expect(await abrir(CENARIO_DEMO.equipeA)).toMatchObject({ ok: false, status: 403 })
    expect(await abrir({ ...CENARIO_DEMO.donoB, espacoId: DEMO_IDS.espacoA })).toMatchObject({ ok: false, status: 404 })
  })
})
