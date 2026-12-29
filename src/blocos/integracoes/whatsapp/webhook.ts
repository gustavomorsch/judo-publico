import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { telefoneWhatsappCanonico } from '../../../lib/telefone.ts'
import type { SituacaoTesteWhatsapp } from '../../../lib/whatsapp.ts'
import { bytesParaHex, conferirAssinaturaHmacSha256 } from '../../../servidor/hmac.ts'
import type { TransacaoNodePg } from '../../../servidor/transacao.ts'
import type {
  AvisoSeparado,
  ContextoProcessamentoWebhook,
  DefinicaoOrigemWebhook,
} from '../../../servidor/webhooks.ts'
import { avisosRecebidos, ErroTarefaCodigo } from '../../nucleo/index.ts'
import { conexoes } from '../esquema.ts'

export const NOME_ORIGEM_WEBHOOK_WHATSAPP = 'whatsapp'
export const CABECALHO_ASSINATURA_META = 'X-Hub-Signature-256'
export const LIMITE_NOME_PERFIL_WHATSAPP = 120

const esquemaAviso = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.unknown()),
})
const esquemaEntrada = z.object({ changes: z.array(z.unknown()) })
const esquemaMudanca = z.object({ field: z.string(), value: z.unknown() })
const esquemaValor = z.object({
  metadata: z.object({ phone_number_id: z.string().regex(/^[0-9]{5,30}$/) }),
  contacts: z.array(z.unknown()).optional().catch(undefined),
  messages: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
})
const esquemaValorEco = z.object({
  metadata: z.object({ phone_number_id: z.string().regex(/^[0-9]{5,30}$/) }),
  message_echoes: z.array(z.unknown()).optional(),
})

// O sistema guarda que houve contato, de quem e quando, nunca o texto da conversa. Estes esquemas são a
// lista do que entra no banco: campo que não está aqui é descartado, e o formato barra frase num campo permitido
// e caractere que o Postgres recusaria. Não trocar por looseObject.
const identificador = z.string().regex(/^[\x21-\x7e]{1,500}$/)
const palavra = z.string().regex(/^[a-z_]{1,40}$/)
const algarismos = z.string().regex(/^[0-9]{1,20}$/)
// Identificador da pessoa para esta empresa, que a Meta manda mesmo quando omite o telefone (from/to): país, ponto e
// até 128 letras ou algarismos. A variante US.ENT.x vem em outro campo, que não é guardado.
const identificadorPessoa = z.string().regex(/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/)
const esquemaMensagem = z.object({
  id: identificador,
  from: algarismos.optional().catch(undefined),
  from_user_id: identificadorPessoa.optional().catch(undefined),
  timestamp: algarismos.optional().catch(undefined),
  type: palavra.optional().catch(undefined),
})
// Schema usado apenas para ler o texto em memória na entrada do webhook e decidir o sinal de saída.
// O conteúdo de text.body nunca entra no aviso salvo nem sai da memória.
const esquemaTextoMensagemEntrada = z.object({
  text: z
    .object({
      body: z.string(),
    })
    .optional(),
})
// Schema usado apenas ao ler avisos já sanitizados em privado.avisos_recebidos (nunca na entrada bruta).
const esquemaMensagemSeparada = esquemaMensagem.extend({
  pedido_saida: z.literal(true).optional().catch(undefined),
})

const PALAVRAS_PEDIDO_SAIDA = new Set(['sair', 'parar'])
// Qualquer mensagem acima desse tamanho não pode ser apenas SAIR ou PARAR: recusa antes de regex/normalize (O(1)).
const LIMITE_CARACTERES_PEDIDO_SAIDA = 64

