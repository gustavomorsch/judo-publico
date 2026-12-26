import { sql } from 'drizzle-orm'
import type { CompromissoDto, RespostaSemanaAgenda } from '../../lib/agenda.ts'
import type { ContextoSessao, ExecutorSql, TransacaoNodePg } from '../../servidor/transacao.ts'
import { aindaNaoComecouSql, ehFeriadoSql, periodoFechaSql, travarAgendaNoBanco } from './aplicar-calendario.ts'
import type { SituacaoCompromisso, TipoCompromisso } from './esquema.ts'

export const JANELA_GERACAO_DIAS = 14

export type ExecutorTransacaoCompromissos = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export interface OpcoesGerarCompromissos {
  espacoId: string
  agora?: Date
  grupoId?: string | null
  somenteHorarioFuturoHoje?: boolean
}

// Função única de geração de compromissos (AGD.4), chamada pela rotina diária e pelos serviços de grupo.
// Executa a trava da agenda e uma única instrução de gravação por espaço/chamada, sem laço no Worker.
// Não cria nada em feriado que vale para o espaço nem em período "sem aula" do local do grupo (AGD.9).
export async function gerarCompromissosNoBanco(
  tx: ExecutorSql,
  opcoes: OpcoesGerarCompromissos,
): Promise<number> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const grupoId = opcoes.grupoId ?? null
  const somenteHorarioFuturoHoje = opcoes.somenteHorarioFuturoHoje === true
  const ultimoDeslocamento = JANELA_GERACAO_DIAS - 1

  await travarAgendaNoBanco(tx, opcoes.espacoId)
  const resultado = (await tx.execute(sql`
    with espaco_base as (
      select
        e.id as espaco_id,
        (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local,
        (${agoraIso}::timestamptz at time zone e.fuso)::time as hora_local
      from public.espacos e
      where e.id = ${opcoes.espacoId}::uuid
        and 'agenda' = any(e.blocos_ligados)
    )
    insert into public.compromissos (
      espaco_id,
      grupo_id,
      local_id,
      dia,
      hora_inicio,
      duracao_min,
      situacao,
      tipo
    )
    select
      g.espaco_id,
      g.id as grupo_id,
      g.local_id,
      (eb.hoje_local + d.deslocamento)::date as dia,
      g.hora_inicio,
      g.duracao_min,
      'prevista',
      'grupo'
    from espaco_base eb
    inner join public.grupos g
      on g.espaco_id = eb.espaco_id
    cross join lateral pg_catalog.generate_series(0, ${ultimoDeslocamento}::integer) as d(deslocamento)
    where (${grupoId}::uuid is null or g.id = ${grupoId}::uuid)
      and (eb.hoje_local + d.deslocamento) >= g.inicio_em
      and (g.fim_em is null or (eb.hoje_local + d.deslocamento) < g.fim_em)
      and extract(isodow from (eb.hoje_local + d.deslocamento))::smallint = any(g.dias_semana)
      and (
        not ${somenteHorarioFuturoHoje}::boolean
        or (eb.hoje_local + d.deslocamento) > eb.hoje_local
        or g.hora_inicio > eb.hora_local
      )
      and not ${ehFeriadoSql(sql`g.espaco_id`, sql`(eb.hoje_local + d.deslocamento)`)}
      and not exists (
        select 1
        from public.excecoes_local x
        where ${periodoFechaSql(sql`g.espaco_id`, sql`g.local_id`, sql`(eb.hoje_local + d.deslocamento)`)}
      )
    on conflict (espaco_id, grupo_id, dia, hora_inicio) where tipo = 'grupo'
    do nothing
    returning id::text as id
  `)) as { rows: Array<{ id: string }> }

  return resultado.rows.length
}

export interface OpcoesApagarCompromissosFuturos {
  espacoId: string
  grupoId: string
  agora?: Date
  aPartirDe?: string | null
}

