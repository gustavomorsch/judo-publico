import type { Indicador } from '../../indicadores/tipos.ts'
import { contarPessoasAtivasNoBanco } from './vinculos.ts'

export const INDICADORES_PESSOAS: readonly Indicador[] = [
  {
    id: 'pessoas.clientes_ativos',
    bloco: 'pessoas',
    nome: (t) => `${t('cliente', { plural: true, maiuscula: true })} ativos`,
    unidade: 'numero',
    sentidoBom: 'subir',
    papelMinimo: 'equipe',
    calcular(contexto, periodo) {
      return contarPessoasAtivasNoBanco(contexto.tx, contexto.espacoId, periodo.dataReferencia)
    },
  },
]
