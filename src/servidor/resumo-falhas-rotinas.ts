import { eq, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import {
  listarTarefasDesistiramSistemaNoBanco,
  type TarefaDesistidaResumo,
} from '../blocos/automacoes/index.ts'
import { alertasOperacao, gerarId } from '../blocos/nucleo/index.ts'
import {
  formatarDataHoraLocalBr,
  formatarDiaLocalIso,
  type ResumoEnvioFalhasRotinasDto,
} from '../lib/automacoes.ts'
import { comBanco, type AmbienteBanco, type FabricaClienteBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import {
  enviarResumoFalhasRotinasEmail,
  ErroEnvioEmail,
  type FetchEmail,
  type ItemEmailFalhaRotina,
} from './email.ts'
import type { ContextoErroWorker } from './sentry-worker.ts'
import {
  comTransacaoSistemaSemEspacoNoBanco,
  type BancoTransacionavel,
  type ExecutorSql,
  type TransacaoNodePg,
} from './transacao.ts'

export const CONTA_OPERACAO_RAHZ = 'operacao-rahz'
export const MEDIDA_FALHAS_ROTINAS_DIA = 'falhas_rotinas_dia'
export const FUSO_OPERACAO_RAHZ = 'America/Sao_Paulo'

const MAX_TENTATIVAS_RESUMO = 4
const ATRASOS_RESUMO_MS = [5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000] as const

export interface OpcoesResumoFalhasRotinas {
  env?: Pick<Bindings, 'RESEND_API_KEY' | 'EMAIL_REMETENTE' | 'EMAIL_ALERTAS_OPERACAO'>
  agora?: Date
  fetchEmail?: FetchEmail
  simulacao?: boolean
  reportarErro?: (erro: unknown, contexto: ContextoErroWorker) => void
}

export function montarChaveIdempotenciaResumoFalhas(diaReferencia: string): string {
  return `operacao:${MEDIDA_FALHAS_ROTINAS_DIA}:${diaReferencia}`
}

function calcularFalhaResumo(tentativasAtuais: number, agora: Date): {
  situacao: 'falhou' | 'desistiu'
  tentativas: number
  proximaTentativaEm: Date
} {
  const novas = tentativasAtuais + 1
  if (novas >= MAX_TENTATIVAS_RESUMO) {
    return {
      situacao: 'desistiu',
      tentativas: novas,
      proximaTentativaEm: agora,
    }
  }
  const atrasoMs = ATRASOS_RESUMO_MS[novas - 1] ?? ATRASOS_RESUMO_MS[ATRASOS_RESUMO_MS.length - 1]
  return {
    situacao: 'falhou',
    tentativas: novas,
    proximaTentativaEm: new Date(agora.getTime() + atrasoMs),
  }
}

function extrairCodigoErroResumo(erro: unknown): string {
  if (erro instanceof ErroEnvioEmail) return erro.code
  return 'ERRO_DESCONHECIDO'
}

interface AlertaResumoReservado {
  id: string
  conta_id: string
  medida: string
  dia_utc: string
  chave_idempotencia: string
  tentativas: number
}

function converterItensEmail(tarefas: ReadonlyArray<TarefaDesistidaResumo>): ItemEmailFalhaRotina[] {
  return tarefas.map((item) => ({
    id: item.id,
    espacoId: item.espacoId,
    espacoNome: item.espacoNome,
    rotinaNome: item.rotinaNome,
    tipo: item.tipo,
    ultimoErro: item.ultimoErro,
    tentativas: item.tentativas,
    momentoFormatado: formatarDataHoraLocalBr(item.momentoEm, item.espacoFuso),
  }))
}

export async function executarResumoFalhasRotinasNoBanco<Tx extends ExecutorSql>(
  db: BancoTransacionavel<Tx>,
  opcoes: OpcoesResumoFalhasRotinas = {},
): Promise<ResumoEnvioFalhasRotinasDto> {
  const agora = opcoes.agora ?? new Date()
  const diaReferencia = formatarDiaLocalIso(agora, FUSO_OPERACAO_RAHZ)

  const resumo: ResumoEnvioFalhasRotinasDto = {
    diaReferencia,
    tarefasDesistidas: 0,
    alertaCriado: false,
    alertaEnviado: false,
    alertaFalhou: false,
    alertaDesistiu: false,
  }

  if (
    !opcoes.env?.RESEND_API_KEY?.trim() ||
    !opcoes.env?.EMAIL_REMETENTE?.trim() ||
    !opcoes.env?.EMAIL_ALERTAS_OPERACAO?.trim()
  ) {
    resumo.motivo = 'CONFIGURACAO_AUSENTE'
    return resumo
  }

  const tarefasDesistidas = await comTransacaoSistemaSemEspacoNoBanco(db, (tx) =>
    listarTarefasDesistiramSistemaNoBanco(tx, 200),
  )
  resumo.tarefasDesistidas = tarefasDesistidas.length

  if (tarefasDesistidas.length > 0) {
    const chaveIdempotencia = montarChaveIdempotenciaResumoFalhas(diaReferencia)
    const criado = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
      const txPg = tx as unknown as TransacaoNodePg
      const inseridos = await txPg
        .insert(alertasOperacao)
        .values({
          id: gerarId(),
          contaId: CONTA_OPERACAO_RAHZ,
          medida: MEDIDA_FALHAS_ROTINAS_DIA,
          diaUtc: diaReferencia,
          chaveIdempotencia,
          percentual: 0,
          valorMedido: tarefasDesistidas.length,
          limiteReferencia: 1,
          situacao: 'pendente',
          tentativas: 0,
          proximaTentativaEm: agora,
          criadoEm: agora,
          atualizadoEm: agora,
        })
        .onConflictDoNothing({
          target: [alertasOperacao.contaId, alertasOperacao.medida, alertasOperacao.diaUtc],
        })
        .returning({ id: alertasOperacao.id })
      return inseridos.length > 0
    })
    resumo.alertaCriado = criado
  }

  const reservados = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
    const res = (await tx.execute(sql`
      select
        id::text as id,
        conta_id,
        medida,
        dia_utc::text as dia_utc,
        chave_idempotencia,
        tentativas
      from privado.reservar_alertas_operacao_por_medida(
        ${MEDIDA_FALHAS_ROTINAS_DIA},
        ${agora.toISOString()}::timestamptz,
        5,
        interval '15 minutes'
      )
    `)) as { rows: AlertaResumoReservado[] }
    return res.rows
  })

  if (reservados.length === 0) {
    resumo.motivo = tarefasDesistidas.length === 0 ? 'SEM_FALHAS' : 'JA_ENVIADO_HOJE'
    return resumo
  }

  const itensEmail = converterItensEmail(tarefasDesistidas)

  for (const alerta of reservados) {
    // Se todas as tarefas falhas já foram reenfileiradas antes da retomada, encerra sem e-mail vazio.
    if (itensEmail.length === 0) {
      await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
        const txPg = tx as unknown as TransacaoNodePg
        await txPg
          .update(alertasOperacao)
          .set({
            situacao: 'enviado',
            iniciadaEm: null,
            ultimoErro: null,
            enviadoEm: agora,
          })
          .where(eq(alertasOperacao.id, alerta.id))
      })
      continue
    }

    // Envio HTTP ao Resend ocorre sempre fora da transação do banco.
    try {
      await enviarResumoFalhasRotinasEmail({
        env: opcoes.env,
        chaveIdempotencia: alerta.chave_idempotencia,
        diaReferencia: alerta.dia_utc,
        itens: itensEmail,
        simulacao: opcoes.simulacao,
        fetchImpl: opcoes.fetchEmail,
      })

      await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
        const txPg = tx as unknown as TransacaoNodePg
        await txPg
          .update(alertasOperacao)
          .set({
            situacao: 'enviado',
            iniciadaEm: null,
            ultimoErro: null,
            enviadoEm: agora,
          })
          .where(eq(alertasOperacao.id, alerta.id))
      })
      resumo.alertaEnviado = true
    } catch (erro) {
      const codigo = extrairCodigoErroResumo(erro)
      const falha = calcularFalhaResumo(Number(alerta.tentativas), agora)

      await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
        const txPg = tx as unknown as TransacaoNodePg
        await txPg
          .update(alertasOperacao)
          .set({
            situacao: falha.situacao,
            tentativas: falha.tentativas,
            proximaTentativaEm: falha.proximaTentativaEm,
            iniciadaEm: null,
            ultimoErro: codigo,
          })
          .where(eq(alertasOperacao.id, alerta.id))
      })

      console.error(
        JSON.stringify({
          rota: 'agendador',
          medida: alerta.medida,
          diaUtc: alerta.dia_utc,
          codigo,
          situacao: falha.situacao,
        }),
      )

      resumo.motivo = 'ERRO_ENVIO'
      if (falha.situacao === 'desistiu') {
        resumo.alertaDesistiu = true
        opcoes.reportarErro?.(erro, {
          origem: 'agendador',
          codigo,
          medida: alerta.medida,
          diaUtc: alerta.dia_utc,
        })
      } else {
        resumo.alertaFalhou = true
      }
    }
  }

  return resumo
}

export async function executarResumoFalhasRotinas(
  env: (AmbienteBanco & Bindings) | undefined,
  opcoes: OpcoesResumoFalhasRotinas & { criarCliente?: FabricaClienteBanco } = {},
): Promise<ResumoEnvioFalhasRotinasDto> {
  return comBanco(
    env,
    (db: NodePgDatabase) =>
      executarResumoFalhasRotinasNoBanco(db, {
        ...opcoes,
        env: opcoes.env ?? env,
      }),
    opcoes.criarCliente,
  )
}
