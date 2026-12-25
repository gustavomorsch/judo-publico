import { sql } from 'drizzle-orm'
import { obterPacote } from '../../pacotes/index.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, type ExecutorTarefa, type RotinaAgendada } from '../nucleo/index.ts'
import { lerConfiguracaoDocumentosPacote } from './config.ts'

export const TIPO_TAREFA_COMPLETAR_TERMOS = 'documentos.completar_termos_doc4'

export async function acrescentarTermosDoPacote(tx: TransacaoNodePg, espacoId: string): Promise<void> {
  const res = await tx.execute<{ pacote_id: string }>(sql`
    select pacote_id from public.espacos where id = ${espacoId}::uuid
  `)
  const pacote = res.rows[0] ? obterPacote(res.rows[0].pacote_id) : null
  const config = pacote ? lerConfiguracaoDocumentosPacote(pacote) : null
  for (const termo of config?.termos ?? []) {
    if (!['mensagens', 'uso_imagem', 'viagem'].includes(termo.tipo)) continue
    await tx.execute(sql`select privado.acrescentar_termo_pacote(
      ${gerarId()}::uuid, ${gerarId()}::uuid, ${termo.tipo}, ${termo.titulo}, ${termo.texto}
    )`)
  }
}

export const ROTINAS_DOCUMENTOS: readonly RotinaAgendada[] = [{
  nome: TIPO_TAREFA_COMPLETAR_TERMOS,
  bloco: 'documentos',
  quando: 'hora',
  criarTarefas: () => [{
    tipo: TIPO_TAREFA_COMPLETAR_TERMOS,
    chaveIdempotencia: TIPO_TAREFA_COMPLETAR_TERMOS,
    dados: {},
  }],
}]

export const EXECUTORES_DOCUMENTOS: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_COMPLETAR_TERMOS]: async ({ tx, tarefa }) => acrescentarTermosDoPacote(tx, tarefa.espacoId),
}
