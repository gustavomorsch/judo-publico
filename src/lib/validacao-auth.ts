import { z } from 'zod'

export const MENSAGEM_ENVIO_CODIGO = 'Se este e-mail tiver acesso, enviamos um código'
export const MENSAGEM_LIMITE_LOGIN = 'Muitas tentativas. Tente de novo em 1 hora'

export const esquemaPedirCodigo = z
  .object({
    email: z
      .string({ error: 'Informe um e-mail válido.' })
      .trim()
      .toLowerCase()
      .email('Informe um e-mail válido.')
      .max(254, 'E-mail muito longo.'),
  })
  .strict()

export const esquemaVerificarCodigo = z
  .object({
    email: z
      .string({ error: 'Informe um e-mail válido.' })
      .trim()
      .toLowerCase()
      .email('Informe um e-mail válido.')
      .max(254, 'E-mail muito longo.'),
    codigo: z
      .string({ error: 'Informe o código de 6 dígitos.' })
      .trim()
      .regex(/^\d{6}$/, 'Informe o código de 6 dígitos.'),
  })
  .strict()

export type EntradaPedirCodigo = z.infer<typeof esquemaPedirCodigo>
export type EntradaVerificarCodigo = z.infer<typeof esquemaVerificarCodigo>
