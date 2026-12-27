import { z } from 'zod'

export const LIMITE_APROVACOES = 20
export const esquemaDecisaoAprovacoes = z.object({
  decisao: z.enum(['aprovar', 'descartar']),
  itens: z.array(z.object({ id: z.uuid(), revisao: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict())
    .min(1).max(LIMITE_APROVACOES).refine((itens) => new Set(itens.map((item) => item.id)).size === itens.length),
}).strict().refine(({ decisao, itens }) => decisao !== 'aprovar' || itens.every((item) => item.revisao))
export const esquemaResultadoAprovacoes = z.object({ ids: z.array(z.uuid()).min(1).max(LIMITE_APROVACOES) }).strict()
export type DecisaoAprovacoes = z.infer<typeof esquemaDecisaoAprovacoes>
export interface PreviaReceita { destinatario: string; texto: string }
export interface AprovacoesDto {
  grupos: { chave: string; nome: string; execucoes: {
    id: string; previa: PreviaReceita | null; revisao: string | null; expiraEm: string
  }[] }[]
  haMais: boolean
}
export interface DecisoesAprovacoesDto {
  aceitas: number
  falhas: number
  itens: { id: string; resultado: string }[]
}
export interface ResultadoAprovacoesDto {
  preparadas: number; falhas: number; ignoradas: number; canceladas: number; pendentes: number; aguardandoAprovacao: number
}
export function tituloAprovacoes(total: number): string {
  return `${total.toLocaleString('pt-BR')} ${total === 1 ? 'mensagem' : 'mensagens'} para aprovar`
}
