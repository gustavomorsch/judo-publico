import { z } from 'zod'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { FuncaoTradutorTermos } from './dicionario.ts'

export interface CampoParametroReceita {
  readonly chave: string
  readonly rotulo: string
  readonly minimo: number
  readonly maximo: number
  readonly padrao: number
}

// Catálogo não é definição executável: disponibilidade só muda quando a ação completa existir.
export interface ReceitaPacote {
  readonly chave: string
  readonly nome: (t: FuncaoTradutorTermos) => string
  readonly descricao: (t: FuncaoTradutorTermos) => string
  readonly disponivel: boolean
  readonly blocosNecessarios: readonly BlocoId[]
  readonly campos: readonly CampoParametroReceita[]
  readonly envioEmMassa?: boolean
}

export interface ReceitaEspacoDto {
  chave: string
  nome: string
  descricao: string
  disponivel: boolean
  ligada: boolean
  modo: 'aprovacao' | 'automatico'
  parametros: Record<string, unknown>
  revisaoParametros?: Record<string, string>
  campos: readonly CampoParametroReceita[]
  exigeConfirmacaoAutomatico?: boolean
}

export interface RespostaReceitasEspacoDto {
  receitas: ReceitaEspacoDto[]
}

export const esquemaAjusteReceita = z.object({
  ligada: z.boolean(),
  modo: z.enum(['aprovacao', 'automatico']),
  parametros: z.record(z.string(), z.unknown()),
  confirmarAutomatico: z.literal(true).optional(),
}).strict()
export type AjusteReceita = z.infer<typeof esquemaAjusteReceita>

// PATCH é estrito: exige os campos atuais, não converte strings nem aceita extras.
export function esquemaParametrosReceita(campos: readonly CampoParametroReceita[]) {
  const forma: Record<string, z.ZodNumber> = {}
  for (const campo of campos) {
    forma[campo.chave] = z.number().int().min(campo.minimo).max(campo.maximo)
  }
  return z.object(forma).strict()
}

export function parametrosPadraoReceita(campos: readonly CampoParametroReceita[]): Record<string, number> {
  return Object.fromEntries(campos.map((campo) => [campo.chave, campo.padrao]))
}

// A projeção usa apenas os campos atuais, completa ausências e preserva valores incompatíveis.
// Não modifica o objeto salvo nem limita valores silenciosamente.
export function parametrosAtuaisReceita(
  campos: readonly CampoParametroReceita[],
  parametros: Record<string, unknown> = {},
): Record<string, unknown> {
  return Object.fromEntries(campos.map((campo) => [
    campo.chave, Object.hasOwn(parametros, campo.chave) ? parametros[campo.chave] : campo.padrao,
  ]))
}

export function avaliarParametrosReceita(
  campos: readonly CampoParametroReceita[],
  parametros?: Record<string, unknown>,
): Pick<ReceitaEspacoDto, 'parametros' | 'revisaoParametros'> {
  const atuais = parametrosAtuaisReceita(campos, parametros)
  const validacao = esquemaParametrosReceita(campos).safeParse(atuais)
  if (validacao.success) return { parametros: validacao.data }
  const revisaoParametros: Record<string, string> = {}
  for (const campo of campos) {
    if (validacao.error.issues.some((erro) => erro.path[0] === campo.chave)) {
      revisaoParametros[campo.chave] = `Informe um número inteiro de ${campo.minimo} a ${campo.maximo}.`
    }
  }
  return { parametros: atuais, revisaoParametros }
}

// No motor, valores incompatíveis ainda falham. Campos novos ou retirados não interrompem a receita.
export function lerParametrosReceita(
  campos: readonly CampoParametroReceita[],
  parametros?: Record<string, unknown>,
): Record<string, number> {
  return esquemaParametrosReceita(campos).parse(parametrosAtuaisReceita(campos, parametros))
}