// Reconhece apenas mensagem de texto cujo conteúdo inteiro seja SAIR ou PARAR,
// sem diferenciar maiúsculas, acentos, espaços nas pontas e pontuação no fim.
export function ehPedidoSaidaWhatsapp(valor: unknown): boolean {
  if (typeof valor !== 'string' || valor.length === 0 || valor.length > LIMITE_CARACTERES_PEDIDO_SAIDA) {
    return false
  }
  const limpo = valor
    .replace(/^[\s\u200B-\u200F\uFEFF]+/u, '')
    .replace(/[\s\u200B-\u200F\uFEFF\p{P}]+$/u, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  return PALAVRAS_PEDIDO_SAIDA.has(limpo)
}
const esquemaContato = z.object({
  wa_id: algarismos.optional().catch(undefined),
  profile: z
    .object({
      name: z.unknown().optional(),
    })
    .optional()
    .catch(undefined),
})
// Tipos de aviso da Meta que não abrem conversa e não carregam nome de perfil para o funil.
const TIPOS_MENSAGEM_SEM_PERFIL = new Set(['system', 'revoke', 'edit', 'reaction'])

// Nome do perfil do WhatsApp vem de terceiros: remove controles, bidi/zero-width, invisíveis
// (como U+3164 e U+2800) e surrogates soltos, colapsa espaços e limita em codepoints sem quebrar emojis.
export function sanitizarNomePerfilWhatsapp(valor: unknown): string | null {
  if (typeof valor !== 'string') return null
  const limpo = valor
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(
      /(?:\u034F|\u17B4|\u17B5|\u200D|[\u00AD\u061C\u115F\u1160\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFA0])/g,
      '',
    )
    // eslint-disable-next-line no-control-regex -- remoção intencional de controles ASCII/C1 e invisíveis em texto de terceiros
    .replace(/[\u0000-\u001F\u007F-\u009F\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u2800\u3000\u3164]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!limpo) return null
  const cortado = [...limpo].slice(0, LIMITE_NOME_PERFIL_WHATSAPP).join('').trim()
  return cortado || null
}

function extrairNomesPerfilPorTelefone(contatosBrutos: readonly unknown[] | undefined): Map<string, string> {
  const nomes = new Map<string, string>()
  if (!contatosBrutos) return nomes
  for (const bruto of contatosBrutos) {
    const contato = esquemaContato.safeParse(bruto)
    if (!contato.success || !contato.data.wa_id) continue
    const nome = sanitizarNomePerfilWhatsapp(contato.data.profile?.name)
    if (!nome) continue
    const chave = telefoneWhatsappCanonico(contato.data.wa_id)
    if (!nomes.has(chave)) nomes.set(chave, nome)
  }
  return nomes
}
// Eco de mensagem enviada pelo app do celular (Coexistence, smb_message_echoes): "to" é o telefone do cliente.
const esquemaEcoMensagem = z.object({
  id: identificador,
  to: algarismos.optional().catch(undefined),
  to_user_id: identificadorPessoa.optional().catch(undefined),
  timestamp: algarismos.optional().catch(undefined),
  type: palavra.optional().catch(undefined),
})
const esquemaSituacao = z.object({
  id: identificador,
  status: palavra,
  // ID interno que o envio do sistema mandou (COM.4). Qualquer outro valor é descartado.
  biz_opaque_callback_data: z.uuid().optional().catch(undefined),
  errors: z.array(z.object({ code: z.number().int().nonnegative() })).optional(),
})

// O identificador da Meta (wamid) traz o telefone em base64: fora do corpo do aviso, só o resumo dele circula.
export async function resumirIdentificadorMeta(...partes: string[]): Promise<string> {
  const digesto = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(partes.join('\0')))
  return bytesParaHex(new Uint8Array(digesto))
}

