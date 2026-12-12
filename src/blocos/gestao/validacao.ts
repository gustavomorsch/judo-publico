import { z } from 'zod'
import { ehPeriodoMesValido } from '../../lib/indicadores.ts'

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
