import { z } from 'zod'

export const TIPO_FILA_OBSERVACAO = 'observacao'

export const esquemaCriarObservacao = z.object({
  texto: z.string().trim().min(1, 'Escreva a observação.').max(1000, 'Use até 1.000 caracteres.'),
  saude: z.boolean(),
  compromissoId: z.uuid().nullable().optional(),
}).strict()

export const esquemaDadosFilaObservacao = z.object({
  pessoaId: z.uuid('Identificador de cadastro inválido.'),
  compromissoId: z.uuid('Identificador de compromisso inválido.'),
  texto: z.string().trim().min(1, 'Escreva a observação.').max(1000, 'Use até 1.000 caracteres.'),
  saude: z.boolean(),
}).strict()

export const esquemaPaginaObservacoes = z.object({ pagina: z.coerce.number().int().min(0).max(100000).default(0) })
export type EntradaObservacao = z.input<typeof esquemaCriarObservacao>
export type DadosFilaObservacao = z.infer<typeof esquemaDadosFilaObservacao>

export interface CompromissoObservacaoDto {
  id: string
  dia: string
  horaInicio: string
}

export interface ObservacaoDto {
  id: string
  texto: string
  saude: boolean
  autorNome: string
  criadoEm: string
  compromisso?: CompromissoObservacaoDto | null
}
export interface PaginaObservacoesDto {
  observacoes: ObservacaoDto[]
  restritas: number
  total: number
  fuso: string
  proximaPagina: number | null
}

export function formatarDiaIsoBr(diaIso: string): string {
  const [ano, mes, dia] = diaIso.split('-')
  if (!ano || !mes || !dia) return diaIso
  return `${dia}/${mes}/${ano}`
}