// Um POST da Meta pode agrupar vários avisos, até de números diferentes. Cada mensagem ou situação vira um
// aviso próprio, no mesmo formato da Meta, para uma falha não segurar as outras.
export async function separarAvisosWhatsapp(
  corpo: Record<string, unknown>,
): Promise<{ avisos: AvisoSeparado[]; descartados: number } | null> {
  const validado = esquemaAviso.safeParse(corpo)
  if (!validado.success) return null

  const avisos: AvisoSeparado[] = []
  let descartados = 0

  for (const entradaBruta of validado.data.entry) {
    const entrada = esquemaEntrada.safeParse(entradaBruta)
    if (!entrada.success) {
      descartados += 1
      continue
    }
    for (const mudancaBruta of entrada.data.changes) {
      const mudanca = esquemaMudanca.safeParse(mudancaBruta)
      if (!mudanca.success) {
        descartados += 1
        continue
      }
      const campo = mudanca.data.field
      if (campo !== 'messages' && campo !== 'smb_message_echoes') continue

      if (campo === 'smb_message_echoes') {
        const valorEco = esquemaValorEco.safeParse(mudanca.data.value)
        if (!valorEco.success) {
          descartados += 1
          continue
        }
        const { metadata, message_echoes: ecos = [] } = valorEco.data
        const numeroExternoId = metadata.phone_number_id
        for (const bruta of ecos) {
          const eco = esquemaEcoMensagem.safeParse(bruta)
          if (!eco.success) {
            descartados += 1
            continue
          }
          avisos.push({
            idExterno: await resumirIdentificadorMeta(numeroExternoId, 'eco', eco.data.id),
            numeroExternoId,
            corpo: {
              object: validado.data.object,
              entry: [{ changes: [{ field: 'smb_message_echoes', value: { metadata, message_echoes: [eco.data] } }] }],
            },
          })
        }
        continue
      }

      const valor = esquemaValor.safeParse(mudanca.data.value)
      if (!valor.success) {
        descartados += 1
        continue
      }
      const { metadata, contacts = [], messages = [], statuses = [] } = valor.data
      const numeroExternoId = metadata.phone_number_id
      const nomesPerfil = extrairNomesPerfilPorTelefone(contacts)

      const incluir = async (chave: string[], conteudo: Record<string, unknown>) => {
        avisos.push({
          idExterno: await resumirIdentificadorMeta(numeroExternoId, ...chave),
          numeroExternoId,
          corpo: {
            object: validado.data.object,
            entry: [{ changes: [{ field: 'messages', value: { metadata, ...conteudo } }] }],
          },
        })
      }

      for (const bruta of messages) {
        const mensagem = esquemaMensagem.safeParse(bruta)
        if (!mensagem.success) {
          descartados += 1
          continue
        }
        // O sinal de saída é calculado apenas em memória a partir de text.body e nunca aceito do corpo recebido.
        const textoEntrada =
          mensagem.data.type === 'text' ? esquemaTextoMensagemEntrada.safeParse(bruta) : null
        const pedidoSaida =
          textoEntrada?.success === true && ehPedidoSaidaWhatsapp(textoEntrada.data.text?.body)
        const mensagemSalva = pedidoSaida
          ? { ...mensagem.data, pedido_saida: true as const }
          : mensagem.data
        const podeLevarPerfil =
          Boolean(mensagem.data.from) &&
          (!mensagem.data.type || !TIPOS_MENSAGEM_SEM_PERFIL.has(mensagem.data.type))
        const nomePerfil = podeLevarPerfil
          ? nomesPerfil.get(telefoneWhatsappCanonico(mensagem.data.from!)) ?? null
          : null
        const conteudoMensagem: Record<string, unknown> = { messages: [mensagemSalva] }
        if (nomePerfil !== null) {
          conteudoMensagem.contacts = [{ wa_id: mensagem.data.from, profile: { name: nomePerfil } }]
        }
        await incluir(['mensagem', mensagem.data.id], conteudoMensagem)
      }
      for (const bruta of statuses) {
        const situacao = esquemaSituacao.safeParse(bruta)
        if (!situacao.success) {
          descartados += 1
          continue
        }
        // O mesmo wamid volta em cada situação: a chave de repetição precisa incluí-la.
        await incluir(['situacao', situacao.data.id, situacao.data.status], { statuses: [situacao.data] })
      }
    }
  }

  return { avisos, descartados }
}

