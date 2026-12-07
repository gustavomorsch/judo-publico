import type { ExecutorTarefa, RotinaAgendada } from '../nucleo/index.ts'
import { gerarCompromissosNoBanco, JANELA_GERACAO_DIAS } from './compromissos.ts'

export const TIPO_TAREFA_GERAR_COMPROMISSOS = 'agenda.gerar_compromissos'

// Rotina diária (AGD.4): garante os compromissos dos próximos 14 dias de cada grupo ativo do espaço.
export const rotinaGerarCompromissos: RotinaAgendada = {
  nome: TIPO_TAREFA_GERAR_COMPROMISSOS,
  bloco: 'agenda',
  quando: 'diaria',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_GERAR_COMPROMISSOS,
      chaveIdempotencia: `${TIPO_TAREFA_GERAR_COMPROMISSOS}:${ctx.dataLocal}`,
      dados: {
        dataLocal: ctx.dataLocal,
        dias: JANELA_GERACAO_DIAS,
      },
    },
  ],
}

export const executarGerarCompromissos: ExecutorTarefa = async ({ tx, tarefa, agora }) => {
  await gerarCompromissosNoBanco(tx, {
    espacoId: tarefa.espacoId,
    agora,
  })
}

export const ROTINAS_AGENDA: ReadonlyArray<RotinaAgendada> = [rotinaGerarCompromissos]

export const EXECUTORES_AGENDA: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_GERAR_COMPROMISSOS]: executarGerarCompromissos,
}
