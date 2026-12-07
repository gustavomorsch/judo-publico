import { z } from 'zod'
const dia = z.iso.date('Informe uma data válida.')
export const esquemaAlocacao = z.object({
  pessoaId: z.uuid(), grupoId: z.uuid(), papel: z.enum(['titular', 'auxiliar']),
  inicioEm: dia, fimEm: dia.nullable().default(null),
}).strict().refine((d) => !d.fimEm || d.fimEm >= d.inicioEm, { path: ['fimEm'], message: 'O fim não pode ser antes do início.' })
export const esquemaFimAlocacao = z.object({ fimEm: dia }).strict()
export interface AlocacaoDto {
 id: string; pessoaId: string; grupoId: string; nome: string; grupoNome: string;
 papel: 'titular' | 'auxiliar'; inicioEm: string; fimEm: string | null
}
export function alocacaoVigente(a: AlocacaoDto, hoje: string): boolean {
 return a.inicioEm <= hoje && (!a.fimEm || a.fimEm > hoje)
}
