import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao } from '../../src/servidor/transacao'
import { prepararBanco, type BancoTeste } from '../banco/preparar'
import { CENARIO_DEMO } from './motor'

describe('AUT.2: isolamento de receitas e execuções', () => {
  const idsRegistroA = [
    DEMO_IDS.execucaoRegistroPreparada, DEMO_IDS.execucaoRegistroIgnorada, DEMO_IDS.execucaoRegistroCancelada,
    DEMO_IDS.execucaoRegistroFalhou, DEMO_IDS.execucaoRegistroAprovacao, DEMO_IDS.execucaoRegistroAgendada,
    DEMO_IDS.execucaoRegistroBloqueada, DEMO_IDS.execucaoRegistroRemovida, DEMO_IDS.execucaoTesteA,
  ].map((id) => ({ id }))
  let banco: BancoTeste
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 60_000)
  afterAll(() => banco.fechar())

  const linhas = async (consulta: Promise<{ rows: unknown[] }>) => (await consulta).rows
  const usuario = (contexto: ContextoSessao, comando: SQL) =>
    linhas(comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(comando)))
  const sistema = (espacoId: string, comando: SQL) =>
    linhas(comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => tx.execute(comando)) as Promise<{ rows: unknown[] }>)
  const codigo = (promessa: Promise<unknown>) => promessa.then(() => 'sem erro', extrairCodigoErroBanco)

  const lerReceitas = sql`select id::text as id from public.receitas`
  const lerExecucoes = sql`select id::text as id from public.execucoes`

  it('dono lê só o próprio espaço, equipe não lê nada e o membro dos dois vê um espaço por vez', async () => {
    const { donoA, equipeA, donoB } = CENARIO_DEMO
    const ambos = (espacoId: string): ContextoSessao => ({ usuarioId: DEMO_IDS.membroAmbos, espacoId, papel: 'rahz' }) as ContextoSessao
    const doA = [[{ id: DEMO_IDS.receitaTesteA }, { id: DEMO_IDS.receitaCuidadoA }], idsRegistroA]
    const doB = [[{ id: DEMO_IDS.receitaTesteB }], [{ id: DEMO_IDS.execucaoTesteB }]]
    const ver = async (contexto: ContextoSessao) => [await usuario(contexto, lerReceitas), await usuario(contexto, lerExecucoes)]

    expect(await ver(donoA)).toEqual(doA)
    expect(await ver(donoB)).toEqual(doB)
    expect(await ver(equipeA)).toEqual([[], []])
    expect(await ver(ambos(DEMO_IDS.espacoA))).toEqual(doA)
    expect(await ver(ambos(DEMO_IDS.espacoB))).toEqual(doB)
    expect([await sistema(DEMO_IDS.espacoA, lerReceitas), await sistema(DEMO_IDS.espacoA, lerExecucoes)]).toEqual(doA)
  })

  it('equipe não liga receita e dono não altera receita de outro espaço', async () => {
    const ligar = sql`update public.receitas set ligada = true returning id::text as id`
    expect(await usuario(CENARIO_DEMO.equipeA, ligar)).toEqual([])
    expect(await codigo(usuario(CENARIO_DEMO.equipeA, sql`
      insert into public.receitas (id, espaco_id, chave) values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoA}::uuid, 'prova.equipe')
    `))).toBe('42501')
    expect(await usuario(CENARIO_DEMO.donoA, ligar)).toEqual([{ id: DEMO_IDS.receitaTesteA }, { id: DEMO_IDS.receitaCuidadoA }])
    expect((await banco.db.execute(sql`select ligada from public.receitas where id = ${DEMO_IDS.receitaTesteB}::uuid`)).rows)
      .toEqual([{ ligada: false }])
  })

  it('nem o dono grava execução, apaga receita ou mexe no cursor', async () => {
    for (const comando of [
      sql`update public.execucoes set situacao = 'cancelada'`,
      sql`delete from public.execucoes`,
      sql`insert into public.execucoes select * from public.execucoes`,
      sql`delete from public.receitas`,
      sql`update public.receitas set cursor_em = now()`,
      sql`update public.receitas set ligada_em = now()`,
      sql`update public.receitas set espaco_id = ${DEMO_IDS.espacoB}::uuid`,
    ]) expect(await codigo(usuario(CENARIO_DEMO.donoA, comando))).toBe('42501')
  })

  it('app_sistema só atualiza as colunas do motor, não cria receita, não apaga e não alcança outro espaço', async () => {
    for (const comando of [
      sql`update public.receitas set ligada = true`,
      sql`update public.receitas set modo = 'automatico'`,
      sql`insert into public.receitas (id, espaco_id, chave) values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoA}::uuid, 'prova.sistema')`,
      sql`delete from public.receitas`,
      sql`update public.execucoes set gatilho_id = receita_id`,
      sql`update public.execucoes set executar_em = now()`,
      sql`delete from public.execucoes`,
      sql`truncate table public.execucoes`,
      sql`insert into public.execucoes (id, espaco_id, receita_id, gatilho_tipo, gatilho_id, chave_idempotencia, executar_em)
        values (${DEMO_IDS.espacoB}::uuid, ${DEMO_IDS.espacoB}::uuid, ${DEMO_IDS.receitaTesteB}::uuid, 'prova.x', ${DEMO_IDS.eventoB}::uuid, 'evento:x', now())`,
    ]) expect(await codigo(sistema(DEMO_IDS.espacoA, comando))).toBe('42501')
    expect(await sistema(DEMO_IDS.espacoA, sql`update public.receitas set cursor_em = now() returning id::text as id`))
      .toEqual([{ id: DEMO_IDS.receitaTesteA }, { id: DEMO_IDS.receitaCuidadoA }])
    expect(await sistema(DEMO_IDS.espacoA, sql`update public.execucoes set resultado = '{}'::jsonb returning id::text as id`))
      .toEqual(idsRegistroA)
  })

  it('a execução não aponta para receita de outro espaço', async () => {
    expect(await codigo(sistema(DEMO_IDS.espacoA, sql`
      insert into public.execucoes (id, espaco_id, receita_id, gatilho_tipo, gatilho_id, chave_idempotencia, executar_em)
      values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.receitaTesteB}::uuid, 'prova.x', ${DEMO_IDS.eventoA}::uuid, 'evento:x', now())
    `))).toBe('23503')
  })
})
