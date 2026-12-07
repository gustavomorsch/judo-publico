// Monitoramento diário UTC de consumo de requisições Cloudflare Workers (FUN.11).
//
// Limitações documentadas pela Cloudflare (https://developers.cloudflare.com/workers/platform/limits/):
// 1. Plano Free: cota compartilhada de 100.000 requisições/dia UTC entre todos os Workers da conta.
//    Inclui requisições HTTP que invocam Workers e Cron Triggers; arquivos estáticos servidos sem
//    invocar o Worker não consomem essa cota.
// 2. Dataset `workersInvocationsAdaptive`: usado para leitura programática pela GraphQL Analytics API.
//    Usa amostragem adaptativa (adaptive sampling) em alto volume e pode apresentar atraso de alguns
//    minutos na agregação; portanto é um indicador aproximado e pode divergir ligeiramente da contagem
//    exata do sistema interno de cota/cobrança da Cloudflare.
// 3. Atraso de janela: roda no gatilho horário existente da FUN.8 (7h às 22h de Brasília), sem criar
//    novo cron; picos fora dessa janela são detectados no primeiro disparo seguinte.
// 4. Entrega de e-mail: idempotência garantida no banco por (conta_id, medida, dia_utc) e no Resend
//    pelo cabeçalho Idempotency-Key (retido por 24h). Ainda assim, uma falha de rede após aceite do
//    provedor seguida de retentativa fora da janela de 24h não garante entrega exatamente uma vez.
import { eq, sql } from 'drizzle-orm'
import { alertasOperacao, gerarId } from '../blocos/nucleo/index.ts'
import type { Bindings } from './bindings.ts'
import { enviarAlertaConsumoEmail, ErroEnvioEmail, type FetchEmail } from './email.ts'
import type { ContextoErroWorker } from './sentry-worker.ts'
import {
  comTransacaoSistemaSemEspacoNoBanco,
  type BancoTransacionavel,
  type ExecutorSql,
  type TransacaoNodePg,
} from './transacao.ts'

export const URL_CLOUDFLARE_GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql'
export const MEDIDA_CLOUDFLARE_WORKERS_DIA = 'cloudflare_workers_requisicoes_dia'
export const COTA_DIARIA_CLOUDFLARE_PADRAO = 100_000
export const LIMIAR_ALERTA_CONSUMO_PADRAO = 70
export const LIMITE_GRUPOS_GRAPHQL = 10_000

const MAX_TENTATIVAS_ALERTA = 4
const ATRASOS_ALERTA_MS = [5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000] as const

export const QUERY_CONSUMO_DIARIO_CLOUDFLARE = `
query ConsumoDiarioWorkers($accountTag: string!, $inicio: Time!, $fim: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptive(
        limit: 10000
        filter: { datetime_geq: $inicio, datetime_leq: $fim }
      ) {
        sum {
          requests
        }
      }
    }
  }
}
`.trim()

export class ErroConsumoOperacao extends Error {
  readonly code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'ErroConsumoOperacao'
    this.code = code
  }
}

export interface LeituraConsumoCloudflare {
  contaId: string
  diaUtc: string
  requisicoes: number
  semAmostrasNoIntervalo: boolean
}

export interface ResumoMonitoramentoConsumo {
  executado: boolean
  motivo?: 'CONFIGURACAO_AUSENTE' | 'ERRO_LEITURA'
  diaUtc: string
  requisicoes?: number
  percentual?: number
  alertasCriados: number
  alertasEnviados: number
  alertasFalharam: number
  alertasDesistiram: number
}

export interface OpcoesMonitoramentoConsumo {
  env?: Pick<
    Bindings,
    | 'CLOUDFLARE_ACCOUNT_ID'
    | 'CLOUDFLARE_ANALYTICS_TOKEN'
    | 'CLOUDFLARE_COTA_DIARIA_REQUISICOES'
    | 'ALERTA_CONSUMO_LIMIAR_PERCENTUAL'
    | 'RESEND_API_KEY'
    | 'EMAIL_REMETENTE'
    | 'EMAIL_ALERTAS_OPERACAO'
  >
  agora?: Date
  fetchCloudflare?: FetchEmail
  fetchEmail?: FetchEmail
  simulacao?: boolean
  reportarErro?: (erro: unknown, contexto: ContextoErroWorker) => void
}

export function formatarDiaUtc(agora: Date): string {
  return agora.toISOString().slice(0, 10)
}

export function resolverConfiguracaoCota(
  env?: Pick<Bindings, 'CLOUDFLARE_COTA_DIARIA_REQUISICOES' | 'ALERTA_CONSUMO_LIMIAR_PERCENTUAL'>,
): { cotaDiaria: number; limiarPercentual: number } {
  const cotaBruta = Number(env?.CLOUDFLARE_COTA_DIARIA_REQUISICOES?.trim())
  const cotaDiaria =
    Number.isFinite(cotaBruta) && cotaBruta > 0 ? Math.trunc(cotaBruta) : COTA_DIARIA_CLOUDFLARE_PADRAO

  const limiarBruto = Number(env?.ALERTA_CONSUMO_LIMIAR_PERCENTUAL?.trim())
  const limiarPercentual =
    Number.isFinite(limiarBruto) && limiarBruto >= 1 && limiarBruto <= 99
      ? Math.trunc(limiarBruto)
      : LIMIAR_ALERTA_CONSUMO_PADRAO

  return { cotaDiaria, limiarPercentual }
}

