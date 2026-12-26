import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { calcularPercentualFrequencia } from '../../lib/frequencia.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { obterFrequenciaMediaEspacoNoBanco } from './frequencia.ts'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE: ContextoSessao = { ...DONO, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
const AGORA = new Date('2026-12-01T15:00:00Z')
const PERIODO = { inicio: '2026-09-01', fim: '2026-12-01' }
const AULAS = 170
// O PGlite ocupa a thread do teste, e o tempo máximo do Vitest não interrompe uma consulta. Por isso o volume cresce
// por etapas: a lentidão reprova na etapa pequena, em segundos, antes de chegar à que travaria.
const ETAPAS = [5, 10, 25, 50, 100]
// A consulta leva menos de 0,5 s com 100 pessoas. A junção direta com presenca_atual levava cerca de 10 s já com 5; a
// junção com as marcações já lidas passava do limite a partir de 50 pessoas quando o banco não tinha estatísticas.
const LIMITE_MS = 5_000

let banco: BancoTeste
const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

async function matricularAte(total: number, anteriores: number) {
  const criadas = await banco.db.execute<{ id: string }>(sql`
    insert into public.pessoas (id, espaco_id, nome)
    select gen_random_uuid(), ${DONO.espacoId}::uuid, 'Pessoa sintética ' || i
    from generate_series(${anteriores + 1}::int, ${total}::int) i
    returning id::text as id`)
  const lista = `{${criadas.rows.map((l) => l.id).join(',')}}`
  await banco.db.execute(sql`
    insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em)
    select gen_random_uuid(), g.espaco_id, p, g.id, g.local_id, '2026-01-10'
    from unnest(${lista}::uuid[]) p, public.grupos g
    where g.id in (select grupo_id from public.compromissos)`)
  // Uma aula em cada 17 fica sem marcação. presencas só aceita UUIDv7: a versão é trocada no texto.
  await banco.db.execute(sql`
    insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
    select overlay(gen_random_uuid()::text placing '7' from 15 for 1)::uuid, c.espaco_id, c.id, p.id,
      case when (p.ordem * 7 + c.ordem * 3) % 100 < 30 then 'falta' when c.ordem % 23 = 0 then 'experimental' else 'presente' end,
      ${AGORA.toISOString()}::timestamptz
    from (select id, espaco_id, row_number() over (order by dia, hora_inicio) as ordem from public.compromissos) c,
      unnest(${lista}::uuid[]) with ordinality as p(id, ordem)
    where c.ordem % 17 <> 0`)
}

// Conta direto nas marcações, sem a visão nem a RLS: nestes dados todos estão matriculados em todas as aulas.
async function mediaEsperada(total: number, papel: ContextoSessao['papel']) {
  const res = await banco.db.execute<{ presencas: number; realizadas: number }>(sql`
    select sum(presentes)::int as presencas, sum(${total}::int - experimentais)::int as realizadas
    from (
      select count(p.id) as marcacoes,
        count(*) filter (where p.situacao = 'presente') as presentes,
        count(*) filter (where p.situacao = 'experimental') as experimentais
      from public.compromissos c
      left join public.presencas p on p.compromisso_id = c.id
      where ${papel}::text = 'dono' or c.grupo_id = ${DEMO_IDS.grupoA}::uuid
      group by c.id
    ) aulas
    where marcacoes = 0 or marcacoes > experimentais`)
  return calcularPercentualFrequencia(res.rows[0]!.presencas, res.rows[0]!.realizadas)
}

describe.each([
  { situacao: 'com estatísticas', comEstatisticas: true },
  { situacao: 'sem estatísticas', comEstatisticas: false },
])('frequência média do espaço com volume, $situacao', ({ situacao, comEstatisticas }) => {
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })
    await banco.db.execute(sql`truncate public.compromissos cascade`)
    await banco.db.execute(sql`truncate public.vinculos cascade`)
    // Cinco turmas, 170 aulas em três meses. A equipe só está na turma grupoA.
    await banco.db.execute(sql`create temp table copia as select * from public.grupos where id = ${DEMO_IDS.grupoA}::uuid`)
    await banco.db.execute(sql`
      insert into public.grupos
      select (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'nome', 'Volume ' || i))).*
      from copia c, generate_series(1, 4) i`)
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo, situacao)
      select gen_random_uuid(), g.espaco_id, g.id, g.local_id, ${PERIODO.inicio}::date + i / 2,
        case when i % 2 = 0 then '08:00'::time else '10:00'::time end, 60, 'extra', 'realizada'
      from generate_series(0, ${AULAS - 1}::int) i
      inner join (
        select *, row_number() over (order by nome) - 1 as ordem
        from public.grupos where id = ${DEMO_IDS.grupoA}::uuid or nome like 'Volume %'
      ) g on g.ordem = i % 5`)
  }, 120_000)
  afterAll(async () => { await banco?.fechar() })

  it('não relê nem compara todas as presenças para cada par de pessoa e aula, até 100 pessoas, para dono e equipe', async () => {
    let anteriores = 0
    for (const total of ETAPAS) {
      await matricularAte(total, anteriores)
      anteriores = total
      if (comEstatisticas) await banco.pglite.exec('analyze')
      for (const contexto of [DONO, EQUIPE]) {
        const { media, ms } = await executar(contexto, async (tx) => {
          const antes = performance.now()
          const resultado = await obterFrequenciaMediaEspacoNoBanco(tx, contexto.espacoId, PERIODO)
          return { media: resultado, ms: performance.now() - antes }
        })
        expect(
          ms,
          `frequência média lenta como ${contexto.papel}: ${Math.round(ms)} ms com ${total} pessoas e ${AULAS} aulas, ${situacao}. Confira se as presenças voltaram a ser lidas ou comparadas para cada par`,
        ).toBeLessThan(LIMITE_MS)
        expect(media).toBe(await mediaEsperada(total, contexto.papel))
      }
    }
  }, 120_000)
})
