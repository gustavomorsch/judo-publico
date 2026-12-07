import { z } from 'zod'

export const CODIGO_SEGUNDO_FATOR_NECESSARIO = 'SEGUNDO_FATOR_NECESSARIO'
export const MENSAGEM_SEGUNDO_FATOR_NECESSARIO =
  'Configure e confirme o segundo fator para continuar.'
export const MENSAGEM_LIMITE_SEGUNDO_FATOR =
  'Muitas tentativas de verificação. Aguarde antes de tentar novamente.'

export const esquemaCodigoTotp = z
  .string({ error: 'Informe o código de 6 dígitos do aplicativo.' })
  .trim()
  .regex(/^\d{6}$/, 'Informe o código de 6 dígitos do aplicativo.')

export const esquemaCodigoRecuperacao = z
  .string({ error: 'Informe um código de recuperação válido.' })
  .trim()
  .min(5, 'Informe um código de recuperação válido.')
  .max(64, 'Informe um código de recuperação válido.')

export const esquemaConfirmarSegundoFator = z
  .object({
    codigo: esquemaCodigoTotp,
  })
  .strict()

export const esquemaVerificarSegundoFatorLogin = z.discriminatedUnion('tipo', [
  z
    .object({
      tipo: z.literal('totp'),
      codigo: esquemaCodigoTotp,
    })
    .strict(),
  z
    .object({
      tipo: z.literal('recuperacao'),
      codigo: esquemaCodigoRecuperacao,
    })
    .strict(),
])

export const esquemaGerenciarSegundoFator = z
  .object({
    codigo: esquemaCodigoTotp,
  })
  .strict()

export interface EstadoSegundoFatorDto {
  ativo: boolean
  verificadoNestaSessao: boolean
  obrigatorio: boolean
  codigosRecuperacaoRestantes: number
}

export interface InicioSegundoFatorDto {
  totpURI: string
  chaveManual: string
  codigosRecuperacao: string[]
}

export type EntradaConfirmarSegundoFator = z.infer<typeof esquemaConfirmarSegundoFator>
export type EntradaVerificarSegundoFatorLogin = z.infer<typeof esquemaVerificarSegundoFatorLogin>
export type EntradaGerenciarSegundoFator = z.infer<typeof esquemaGerenciarSegundoFator>
