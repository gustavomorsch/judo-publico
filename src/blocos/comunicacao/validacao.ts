import { z } from 'zod'
import {
  LIMITE_CHAVE_IDEMPOTENCIA_MENSAGEM,
  LIMITE_TEXTO_MENSAGEM,
  LIMITE_TEXTO_MODELO,
  LIMITE_TITULO_MODELO,
  PADRAO_CHAVE_MODELO,
  PADRAO_ORIGEM_BLOCO_MENSAGEM,
  VARIAVEIS_MODELO_MENSAGEM,
} from '../../lib/comunicacao.ts'
import { TIPOS_PREFERENCIA_ENVIO } from '../../lib/preferencias-envio.ts'

export const esquemaChaveModelo = z
  .string()
  .trim()
  .regex(PADRAO_CHAVE_MODELO, 'Chave de modelo inválida.')

export const esquemaSalvarModelo = z
  .object({
    texto: z
      .string({ error: 'Escreva o texto do modelo.' })
      .trim()
      .min(1, 'Escreva o texto do modelo.')
      .max(LIMITE_TEXTO_MODELO, `O texto pode ter no máximo ${LIMITE_TEXTO_MODELO} caracteres.`),
    titulo: z
      .string({ error: 'Informe um título válido.' })
      .trim()
      .min(1, 'Informe o título do modelo.')
      .max(LIMITE_TITULO_MODELO, `O título pode ter no máximo ${LIMITE_TITULO_MODELO} caracteres.`)
      .optional(),
  })
  .strict()

export const esquemaIdMensagem = z.string().uuid('Identificador de mensagem inválido.')

const esquemaVariaveis = z
  .partialRecord(z.enum(VARIAVEIS_MODELO_MENSAGEM), z.string().max(1_000))
  .optional()

export const esquemaPrepararMensagem = z
  .object({
    pessoaId: z.string().uuid('Pessoa inválida.'),
    modelo: esquemaChaveModelo,
    variaveis: esquemaVariaveis,
    origem: z
      .object({
        bloco: z
          .string({ error: 'Informe o bloco de origem.' })
          .trim()
          .regex(PADRAO_ORIGEM_BLOCO_MENSAGEM, 'Bloco de origem inválido.'),
        id: z.string().uuid('Identificador de origem inválido.').nullable().optional(),
      })
      .strict(),
    chave: z
      .string({ error: 'Informe a chave de idempotência.' })
      .trim()
      .min(1, 'Informe a chave de idempotência.')
      .max(
        LIMITE_CHAVE_IDEMPOTENCIA_MENSAGEM,
        `A chave pode ter no máximo ${LIMITE_CHAVE_IDEMPOTENCIA_MENSAGEM} caracteres.`,
      ),
  })
  .strict()

export const esquemaListarMensagens = z
  .object({
    situacao: z.enum(['preparada', 'enviada', 'todas']).default('preparada'),
    origem: z
      .string()
      .trim()
      .regex(PADRAO_ORIGEM_BLOCO_MENSAGEM, 'Filtro de origem inválido.')
      .optional(),
    limite: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict()

export const esquemaAtualizarTextoMensagem = z
  .object({
    textoFinal: z
      .string({ error: 'Escreva o texto da mensagem.' })
      .trim()
      .min(1, 'Escreva o texto da mensagem.')
      .max(LIMITE_TEXTO_MENSAGEM, `O texto pode ter no máximo ${LIMITE_TEXTO_MENSAGEM} caracteres.`),
  })
  .strict()

export const esquemaMarcarMensagemEnviada = z
  .object({
    urgente: z.boolean().optional(),
    confirmarSaida: z.boolean().optional(),
    textoFinal: z
      .string({ error: 'Escreva o texto da mensagem.' })
      .trim()
      .min(1, 'Escreva o texto da mensagem.')
      .max(LIMITE_TEXTO_MENSAGEM, `O texto pode ter no máximo ${LIMITE_TEXTO_MENSAGEM} caracteres.`)
      .optional(),
  })
  .strict()

export const esquemaIdPessoaPreferencia = z.string().uuid('Identificador de pessoa inválido.')

export const esquemaAtualizarPreferenciaEnvio = z
  .object({
    tipo: z.enum(TIPOS_PREFERENCIA_ENVIO, { error: 'Tipo de preferência inválido.' }),
    recebe: z.boolean({ error: 'Informe se a pessoa deseja receber este tipo de mensagem.' }),
  })
  .strict()

export const esquemaPrepararDemoMensagens = z
  .object({
    lote: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{1,40}$/, 'Identificador de lote inválido.')
      .optional(),
  })
  .strict()

export type EntradaSalvarModelo = z.input<typeof esquemaSalvarModelo>
export type EntradaPrepararMensagem = z.input<typeof esquemaPrepararMensagem>
export type FiltrosListarMensagens = z.input<typeof esquemaListarMensagens>
export type EntradaAtualizarTextoMensagem = z.input<typeof esquemaAtualizarTextoMensagem>
export type EntradaMarcarMensagemEnviada = z.input<typeof esquemaMarcarMensagemEnviada>
export type EntradaAtualizarPreferenciaEnvio = z.input<typeof esquemaAtualizarPreferenciaEnvio>
export type EntradaPrepararDemoMensagens = z.input<typeof esquemaPrepararDemoMensagens>
