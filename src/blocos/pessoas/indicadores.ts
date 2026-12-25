import type { Indicador } from '../../indicadores/tipos.ts'
import { listarMovimentacoesNoBanco } from './movimentacoes.ts'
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
  // Entradas e saídas exigem o histórico inteiro da pessoa: a equipe, que só vê os seus grupos (EQP.2),
  // contaria uma troca de grupo como saída (GES.3).
  {
    id: 'pessoas.entradas',
    bloco: 'pessoas',
    nome: (t) => `Entradas de ${t('cliente', { plural: true })}`,
    unidade: 'numero',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const { entradas } = await listarMovimentacoesNoBanco(contexto.tx, contexto.espacoId, {
        inicio: periodo.inicio,
        fim: periodo.dataReferencia,
      })
      return entradas.length
    },
  },
  {
    id: 'pessoas.saidas',
    bloco: 'pessoas',
    nome: (t) => `Saídas de ${t('cliente', { plural: true })}`,
    unidade: 'numero',
    sentidoBom: 'descer',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const { saidas } = await listarMovimentacoesNoBanco(contexto.tx, contexto.espacoId, {
        inicio: periodo.inicio,
        fim: periodo.dataReferencia,
      })
      return saidas.length
    },
  },
]