export function calcularPercentualConsumo(
  requisicoes: number,
  cotaDiaria: number,
  limiarPercentual: number,
): { ultrapassou: boolean; percentual: number } {
  const ultrapassou = requisicoes * 100 > cotaDiaria * limiarPercentual
  const bruto = Math.round((requisicoes * 100) / cotaDiaria)
  const percentual = ultrapassou ? Math.max(limiarPercentual + 1, bruto) : Math.min(limiarPercentual, bruto)
  return { ultrapassou, percentual }
}

export function montarChaveIdempotenciaAlerta(contaId: string, medida: string, diaUtc: string): string {
  return `operacao:${medida}:${contaId}:${diaUtc}`
}

export async function consultarConsumoDiarioCloudflare(opcoes: {
  contaId: string
  token: string
  agora: Date
  fetchImpl?: FetchEmail
  timeoutMs?: number
}): Promise<LeituraConsumoCloudflare> {
  const contaId = opcoes.contaId.trim()
  const token = opcoes.token.trim()
  if (!contaId || !token) {
    throw new ErroConsumoOperacao('CLOUDFLARE_CONFIG_AUSENTE')
  }

  const diaUtc = formatarDiaUtc(opcoes.agora)
  const inicio = `${diaUtc}T00:00:00Z`
  const fim = opcoes.agora.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const fetchFn = opcoes.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init))

  let resposta: Response
  try {
    resposta = await fetchFn(URL_CLOUDFLARE_GRAPHQL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: QUERY_CONSUMO_DIARIO_CLOUDFLARE,
        variables: { accountTag: contaId, inicio, fim },
      }),
      signal: AbortSignal.timeout(opcoes.timeoutMs ?? 8_000),
    })
  } catch (erro) {
    if (erro instanceof Error && erro.name === 'TimeoutError') {
      throw new ErroConsumoOperacao('CLOUDFLARE_TIMEOUT')
    }
    throw new ErroConsumoOperacao('CLOUDFLARE_REDE_ERRO')
  }

  if (!resposta.ok) {
    throw new ErroConsumoOperacao(`CLOUDFLARE_API_HTTP_${resposta.status}`)
  }

  let corpo: {
    data?: {
      viewer?: {
        accounts?: Array<{
          workersInvocationsAdaptive?: Array<{ sum?: { requests?: unknown } }> | null
        }>
      }
    }
    errors?: unknown[]
  }
  try {
    corpo = (await resposta.json()) as typeof corpo
  } catch {
    throw new ErroConsumoOperacao('CLOUDFLARE_JSON_INVALIDO')
  }

  if (Array.isArray(corpo.errors) && corpo.errors.length > 0) {
    throw new ErroConsumoOperacao('CLOUDFLARE_GRAPHQL_ERRO')
  }

  const accounts = corpo.data?.viewer?.accounts
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new ErroConsumoOperacao('CLOUDFLARE_CONTA_NAO_ENCONTRADA')
  }

  const grupos = accounts[0]?.workersInvocationsAdaptive
  if (!Array.isArray(grupos)) {
    throw new ErroConsumoOperacao('CLOUDFLARE_RESPOSTA_INVALIDA')
  }
  if (grupos.length >= LIMITE_GRUPOS_GRAPHQL) {
    throw new ErroConsumoOperacao('CLOUDFLARE_RESPOSTA_TRUNCADA')
  }

  let total = 0
  for (const grupo of grupos) {
    const reqs = grupo?.sum?.requests
    if (typeof reqs !== 'number' || !Number.isFinite(reqs) || reqs < 0) {
      throw new ErroConsumoOperacao('CLOUDFLARE_RESPOSTA_INVALIDA')
    }
    total += reqs
  }

  return {
    contaId,
    diaUtc,
    requisicoes: Math.trunc(total),
    semAmostrasNoIntervalo: grupos.length === 0,
  }
}

function calcularFalhaAlerta(tentativasAtuais: number, agora: Date): {
  situacao: 'falhou' | 'desistiu'
  tentativas: number
  proximaTentativaEm: Date
} {
  const novas = tentativasAtuais + 1
  if (novas >= MAX_TENTATIVAS_ALERTA) {
    return {
      situacao: 'desistiu',
      tentativas: novas,
      proximaTentativaEm: agora,
    }
  }
  const atrasoMs = ATRASOS_ALERTA_MS[novas - 1] ?? ATRASOS_ALERTA_MS[ATRASOS_ALERTA_MS.length - 1]
  return {
    situacao: 'falhou',
    tentativas: novas,
    proximaTentativaEm: new Date(agora.getTime() + atrasoMs),
  }
}

