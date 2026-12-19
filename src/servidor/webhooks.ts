import { and, eq, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  avisosRecebidos,
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  gerarId,
  type AvisoRecebido,
  type ExecutorTarefa,
  type Tarefa,
} from '../blocos/nucleo/index.ts'
import {
  criarOrigemWebhookPagamentoFalso,
  NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
} from '../blocos/integracoes/index.ts'
import { extrairCodigoErroBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import { limitarWebhook } from './limitar-webhook.ts'
import { comTransacaoSistema, type TransacaoNodePg } from './transacao.ts'

export const LIMITE_BYTES_CORPO_WEBHOOK = 65_536
export const CABECALHO_ASSINATURA_WEBHOOK_TESTE = 'X-Webhook-Assinatura'
export const TIPO_TAREFA_WEBHOOK_TESTE = 'webhook.teste'

const PADRAO_ASSINATURA_HEX = /^(?:sha256=)?([0-9a-f]{64})$/i
const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LIMITE_CHAVE_IDEMPOTENCIA = 200

const esquemaAvisoTeste = z.object({
  id: z.string().trim().min(1).max(200),
  espacoId: z.string().trim().regex(PADRAO_UUID),
})

export interface ContextoProcessamentoWebhook {
  tx: TransacaoNodePg
  espacoId: string
  aviso: AvisoRecebido
  tarefa: Tarefa
  agora: Date
}

export interface DefinicaoOrigemWebhook {
  nome: string
  ativaNoAmbiente?: (ambiente: string | undefined) => boolean
  obterSegredo: (env: Bindings | undefined) => string | undefined
  conferirAssinatura: (opcoes: {
    segredo: string
    corpoBruto: Uint8Array
    headers: Headers
  }) => Promise<boolean>
  idExterno: (corpo: Record<string, unknown>) => string | null
  identificarEspaco: (corpo: Record<string, unknown>) => string | null
  processar: (ctx: ContextoProcessamentoWebhook) => Promise<void> | void
}

export type ExecutorTransacaoSistemaWebhook = <T>(
  env: Bindings | undefined,
  espacoId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ProcessadorTarefaWebhookAgora = (
  env: Bindings | undefined,
  alvo: { id: string; espacoId: string },
  opcoes: {
    agora: Date
    executores: Readonly<Record<string, ExecutorTarefa>>
  },
) => Promise<unknown>

export interface DependenciasRotasWebhooks {
  origens?: ReadonlyMap<string, DefinicaoOrigemWebhook>
  executarTransacaoSistema?: ExecutorTransacaoSistemaWebhook
  processarTarefaAgora: ProcessadorTarefaWebhookAgora
  agora?: () => Date
  agendarSegundoPlano?: (promessa: Promise<unknown>) => void
}

function bytesParaHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hexParaBytes(hex: string): Uint8Array {
  const saida = new Uint8Array(hex.length / 2)
  for (let i = 0; i < saida.length; i += 1) {
    saida[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return saida
}

async function importarChaveHmac(
  segredo: string,
  usos: ReadonlyArray<'sign' | 'verify'>,
): Promise<CryptoKey> {
  const bytesSegredo = new TextEncoder().encode(segredo)
  return crypto.subtle.importKey(
    'raw',
    bytesSegredo,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [...usos],
  )
}

function copiarBytesParaBuffer(bytes: Uint8Array): ArrayBuffer {
  const copia = new Uint8Array(bytes.byteLength)
  copia.set(bytes)
  return copia.buffer
}

export async function assinarCorpoHmacSha256(
  segredo: string,
  corpoBruto: Uint8Array,
): Promise<string> {
  const chave = await importarChaveHmac(segredo, ['sign'])
  const assinatura = await crypto.subtle.sign('HMAC', chave, copiarBytesParaBuffer(corpoBruto))
  return `sha256=${bytesParaHex(new Uint8Array(assinatura))}`
}

export async function conferirAssinaturaHmacSha256(
  segredo: string,
  corpoBruto: Uint8Array,
  cabecalhoAssinatura: string | null | undefined,
): Promise<boolean> {
  if (!segredo || !cabecalhoAssinatura) return false
  const captura = PADRAO_ASSINATURA_HEX.exec(cabecalhoAssinatura.trim())
  if (!captura?.[1]) return false
  const assinaturaBytes = hexParaBytes(captura[1])
  const chave = await importarChaveHmac(segredo, ['verify'])
  return crypto.subtle.verify(
    'HMAC',
    chave,
    copiarBytesParaBuffer(assinaturaBytes),
    copiarBytesParaBuffer(corpoBruto),
  )
}

export async function derivarChaveIdempotenciaWebhook(
  origem: string,
  idExterno: string,
): Promise<string> {
  const direta = `webhook:${origem}:${idExterno}`
  if (direta.length <= LIMITE_CHAVE_IDEMPOTENCIA) {
    return direta
  }
  const digesto = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${origem}\0${idExterno}`),
  )
  return `webhook:${origem}:sha256:${bytesParaHex(new Uint8Array(digesto))}`
}

function ehAmbienteDesenvolvimentoOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export function criarOrigemWebhookTeste(
  processar?: (ctx: ContextoProcessamentoWebhook) => Promise<void> | void,
): DefinicaoOrigemWebhook {
  return {
    nome: 'teste',
    ativaNoAmbiente: ehAmbienteDesenvolvimentoOuTeste,
    obterSegredo: (env) => env?.WEBHOOK_TESTE_SEGREDO?.trim() || undefined,
    conferirAssinatura: ({ segredo, corpoBruto, headers }) =>
      conferirAssinaturaHmacSha256(
        segredo,
        corpoBruto,
        headers.get(CABECALHO_ASSINATURA_WEBHOOK_TESTE),
      ),
    idExterno: (corpo) => {
      const validado = esquemaAvisoTeste.safeParse(corpo)
      return validado.success ? validado.data.id : null
    },
    identificarEspaco: (corpo) => {
      const validado = esquemaAvisoTeste.safeParse(corpo)
      return validado.success ? validado.data.espacoId : null
    },
    processar: processar ?? (async () => undefined),
  }
}

export const ORIGENS_WEBHOOK_PADRAO: ReadonlyMap<string, DefinicaoOrigemWebhook> = new Map([
  ['teste', criarOrigemWebhookTeste()],
  [NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO, criarOrigemWebhookPagamentoFalso()],
])

export function criarExecutoresWebhooks(
  origens: ReadonlyMap<string, DefinicaoOrigemWebhook> = ORIGENS_WEBHOOK_PADRAO,
): Readonly<Record<string, ExecutorTarefa>> {
  const executores: Record<string, ExecutorTarefa> = {}

  for (const [nomeOrigem, definicao] of origens.entries()) {
    executores[`webhook.${nomeOrigem}`] = async ({ tx, tarefa, agora }) => {
      const avisoId = typeof tarefa.dados.avisoId === 'string' ? tarefa.dados.avisoId : ''
      if (!PADRAO_UUID.test(avisoId)) {
        throw new ErroTarefaCodigo('AVISO_ID_INVALIDO')
      }

      const encontrados = await tx
        .select()
        .from(avisosRecebidos)
        .where(and(eq(avisosRecebidos.id, avisoId), eq(avisosRecebidos.espacoId, tarefa.espacoId)))
        .limit(1)

      const aviso = encontrados[0]
      if (!aviso) {
        throw new ErroTarefaCodigo('AVISO_NAO_ENCONTRADO')
      }

      if (aviso.processadoEm !== null) {
        return
      }

      await definicao.processar({
        tx,
        espacoId: tarefa.espacoId,
        aviso,
        tarefa,
        agora,
      })

      await tx
        .update(avisosRecebidos)
        .set({ processadoEm: agora })
        .where(and(eq(avisosRecebidos.id, aviso.id), eq(avisosRecebidos.espacoId, tarefa.espacoId)))
    }
  }

  return executores
}

export const EXECUTORES_WEBHOOKS_PADRAO = criarExecutoresWebhooks(ORIGENS_WEBHOOK_PADRAO)

function registrarLogWebhook(
  origem: string,
  codigo: string,
  idExterno?: string,
): void {
  // Nunca registra corpo bruto, assinatura, segredo ou dado pessoal.
  const registro: Record<string, string> = { rota: 'webhook', origem, codigo }
  if (idExterno) {
    registro.idExterno = idExterno
  }
  console.error(JSON.stringify(registro))
}

async function lerCorpoBrutoComLimite(
  requisicao: Request,
  limiteBytes: number,
): Promise<{ excedeu: true } | { excedeu: false; bytes: Uint8Array }> {
  const tamanhoDeclarado = requisicao.headers.get('content-length')
  if (tamanhoDeclarado !== null) {
    const numero = Number(tamanhoDeclarado)
    if (Number.isFinite(numero) && numero > limiteBytes) {
      return { excedeu: true }
    }
  }

  if (!requisicao.body) {
    const buffer = await requisicao.arrayBuffer()
    if (buffer.byteLength > limiteBytes) {
      return { excedeu: true }
    }
    return { excedeu: false, bytes: new Uint8Array(buffer) }
  }

  const leitor = requisicao.body.getReader()
  const pedacos: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await leitor.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > limiteBytes) {
        await leitor.cancel().catch(() => undefined)
        return { excedeu: true }
      }
      pedacos.push(value)
    }
  } finally {
    leitor.releaseLock()
  }

  const completo = new Uint8Array(total)
  let deslocamento = 0
  for (const pedaco of pedacos) {
    completo.set(pedaco, deslocamento)
    deslocamento += pedaco.byteLength
  }
  return { excedeu: false, bytes: completo }
}

function interpretarObjetoJson(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength === 0) return null
  try {
    const texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const valor: unknown = JSON.parse(texto)
    if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) {
      return null
    }
    return valor as Record<string, unknown>
  } catch {
    return null
  }
}

function agendarEmWaitUntil(
  c: Context<{ Bindings: Bindings }>,
  promessa: Promise<unknown>,
  personalizado?: (promessa: Promise<unknown>) => void,
): void {
  if (personalizado) {
    personalizado(promessa)
    return
  }
  try {
    c.executionCtx.waitUntil(promessa)
  } catch {
    void promessa
  }
}

export function criarRotasWebhooks(dependencias: DependenciasRotasWebhooks) {
  const origens = dependencias.origens ?? ORIGENS_WEBHOOK_PADRAO
  const executores = criarExecutoresWebhooks(origens)
  const executarTransacaoSistema = dependencias.executarTransacaoSistema ?? comTransacaoSistema
  const agora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings }>()

  rotas.use('*', limitarWebhook)

  // Papel mínimo: público (autenticado por assinatura HMAC SHA-256 por origem e protegido por LIMITE_WEBHOOK).
  rotas.post('/:origem', async (c) => {
    c.header('Cache-Control', 'no-store')
    const nomeOrigem = c.req.param('origem').trim()
    const definicao = origens.get(nomeOrigem)

    if (!definicao || (definicao.ativaNoAmbiente && !definicao.ativaNoAmbiente(c.env?.AMBIENTE))) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Origem não encontrada.' } }, 404)
    }

    const segredo = definicao.obterSegredo(c.env)
    if (!segredo) {
      registrarLogWebhook(nomeOrigem, 'SEGREDO_AUSENTE')
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Serviço indisponível no momento.' } },
        503,
      )
    }

    const leitura = await lerCorpoBrutoComLimite(c.req.raw, LIMITE_BYTES_CORPO_WEBHOOK)
    if (leitura.excedeu) {
      registrarLogWebhook(nomeOrigem, 'CORPO_GRANDE')
      return c.json(
        { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Corpo do aviso acima do limite permitido.' } },
        413,
      )
    }

    let assinaturaValida = false
    try {
      assinaturaValida = await definicao.conferirAssinatura({
        segredo,
        corpoBruto: leitura.bytes,
        headers: c.req.raw.headers,
      })
    } catch {
      assinaturaValida = false
    }

    if (!assinaturaValida) {
      registrarLogWebhook(nomeOrigem, 'ASSINATURA_INVALIDA')
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Assinatura inválida.' } }, 401)
    }

    const corpo = interpretarObjetoJson(leitura.bytes)
    if (!corpo) {
      registrarLogWebhook(nomeOrigem, 'CORPO_INVALIDO')
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Corpo do aviso inválido.' } },
        400,
      )
    }

    const idExterno = definicao.idExterno(corpo)?.trim() ?? ''
    const espacoId = definicao.identificarEspaco(corpo)?.trim() ?? ''
    if (!idExterno || idExterno.length > 200 || !PADRAO_UUID.test(espacoId)) {
      registrarLogWebhook(nomeOrigem, 'CAMPOS_INVALIDOS')
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Campos obrigatórios do aviso inválidos.' } },
        400,
      )
    }

    const momento = agora()
    const chaveIdempotencia = await derivarChaveIdempotenciaWebhook(nomeOrigem, idExterno)

    let resultado:
      | { status: 'espaco_inexistente' }
      | { status: 'duplicado' }
      | { status: 'aceito'; avisoId: string; tarefaId?: string }

    try {
      resultado = await executarTransacaoSistema(c.env, espacoId, async (tx) => {
        const confere = (await tx.execute(
          sql`select privado.espaco_existe(${espacoId}::uuid) as existe`,
        )) as { rows: Array<{ existe: boolean }> }

        if (confere.rows[0]?.existe !== true) {
          return { status: 'espaco_inexistente' as const }
        }

        const inseridos = await tx
          .insert(avisosRecebidos)
          .values({
            id: gerarId(),
            espacoId,
            origem: nomeOrigem,
            idExterno,
            corpo,
            recebidoEm: momento,
          })
          .onConflictDoNothing({
            target: [avisosRecebidos.origem, avisosRecebidos.idExterno],
          })
          .returning({ id: avisosRecebidos.id })

        const avisoInserido = inseridos[0]
        if (!avisoInserido) {
          return { status: 'duplicado' as const }
        }

        const tarefaCriada = await enfileirarTarefaNoBanco(
          tx,
          espacoId,
          {
            tipo: `webhook.${nomeOrigem}`,
            chaveIdempotencia,
            dados: {
              avisoId: avisoInserido.id,
              origem: nomeOrigem,
              idExterno,
            },
          },
          momento,
        )

        return {
          status: 'aceito' as const,
          avisoId: avisoInserido.id,
          tarefaId: tarefaCriada.id,
        }
      })
    } catch (erro) {
      registrarLogWebhook(nomeOrigem, extrairCodigoErroBanco(erro), idExterno)
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar o aviso.' } },
        503,
      )
    }

    if (resultado.status === 'espaco_inexistente') {
      registrarLogWebhook(nomeOrigem, 'ESPACO_NAO_ENCONTRADO', idExterno)
      return c.json({ ok: true }, 200)
    }

    if (resultado.status === 'aceito' && resultado.tarefaId) {
      const promessa = dependencias
        .processarTarefaAgora(
          c.env,
          { id: resultado.tarefaId, espacoId },
          { agora: momento, executores },
        )
        .catch((erro) => {
          registrarLogWebhook(nomeOrigem, extrairCodigoErroBanco(erro), idExterno)
        })
      agendarEmWaitUntil(c, promessa, dependencias.agendarSegundoPlano)
    }

    return c.json({ ok: true }, 200)
  })

  return rotas
}
