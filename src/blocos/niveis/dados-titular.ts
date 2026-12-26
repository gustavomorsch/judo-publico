import { and, eq, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { listasElegibilidadeItens, progressoes } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  return {
    progressoes: await tx.select().from(progressoes).where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.pessoaId, pessoaId))),
    itens_elegibilidade: await tx.select().from(listasElegibilidadeItens).where(and(eq(listasElegibilidadeItens.espacoId, contexto.espacoId), eq(listasElegibilidadeItens.pessoaId, pessoaId))),
  }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'niveis', ${pedidoId}::uuid)`)
}