async function resolverEspacosPorNumero(
  tx: TransacaoNodePg,
  numeros: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const resultado = (await tx.execute(sql`
    select numero_externo_id, espaco_id::text as espaco_id
    from privado.espacos_dos_numeros_whatsapp(
      array(select pg_catalog.jsonb_array_elements_text(${JSON.stringify(numeros)}::jsonb))
    )
  `)) as { rows: Array<{ numero_externo_id: string; espaco_id: string }> }
  return new Map(resultado.rows.map((linha) => [linha.numero_externo_id, linha.espaco_id]))
}

// Os avisos chegam fora de ordem: cada situação só avança a partir das anteriores.
const AVANCOS: Readonly<Record<string, { nova: SituacaoTesteWhatsapp; de: SituacaoTesteWhatsapp[] }>> = {
  sent: { nova: 'enviada', de: ['aceita'] },
  delivered: { nova: 'entregue', de: ['aceita', 'enviada'] },
  read: { nova: 'lida', de: ['aceita', 'enviada', 'entregue'] },
  failed: { nova: 'falhou', de: ['aceita', 'enviada'] },
}

const esquemaMudancaSeparada = z.discriminatedUnion('field', [
  z.object({ field: z.literal('messages'), value: esquemaValor }),
  z.object({ field: z.literal('smb_message_echoes'), value: esquemaValorEco }),
])

const esquemaCorpoSeparado = z.object({
  entry: z.array(z.object({ changes: z.array(esquemaMudancaSeparada).length(1) })).length(1),
})

export interface MensagemRecebidaWhatsapp {
  tx: TransacaoNodePg
  espacoId: string
  avisoId?: string
  tarefaId?: string
  telefone: string
  // Nulo quando o aviso da Meta veio sem timestamp ou com valor fora de faixa.
  enviadaEm: Date | null
  recebidaEm: Date
  tipo?: string
  // Nome do perfil do remetente, já sanitizado (ATD.2); nunca vai para contatos_recebidos, eventos ou logs.
  nomePerfil?: string | null
  // Sinal booleano calculado em separarAvisosWhatsapp quando a pessoa enviou SAIR ou PARAR (COM.7).
  pedidoSaida?: boolean
}

export interface EcoMensagemWhatsapp {
  tx: TransacaoNodePg
  espacoId: string
  avisoId?: string
  telefone: string
  enviadaEm: Date
  recebidaEm: Date
  tipo?: string
}

export interface SituacaoEnvioWhatsapp {
  tx: TransacaoNodePg
  espacoId: string
  status: string
  resumoExterno: string
  referencia: string | null
  codigo: string | null
}

// O que outro bloco faz com os avisos entra por aqui, para integracoes não depender de quem o usa (COM.4, ATD.1).
export interface OuvintesAvisoWhatsapp {
  aoReceberMensagem?: (dados: MensagemRecebidaWhatsapp) => Promise<void | { reterPerfilNoAviso?: boolean }>
  aoReceberEco?: (dados: EcoMensagemWhatsapp) => Promise<void>
  aoMudarSituacao?: (dados: SituacaoEnvioWhatsapp) => Promise<void>
}

// Helpers públicos usados na nova tentativa do ATD.2 sem expor estrutura interna do webhook.
export function extrairNomePerfilDoCorpoAviso(corpo: unknown, telefone: string): string | null {
  const validado = esquemaCorpoSeparado.safeParse(corpo)
  if (!validado.success) return null
  const mudanca = validado.data.entry[0]!.changes[0]!
  if (mudanca.field !== 'messages') return null
  const nomes = extrairNomesPerfilPorTelefone(mudanca.value.contacts)
  return nomes.get(telefoneWhatsappCanonico(telefone)) ?? null
}

