import type { Indicador } from '../../indicadores/tipos.ts'
import { obterPercentualSugestoesAceitasNoBanco } from './elegibilidade.ts'

export const INDICADORES_NIVEIS: readonly Indicador[] = [
  {
    id: 'niveis.sugestoes_aceitas',
    bloco: 'niveis',
    nome: (t) => `Sugestões aceitas para ${t('avaliacao_progressao')}`,
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    calcular(contexto, periodo) {
      return obterPercentualSugestoesAceitasNoBanco(contexto.tx, contexto.espacoId, periodo)
    },
  },
]
