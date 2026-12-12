import { sql } from 'drizzle-orm'
import {
  validarPeriodoFrequencia,
  type PeriodoFrequencia,
} from '../../lib/frequencia.ts'
import {
  calcularPercentualComPresenca,
  type CompromissoSemPresencaDto,
  type PercentualComPresencaDto,
  type RespostaCompromissosSemPresencaDto,
} from '../../lib/presencas.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ExecutorTransacaoPresenca, ResultadoServicoPresenca } from './servico.ts'

// Mesma janela de correção da equipe definida em drizzle/0052 (privado.conferir_presenca) e servico.ts:
// equipe corrige até o fim do dia seguinte ao do compromisso (hoje_local <= dia + 1).
export const DIAS_JANELA_CORRECAO_EQUIPE = 1

export interface OpcoesConsultaPresencaPendente {
  agora?: () => Date
}

export interface CompromissoPendenteJanela {
  id: string
  grupoNome: string | null
  localNome: string
  dia: string
  horaInicio: string
}

// Compromissos anteriores a hoje que já terminaram, sem nenhuma marcação e ainda dentro da janela da equipe.
// Os do dia de hoje já aparecem em agenda.compromissos_hoje como pendentes (evita duplicar cartão para o mesmo compromisso).
export async function listarPendentesJanelaEquipeNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<CompromissoPendenteJanela[]> {
  const res = await tx.execute<{
    id: string
    grupo_nome: string | null
    local_nome: string
    dia: string
    hora_inicio: string
  }>(sql`
    with espaco_ref as (
      select
        e.id as espaco_id,
        (${agoraIso}::timestamptz at time zone e.fuso) as agora_local,
        (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
      from public.espacos e
      where e.id = ${espacoId}::uuid
    )
    select
      c.id::text as id,
      g.nome as grupo_nome,
      l.nome as local_nome,
      to_char(c.dia, 'YYYY-MM-DD') as dia,
      to_char(c.hora_inicio, 'HH24:MI') as hora_inicio
    from espaco_ref er
    inner join public.compromissos c
      on c.espaco_id = er.espaco_id
    inner join public.locais l
      on l.espaco_id = c.espaco_id
     and l.id = c.local_id
    left join public.grupos g
      on g.espaco_id = c.espaco_id
     and g.id = c.grupo_id
    where c.situacao = 'prevista'
      and c.dia < er.hoje_local
      and er.hoje_local <= c.dia + ${DIAS_JANELA_CORRECAO_EQUIPE}::integer
      and ((c.dia + c.hora_inicio) + make_interval(mins => c.duracao_min)) <= er.agora_local
      and not exists (
        select 1
        from public.presencas pr
        where pr.espaco_id = c.espaco_id
          and pr.compromisso_id = c.id
      )
    order by c.dia asc, c.hora_inicio asc, c.id asc
    limit 50
  `)

  return res.rows.map((linha) => ({
    id: linha.id,
    grupoNome: linha.grupo_nome,
    localNome: linha.local_nome,
    dia: linha.dia,
    horaInicio: linha.hora_inicio,
  }))
}

// Contagem única para o cartão exclusivo do dono no Hoje: compromissos após o prazo de correção da equipe sem marcação.
export async function contarCompromissosSemPresencaAposPrazoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<number> {
  const res = await tx.execute<{ total: number }>(sql`
    with espaco_ref as (
      select
        e.id as espaco_id,
        (${agoraIso}::timestamptz at time zone e.fuso) as agora_local,
        (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
      from public.espacos e
      where e.id = ${espacoId}::uuid
    )
    select count(*)::int as total
    from espaco_ref er
    inner join public.compromissos c
      on c.espaco_id = er.espaco_id
    where c.situacao = 'prevista'
      and er.hoje_local > c.dia + ${DIAS_JANELA_CORRECAO_EQUIPE}::integer
      and ((c.dia + c.hora_inicio) + make_interval(mins => c.duracao_min)) <= er.agora_local
      and not exists (
        select 1
        from public.presencas pr
        where pr.espaco_id = c.espaco_id
          and pr.compromisso_id = c.id
      )
  `)
  return Number(res.rows[0]?.total ?? 0)
}