export function extrairTelefoneEcoDoCorpoAviso(corpo: unknown): string | null {
  const validado = esquemaCorpoSeparado.safeParse(corpo)
  if (!validado.success) return null
  const mudanca = validado.data.entry[0]!.changes[0]!
  if (mudanca.field !== 'smb_message_echoes') return null
  const eco = esquemaEcoMensagem.safeParse(mudanca.value.message_echoes?.[0])
  return eco.success && eco.data.to ? eco.data.to : null
}

export async function limparPerfilDoAvisoWhatsappNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  avisoId: string,
): Promise<void> {
  const [aviso] = await tx
    .select({ id: avisosRecebidos.id, corpo: avisosRecebidos.corpo })
    .from(avisosRecebidos)
    .where(and(eq(avisosRecebidos.id, avisoId), eq(avisosRecebidos.espacoId, espacoId)))
    .limit(1)
  if (!aviso) return
  const validado = esquemaCorpoSeparado.safeParse(aviso.corpo)
  if (!validado.success) return
  const mudanca = validado.data.entry[0]!.changes[0]!
  if (mudanca.field !== 'messages' || !mudanca.value.contacts || mudanca.value.contacts.length === 0) return
  const valorSemContacts: Record<string, unknown> = { metadata: mudanca.value.metadata }
  if (mudanca.value.messages) valorSemContacts.messages = mudanca.value.messages
  if (mudanca.value.statuses) valorSemContacts.statuses = mudanca.value.statuses
  await tx
    .update(avisosRecebidos)
    .set({
      corpo: {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: valorSemContacts }] }],
      },
    })
    .where(and(eq(avisosRecebidos.id, avisoId), eq(avisosRecebidos.espacoId, espacoId)))
}

const TIPOS_ECO_IGNORADOS = new Set(['system', 'revoke', 'edit', 'reaction'])

function interpretarTimestampMeta(timestamp: string | undefined): Date | null {
  if (!timestamp) return null
  const data = new Date(Number(timestamp) * 1000)
  return Number.isNaN(data.getTime()) ? null : data
}

