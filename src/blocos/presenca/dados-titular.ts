import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { presencas, presencasLigacoes } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  const ligadas = await tx
    .select({ presencaId: presencasLigacoes.presencaId })
    .from(presencasLigacoes)
    .where(and(eq(presencasLigacoes.espacoId, contexto.espacoId), eq(presencasLigacoes.pessoaId, pessoaId)))
  const idsLigados = ligadas.map((l) => l.presencaId)
  const condicao =
    idsLigados.length > 0
      ? and(
          eq(presencas.espacoId, contexto.espacoId),
          or(eq(presencas.pessoaId, pessoaId), inArray(presencas.id, idsLigados)),
        )
      : and(eq(presencas.espacoId, contexto.espacoId), eq(presencas.pessoaId, pessoaId))
  return { presencas: await tx.select().from(presencas).where(condicao) }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'presenca', ${pedidoId}::uuid)`)
}
