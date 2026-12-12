import type { Indicador } from '../../indicadores/tipos.ts'
import { obterFrequenciaMediaEspacoNoBanco } from './frequencia.ts'
import { obterPercentualComPresencaNoBanco } from './pendentes.ts'

export const INDICADORES_PRESENCA: readonly Indicador[] = [
  {
    id: 'presenca.compromissos_com_presenca',
    bloco: 'presenca',
    nome: (t) => `${t('compromisso', { plural: true, maiuscula: true })} com ${t('presenca')}`,
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'equipe',
    async calcular(contexto, periodo) {
      const resultado = await obterPercentualComPresencaNoBanco(
        contexto.tx,
        contexto.espacoId,
        { inicio: periodo.inicio, fim: periodo.fim },
        contexto.agora.toISOString(),
      )
      return resultado?.percentual ?? null
    },
  },
  {
    id: 'presenca.frequencia_media',
    bloco: 'presenca',
    nome: () => 'Frequência média',
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'equipe',
    calcular(contexto, periodo) {
      return obterFrequenciaMediaEspacoNoBanco(contexto.tx, contexto.espacoId, {
        inicio: periodo.inicio,
        fim: periodo.fim,
      })
    },
  },
]
