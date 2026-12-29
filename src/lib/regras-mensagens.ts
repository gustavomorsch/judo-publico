import { z } from 'zod'

export const esquemaRegrasMensagens = z.object({
  silencioInicio: z.number({ error: 'Informe um horário válido.' }).int('Informe um horário em minutos inteiros.').min(0, 'Informe um horário válido.').max(1439, 'Informe um horário válido.'),
  silencioFim: z.number({ error: 'Informe um horário válido.' }).int('Informe um horário em minutos inteiros.').min(0, 'Informe um horário válido.').max(1439, 'Informe um horário válido.'),
  limiteSemanalMensagens: z.number({ error: 'Informe o limite semanal.' }).int('Informe um limite inteiro.').min(1, 'O limite semanal deve ser de 1 a 100.').max(100, 'O limite semanal deve ser de 1 a 100.'),
}).strict().refine((r) => r.silencioInicio !== r.silencioFim, { message: 'Informe horários diferentes para o início e o fim do silêncio.' })
export type RegrasMensagens = z.infer<typeof esquemaRegrasMensagens>
export type DecisaoEnvio =
  | { decisao: 'pode'; excedeuLimite: boolean }
  | { decisao: 'agendar'; para: string; motivo: string }
  | { decisao: 'so_assistido'; motivo: string }
  | { decisao: 'bloqueado'; motivo: string; codigo?: 'PESSOA_SAIU' | 'LIMITE_SEMANAL' }
