import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import type { ExecutorTarefa, RotinaAgendada } from '../nucleo/index.ts'
import { prepararCampanhaAvaliacoesNoBanco } from './campanha.ts'

export const TIPO_TAREFA_CAMPANHA_AVALIACOES = 'reputacao.campanha_avaliacoes'

// Rotina semanal de segunda-feira no fuso do espaço (REP.4): prepara até 15 ex-clientes com telefone na fila assistida.
export const rotinaCampanhaAvaliacoes: RotinaAgendada = {
  nome: TIPO_TAREFA_CAMPANHA_AVALIACOES,
  bloco: 'pessoas',
  quando: 'segunda',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_CAMPANHA_AVALIACOES,
      chaveIdempotencia: `${TIPO_TAREFA_CAMPANHA_AVALIACOES}:${ctx.dataLocal}`,
      dados: { dataLocal: ctx.dataLocal },
    },
  ],
}

export const executarCampanhaAvaliacoes: ExecutorTarefa = async ({
  tx,
  tarefa,
  agora,
  origemUrl,
}) => {
  const dataLocal =
    typeof tarefa.dados?.dataLocal === 'string' && ehDataIsoValida(tarefa.dados.dataLocal)
      ? tarefa.dados.dataLocal
      : undefined
  await prepararCampanhaAvaliacoesNoBanco(tx, tarefa.espacoId, {
    agora,
    dataReferencia: dataLocal,
    origemUrl,
  })
}

export const ROTINAS_REPUTACAO: ReadonlyArray<RotinaAgendada> = [rotinaCampanhaAvaliacoes]

export const EXECUTORES_REPUTACAO: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_CAMPANHA_AVALIACOES]: executarCampanhaAvaliacoes,
}
