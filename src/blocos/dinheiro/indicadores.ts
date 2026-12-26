import type { Indicador } from '../../indicadores/tipos.ts'
import { calcularPercentualInteiro, obterProximoMesIso } from '../../lib/indicadores.ts'
import {
  obterContagemPagosAteVencimentoNoBanco,
  obterRecebidoNoMesNoBanco,
  obterTotalEmAbertoNoBanco,
} from './cobrancas.ts'

export const INDICADORES_DINHEIRO: readonly Indicador[] = [
  {
    id: 'dinheiro.recebido',
    bloco: 'dinheiro',
    nome: () => 'Recebido',
    unidade: 'centavos',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    calcular(contexto, periodo) {
      return obterRecebidoNoMesNoBanco(
        contexto.tx,
        contexto.espacoId,
        periodo.inicio,
        periodo.proximoMes,
        contexto.fuso,
      )
    },
  },
  {
    id: 'dinheiro.em_atraso',
    bloco: 'dinheiro',
    nome: () => 'Em atraso',
    unidade: 'centavos',
    sentidoBom: 'descer',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const resumo = await obterTotalEmAbertoNoBanco(contexto.tx, contexto.espacoId, {
        dataReferencia: periodo.dataReferencia,
      })
      return resumo.totalEmAtrasoCentavos
    },
  },
  {
    id: 'dinheiro.pagos_ate_vencimento',
    bloco: 'dinheiro',
    nome: () => 'Pagos até o vencimento',
    unidade: 'percentual',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const contagem = await obterContagemPagosAteVencimentoNoBanco(
        contexto.tx,
        contexto.espacoId,
        periodo.inicio,
        obterProximoMesIso(periodo.mes),
        periodo.dataReferencia,
        contexto.fuso,
      )
      return calcularPercentualInteiro(contagem.pagasNoPrazo, contagem.total)
    },
  },
]