// Lista completa de compromissos fora da janela de correção da equipe e sem marcação (tela do dono).
export async function listarCompromissosSemPresenca(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  opcoes: OpcoesConsultaPresencaPendente = {},
): Promise<ResultadoServicoPresenca<RespostaCompromissosSemPresencaDto>> {
  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()

  const linha = await executar(contexto, async (tx) => {
    const res = await tx.execute<{
      hoje_local: string
      total: number
      itens: unknown
    }>(sql`
      with espaco_ref as (
        select
          e.id as espaco_id,
          (${agoraIso}::timestamptz at time zone e.fuso) as agora_local,
          (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
      ),
      atrasados as (
        select
          c.id,
          c.grupo_id,
          g.nome as grupo_nome,
          c.local_id,
          l.nome as local_nome,
          c.dia,
          c.hora_inicio,
          c.duracao_min
        from espaco_ref er
        inner join public.compromissos c
          on c.espaco_id = er.espaco_id
        inner join public.locais l
          on l.espaco_id = c.espaco_id
         and l.id = c.local_id
        left join public.grupos g
          on g.espaco_id = c.espaco_id
         and g.id = c.grupo_id
        where c.situacao = 'prevista'
          and er.hoje_local > c.dia + ${DIAS_JANELA_CORRECAO_EQUIPE}::integer
          and ((c.dia + c.hora_inicio) + make_interval(mins => c.duracao_min)) <= er.agora_local
          and not exists (
            select 1
            from public.presencas pr
            where pr.espaco_id = c.espaco_id
              and pr.compromisso_id = c.id
          )
      )
      select
        to_char(er.hoje_local, 'YYYY-MM-DD') as hoje_local,
        (select count(*)::int from atrasados) as total,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'id', a.id::text,
                'grupoId', a.grupo_id::text,
                'grupoNome', a.grupo_nome,
                'localId', a.local_id::text,
                'localNome', a.local_nome,
                'dia', to_char(a.dia, 'YYYY-MM-DD'),
                'horaInicio', to_char(a.hora_inicio, 'HH24:MI'),
                'duracaoMin', a.duracao_min
              )
              order by a.dia desc, a.hora_inicio desc, a.id desc
            )
            from (
              select *
              from atrasados
              order by dia desc, hora_inicio desc, id desc
              limit 200
            ) a
          ),
          '[]'::jsonb
        ) as itens
      from espaco_ref er
    `)
    return res.rows[0] ?? null
  })

  if (!linha) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Espaço não encontrado.',
    }
  }

  const itens = Array.isArray(linha.itens) ? (linha.itens as CompromissoSemPresencaDto[]) : []

  return {
    ok: true,
    dados: {
      hojeLocal: linha.hoje_local,
      total: Number(linha.total ?? 0),
      itens,
    },
  }
}

export async function obterPercentualComPresencaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  periodo: PeriodoFrequencia | undefined,
  agoraIso: string,
): Promise<PercentualComPresencaDto | null> {
  const inicioInformado = periodo?.inicio ?? null
  const fimInformado = periodo?.fim ?? null

  const res = await tx.execute<{
    inicio: string
    fim: string
    realizadas: number
    com_presenca: number
  }>(sql`
    with espaco_ref as (
      select
        e.id as espaco_id,
        (${agoraIso}::timestamptz at time zone e.fuso) as agora_local,
        coalesce(
          ${inicioInformado}::date,
          pg_catalog.date_trunc('week', (${agoraIso}::timestamptz at time zone e.fuso)::date::timestamp)::date
        ) as periodo_inicio,
        coalesce(
          ${fimInformado}::date,
          pg_catalog.date_trunc('week', (${agoraIso}::timestamptz at time zone e.fuso)::date::timestamp)::date + 6
        ) as periodo_fim
      from public.espacos e
      where e.id = ${espacoId}::uuid
    )
    select
      to_char(er.periodo_inicio, 'YYYY-MM-DD') as inicio,
      to_char(er.periodo_fim, 'YYYY-MM-DD') as fim,
      count(c.id)::int as realizadas,
      count(c.id) filter (
        where exists (
          select 1
          from public.presencas pr
          where pr.espaco_id = c.espaco_id
            and pr.compromisso_id = c.id
        )
      )::int as com_presenca
    from espaco_ref er
    left join public.compromissos c
      on c.espaco_id = er.espaco_id
     and c.dia >= er.periodo_inicio
     and c.dia <= er.periodo_fim
     and c.situacao <> 'cancelada'
     and (
       c.situacao = 'realizada'
       or ((c.dia + c.hora_inicio) + make_interval(mins => c.duracao_min)) <= er.agora_local
     )
    group by er.espaco_id, er.periodo_inicio, er.periodo_fim
  `)
  const linha = res.rows[0]
  if (!linha) return null

  const realizadas = Number(linha.realizadas ?? 0)
  const comPresenca = Number(linha.com_presenca ?? 0)

  return {
    periodo: { inicio: linha.inicio, fim: linha.fim },
    comPresenca,
    realizadas,
    percentual: calcularPercentualComPresenca(comPresenca, realizadas),
  }
}

// Percentual de compromissos acontecidos no período (não cancelados e já terminados ou realizados) com ao menos uma marcação.
// Exposto no index.ts como percentualComChamada para o painel (GES.1) e o critério da V0 (PRE.6).
export async function percentualComPresenca(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  periodo?: PeriodoFrequencia,
  opcoes: OpcoesConsultaPresencaPendente = {},
): Promise<ResultadoServicoPresenca<PercentualComPresencaDto>> {
  if (periodo) {
    const validado = validarPeriodoFrequencia(periodo)
    if (!validado.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.message,
      }
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()

  const dados = await executar(contexto, (tx) =>
    obterPercentualComPresencaNoBanco(tx, contexto.espacoId, periodo, agoraIso),
  )

  if (!dados) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Espaço não encontrado.',
    }
  }

  return {
    ok: true,
    dados,
  }
}
