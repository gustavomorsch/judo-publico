import { z } from 'zod'
import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { ehPeriodoMesValido } from '../../lib/indicadores.ts'
import { LIMITE_MAX_VALOR_META, LIMITE_MIN_VALOR_META } from '../../lib/metas.ts'

export const esquemaConsultaIndicadoresQuery = z
  .object({
    periodo: z
      .string()
      .trim()
      .refine(ehPeriodoMesValido, 'Informe um período válido no formato AAAA-MM.')
      .optional(),
  })
  .strict()

export type DadosConsultaIndicadoresQuery = z.infer<typeof esquemaConsultaIndicadoresQuery>

const PADRAO_INDICADOR_ID = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/

export const esquemaParametroIdMeta = z
  .object({
    id: z.string().trim().uuid('Identificador de meta inválido.'),
  })
  .strict()

export const esquemaCriarMeta = z
  .object({
    indicadorId: z
      .string()
      .trim()
      .min(3, 'Escolha um indicador do catálogo.')
      .max(120, 'Identificador de indicador inválido.')
      .regex(PADRAO_INDICADOR_ID, 'Identificador de indicador inválido.'),
    valorAlvo: z
      .number({ message: 'Informe um valor alvo válido.' })
      .int('O valor alvo precisa ser um número inteiro.')
      .min(LIMITE_MIN_VALOR_META, 'O valor alvo não pode ser negativo.')
      .max(LIMITE_MAX_VALOR_META, 'O valor alvo ultrapassa o limite permitido.'),
    inicio: z
      .string()
      .trim()
      .refine(ehDataIsoValida, 'Informe uma data inicial válida no formato AAAA-MM-DD.')
      .optional(),
    fim: z
      .string()
      .trim()
      .refine(ehDataIsoValida, 'Informe um prazo válido no formato AAAA-MM-DD.'),
  })
  .strict()

export type DadosCriarMeta = z.infer<typeof esquemaCriarMeta>

export const esquemaAtualizarMeta = z
  .object({
    valorAlvo: z
      .number({ message: 'Informe um valor alvo válido.' })
      .int('O valor alvo precisa ser um número inteiro.')
      .min(LIMITE_MIN_VALOR_META, 'O valor alvo não pode ser negativo.')
      .max(LIMITE_MAX_VALOR_META, 'O valor alvo ultrapassa o limite permitido.')
      .optional(),
    fim: z
      .string()
      .trim()
      .refine(ehDataIsoValida, 'Informe um prazo válido no formato AAAA-MM-DD.')
      .optional(),
    ativa: z.boolean().optional(),
  })
  .strict()
  .refine(
    (dados) => dados.valorAlvo !== undefined || dados.fim !== undefined || dados.ativa !== undefined,
    { message: 'Informe ao menos um campo para atualizar a meta.' },
  )

export type DadosAtualizarMeta = z.infer<typeof esquemaAtualizarMeta>