// Remove compromissos futuros em situação prevista de um grupo (regeração no PATCH e no encerramento).
// Os que um período do calendário cancelou voltam a previsto antes, para sair junto (AGD.9): são da grade antiga, e
// ficariam ocupando o horário ou voltariam errados quando o período fosse apagado.
// Na PRE.2, a FK composta em presencas terá ON DELETE RESTRICT e este comando acrescentará NOT EXISTS em presencas.
export async function apagarCompromissosPrevistosFuturosNoBanco(
  tx: ExecutorSql,
  opcoes: OpcoesApagarCompromissosFuturos,
): Promise<number> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const aPartirDe = opcoes.aPartirDe ?? null
  const daGradeFutura = sql`
    e.id = c.espaco_id
    and c.espaco_id = ${opcoes.espacoId}::uuid
    and c.grupo_id = ${opcoes.grupoId}::uuid
    and c.tipo = 'grupo'
    and (${aPartirDe}::date is null or c.dia >= ${aPartirDe}::date)
    and ${aindaNaoComecouSql(agoraIso)}
  `

  await travarAgendaNoBanco(tx, opcoes.espacoId)
  await tx.execute(sql`
    update public.compromissos c
    set situacao = 'prevista', motivo_cancelamento = null, excecao_id = null
    from public.espacos e
    where ${daGradeFutura} and c.excecao_id is not null
  `)
  const resultado = (await tx.execute(sql`
    delete from public.compromissos c
    using public.espacos e
    where ${daGradeFutura} and c.situacao = 'prevista'
    returning c.id::text as id
  `)) as { rows: Array<{ id: string }> }

  return resultado.rows.length
}

type LinhaSemanaAgenda = {
  semana_inicio: string
  semana_fim: string
  hoje_local: string
  fuso: string
  id: string | null
  grupo_id: string | null
  grupo_nome: string | null
  pode_gerir: boolean
  local_id: string | null
  local_nome: string | null
  dia: string | null
  hora_inicio: string | null
  duracao_min: number | null
  situacao: SituacaoCompromisso | null
  tipo: TipoCompromisso | null
  origem_id: string | null
  motivo_cancelamento: string | null
  motivo_detalhe: string | null
  remarcada_para: string | null
}

// Consulta única semanal (segunda a domingo no fuso do espaço), opcionalmente filtrada por grupo.
export async function listarSemanaAgenda(
  executar: ExecutorTransacaoCompromissos,
  contexto: ContextoSessao,
  opcoes: { inicio?: string; grupoId?: string; agora?: Date } = {},
): Promise<RespostaSemanaAgenda | null> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const inicioRef = opcoes.inicio ?? null
  const grupoId = opcoes.grupoId ?? null

  const linhas = await executar(contexto, async (tx) => {
    const res = await tx.execute<LinhaSemanaAgenda>(sql`
      with espaco_ref as (
        select
          e.id as espaco_id,
          e.fuso,
          (${agoraIso}::timestamptz at time zone e.fuso)::date as hoje_local,
          pg_catalog.date_trunc(
            'week',
            coalesce(${inicioRef}::date, (${agoraIso}::timestamptz at time zone e.fuso)::date)::timestamp
          )::date as inicio_semana
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
      )
      select
        to_char(er.inicio_semana, 'YYYY-MM-DD') as semana_inicio,
        to_char(er.inicio_semana + 6, 'YYYY-MM-DD') as semana_fim,
        to_char(er.hoje_local, 'YYYY-MM-DD') as hoje_local,
        er.fuso,
        c.id::text as id,
        c.grupo_id::text as grupo_id,
        g.nome as grupo_nome,
        privado.pode_acessar_grupo(c.grupo_id,true) as pode_gerir,
        c.local_id::text as local_id,
        l.nome as local_nome,
        to_char(c.dia, 'YYYY-MM-DD') as dia,
        to_char(c.hora_inicio, 'HH24:MI') as hora_inicio,
        c.duracao_min,
        c.situacao,
        c.tipo,
        c.origem_id::text as origem_id,
        c.motivo_cancelamento,
        x.descricao as motivo_detalhe,
        to_char(r.dia, 'YYYY-MM-DD') as remarcada_para
      from espaco_ref er
      left join public.compromissos c
        on c.espaco_id = er.espaco_id
        and privado.pode_acessar_grupo(c.grupo_id)
        and c.dia between er.inicio_semana and er.inicio_semana + 6
        and (${grupoId}::uuid is null or c.grupo_id = ${grupoId}::uuid)
      left join public.locais l
        on l.espaco_id = c.espaco_id
        and l.id = c.local_id
      left join public.grupos g
        on g.espaco_id = c.espaco_id
        and g.id = c.grupo_id
      left join public.compromissos r
        on r.espaco_id = c.espaco_id
        and r.origem_id = c.id
      left join public.excecoes_local x
        on x.espaco_id = c.espaco_id
        and x.id = c.excecao_id
      order by c.dia asc nulls last, c.hora_inicio asc nulls last, c.id asc nulls last
    `)
    return res.rows
  })

  const primeira = linhas[0]
  if (!primeira) return null

  const lista: CompromissoDto[] = []
  for (const linha of linhas) {
    if (!linha.id || !linha.local_id || !linha.local_nome || !linha.dia || !linha.hora_inicio || linha.duracao_min === null || !linha.situacao || !linha.tipo) {
      continue
    }
    lista.push({
      id: linha.id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome,
      podeGerir: linha.pode_gerir,
      localId: linha.local_id,
      localNome: linha.local_nome,
      dia: linha.dia,
      horaInicio: linha.hora_inicio,
      duracaoMin: Number(linha.duracao_min),
      situacao: linha.situacao,
      tipo: linha.tipo,
      origemId: linha.origem_id,
      motivoCancelamento: linha.motivo_cancelamento,
      motivoDetalhe: linha.motivo_detalhe,
      remarcadaPara: linha.remarcada_para,
    })
  }

  return {
    semana: {
      inicio: primeira.semana_inicio,
      fim: primeira.semana_fim,
      hoje: primeira.hoje_local,
      fuso: primeira.fuso,
    },
    compromissos: lista,
  }
}

