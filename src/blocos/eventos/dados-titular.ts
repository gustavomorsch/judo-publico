import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { eventosEspaco, inscricoes } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  return {
    // Com o nome e a data do evento: só o identificador não diria nada a quem pediu os dados.
    inscricoes: await tx
      .select({ ...getTableColumns(inscricoes), eventoNome: eventosEspaco.nome, eventoData: eventosEspaco.data })
      .from(inscricoes)
      .innerJoin(eventosEspaco, and(eq(eventosEspaco.espacoId, inscricoes.espacoId), eq(eventosEspaco.id, inscricoes.eventoId)))
      .where(and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.pessoaId, pessoaId))),
  }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'eventos', ${pedidoId}::uuid)`)
}
