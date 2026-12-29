import { and, eq, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  avisosRecebidos,
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  gerarId,
  tarefas,
  type AvisoRecebido,
  type ExecutorTarefa,
  type Tarefa,
} from '../blocos/nucleo/index.ts'
import {
  registrarEcoRespostaWhatsapp,
  registrarMensagemRecebidaWhatsapp,
} from '../blocos/atendimento/index.ts'
import {
  abrirJanelaWhatsapp,
  criarExecutoresEnvioApi,
  registrarSaidaPorWhatsappNoBanco,
  registrarSituacaoEnvioApi,
  type AbrirEnvioWhatsapp,
} from '../blocos/comunicacao/index.ts'
import {
  abrirEnvioWhatsappNoBanco,
  criarOrigemWebhookPagamentoFalso,
  criarOrigemWebhookWhatsapp,
  NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
  NOME_ORIGEM_WEBHOOK_WHATSAPP,
} from '../blocos/integracoes/index.ts'
import { extrairCodigoErroBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import { assinarCorpoHmacSha256, bytesParaHex, conferirAssinaturaHmacSha256 } from './hmac.ts'
import { limitarWebhook } from './limitar-webhook.ts'
import { comTransacaoSistema, comTransacaoSistemaSemEspaco, type TransacaoNodePg } from './transacao.ts'

export { assinarCorpoHmacSha256, conferirAssinaturaHmacSha256 }

export const LIMITE_BYTES_CORPO_WEBHOOK = 65_536
export const CABECALHO_ASSINATURA_WEBHOOK_TESTE = 'X-Webhook-Assinatura'
export const TIPO_TAREFA_WEBHOOK_TESTE = 'webhook.teste'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_DESAFIO_VERIFICACAO = /^[A-Za-z0-9_-]{1,200}$/
const LIMITE_CHAVE_IDEMPOTENCIA = 200
// Num lote grande, o resto fica para o agendador, para o pedido não passar do teto de CPU.
const LIMITE_PROCESSAMENTO_IMEDIATO = 10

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

export interface AvisoSeparado {
  idExterno: string
  numeroExternoId: string
  corpo: Record<string, unknown>
}

interface DefinicaoComumOrigemWebhook {
  nome: string
  ativaNoAmbiente?: (ambiente: string | undefined) => boolean
  obterSegredo: (env: Bindings | undefined) => string | undefined
  conferirAssinatura: (opcoes: {
    segredo: string
    corpoBruto: Uint8Array
    headers: Headers
  }) => Promise<boolean>
  // Só em origens que verificam o endereço por GET (hub.challenge).
  obterTokenVerificacao?: (env: Bindings | undefined) => string | undefined
  processar: (ctx: ContextoProcessamentoWebhook) => Promise<void> | void
}

interface OrigemWebhookIndividual extends DefinicaoComumOrigemWebhook {
  idExterno: (corpo: Record<string, unknown>) => string | null
  identificarEspaco: (corpo: Record<string, unknown>) => string | null
  separarAvisos?: undefined
}

// Origem cujo aviso não traz o espaço, só o ID do número, e pode agrupar vários avisos num POST (COM.3).
interface OrigemWebhookAgrupada extends DefinicaoComumOrigemWebhook {
  separarAvisos: (
    corpo: Record<string, unknown>,
  ) => Promise<{ avisos: AvisoSeparado[]; descartados: number } | null>
  resolverEspacos: (
    tx: TransacaoNodePg,
    numeros: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>
}

export type DefinicaoOrigemWebhook = OrigemWebhookIndividual | OrigemWebhookAgrupada

export type ExecutorTransacaoSistemaWebhook = <T>(
  env: Bindings | undefined,
  espacoId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoSistemaSemEspacoWebhook = <T>(
  env: Bindings | undefined,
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
  executarTransacaoSistemaSemEspaco?: ExecutorTransacaoSistemaSemEspacoWebhook
  processarTarefaAgora: ProcessadorTarefaWebhookAgora
  abrirEnvioWhatsapp?: (env: Bindings | undefined) => AbrirEnvioWhatsapp
  agora?: () => Date
  agendarSegundoPlano?: (promessa: Promise<unknown>) => void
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

export function criarOrigensWebhookPadrao(opcoes?: {
  aoEnfileirarConfirmacaoSaida?: (
    tarefaWebhookId: string,
    alvo: { id: string; espacoId: string },
  ) => void
}): ReadonlyMap<string, DefinicaoOrigemWebhook> {
  return new Map([
    ['teste', criarOrigemWebhookTeste()],
    [NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO, criarOrigemWebhookPagamentoFalso()],
    [
      NOME_ORIGEM_WEBHOOK_WHATSAPP,
      criarOrigemWebhookWhatsapp({
        aoReceberMensagem: async (dados) => {
          if (dados.enviadaEm !== null) {
            await abrirJanelaWhatsapp({ ...dados, enviadaEm: dados.enviadaEm })
          }
          const resultado = await registrarMensagemRecebidaWhatsapp(dados)
          if (dados.pedidoSaida === true) {
            const saida = await registrarSaidaPorWhatsappNoBanco(dados)
            if (saida.tarefaConfirmacaoId && dados.tarefaId) {
              opcoes?.aoEnfileirarConfirmacaoSaida?.(dados.tarefaId, {
                id: saida.tarefaConfirmacaoId,
                espacoId: dados.espacoId,
              })
            }
          }
          return { reterPerfilNoAviso: resultado?.interessadoPendente === true }
        },
        aoReceberEco: async (dados) => {
          await registrarEcoRespostaWhatsapp(dados)
        },
        aoMudarSituacao: registrarSituacaoEnvioApi,
      }),
    ],
  ])
}

export const ORIGENS_WEBHOOK_PADRAO: ReadonlyMap<string, DefinicaoOrigemWebhook> =
  criarOrigensWebhookPadrao()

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

async function registrarAvisosIgnorados(
  tx: TransacaoNodePg,
  origem: string,
  avisos: readonly AvisoSeparado[],
  momento: Date,
): Promise<void> {
  const linhas = avisos.map(({ idExterno, numeroExternoId }) => ({
    id: gerarId(),
    id_externo: idExterno,
    numero_externo_id: numeroExternoId,
  }))
  await tx.execute(sql`
    select privado.registrar_avisos_ignorados(
      ${origem}, ${JSON.stringify(linhas)}::jsonb, ${momento.toISOString()}::timestamptz
    )
  `)
}

// Grava em bloco os avisos novos de um espaço e devolve as tarefas criadas. Reenvio não cria nada.
async function gravarAvisosDoEspaco(
  tx: TransacaoNodePg,
  origem: string,
  espacoId: string,
  avisos: readonly AvisoSeparado[],
  momento: Date,
): Promise<string[]> {
  const novos = await tx
    .insert(avisosRecebidos)
    .values(
      avisos.map(({ idExterno, corpo }) => ({
        id: gerarId(),
        espacoId,
        origem,
        idExterno,
        corpo,
        recebidoEm: momento,
      })),
    )
    .onConflictDoNothing({ target: [avisosRecebidos.origem, avisosRecebidos.idExterno] })
    .returning({ id: avisosRecebidos.id, idExterno: avisosRecebidos.idExterno })
  if (novos.length === 0) return []

  const criadas = await tx
    .insert(tarefas)
    .values(
      novos.map(({ id, idExterno }) => ({
        espacoId,
        tipo: `webhook.${origem}`,
        chaveIdempotencia: `webhook:${origem}:${idExterno}`,
        dados: { avisoId: id, origem, idExterno },
        proximaTentativaEm: momento,
        criadoEm: momento,
        atualizadoEm: momento,
      })),
    )
    .onConflictDoNothing({ target: [tarefas.espacoId, tarefas.chaveIdempotencia] })
    .returning({ id: tarefas.id })
  return criadas.map((tarefa) => tarefa.id)
}

export function criarRotasWebhooks(dependencias: DependenciasRotasWebhooks) {
  const confirmacoesPorTarefa = new Map<string, { id: string; espacoId: string }>()
  const origens =
    dependencias.origens ??
    criarOrigensWebhookPadrao({
      aoEnfileirarConfirmacaoSaida: (tarefaWebhookId, alvo) => {
        confirmacoesPorTarefa.set(tarefaWebhookId, alvo)
      },
    })
  const executores = criarExecutoresWebhooks(origens)
  const executarTransacaoSistema = dependencias.executarTransacaoSistema ?? comTransacaoSistema
  const executarSemEspaco = dependencias.executarTransacaoSistemaSemEspaco ?? comTransacaoSistemaSemEspaco
  const abrirEnvioWhatsapp =
    dependencias.abrirEnvioWhatsapp ??
    ((env) => (tx, espacoId) =>
      abrirEnvioWhatsappNoBanco(tx, espacoId, { chaveCifra: env?.CONEXOES_CHAVE_CIFRA }))
  const agora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings }>()

  rotas.use('*', limitarWebhook)

  async function receberAvisosAgrupados(
    c: Context<{ Bindings: Bindings }>,
    definicao: OrigemWebhookAgrupada,
    corpo: Record<string, unknown>,
  ) {
    const origem = definicao.nome
    const separados = await definicao.separarAvisos(corpo)
    if (!separados) {
      registrarLogWebhook(origem, 'CAMPOS_INVALIDOS')
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Campos obrigatórios do aviso inválidos.' } },
        400,
      )
    }
    // Item fora do formato não derruba os outros do mesmo lote.
    if (separados.descartados > 0) registrarLogWebhook(origem, 'AVISO_DESCARTADO')
    const { avisos } = separados
    if (avisos.length === 0) return c.json({ ok: true }, 200)

    const momento = agora()
    const criadas: Array<{ id: string; espacoId: string }> = []
    let falhou = false
    try {
      const espacoPorNumero = await executarSemEspaco(c.env, async (tx) => {
        const mapa = await definicao.resolverEspacos(tx, [...new Set(avisos.map((a) => a.numeroExternoId))])
        const ignorados = avisos.filter((a) => !mapa.has(a.numeroExternoId))
        if (ignorados.length > 0) {
          await registrarAvisosIgnorados(tx, origem, ignorados, momento)
          registrarLogWebhook(origem, 'NUMERO_DESCONHECIDO')
        }
        return mapa
      })

      const porEspaco = new Map<string, AvisoSeparado[]>()
      for (const aviso of avisos) {
        const espacoId = espacoPorNumero.get(aviso.numeroExternoId)
        if (!espacoId) continue
        const lista = porEspaco.get(espacoId) ?? []
        lista.push(aviso)
        porEspaco.set(espacoId, lista)
      }

      for (const [espacoId, doEspaco] of porEspaco) {
        const ids = await executarTransacaoSistema(c.env, espacoId, (tx) =>
          gravarAvisosDoEspaco(tx, origem, espacoId, doEspaco, momento),
        )
        criadas.push(...ids.map((id) => ({ id, espacoId })))
      }
    } catch (erro) {
      // A origem repete o lote inteiro; o que já foi gravado é reconhecido como repetido.
      registrarLogWebhook(origem, extrairCodigoErroBanco(erro))
      falhou = true
    }

    if (criadas.length > 0) {
      const processarEmOrdem = async () => {
        for (const alvo of criadas.slice(0, LIMITE_PROCESSAMENTO_IMEDIATO)) {
          try {
            const resultado = await dependencias
              .processarTarefaAgora(c.env, alvo, { agora: momento, executores })
              .catch((erro) => {
                registrarLogWebhook(origem, extrairCodigoErroBanco(erro))
                return null
              })
            const confirmacao = confirmacoesPorTarefa.get(alvo.id)
            const webhookConcluido =
              resultado !== null &&
              typeof resultado === 'object' &&
              'situacao' in resultado &&
              (resultado as { situacao?: unknown }).situacao === 'feita'
            if (confirmacao && webhookConcluido) {
              // Tentativa imediata da confirmação do SAIR logo após o commit do webhook (dispensa silêncio só aqui).
              const executoresConfirmacao = criarExecutoresEnvioApi({
                abrirEnvio: abrirEnvioWhatsapp(c.env),
                agora,
                dispensarSilencioConfirmacao: true,
              })
              await dependencias
                .processarTarefaAgora(c.env, confirmacao, {
                  agora: agora(),
                  executores: executoresConfirmacao,
                })
                .catch((erro) => registrarLogWebhook(origem, extrairCodigoErroBanco(erro)))
            }
          } finally {
            confirmacoesPorTarefa.delete(alvo.id)
          }
        }
      }
      agendarEmWaitUntil(c, processarEmOrdem(), dependencias.agendarSegundoPlano)
    }

    if (falhou) {
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível registrar o aviso.' } },
        503,
      )
    }
    return c.json({ ok: true }, 200)
  }

  // Papel mínimo: público. Verificação do endereço pela origem: devolve o desafio só com o token certo.
  rotas.get('/:origem', async (c) => {
    c.header('Cache-Control', 'no-store')
    const nomeOrigem = c.req.param('origem').trim()
    const definicao = origens.get(nomeOrigem)
    if (
      !definicao?.obterTokenVerificacao ||
      (definicao.ativaNoAmbiente && !definicao.ativaNoAmbiente(c.env?.AMBIENTE))
    ) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Origem não encontrada.' } }, 404)
    }

    const esperado = definicao.obterTokenVerificacao(c.env)
    if (!esperado) {
      registrarLogWebhook(nomeOrigem, 'SEGREDO_AUSENTE')
      return c.json(
        { error: { code: 'SERVICO_INDISPONIVEL', message: 'Serviço indisponível no momento.' } },
        503,
      )
    }

    // Comparação por HMAC, em tempo constante, sem revelar o tamanho nem o prefixo do token.
    const codificador = new TextEncoder()
    const confere = await conferirAssinaturaHmacSha256(
      esperado,
      codificador.encode(c.req.query('hub.verify_token') ?? ''),
      await assinarCorpoHmacSha256(esperado, codificador.encode(esperado)),
    )
    const desafio = c.req.query('hub.challenge') ?? ''
    if (!confere || c.req.query('hub.mode') !== 'subscribe' || !PADRAO_DESAFIO_VERIFICACAO.test(desafio)) {
      registrarLogWebhook(nomeOrigem, 'VERIFICACAO_RECUSADA')
      return c.json({ error: { code: 'FORBIDDEN', message: 'Verificação recusada.' } }, 403)
    }
    return c.text(desafio, 200)
  })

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

    if (definicao.separarAvisos) return receberAvisosAgrupados(c, definicao, corpo)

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
