import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { DATA_INICIO_PESQUISA_SAIDA } from '../../lib/pesquisa-saida.ts'
import type { ExecutorTarefa, RotinaAgendada } from '../nucleo/index.ts'
import { prepararPesquisasSaidaNoBanco } from './pesquisa-saida.ts'
import { calcularRiscosDoEspacoNoBanco } from './servico.ts'

export const TIPO_TAREFA_CALCULAR_RISCOS = 'retencao.calcular_riscos'
export const TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA = 'retencao.preparar_pesquisas_saida'

// Rotina diária (RET.2). Segue o bloco presenca: sem registro de presença não há sinal para calcular.
export const rotinaCalcularRiscos: RotinaAgendada = {
  nome: TIPO_TAREFA_CALCULAR_RISCOS,
  bloco: 'presenca',
  quando: 'diaria',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_CALCULAR_RISCOS,
      chaveIdempotencia: `${TIPO_TAREFA_CALCULAR_RISCOS}:${ctx.dataLocal}`,
      dados: { dataLocal: ctx.dataLocal },
    },
  ],
}

// Rotina diária (RET.3): prepara a pesquisa de saída 2 dias após o encerramento (a partir da ativação do recurso).
export const rotinaPrepararPesquisasSaida: RotinaAgendada = {
  nome: TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA,
  bloco: 'pessoas',
  quando: 'diaria',
  criarTarefas: (ctx) => {
    if (ctx.dataLocal < DATA_INICIO_PESQUISA_SAIDA) return []
    return [
      {
        tipo: TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA,
        chaveIdempotencia: `${TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA}:${ctx.dataLocal}`,
        dados: { dataLocal: ctx.dataLocal },
      },
    ]
  },
}

export const executarCalcularRiscos: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await calcularRiscosDoEspacoNoBanco(tx, tarefa.espacoId, { agora })
}

export const executarPrepararPesquisasSaida: ExecutorTarefa = async ({ tx, tarefa, agora, origemUrl }) => {
  const dataLocal =
    typeof tarefa.dados?.dataLocal === 'string' && ehDataIsoValida(tarefa.dados.dataLocal)
      ? tarefa.dados.dataLocal
      : undefined
  await prepararPesquisasSaidaNoBanco(tx, tarefa.espacoId, {
    agora,
    dataReferencia: dataLocal,
    origemUrl,
  })
}

export const ROTINAS_RETENCAO: ReadonlyArray<RotinaAgendada> = [
  rotinaCalcularRiscos,
  rotinaPrepararPesquisasSaida,
]

export const EXECUTORES_RETENCAO: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_CALCULAR_RISCOS]: executarCalcularRiscos,
  [TIPO_TAREFA_PREPARAR_PESQUISAS_SAIDA]: executarPrepararPesquisasSaida,
}
