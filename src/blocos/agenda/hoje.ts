import { sql } from 'drizzle-orm'
import type { ContextoEncaixe } from '../../encaixes/tipos.ts'
import type { CompromissoHojeDto } from '../../lib/agenda-hoje.ts'
import { contarVinculosAtivosPorGrupo } from '../pessoas/index.ts'

// Retorno estruturado para reaproveitar na preparação local do dia (PRE.3).
// Usa c.situacao diretamente (atualizada pelo gatilho privado.marcar_compromisso_realizado em 0052)
// para evitar ciclo de dependência entre agenda e presenca.
export async function listarCompromissosHoje(
  ctx: ContextoEncaixe,
  agora: Date,
): Promise<CompromissoHojeDto[]> {
  const resultado = await ctx.tx.execute<Omit<CompromissoHojeDto, 'totalClientes'>>(sql`
    select c.id::text, c.grupo_id::text as "grupoId", g.nome as "grupoNome",
      c.local_id::text as "localId", l.nome as "localNome",
      to_char(c.dia, 'YYYY-MM-DD') as dia,
      to_char(c.hora_inicio, 'HH24:MI') as "horaInicio",
      c.duracao_min as "duracaoMin",
      c.situacao,
      ((c.dia + c.hora_inicio) + make_interval(mins => c.duracao_min))
        <= (${agora.toISOString()}::timestamptz at time zone ${ctx.fuso}::text) as terminou
    from public.compromissos c
    inner join public.locais l on l.espaco_id = c.espaco_id and l.id = c.local_id
    left join public.grupos g on g.espaco_id = c.espaco_id and g.id = c.grupo_id
    where c.espaco_id = ${ctx.espacoId}::uuid and c.dia = ${ctx.dataHoje}::date
    order by c.hora_inicio, c.id
  `)
  if (!resultado.rows.length) return []
  const totais = await contarVinculosAtivosPorGrupo(ctx.tx, ctx.espacoId, agora.toISOString())
  return resultado.rows.map(item => ({
    ...item,
    totalClientes: item.grupoId ? totais.get(item.grupoId) ?? 0 : 0,
  }))
}
