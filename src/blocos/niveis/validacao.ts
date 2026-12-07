import { z } from 'zod'
import { ORIGENS_PROGRESSAO } from '../../lib/niveis.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/
const PADRAO_ESCALA = /^[a-z][a-z0-9_]{0,59}$/
const PADRAO_COR = /^#[0-9a-f]{6}$/
// Teto de níveis por escala: protege a reordenação e o gancho de criação contra listas fora de proporção.
export const LIMITE_NIVEIS_POR_ESCALA = 100

function ehDataCalendarioValida(texto: string): boolean {
  if (!PADRAO_DATA_ISO.test(texto)) return false
  const [ano, mes, dia] = texto.split('-').map(Number)
  if (!ano || !mes || !dia) return false
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  return data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia
}

const esquemaId = (mensagem: string) => z.string().trim().regex(PADRAO_UUID, mensagem)

export const esquemaEscala = z.string().trim().regex(PADRAO_ESCALA, 'Escala inválida.')

// Configuração que o pacote traz em configuracao.niveis: conferida na criação do espaço e no teste do pacote.
export const esquemaConfiguracaoNiveisPacote = z
  .object({
    escala: esquemaEscala,
    niveis: z
      .array(
        z
          .object({
            nome: z.string().trim().min(1).max(200),
            cor: z.union([z.null(), z.string().regex(PADRAO_COR)]),
          })
          .strict(),
      )
      .min(1)
      .max(LIMITE_NIVEIS_POR_ESCALA),
  })
  .strict()
export type ConfiguracaoNiveisPacote = z.infer<typeof esquemaConfiguracaoNiveisPacote>

export const esquemaParametroIdNivel = z.object({
  id: esquemaId('Identificador de nível inválido.'),
})

export const esquemaListarNiveis = z.object({
  incluirInativos: z
    .enum(['true', 'false'])
    .optional()
    .transform((valor) => valor === 'true'),
})

export const esquemaAtualizarNivel = z
  .object({
    ativo: z.boolean({ error: 'Informe se o nível fica ativo.' }),
  })
  .strict()
export type EntradaAtualizarNivel = z.input<typeof esquemaAtualizarNivel>

export const esquemaReordenarNiveis = z
  .object({
    escala: esquemaEscala,
    ids: z
      .array(esquemaId('Identificador de nível inválido.'))
      .min(1, 'Informe a ordem dos níveis.')
      .max(LIMITE_NIVEIS_POR_ESCALA, 'Lista de níveis grande demais.')
      .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
        message: 'A lista não pode repetir nível.',
      }),
  })
  .strict()
export type EntradaReordenarNiveis = z.input<typeof esquemaReordenarNiveis>

const esquemaObservacao = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return null
    const limpo = valor.trim()
    if (limpo.length === 0) return null
    if (limpo.length > 500) {
      ctx.addIssue({ code: 'custom', message: 'A observação pode ter no máximo 500 caracteres.' })
      return z.NEVER
    }
    return limpo
  })

export const esquemaRegistrarProgressao = z
  .object({
    pessoaId: esquemaId('Identificador de pessoa inválido.'),
    nivelId: esquemaId('Identificador de nível inválido.'),
    concedidaEm: z
      .string()
      .trim()
      .refine(ehDataCalendarioValida, 'Informe uma data válida no formato AAAA-MM-DD.'),
    origem: z.enum(ORIGENS_PROGRESSAO, { error: 'Origem inválida.' }),
    // Sem valor, quem concedeu é quem registra; null só faz sentido na importação (quem concedeu é desconhecido).
    concedidaPor: z.union([z.null(), esquemaId('Identificador de quem concedeu inválido.')]).optional(),
    observacao: esquemaObservacao,
  })
  .strict()
export type EntradaRegistrarProgressao = z.input<typeof esquemaRegistrarProgressao>
