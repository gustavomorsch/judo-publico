import { z } from 'zod'

export const NOME_COOKIE_ESPACO_ATIVO = 'espaco_ativo'
export const DURACAO_COOKIE_ESPACO_SEGUNDOS = 60 * 60 * 24 * 30 // 30 dias, igual à sessão
export const PADRAO_UUID_ESPACO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const esquemaSelecionarEspaco = z.object({
  espacoId: z
    .string()
    .trim()
    .regex(PADRAO_UUID_ESPACO, 'Selecione um espaço válido.'),
})

export const ROTULOS_PAPEL: Record<'dono' | 'equipe' | 'rahz', string> = {
  dono: 'Dono',
  equipe: 'Equipe',
  rahz: 'Rahz',
}
