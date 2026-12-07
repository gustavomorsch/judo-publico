import type { FrequenciaGrupoDto, FrequenciaPessoaRespostaDto } from '../../src/lib/frequencia.ts'

const PESSOA_ID = '019a0000-0000-7000-8000-000000000205'
const PERIODO_MES = { inicio: '2026-11-01', fim: '2026-11-30' }
const PERIODO_ANTERIOR = { inicio: '2026-08-01', fim: '2026-10-31' }

export const FREQUENCIA_PESSOA_PIOR_CASO: Record<
  'vazio' | 'um' | 'pior' | 'muitos',
  FrequenciaPessoaRespostaDto
> = {
  vazio: {
    pessoaId: PESSOA_ID,
    periodo: PERIODO_MES,
    presencas: 0,
    realizadas: 0,
    justificadas: 0,
    faltas: 0,
    percentual: null,
    ausenciasSeguidas: 0,
    mediaTresMesesAnteriores: {
      ...PERIODO_ANTERIOR,
      presencas: 0,
      realizadas: 0,
      justificadas: 0,
      faltas: 0,
      percentual: null,
    },
  },
  um: {
    pessoaId: PESSOA_ID,
    periodo: PERIODO_MES,
    presencas: 0,
    realizadas: 1,
    justificadas: 1,
    faltas: 0,
    percentual: 0,
    ausenciasSeguidas: 1,
    mediaTresMesesAnteriores: {
      ...PERIODO_ANTERIOR,
      presencas: 1,
      realizadas: 1,
      justificadas: 0,
      faltas: 0,
      percentual: 100,
    },
  },
  pior: {
    pessoaId: PESSOA_ID,
    periodo: PERIODO_MES,
    presencas: 7,
    realizadas: 8,
    justificadas: 1,
    faltas: 0,
    percentual: 88,
    ausenciasSeguidas: 2,
    mediaTresMesesAnteriores: {
      ...PERIODO_ANTERIOR,
      presencas: 21,
      realizadas: 24,
      justificadas: 1,
      faltas: 2,
      percentual: 88,
    },
  },
  muitos: {
    pessoaId: PESSOA_ID,
    periodo: PERIODO_MES,
    presencas: 1284,
    realizadas: 1500,
    justificadas: 1000,
    faltas: 12,
    percentual: 86,
    ausenciasSeguidas: 1000,
    mediaTresMesesAnteriores: {
      ...PERIODO_ANTERIOR,
      presencas: 3850,
      realizadas: 4500,
      justificadas: 250,
      faltas: 400,
      percentual: 86,
    },
  },
}

export const FREQUENCIA_GRUPOS_PIOR_CASO: Record<
  'vazio' | 'um' | 'pior' | 'muitos',
  FrequenciaGrupoDto[]
> = {
  vazio: [],
  um: [
    {
      grupoId: 'g-infantil',
      periodo: PERIODO_MES,
      presencas: 1,
      realizadas: 1,
      justificadas: 0,
      faltas: 0,
      percentual: 100,
      compromissosRealizados: 1,
    },
  ],
  pior: [
    {
      grupoId: 'g-infantil',
      periodo: PERIODO_MES,
      presencas: 7,
      realizadas: 8,
      justificadas: 1,
      faltas: 0,
      percentual: 88,
      compromissosRealizados: 8,
    },
    {
      grupoId: 'g-juvenil',
      periodo: PERIODO_MES,
      presencas: 0,
      realizadas: 0,
      justificadas: 0,
      faltas: 0,
      percentual: null,
      compromissosRealizados: 0,
    },
    {
      grupoId: 'g-cedo',
      periodo: PERIODO_MES,
      presencas: 0,
      realizadas: 5,
      justificadas: 0,
      faltas: 5,
      percentual: 0,
      compromissosRealizados: 5,
    },
  ],
  muitos: Array.from({ length: 100 }, (_, indice) => ({
    grupoId: `g-${indice}`,
    periodo: PERIODO_MES,
    presencas: 880,
    realizadas: 1000,
    justificadas: 50,
    faltas: 70,
    percentual: 88,
    compromissosRealizados: 30,
  })),
}
