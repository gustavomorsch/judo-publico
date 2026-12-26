import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { avaliacoes, pedidosAvaliacao } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
): Promise<ColecoesTitular> {
  const pedidos = await tx
    .select({
      id: pedidosAvaliacao.id,
      espacoId: pedidosAvaliacao.espacoId,
      pessoaId: pedidosAvaliacao.pessoaId,
      motivo: pedidosAvaliacao.motivo,
      canal: pedidosAvaliacao.canal,
      linkId: pedidosAvaliacao.linkId,
      enviadoEm: pedidosAvaliacao.enviadoEm,
      criadoEm: pedidosAvaliacao.criadoEm,
      atualizadoEm: pedidosAvaliacao.atualizadoEm,
    })
    .from(pedidosAvaliacao)
    .where(and(eq(pedidosAvaliacao.espacoId, contexto.espacoId), eq(pedidosAvaliacao.pessoaId, pessoaId)))

  const pedidoIds = pedidos.map((item) => item.id)
  const filtroAvaliacao =
    pedidoIds.length > 0
      ? or(eq(avaliacoes.pessoaId, pessoaId), inArray(avaliacoes.pedidoId, pedidoIds))
      : eq(avaliacoes.pessoaId, pessoaId)

  // Exclui cliqueTokenHash da exportação LGPD por ser segredo técnico interno.
  const avaliacoesPessoa = await tx
    .select({
      id: avaliacoes.id,
      espacoId: avaliacoes.espacoId,
      pedidoId: avaliacoes.pedidoId,
      pessoaId: avaliacoes.pessoaId,
      nota: avaliacoes.nota,
      comentario: avaliacoes.comentario,
      clicouGoogle: avaliacoes.clicouGoogle,
      clicouGoogleEm: avaliacoes.clicouGoogleEm,
      respondidoEm: avaliacoes.respondidoEm,
      criadoEm: avaliacoes.criadoEm,
      atualizadoEm: avaliacoes.atualizadoEm,
    })
    .from(avaliacoes)
    .where(and(eq(avaliacoes.espacoId, contexto.espacoId), filtroAvaliacao))

  return {
    pedidos_avaliacao: pedidos,
    avaliacoes: avaliacoesPessoa,
  }
}

export async function apagarDadosDaPessoa(
  tx: TransacaoNodePg,
  pessoaId: string,
  pedidoId: string,
): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'reputacao', ${pedidoId}::uuid)`,
  )
}
