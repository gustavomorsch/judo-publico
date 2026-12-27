import { z } from 'zod'
import { SITUACOES_CONTATO_RECEBIDO, TIPOS_RECONHECIDOS_CONTATO } from '../../lib/atendimento.ts'

export const LIMITE_PADRAO_CONTATOS = 20
export const LIMITE_MAXIMO_CONTATOS = 50

export const esquemaListarContatosRecebidos = z
  .object({
    pagina: z.coerce.number().int().min(0).max(1000).default(0),
    limite: z.coerce.number().int().min(1).max(LIMITE_MAXIMO_CONTATOS).default(LIMITE_PADRAO_CONTATOS),
    situacao: z.enum(SITUACOES_CONTATO_RECEBIDO).optional(),
    tipo: z.enum(TIPOS_RECONHECIDOS_CONTATO).optional(),
  })
  .strict()

export type FiltrosListarContatosRecebidos = z.infer<typeof esquemaListarContatosRecebidos>
