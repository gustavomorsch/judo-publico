import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type ContextoSessao,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { calcularRiscos, lancarQuedaDaAna, semearRetencao, tornarTitular } from '../fixtures/retencao.ts'
import { CENARIO_DEMO } from './motor.ts'

const FUNCOES = [
  ['vinculos_ativos_retencao_sistema', sql`select * from privado.vinculos_ativos_retencao_sistema('2026-11-28', '2026-08-01')`],
  ['marcacoes_retencao_sistema', sql`select * from privado.marcacoes_retencao_sistema('2026-08-01', '2026-11-28')`],
  ['pausas_retencao_sistema', sql`select * from privado.pausas_retencao_sistema('2026-01-01', '2027-12-31')`],
] as const

async function codigoDoErro(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch (erro) {
    return extrairCodigoErroBanco(erro)
  }
  return null
}

describe('isolamento do sinal de afastamento (RET.2)', () => {
  let banco: BancoTeste
  const ler = (contexto: ContextoSessao, tabela: 'riscos' | 'riscos_financeiros') =>
    comTransacaoNoBanco(banco.db, contexto, async (tx) => {
      const { rows } = await tx.execute<{ espaco_id: string; pessoa_id: string; pontos: number; sinais: { tipo: string }[] }>(
        sql`select espaco_id, pessoa_id, pontos, sinais from public.${sql.identifier(tabela)}`,
      )
      return rows
    })

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearRetencao(banco)
    await lancarQuedaDaAna(banco)
    await calcularRiscos(banco)
  }, 30_000)
  afterAll(() => banco?.fechar())

  it('cada espaço vê só os seus riscos, com os quatro usuários', async () => {
    const { donoA, donoB, membroAmbosAtivoA, membroAmbosAtivoB, espacoA, espacoB } = CENARIO_DEMO
    for (const tabela of ['riscos', 'riscos_financeiros'] as const) {
      for (const [contexto, espacoId] of [[donoA, espacoA], [membroAmbosAtivoA, espacoA], [donoB, espacoB], [membroAmbosAtivoB, espacoB]] as const) {
        const linhas = await ler(contexto, tabela)
        expect(linhas.length).toBeGreaterThan(0)
        expect(new Set(linhas.map((l) => l.espaco_id))).toEqual(new Set([espacoId]))
      }
      // Rodolfo é só auxiliar no seed.
      expect(await ler(CENARIO_DEMO.equipeA, tabela)).toEqual([])
    }
    expect((await ler(donoA, 'riscos_financeiros')).find((l) => l.pessoa_id === DEMO_IDS.anaA)!.pontos).toBe(2)
  })

  it('titular lê só as pessoas das turmas dele e nada do atraso: nem linha, nem total, nem diferença', async () => {
    await tornarTitular(banco)
    const linhas = await ler(CENARIO_DEMO.equipeA, 'riscos')
    // Auxiliar em grupoA (Gabriel e Davi) e titular só na turma de Ana e Bento.
    expect(linhas.map((l) => l.pessoa_id).sort()).toEqual([DEMO_IDS.anaA, DEMO_IDS.bentoA].sort())
    expect(linhas.flatMap((l) => l.sinais.map((s) => s.tipo))).toEqual(['queda_frequencia'])
    expect(linhas.find((l) => l.pessoa_id === DEMO_IDS.anaA)!.pontos).toBe(4)

    expect(await ler(CENARIO_DEMO.equipeA, 'riscos_financeiros')).toEqual([])
    const total = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.execute(sql`select count(*)::int as linhas, sum(pontos) as pontos from public.riscos_financeiros`),
    )
    expect(total.rows).toEqual([{ linhas: 0, pontos: null }])

    // Com e sem atraso, a linha que o titular lê é a mesma.
    const antes = JSON.stringify(linhas)
    await banco.db.execute(sql`update public.cobrancas set vencimento = '2027-06-30' where situacao in ('aberta', 'parcial')`)
    await calcularRiscos(banco)
    expect((await ler(CENARIO_DEMO.donoA, 'riscos_financeiros')).every((l) => l.pontos === 0)).toBe(true)
    expect(JSON.stringify(await ler(CENARIO_DEMO.equipeA, 'riscos'))).toBe(antes)
  })

  it('ninguém grava riscos pela sessão, nem o dono', async () => {
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoA]) {
      for (const tabela of ['riscos', 'riscos_financeiros']) {
        for (const comando of [
          sql`update public.${sql.identifier(tabela)} set pontos = 0`,
          sql`delete from public.${sql.identifier(tabela)}`,
          sql`insert into public.${sql.identifier(tabela)} (id, espaco_id, pessoa_id, calculado_em, pontos, sinais) values (gen_random_uuid(), ${contexto.espacoId}::uuid, ${DEMO_IDS.carlaA}::uuid, now(), 0, '[]')`,
        ]) {
          expect(await codigoDoErro(() => comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(comando)))).toBe('42501')
        }
      }
    }
  })

  it('as funções da rotina são só do app_sistema, respeitam o espaço da sessão e nada devolvem sem ele', async () => {
    for (const [nome, consulta] of FUNCOES) {
      const papeis = await banco.db.execute(sql`
        select r.papel, pg_catalog.has_function_privilege(r.papel, p.oid, 'EXECUTE') as pode
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace and n.nspname = 'privado'
        cross join (values ('app_usuario'), ('app_auth'), ('app_publico'), ('app_sistema')) as r(papel)
        where p.proname = ${nome} and p.prosecdef and p.proconfig = array['search_path=""']
        order by 1`)
      expect(papeis.rows, nome).toEqual([
        { papel: 'app_auth', pode: false },
        { papel: 'app_publico', pode: false },
        { papel: 'app_sistema', pode: true },
        { papel: 'app_usuario', pode: false },
      ])
      const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => tx.execute(consulta))
      expect(semEspaco.rows, nome).toEqual([])
      const a = JSON.stringify((await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.execute(consulta))).rows)
      const b = JSON.stringify((await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) => tx.execute(consulta))).rows)
      expect(a).not.toBe('[]')
      for (const id of [DEMO_IDS.filhoB1, DEMO_IDS.vinculoB1]) expect(a).not.toContain(id)
      for (const id of [DEMO_IDS.anaA, DEMO_IDS.vinculoA1, DEMO_IDS.vinculoA2, DEMO_IDS.vinculoA3]) expect(b).not.toContain(id)
    }
  })

  it('app_sistema lê de acordos só as colunas do parcelamento, no espaço da sessão', async () => {
    const lerAcordos = (espacoId: string) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) =>
        tx.execute<{ espaco_id: string }>(sql`select espaco_id, cobranca_id, tipo, detalhes from public.acordos`))
    for (const espacoId of [DEMO_IDS.espacoA, DEMO_IDS.espacoB]) {
      expect(new Set((await lerAcordos(espacoId)).rows.map((l) => l.espaco_id))).toEqual(new Set([espacoId]))
    }
    expect(await codigoDoErro(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute(sql`select pagador_id from public.acordos`)))).toBe('42501')
  })
})