// Acompanha a mensagem de teste e repassa mensagens, ecos e situações aos ouvintes.
async function processarAvisoWhatsapp(
  { tx, espacoId, aviso, tarefa }: ContextoProcessamentoWebhook,
  ouvintes: OuvintesAvisoWhatsapp,
): Promise<void> {
  const corpo = esquemaCorpoSeparado.safeParse(aviso.corpo)
  if (!corpo.success) throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')

  const mudanca = corpo.data.entry[0]!.changes[0]!
  if (mudanca.field === 'smb_message_echoes') {
    const eco = esquemaEcoMensagem.safeParse(mudanca.value.message_echoes?.[0])
    const enviadaEm = eco.success ? interpretarTimestampMeta(eco.data.timestamp) : null
    // Eco não abre janela de 24h; system, revoke, edit e reaction não contam como resposta humana; hora zero/inválida é ignorada.
    if (
      eco.success &&
      eco.data.to &&
      enviadaEm !== null &&
      enviadaEm.getTime() > 0 &&
      (!eco.data.type || !TIPOS_ECO_IGNORADOS.has(eco.data.type))
    ) {
      await ouvintes.aoReceberEco?.({
        tx,
        espacoId,
        avisoId: aviso.id,
        telefone: eco.data.to,
        enviadaEm,
        recebidaEm: aviso.recebidoEm,
        tipo: eco.data.type,
      })
    }
    return
  }

  const valor = mudanca.value

  const mensagem = esquemaMensagemSeparada.safeParse(valor.messages?.[0])
  const nomesPerfil = extrairNomesPerfilPorTelefone(valor.contacts)
  let reterPerfilNoAviso = false
  // "system" é aviso da própria Meta (troca de número, por exemplo), não mensagem da pessoa.
  if (mensagem.success && mensagem.data.from && mensagem.data.type !== 'system') {
    const podeLevarPerfil = !mensagem.data.type || !TIPOS_MENSAGEM_SEM_PERFIL.has(mensagem.data.type)
    const nomePerfil = podeLevarPerfil
      ? nomesPerfil.get(telefoneWhatsappCanonico(mensagem.data.from)) ?? null
      : null
    const resultadoMensagem = await ouvintes.aoReceberMensagem?.({
      tx,
      espacoId,
      avisoId: aviso.id,
      tarefaId: tarefa.id,
      telefone: mensagem.data.from,
      enviadaEm: interpretarTimestampMeta(mensagem.data.timestamp),
      recebidaEm: aviso.recebidoEm,
      tipo: mensagem.data.type,
      nomePerfil,
      pedidoSaida: mensagem.data.pedido_saida === true,
    })
    reterPerfilNoAviso = resultadoMensagem?.reterPerfilNoAviso === true
  }

  // Após o processamento bem-sucedido na transação, remove o nome de perfil do corpo salvo do aviso
  // para não reter dado pessoal fora das tabelas de negócio. Se a criação do interessado falhou em savepoint
  // e foi agendada em tarefa à parte, o nome permanece no aviso até essa tarefa concluir.
  if (!reterPerfilNoAviso && valor.contacts && valor.contacts.length > 0) {
    const valorSemContacts: Record<string, unknown> = { metadata: valor.metadata }
    if (valor.messages) valorSemContacts.messages = valor.messages
    if (valor.statuses) valorSemContacts.statuses = valor.statuses
    await tx
      .update(avisosRecebidos)
      .set({
        corpo: {
          object: 'whatsapp_business_account',
          entry: [{ changes: [{ field: 'messages', value: valorSemContacts }] }],
        },
      })
      .where(and(eq(avisosRecebidos.id, aviso.id), eq(avisosRecebidos.espacoId, espacoId)))
  }

  const situacao = esquemaSituacao.safeParse(valor.statuses?.[0])
  if (!situacao.success || !Object.hasOwn(AVANCOS, situacao.data.status)) return
  const { nova, de } = AVANCOS[situacao.data.status]!
  const codigo = situacao.data.errors?.[0]?.code
  const resumoExterno = await resumirIdentificadorMeta(situacao.data.id)

  await tx
    .update(conexoes)
    .set({ testeSituacao: nova, testeCodigo: nova === 'falhou' && codigo !== undefined ? String(codigo) : null })
    .where(
      and(
        eq(conexoes.espacoId, espacoId),
        eq(conexoes.testeResumo, resumoExterno),
        inArray(conexoes.testeSituacao, de),
      ),
    )

  await ouvintes.aoMudarSituacao?.({
    tx,
    espacoId,
    status: situacao.data.status,
    resumoExterno,
    referencia: situacao.data.biz_opaque_callback_data ?? null,
    codigo: codigo === undefined ? null : String(codigo),
  })
}

export function criarOrigemWebhookWhatsapp(ouvintes: OuvintesAvisoWhatsapp = {}): DefinicaoOrigemWebhook {
  return {
    nome: NOME_ORIGEM_WEBHOOK_WHATSAPP,
    // Um segredo por aplicativo da Meta, que atende todos os espaços: a assinatura é conferida antes de
    // confiar em qualquer campo do aviso, inclusive no ID do número.
    obterSegredo: (env) => env?.WHATSAPP_APP_SEGREDO?.trim() || undefined,
    obterTokenVerificacao: (env) => env?.WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO?.trim() || undefined,
    conferirAssinatura: ({ segredo, corpoBruto, headers }) =>
      conferirAssinaturaHmacSha256(segredo, corpoBruto, headers.get(CABECALHO_ASSINATURA_META)),
    separarAvisos: separarAvisosWhatsapp,
    resolverEspacos: resolverEspacosPorNumero,
    processar: (contexto) => processarAvisoWhatsapp(contexto, ouvintes),
  }
}
