import { and, eq, or, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { aceites } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  return { aceites: await tx.select().from(aceites).where(and(eq(aceites.espacoId, contexto.espacoId), or(eq(aceites.emNomeDe, pessoaId), eq(aceites.aceitoPor, pessoaId)))) }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'documentos', ${pedidoId}::uuid)`)
}
