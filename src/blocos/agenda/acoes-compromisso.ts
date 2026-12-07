import { sql } from 'drizzle-orm'
import {
  MOTIVO_REMARCADA,
  obterMotivosCancelamentoPacote,
  TIPO_EVENTO_COMPROMISSO_CANCELADO,
  type MotivoCancelamento,
} from '../../lib/agenda.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEvento } from '../nucleo/index.ts'
import type { ExecutorTransacaoCompromissos } from './compromissos.ts'
import {
  esquemaCancelarCompromisso,
  esquemaCriarCompromissoExtra,
  esquemaParametroIdCompromisso,
  esquemaRemarcarCompromisso,
  type EntradaCancelarCompromisso,
  type EntradaCriarCompromissoExtra,
  type EntradaRemarcarCompromisso,
} from './validacao.ts'

export type ResultadoAcaoCompromisso<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

function erroValidacao(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): ResultadoAcaoCompromisso<never> {
  const details: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    details[campo] = [...(details[campo] ?? []), issue.message]
  }
  return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: issues[0]?.message || 'Verifique os dados informados.', details }
}

const NAO_ENCONTRADO: ResultadoAcaoCompromisso<never> = {
  ok: false,
  status: 404,
  code: 'NOT_FOUND',
  message: 'Registro não encontrado neste espaço.',
}
const SO_PREVISTA: ResultadoAcaoCompromisso<never> = {
  ok: false,
  status: 409,
  code: 'CONFLICT',
  message: 'Só dá para mudar um registro que ainda está previsto.',
}

const SEM_PERMISSAO = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } as const
async function equipePodeAgir(tx: TransacaoNodePg, contexto: ContextoSessao, id: string, grupo = false) {
 if (contexto.papel !== 'equipe') return true
 const r = grupo
  ? await tx.execute<{ok:boolean}>(sql`select privado.pode_acessar_grupo(${id}::uuid,true) as ok`)
  : await tx.execute<{ok:boolean}>(sql`select privado.pode_acessar_grupo(grupo_id,true) as ok from public.compromissos where espaco_id=${contexto.espacoId}::uuid and id=${id}::uuid`)
 return r.rows[0]?.ok === true
}

type AulaTravada = {
  id: string
  situacao: string
  grupo_id: string | null
  local_id: string
  duracao_min: number
  hoje_local: string
  pacote_id: string
}

// Lê e trava a aula do espaço ativo, com o dia local de hoje e o pacote do espaço.
async function travarCompromisso(tx: TransacaoNodePg, espacoId: string, id: string, agoraIso: string): Promise<AulaTravada | null> {
  const res = await tx.execute<AulaTravada>(sql`
    select
      c.id::text as id,
      c.situacao,
      c.grupo_id::text as grupo_id,
      c.local_id::text as local_id,
      c.duracao_min,
      to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local,
      e.pacote_id
    from public.compromissos c
    join public.espacos e on e.id = c.espaco_id
    where c.espaco_id = ${espacoId}::uuid
      and c.id = ${id}::uuid
    for update of c
  `)
  return res.rows[0] ?? null
}

async function registrarCancelamento(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  compromissoId: string,
  motivo: MotivoCancelamento,
  extras: Record<string, string> = {},
): Promise<void> {
  // Evento só com IDs e o código do motivo (usado pelo aviso automático na V2, AGD.10).
  await registrarEvento(tx, contexto, {
    tipo: TIPO_EVENTO_COMPROMISSO_CANCELADO,
    pessoaId: null,
    alvoTipo: 'compromisso',
    alvoId: compromissoId,
    dados: { motivo, ...extras },
  })
}

// Cancela uma aula prevista com um motivo da lista do pacote. Aula realizada (com presença) não é cancelada.
export async function cancelarCompromisso(
  executar: ExecutorTransacaoCompromissos,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaCancelarCompromisso,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoAcaoCompromisso<{ id: string }>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const param = esquemaParametroIdCompromisso.safeParse({ id: idBruto })
  if (!param.success) return erroValidacao(param.error.issues)
  const validado = esquemaCancelarCompromisso.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const motivo = validado.data.motivo as MotivoCancelamento

  return executar(contexto, async (tx): Promise<ResultadoAcaoCompromisso<{ id: string }>> => {
    if (!await equipePodeAgir(tx, contexto, param.data.id)) return SEM_PERMISSAO
    const aula = await travarCompromisso(tx, contexto.espacoId, param.data.id, agoraIso)
    if (!aula) return NAO_ENCONTRADO
    if (aula.situacao !== 'prevista') return SO_PREVISTA
    if (!obterMotivosCancelamentoPacote(obterPacote(aula.pacote_id)).includes(motivo)) {
      return erroValidacao([{ path: ['motivo'], message: 'Escolha um motivo válido.' }])
    }

    await tx.execute(sql`
      update public.compromissos
      set situacao = 'cancelada', motivo_cancelamento = ${motivo}
      where espaco_id = ${contexto.espacoId}::uuid and id = ${aula.id}::uuid
    `)
    await registrarCancelamento(tx, contexto, aula.id, motivo)
    return { ok: true, dados: { id: aula.id } }
  })
}