function extrairCodigoOperacao(erro: unknown): string {
  if (erro instanceof ErroConsumoOperacao || erro instanceof ErroEnvioEmail) {
    return erro.code
  }
  return 'ERRO_MONITORAMENTO_OPERACAO'
}

interface AlertaReservado {
  id: string
  conta_id: string
  medida: string
  dia_utc: string
  chave_idempotencia: string
  percentual: number
  valor_medido: string | number
  limite_referencia: string | number
  tentativas: number
}

export async function executarMonitoramentoConsumoNoBanco<Tx extends ExecutorSql>(
  db: BancoTransacionavel<Tx>,
  opcoes: OpcoesMonitoramentoConsumo = {},
): Promise<ResumoMonitoramentoConsumo> {
  const agora = opcoes.agora ?? new Date()
  const diaUtc = formatarDiaUtc(agora)
  const contaId = opcoes.env?.CLOUDFLARE_ACCOUNT_ID?.trim()
  const token = opcoes.env?.CLOUDFLARE_ANALYTICS_TOKEN?.trim()

  const resumo: ResumoMonitoramentoConsumo = {
    executado: false,
    diaUtc,
    alertasCriados: 0,
    alertasEnviados: 0,
    alertasFalharam: 0,
    alertasDesistiram: 0,
  }

  if (!contaId || !token) {
    resumo.motivo = 'CONFIGURACAO_AUSENTE'
    return resumo
  }

  const { cotaDiaria, limiarPercentual } = resolverConfiguracaoCota(opcoes.env)

  try {
    const leitura = await consultarConsumoDiarioCloudflare({
      contaId,
      token,
      agora,
      fetchImpl: opcoes.fetchCloudflare,
    })
    resumo.executado = true
    resumo.requisicoes = leitura.requisicoes

    const avaliacao = calcularPercentualConsumo(leitura.requisicoes, cotaDiaria, limiarPercentual)
    resumo.percentual = avaliacao.percentual

    if (avaliacao.ultrapassou) {
      const chaveIdempotencia = montarChaveIdempotenciaAlerta(
        contaId,
        MEDIDA_CLOUDFLARE_WORKERS_DIA,
        leitura.diaUtc,
      )
      const criado = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
        const txPg = tx as unknown as TransacaoNodePg
        const inseridos = await txPg
          .insert(alertasOperacao)
          .values({
            id: gerarId(),
            contaId,
            medida: MEDIDA_CLOUDFLARE_WORKERS_DIA,
            diaUtc: leitura.diaUtc,
            chaveIdempotencia,
            percentual: avaliacao.percentual,
            valorMedido: leitura.requisicoes,
            limiteReferencia: cotaDiaria,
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

      if (criado) {
        resumo.alertasCriados += 1
      }
    }
  } catch (erro) {
    resumo.motivo = 'ERRO_LEITURA'
    const codigo = extrairCodigoOperacao(erro)
    console.error(JSON.stringify({ rota: 'monitoramento', medida: MEDIDA_CLOUDFLARE_WORKERS_DIA, diaUtc, codigo }))
    opcoes.reportarErro?.(erro, {
      origem: 'monitoramento',
      codigo,
      medida: MEDIDA_CLOUDFLARE_WORKERS_DIA,
      contaId,
      diaUtc,
    })
  }

  // Mesmo se a leitura desta rodada falhar, tenta retomar envios pendentes de alertas já criados.
  const reservados = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
    const res = (await tx.execute(
      sql`
        select
          id::text as id,
          conta_id,
          medida,
          dia_utc::text as dia_utc,
          chave_idempotencia,
          percentual,
          valor_medido,
          limite_referencia,
          tentativas
        from privado.reservar_alertas_operacao_pendentes(
          ${agora.toISOString()}::timestamptz,
          10,
          interval '15 minutes'
        )
      `,
    )) as { rows: AlertaReservado[] }
    return res.rows
  })

  for (const alerta of reservados) {
    // Envio HTTP ao Resend ocorre sempre fora da transação do banco.
    try {
      await enviarAlertaConsumoEmail({
        env: opcoes.env,
        chaveIdempotencia: alerta.chave_idempotencia,
        diaUtc: alerta.dia_utc,
        percentual: Number(alerta.percentual),
        valorMedido: Number(alerta.valor_medido),
        limiteReferencia: Number(alerta.limite_referencia),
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
      resumo.alertasEnviados += 1
    } catch (erro) {
      const codigo = extrairCodigoOperacao(erro)
      const falha = calcularFalhaAlerta(Number(alerta.tentativas), agora)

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
          rota: 'monitoramento',
          medida: alerta.medida,
          diaUtc: alerta.dia_utc,
          codigo,
          situacao: falha.situacao,
        }),
      )

      if (falha.situacao === 'desistiu') {
        resumo.alertasDesistiram += 1
        opcoes.reportarErro?.(erro, {
          origem: 'monitoramento',
          codigo,
          medida: alerta.medida,
          contaId: alerta.conta_id,
          diaUtc: alerta.dia_utc,
        })
      } else {
        resumo.alertasFalharam += 1
      }
    }
  }

  return resumo
}
