import { z } from 'zod'
import type { ConteudoEnvioMeta } from '../../../lib/whatsapp.ts'

// Único lugar que fixa a versão da Graph API da Meta.
export const VERSAO_GRAPH_API = 'v25.0'
const BASE_GRAPH_API = `https://graph.facebook.com/${VERSAO_GRAPH_API}`
const TEMPO_LIMITE_MS = 10_000

export type BuscarGraph = (url: string, init: RequestInit) => Promise<Response>

export type ResultadoGraph<T> = { ok: true; dados: T } | { ok: false; codigo: string; status?: number }

const esquemaErro = z.object({ error: z.object({ code: z.number().int().nonnegative() }) })
const esquemaNumeros = z.object({
  data: z.array(z.object({ id: z.string(), display_phone_number: z.string().trim().min(1).max(40) })),
})
const esquemaEnvio = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) })

const buscarPadrao: BuscarGraph = (url, init) => fetch(url, init)

// O texto do erro da Meta nunca sai daqui: pode trazer telefone. Só o código segue adiante.
async function pedirGraph<T>(
  buscar: BuscarGraph,
  caminho: string,
  token: string,
  esquema: z.ZodType<T>,
  corpo?: Record<string, unknown>,
): Promise<ResultadoGraph<T>> {
  let resposta: Response
  let json: unknown
  try {
    resposta = await buscar(`${BASE_GRAPH_API}/${caminho}`, {
      method: corpo ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(corpo ? { 'Content-Type': 'application/json' } : {}),
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    })
    json = await resposta.json().catch((erro: unknown) => {
      if (erro instanceof SyntaxError) return null
      throw erro
    })
  } catch {
    return { ok: false, codigo: 'SEM_RESPOSTA' }
  }

  const erro = esquemaErro.safeParse(json)
  if (erro.success) return { ok: false, codigo: String(erro.data.error.code), status: resposta.status }
  if (!resposta.ok) return { ok: false, codigo: `HTTP_${resposta.status}`, status: resposta.status }
  const validado = esquema.safeParse(json)
  return validado.success ? { ok: true, dados: validado.data } : { ok: false, codigo: 'RESPOSTA_INVALIDA' }
}

// Confere de uma vez o token, a conta e se o número pertence a ela.
export async function conferirNumeroNaMeta(
  dados: { contaId: string; numeroId: string; token: string },
  buscar: BuscarGraph = buscarPadrao,
): Promise<ResultadoGraph<{ numeroExibicao: string }>> {
  const resultado = await pedirGraph(
    buscar,
    `${dados.contaId}/phone_numbers?fields=id,display_phone_number&limit=100`,
    dados.token,
    esquemaNumeros,
  )
  if (!resultado.ok) return resultado
  const numero = resultado.dados.data.find((item) => item.id === dados.numeroId)
  return numero
    ? { ok: true, dados: { numeroExibicao: numero.display_phone_number } }
    : { ok: false, codigo: 'NUMERO_FORA_DA_CONTA' }
}

// A referência volta nos avisos de situação (biz_opaque_callback_data): deve ser só um ID interno.
export async function enviarMensagemNaMeta(
  dados: { numeroId: string; token: string; destinoE164: string; conteudo: ConteudoEnvioMeta; referencia?: string },
  buscar: BuscarGraph = buscarPadrao,
): Promise<ResultadoGraph<{ identificador: string }>> {
  const { conteudo } = dados
  const resultado = await pedirGraph(buscar, `${dados.numeroId}/messages`, dados.token, esquemaEnvio, {
    messaging_product: 'whatsapp',
    // Sempre com o +: sem ele, a Meta põe na frente o código do país de quem envia.
    to: `+${dados.destinoE164.replace(/\D/g, '')}`,
    ...(conteudo.tipo === 'modelo'
      ? { type: 'template', template: { name: conteudo.nome, language: { code: conteudo.idioma } } }
      : { type: 'text', text: { body: conteudo.texto } }),
    ...(dados.referencia ? { biz_opaque_callback_data: dados.referencia } : {}),
  })
  if (!resultado.ok) return resultado
  return { ok: true, dados: { identificador: resultado.dados.messages[0]!.id } }
}