// Remarca: cancela a original com o motivo "remarcada" e cria uma aula extra ligada a ela por origem_id.
export async function remarcarCompromisso(
  executar: ExecutorTransacaoCompromissos,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaRemarcarCompromisso,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoAcaoCompromisso<{ id: string; novoId: string }>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const param = esquemaParametroIdCompromisso.safeParse({ id: idBruto })
  if (!param.success) return erroValidacao(param.error.issues)
  const validado = esquemaRemarcarCompromisso.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)

  try {
    return await executar(contexto, async (tx): Promise<ResultadoAcaoCompromisso<{ id: string; novoId: string }>> => {
      if (!await equipePodeAgir(tx, contexto, param.data.id)) return SEM_PERMISSAO
    const aula = await travarCompromisso(tx, contexto.espacoId, param.data.id, agoraIso)
      if (!aula) return NAO_ENCONTRADO
      if (aula.situacao !== 'prevista') return SO_PREVISTA
      if (validado.data.dia < aula.hoje_local) {
        return erroValidacao([{ path: ['dia'], message: 'Escolha hoje ou um dia futuro.' }])
      }

      await tx.execute(sql`
        update public.compromissos
        set situacao = 'cancelada', motivo_cancelamento = ${MOTIVO_REMARCADA}
        where espaco_id = ${contexto.espacoId}::uuid and id = ${aula.id}::uuid
      `)
      const nova = await tx.execute<{ id: string }>(sql`
        insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo, origem_id)
        values (
          ${contexto.espacoId}::uuid,
          ${aula.grupo_id}::uuid,
          ${aula.local_id}::uuid,
          ${validado.data.dia}::date,
          ${validado.data.horaInicio}::time,
          ${aula.duracao_min},
          'prevista',
          'extra',
          ${aula.id}::uuid
        )
        returning id::text as id
      `)
      const novoId = nova.rows[0]!.id
      await registrarCancelamento(tx, contexto, aula.id, MOTIVO_REMARCADA, { novoCompromissoId: novoId })
      return { ok: true, dados: { id: aula.id, novoId } }
    })
  } catch (erro) {
    // Índice único de origem: duas remarcações simultâneas da mesma aula.
    if (extrairCodigoErroBanco(erro) === '23505') return SO_PREVISTA
    throw erro
  }
}

// Aula extra de um grupo ativo: usa o local e a duração do grupo; a lista de presença é a do grupo.
export async function criarCompromissoExtra(
  executar: ExecutorTransacaoCompromissos,
  contexto: ContextoSessao,
  entrada: EntradaCriarCompromissoExtra,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoAcaoCompromisso<{ id: string }>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const validado = esquemaCriarCompromissoExtra.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const { grupoId, dia, horaInicio } = validado.data

  return executar(contexto, async (tx): Promise<ResultadoAcaoCompromisso<{ id: string }>> => {
    if (!await equipePodeAgir(tx, contexto, grupoId, true)) return SEM_PERMISSAO
    const grupo = await tx.execute<{ local_id: string; duracao_min: number; hoje_local: string; ativo_no_dia: boolean }>(sql`
      select
        g.local_id::text as local_id,
        g.duracao_min,
        to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local,
        (${dia}::date >= g.inicio_em and (g.fim_em is null or ${dia}::date < g.fim_em)) as ativo_no_dia
      from public.grupos g
      join public.espacos e on e.id = g.espaco_id
      where g.espaco_id = ${contexto.espacoId}::uuid
        and g.id = ${grupoId}::uuid
    `)
    const linha = grupo.rows[0]
    if (!linha) return NAO_ENCONTRADO
    if (dia < linha.hoje_local) return erroValidacao([{ path: ['dia'], message: 'Escolha hoje ou um dia futuro.' }])
    if (!linha.ativo_no_dia) {
      return { ok: false, status: 409, code: 'CONFLICT', message: 'O grupo não está ativo nesse dia.' }
    }

    const nova = await tx.execute<{ id: string }>(sql`
      insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
      values (
        ${contexto.espacoId}::uuid,
        ${grupoId}::uuid,
        ${linha.local_id}::uuid,
        ${dia}::date,
        ${horaInicio}::time,
        ${linha.duracao_min},
        'prevista',
        'extra'
      )
      returning id::text as id
    `)
    return { ok: true, dados: { id: nova.rows[0]!.id } }
  })
}
