import { and, eq, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { mensagens } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
): Promise<ColecoesTitular> {
  const lista = await tx
    .select({
      id: mensagens.id,
      pessoaId: mensagens.pessoaId,
      telefone: mensagens.telefone,
      modeloChave: mensagens.modeloChave,
      textoFinal: mensagens.textoFinal,
      origemBloco: mensagens.origemBloco,
      origemId: mensagens.origemId,
      canal: mensagens.canal,
      situacao: mensagens.situacao,
      preparadaEm: mensagens.preparadaEm,
      enviadaEm: mensagens.enviadaEm,
    })
    .from(mensagens)
    .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.pessoaId, pessoaId)))

  return { mensagens: lista }
}

export async function apagarDadosDaPessoa(
  tx: TransacaoNodePg,
  pessoaId: string,
  pedidoId: string,
): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'comunicacao', ${pedidoId}::uuid)`,
  )
}
