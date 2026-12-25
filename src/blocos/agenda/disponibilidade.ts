import { sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ExecutorTransacaoCompromissos } from './compromissos.ts'

export const MARGEM_DISPONIBILIDADE_MIN = 10

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AlocacaoDisponibilidade {
  grupoId: string
  inicioEm: string
  fimEm: string | null
}

export type ConsultarAlocacoesPessoaNoPeriodo = (
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  intervalo: { diaInicio: string; diaFim: string },
) => Promise<readonly AlocacaoDisponibilidade[]>

export interface OpcoesEstaDisponivel {
  consultarAlocacoes: ConsultarAlocacoesPessoaNoPeriodo
}

function validarUuid(valor: string, mensagem: string): void {
  if (!PADRAO_UUID.test(valor)) {
    throw new Error(mensagem)
  }
}

function validarMomento(momento: Date): string {
  if (!(momento instanceof Date) || Number.isNaN(momento.getTime())) {
    throw new RangeError('Momento inválido.')
  }
  return momento.toISOString()
}

function alocacaoVigenteNoDia(alocacao: AlocacaoDisponibilidade, dia: string): boolean {
  return alocacao.inicioEm <= dia && (alocacao.fimEm === null || dia < alocacao.fimEm)
}

/**
 * Informa se uma pessoa está disponível no instante informado dentro da transação atual.
 * Devolve false quando há compromisso não cancelado (previsto ou realizado) de um grupo
 * em que a pessoa tem alocação vigente no dia do compromisso, considerando o intervalo
 * fechado [início - 10 min, fim + 10 min] no fuso do espaço.
 *
 * Pré-requisito de transação: a transação precisa enxergar as alocações do espaço ativo
 * (papel dono ou rahz em app_usuario; app_sistema somente após a liberação de leitura de
 * alocações no ATD.3). Sob papel equipe, a política RLS de public.alocacoes consulta
 * public.contratos_equipe (restrita a dono e rahz), devolvendo lista vazia.
 *
 * A consulta de alocações é recebida por injeção para manter a fronteira entre blocos
 * sem ciclo (equipe já depende de agenda) e sem leitura direta de tabela de outro bloco.
 */
export async function estaDisponivelNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  momento: Date,
  opcoes: OpcoesEstaDisponivel,
): Promise<boolean> {
  validarUuid(espacoId, 'Identificador de espaço inválido.')
  validarUuid(pessoaId, 'Identificador de pessoa inválido.')
  const momentoIso = validarMomento(momento)

  // Janela de 3 dias locais [diaLocal - 1, diaLocal + 1]: cobre compromissos que cruzam
  // a meia-noite (duração até 480 min + margem) e compromissos do dia seguinte cuja margem
  // anterior de 10 min começa antes da meia-noite.
  const janela = await tx.execute<{ diaAnterior: string; diaSeguinte: string }>(sql`
    select
      to_char((${momentoIso}::timestamptz at time zone e.fuso)::date - 1, 'YYYY-MM-DD') as "diaAnterior",
      to_char((${momentoIso}::timestamptz at time zone e.fuso)::date + 1, 'YYYY-MM-DD') as "diaSeguinte"
    from public.espacos e
    where e.id = ${espacoId}::uuid
  `)
  const limites = janela.rows[0]
  if (!limites) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }

  const alocacoesBrutas = await opcoes.consultarAlocacoes(tx, espacoId, pessoaId, {
    diaInicio: limites.diaAnterior,
    diaFim: limites.diaSeguinte,
  })
  const alocacoesValidas = alocacoesBrutas.filter(
    (item) =>
      PADRAO_UUID.test(item.grupoId) &&
      (item.fimEm === null || item.fimEm > item.inicioEm),
  )
  if (alocacoesValidas.length === 0) return true

  const grupoIds = [...new Set(alocacoesValidas.map((item) => item.grupoId))]
  const gruposSql = sql.join(
    grupoIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )

  const sobrepostos = await tx.execute<{ grupoId: string; dia: string }>(sql`
    select distinct
      c.grupo_id::text as "grupoId",
      to_char(c.dia, 'YYYY-MM-DD') as dia
    from public.compromissos c
    inner join public.espacos e on e.id = c.espaco_id
    where c.espaco_id = ${espacoId}::uuid
      and c.situacao <> 'cancelada'
      and c.grupo_id in (${gruposSql})
      and c.dia between ${limites.diaAnterior}::date and ${limites.diaSeguinte}::date
      and ${momentoIso}::timestamptz >= ((c.dia + c.hora_inicio) at time zone e.fuso) - make_interval(mins => ${MARGEM_DISPONIBILIDADE_MIN}::integer)
      and ${momentoIso}::timestamptz <= ((c.dia + c.hora_inicio) at time zone e.fuso) + make_interval(mins => c.duracao_min + ${MARGEM_DISPONIBILIDADE_MIN}::integer)
  `)

  const ocupado = sobrepostos.rows.some((compromisso) =>
    alocacoesValidas.some(
      (alocacao) =>
        alocacao.grupoId === compromisso.grupoId &&
        alocacaoVigenteNoDia(alocacao, compromisso.dia),
    ),
  )
  return !ocupado
}

export async function estaDisponivel(
  executar: ExecutorTransacaoCompromissos,
  contexto: ContextoSessao,
  pessoaId: string,
  momento: Date,
  opcoes: OpcoesEstaDisponivel,
): Promise<boolean> {
  if (contexto.papel === 'equipe') {
    throw new Error('Permissão insuficiente para consultar disponibilidade.')
  }
  return executar(contexto, (tx) =>
    estaDisponivelNoBanco(tx, contexto.espacoId, pessoaId, momento, opcoes),
  )
}
