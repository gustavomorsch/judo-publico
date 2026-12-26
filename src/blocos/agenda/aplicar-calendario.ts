import { sql, type SQL } from 'drizzle-orm'
import { MOTIVO_RECESSO } from '../../lib/agenda.ts'
import type { ExecutorSql } from '../../servidor/transacao.ts'

// Aplicação de feriados e recessos aos compromissos (AGD.9). Tudo em lote no banco, sem laço no Worker.

/**
 * Uma gravação de calendário ou de grade por vez em cada espaço, até o fim da transação. Sem a trava, a rotina
 * diária e a criação de um período, cada uma sem enxergar a outra, deixariam um compromisso previsto num dia fechado.
 * Precisa ser uma instrução própria, antes da gravação: em READ COMMITTED, a seguinte já lê o que a outra gravou.
 */
export async function travarAgendaNoBanco(tx: ExecutorSql, espacoId: string): Promise<void> {
  await tx.execute(
    sql`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('agenda.compromissos'), pg_catalog.hashtext(${espacoId}))`,
  )
}

// Feriado que vale para o espaço e não foi marcado como "temos aula". Mesma regra de listarDiasFechadosNoBanco.
export function ehFeriadoSql(espacoId: SQL, dia: SQL): SQL {
  return sql`(
    exists (
      select 1
      from public.feriados f
      inner join public.espacos ef on ef.id = ${espacoId}
      where f.data = ${dia}
        and (
          f.abrangencia = 'nacional'
          or (f.abrangencia = 'estadual' and f.uf = ef.uf)
          or (f.abrangencia = 'municipal' and f.municipio_ibge = ef.municipio_ibge)
        )
    )
    and not exists (
      select 1
      from public.feriados_ignorados fi
      where fi.espaco_id = ${espacoId} and fi.data = ${dia}
    )
  )`
}

// Período "sem aula" (alias x) que fecha o local no dia. "Horário especial" não fecha.
export function periodoFechaSql(espacoId: SQL, localId: SQL, dia: SQL): SQL {
  return sql`(
    x.espaco_id = ${espacoId}
    and x.tipo = 'sem_aula'
    and (x.local_id is null or x.local_id = ${localId})
    and ${dia} between x.inicio and x.fim
  )`
}

// Ainda não começou, no fuso do espaço (alias e).
export function aindaNaoComecouSql(agoraIso: string): SQL {
  return sql`(
    c.dia + c.hora_inicio > (${agoraIso}::timestamptz at time zone e.fuso)
  )`
}

/**
 * Cancela os compromissos previstos do período, no local dele (ou em todos), e devolve os IDs e quantos ficaram
 * de fora por já terem presença registrada. Quem já estava cancelado por outro motivo não muda.
 */
export async function cancelarPorExcecaoNoBanco(
  tx: ExecutorSql,
  opcoes: { espacoId: string; excecaoId: string; localId: string | null; inicio: string; fim: string },
): Promise<{ cancelados: string[]; comPresenca: number }> {
  const noPeriodo = sql`
    c.espaco_id = ${opcoes.espacoId}::uuid
    and c.dia between ${opcoes.inicio}::date and ${opcoes.fim}::date
    and (${opcoes.localId}::uuid is null or c.local_id = ${opcoes.localId}::uuid)
  `
  const cancelados = (await tx.execute(sql`
    update public.compromissos c
    set situacao = 'cancelada', motivo_cancelamento = ${MOTIVO_RECESSO}, excecao_id = ${opcoes.excecaoId}::uuid
    where ${noPeriodo} and c.situacao = 'prevista'
    returning c.id::text as id
  `)) as { rows: Array<{ id: string }> }
  // Instrução separada, depois da gravação: conta também a presença registrada enquanto ela esperava a linha.
  const realizados = (await tx.execute(sql`
    select count(*)::int as total from public.compromissos c where ${noPeriodo} and c.situacao = 'realizada'
  `)) as { rows: Array<{ total: number }> }
  return {
    cancelados: cancelados.rows.map((linha) => linha.id),
    comPresenca: Number(realizados.rows[0]?.total ?? 0),
  }
}

/**
 * Solta os compromissos que um período cancelou, antes de apagá-lo. Volta a previsto o que ainda não começou e não
 * está fechado por outro motivo. Se outro período fecha o dia, o compromisso passa a pertencer a ele. O que já passou
 * continua cancelado. Devolve quantos voltaram.
 */
export async function soltarDaExcecaoNoBanco(
  tx: ExecutorSql,
  opcoes: { espacoId: string; excecaoId: string; agora: Date },
): Promise<number> {
  const resultado = (await tx.execute(sql`
    with alvo as (
      select
        c.id,
        ${aindaNaoComecouSql(opcoes.agora.toISOString())} as futuro,
        c.tipo = 'grupo' and ${ehFeriadoSql(sql`c.espaco_id`, sql`c.dia`)} as feriado,
        (
          select x.id
          from public.excecoes_local x
          where ${periodoFechaSql(sql`c.espaco_id`, sql`c.local_id`, sql`c.dia`)}
            and x.id <> c.excecao_id
          order by x.inicio, x.id
          limit 1
        ) as outra_id
      from public.compromissos c
      inner join public.espacos e on e.id = c.espaco_id
      where c.espaco_id = ${opcoes.espacoId}::uuid and c.excecao_id = ${opcoes.excecaoId}::uuid
    )
    update public.compromissos c
    set
      excecao_id = a.outra_id,
      situacao = case when a.outra_id is null and a.futuro and not a.feriado then 'prevista' else 'cancelada' end,
      motivo_cancelamento = case
        when a.outra_id is not null or not a.futuro then ${MOTIVO_RECESSO}
        when a.feriado then 'feriado'
      end
    from alvo a
    where c.espaco_id = ${opcoes.espacoId}::uuid and c.id = a.id
    returning c.situacao
  `)) as { rows: Array<{ situacao: string }> }
  return resultado.rows.filter((linha) => linha.situacao === 'prevista').length
}

/**
 * Quando uma data vira feriado depois de a grade ter sido gerada (feriado desmarcado ou cidade informada), tira os
 * compromissos recorrentes previstos dos dias seguintes, como a rotina faria se rodasse agora. Extras ficam: foram
 * criados de propósito. Os de hoje também, porque já podem ter observação.
 */
export async function apagarPrevistosEmFeriadosNoBanco(
  tx: ExecutorSql,
  opcoes: { espacoId: string; agora: Date },
): Promise<void> {
  await tx.execute(sql`
    delete from public.compromissos c
    using public.espacos e
    where e.id = c.espaco_id
      and c.espaco_id = ${opcoes.espacoId}::uuid
      and c.tipo = 'grupo'
      and c.situacao = 'prevista'
      and c.dia > (${opcoes.agora.toISOString()}::timestamptz at time zone e.fuso)::date
      and ${ehFeriadoSql(sql`c.espaco_id`, sql`c.dia`)}
  `)
}
