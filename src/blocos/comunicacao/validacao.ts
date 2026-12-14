import { z } from 'zod'
import {
  LIMITE_TEXTO_MODELO,
  LIMITE_TITULO_MODELO,
  PADRAO_CHAVE_MODELO,
} from '../../lib/comunicacao.ts'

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

export type EntradaSalvarModelo = z.input<typeof esquemaSalvarModelo>