export interface CompromissoRealizadoBanco {
  id: string
  grupoId: string | null
  dia: string
  horaInicio: string
}

// Lista compromissos realizados sob RLS do usuário (PRE.7), do mais recente ao mais antigo.
export async function listarCompromissosRealizadosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    grupoIds?: readonly string[]
    inicio?: string
    fim?: string
    incluirSemGrupo?: boolean
  } = {},
): Promise<CompromissoRealizadoBanco[]> {
  const grupoIds = opcoes.grupoIds
  const incluirSemGrupo = opcoes.incluirSemGrupo === true
  if (grupoIds && grupoIds.length === 0 && !incluirSemGrupo) return []

  const filtroGrupo =
    grupoIds === undefined
      ? sql``
      : grupoIds.length === 0
        ? sql`and c.grupo_id is null`
        : incluirSemGrupo
          ? sql`and (c.grupo_id in (${sql.join(
              grupoIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}) or c.grupo_id is null)`
          : sql`and c.grupo_id in (${sql.join(
              grupoIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`

  const filtroInicio = opcoes.inicio ? sql`and c.dia >= ${opcoes.inicio}::date` : sql``
  const filtroFim = opcoes.fim ? sql`and c.dia <= ${opcoes.fim}::date` : sql``

  const res = await tx.execute<{
    id: string
    grupo_id: string | null
    dia: string
    hora_inicio: string
  }>(sql`
    select
      c.id::text as id,
      c.grupo_id::text as grupo_id,
      to_char(c.dia, 'YYYY-MM-DD') as dia,
      to_char(c.hora_inicio, 'HH24:MI') as hora_inicio
    from public.compromissos c
    where c.espaco_id = ${espacoId}::uuid
      and c.situacao = 'realizada'
      ${filtroGrupo}
      ${filtroInicio}
      ${filtroFim}
    order by c.dia desc, c.hora_inicio desc, c.id desc
  `)

  return res.rows.map((linha) => ({
    id: linha.id,
    grupoId: linha.grupo_id,
    dia: linha.dia,
    horaInicio: linha.hora_inicio,
  }))
}

// Lista IDs de grupos visíveis no espaço ativo respeitando RLS e alocações da equipe (PRE.7).
export async function listarGruposVisiveisNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  grupoId?: string,
): Promise<string[]> {
  const filtroId = grupoId ? sql`and g.id = ${grupoId}::uuid` : sql``
  const res = await tx.execute<{ id: string }>(sql`
    select g.id::text as id
    from public.grupos g
    where g.espaco_id = ${espacoId}::uuid
      ${filtroId}
      and privado.pode_acessar_grupo(g.id)
    order by g.nome asc, g.id asc
  `)
  return res.rows.map((linha) => linha.id)
}
