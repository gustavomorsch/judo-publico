import { z } from 'zod'
import {
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  type FormaContratoEquipe,
  type FuncaoContratoEquipe,
} from '../../lib/equipe.ts'
import { analisarDataCalendario } from '../pessoas/index.ts'

const esquemaEmail = z.string().email('Informe um e-mail válido.')

const textoOpcionalNulo = (maximo: number, mensagem: string) =>
  z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return null
      const limpo = valor.trim()
      if (!limpo) return null
      if (limpo.length > maximo) {
        ctx.addIssue({ code: 'custom', message: mensagem })
        return z.NEVER
      }
      return limpo
    })

const dataIsoOpcional = (mensagem: string) =>
  z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return undefined
      const limpo = valor.trim()
      if (!limpo) return undefined
      if (!analisarDataCalendario(limpo)) {
        ctx.addIssue({ code: 'custom', message: mensagem })
        return z.NEVER
      }
      return limpo
    })

export const esquemaConfiguracaoEquipePacote = z.object({
  funcoes: z.array(z.enum(FUNCOES_CONTRATO_EQUIPE)).min(1),
  formas: z.array(z.enum(FORMAS_CONTRATO_EQUIPE)).min(1),
})

export type ConfiguracaoEquipePacote = {
  readonly funcoes: readonly FuncaoContratoEquipe[]
  readonly formas: readonly FormaContratoEquipe[]
}

export const esquemaParametroIdContrato = z.object({
  id: z.string().uuid('Identificador de contrato inválido.'),
})

export const esquemaCadastrarEquipe = z.object({
  pessoaId: z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return null
      const limpo = valor.trim()
      if (!limpo) return null
      if (!z.string().uuid().safeParse(limpo).success) {
        ctx.addIssue({ code: 'custom', message: 'Identificador de pessoa inválido.' })
        return z.NEVER
      }
      return limpo
    }),
  nome: z
    .string()
    .trim()
    .min(1, 'Informe o nome.')
    .max(200, 'O nome pode ter no máximo 200 caracteres.'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Informe o e-mail de acesso.')
    .max(254, 'O e-mail pode ter no máximo 254 caracteres.')
    .refine((valor) => esquemaEmail.safeParse(valor).success, {
      message: 'Informe um e-mail válido.',
    }),
  telefone: textoOpcionalNulo(40, 'Informe um telefone válido.'),
  funcao: z.enum(FUNCOES_CONTRATO_EQUIPE, { message: 'Selecione uma função válida.' }),
  forma: z.enum(FORMAS_CONTRATO_EQUIPE, { message: 'Selecione uma forma de contratação válida.' }),
  inicioEm: dataIsoOpcional('Informe uma data de início válida.'),
})

export const esquemaEncerrarContratoEquipe = z.object({
  fimEm: dataIsoOpcional('Informe uma data de encerramento válida.'),
})

export type DadosCadastrarEquipe = z.infer<typeof esquemaCadastrarEquipe>
export type DadosEncerrarContratoEquipe = z.infer<typeof esquemaEncerrarContratoEquipe>
