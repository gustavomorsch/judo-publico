import { sql } from 'drizzle-orm'
import { ehDataIsoValida } from '../../lib/campos-extras.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEventosEmLote, type ExecutorTarefa, type RotinaAgendada } from '../nucleo/index.ts'
import { TIPOS_EVENTO_VENDAS } from './eventos.ts'

export const TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS = 'vendas.encerrar_experimentais'

// Rotina diária (VND.1): na madrugada, fecha as experimentais dos dias que já terminaram no fuso do espaço.
// Segue o bloco presenca: sem a lista de presença não há como dizer quem veio.
export const rotinaEncerrarExperimentais: RotinaAgendada = {
  nome: TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS,
  bloco: 'presenca',
  quando: 'diaria',
  criarTarefas: (ctx) => [
    {
      tipo: TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS,
      chaveIdempotencia: `${TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS}:${ctx.dataLocal}`,
      dados: { dataLocal: ctx.dataLocal },
    },
  ],
}

// Quem tinha experimental antes de "hoje", numa aula com a lista feita, e não veio passa para "não compareceu".
export async function encerrarExperimentaisNoBanco(tx: TransacaoNodePg, espacoId: string, hoje: string): Promise<number> {
  const res = await tx.execute<{ oportunidade_id: string; compromisso_id: string }>(
    sql`select oportunidade_id::text, compromisso_id::text from privado.encerrar_experimentais_do_dia(${hoje}::date)`,
  )
  await registrarEventosEmLote(
    tx,
    { espacoId },
    res.rows.map((linha) => ({
      tipo: TIPOS_EVENTO_VENDAS.naoCompareceu,
      alvoTipo: 'oportunidade',
      alvoId: linha.oportunidade_id,
      dados: { compromissoId: linha.compromisso_id },
    })),
  )
  return res.rows.length
}

export const executarEncerrarExperimentais: ExecutorTarefa = async ({ tx, tarefa }) => {
  const dataLocal = tarefa.dados?.dataLocal
  if (typeof dataLocal !== 'string' || !ehDataIsoValida(dataLocal)) throw new Error('DATA_LOCAL_INVALIDA')
  await encerrarExperimentaisNoBanco(tx, tarefa.espacoId, dataLocal)
}

export const ROTINAS_VENDAS: ReadonlyArray<RotinaAgendada> = [rotinaEncerrarExperimentais]

export const EXECUTORES_VENDAS: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_ENCERRAR_EXPERIMENTAIS]: executarEncerrarExperimentais,
}
