import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { frequencia, obterFrequenciaPessoasNoBanco } from './frequencia.ts'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE: ContextoSessao = { ...DONO, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
const AGORA = new Date('2026-12-01T15:00:00Z')
const PERIODO = { inicio: '2026-06-01', fim: '2026-12-01' }
const PESSOAS = 100
const AULAS = 170
// A consulta leva menos de 1 s, mesmo com a máquina ocupada. A junção direta com presenca_atual passava de 100 s só com
// 50 pessoas; a junção com as marcações já lidas passava do limite quando o banco não tinha estatísticas.
const LIMITE_MS = 5_000

let banco: BancoTeste
let ids: string[]
const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

async function medir(contexto: ContextoSessao) {
  const pedidos = ids.map((pessoaId) => ({ pessoaId, inicio: PERIODO.inicio }))
  return executar(contexto, async (tx) => {
    const antes = performance.now()
    const mapa = await obterFrequenciaPessoasNoBanco(tx, contexto.espacoId, pedidos, PERIODO.fim)
    return { mapa, ms: performance.now() - antes }
  })
}

// NIV.3: a lista de elegibilidade pede a frequência de todo mundo de uma vez.
describe.each([
  { situacao: 'com estatísticas', comEstatisticas: true },
  { situacao: 'sem estatísticas', comEstatisticas: false },
])('frequência em lote com volume, $situacao', ({ situacao, comEstatisticas }) => {
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })
    await banco.db.execute(sql`truncate public.compromissos cascade`)
    // Uma aula por dia. Uma em cada dez é de um grupo em que a equipe não está; todos treinam nos dois.
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
      select gen_random_uuid(), g.espaco_id, g.id, g.local_id, ${PERIODO.inicio}::date + i, '08:00', 60, 'extra', 'realizada'
      from generate_series(0, ${AULAS - 1}::int) i
      inner join public.grupos g
        on g.id = case when i % 10 = 0 then ${DEMO_IDS.grupoHojeSemEquipe}::uuid else ${DEMO_IDS.grupoA}::uuid end`)
    const criadas = await banco.db.execute<{ id: string }>(sql`
      insert into public.pessoas (id, espaco_id, nome)
      select gen_random_uuid(), ${DONO.espacoId}::uuid, 'Pessoa sintética ' || i from generate_series(1, ${PESSOAS}::int) i
      returning id::text as id`)
    ids = criadas.rows.map((l) => l.id)
    const lista = `{${ids.join(',')}}`
    await banco.db.execute(sql`
      insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em)
      select gen_random_uuid(), g.espaco_id, p, g.id, g.local_id, '2026-01-10'
      from unnest(${lista}::uuid[]) p, public.grupos g
      where g.id in (${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.grupoHojeSemEquipe}::uuid)`)
    // Uma aula em cada 17 fica sem marcação, que também conta como ausência. Cada pessoa tem uma frequência diferente.
    // presencas só aceita UUIDv7: a versão é trocada no texto.
    await banco.db.execute(sql`
      insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
      select overlay(gen_random_uuid()::text placing '7' from 15 for 1)::uuid, c.espaco_id, c.id, p.id,
        case when (p.ordem * 7 + c.ordem * 3) % 100 < p.ordem then 'falta' when c.ordem % 23 = 0 then 'experimental' else 'presente' end,
        ${AGORA.toISOString()}::timestamptz
      from (select id, espaco_id, row_number() over (order by dia) as ordem from public.compromissos) c,
        unnest(${lista}::uuid[]) with ordinality as p(id, ordem)
      where c.ordem % 17 <> 0`)
    if (comEstatisticas) await banco.pglite.exec('analyze')
  }, 120_000)
  afterAll(async () => { await banco?.fechar() })

  it('100 pessoas e 170 aulas cabem numa consulta rápida, com o mesmo resultado de frequencia() para dono e equipe', async () => {
    const doDono = await medir(DONO)
    const aviso = `frequência em lote lenta, ${situacao}. Confira se as presenças voltaram a ser lidas ou comparadas para cada par`
    expect(doDono.ms, aviso).toBeLessThan(LIMITE_MS)
    const daEquipe = await medir(EQUIPE)
    expect(daEquipe.ms, aviso).toBeLessThan(LIMITE_MS)
    expect(doDono.mapa.size).toBe(PESSOAS)
    for (const [contexto, { mapa }] of [[DONO, doDono], [EQUIPE, daEquipe]] as const) {
      for (const id of [ids[0]!, ids[40]!, ids[99]!]) {
        const individual = await frequencia(executar, contexto, id, PERIODO, { agora: () => AGORA })
        if (!individual.ok) throw new Error(individual.message)
        expect(mapa.get(id)).toEqual({ presencas: individual.dados.presencas, realizadas: individual.dados.realizadas })
      }
    }
    // A equipe só alcança as aulas do grupo dela: menos aulas que o dono para a mesma pessoa.
    expect(daEquipe.mapa.get(ids[0]!)!.realizadas).toBeLessThan(doDono.mapa.get(ids[0]!)!.realizadas)
  }, 120_000)
})
