import { and, eq, inArray } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { mensagens } from './esquema.ts'

// Porta de leitura em lote, sem telefone ou conteúdo da mensagem.
export async function listarMensagensDoRegistroNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  ids: readonly string[],
) {
  if (ids.length === 0) return []
  return tx.select({
    id: mensagens.id, pessoaId: mensagens.pessoaId,
    situacao: mensagens.situacao, canal: mensagens.canal, falhaCodigo: mensagens.falhaCodigo,
  }).from(mensagens).where(and(eq(mensagens.espacoId, espacoId), inArray(mensagens.id, [...new Set(ids)])))
}
