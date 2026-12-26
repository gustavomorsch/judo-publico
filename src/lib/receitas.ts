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
}

export interface ReceitaEspacoDto {
  chave: string
  nome: string
  descricao: string
  disponivel: boolean
  ligada: boolean
  modo: 'aprovacao' | 'automatico'
  parametros: Record<string, number>
  campos: readonly CampoParametroReceita[]
}

export interface RespostaReceitasEspacoDto {
  receitas: ReceitaEspacoDto[]
}

export const esquemaAjusteReceita = z.object({
  ligada: z.boolean(),
  modo: z.enum(['aprovacao', 'automatico']),
  parametros: z.record(z.string(), z.unknown()),
}).strict()
export type AjusteReceita = z.infer<typeof esquemaAjusteReceita>

// Um único contrato para gravar, ler o valor salvo e executar. Não converte strings nem aceita extras.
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

export function lerParametrosReceita(
  campos: readonly CampoParametroReceita[],
  parametros: unknown = parametrosPadraoReceita(campos),
): Record<string, number> {
  return esquemaParametrosReceita(campos).parse(parametros)
}
