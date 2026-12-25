import type { ExecutorTarefa, RotinaAgendada } from '../nucleo/index.ts'
import { calcularRiscosDoEspacoNoBanco } from './servico.ts'

export const TIPO_TAREFA_CALCULAR_RISCOS = 'retencao.calcular_riscos'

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

export const executarCalcularRiscos: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await calcularRiscosDoEspacoNoBanco(tx, tarefa.espacoId, { agora })
}

export const ROTINAS_RETENCAO: ReadonlyArray<RotinaAgendada> = [rotinaCalcularRiscos]

export const EXECUTORES_RETENCAO: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_CALCULAR_RISCOS]: executarCalcularRiscos,
}
