import { and, eq, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { alocacoes, contratosEquipe } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  return {
    contratos_equipe: await tx.select().from(contratosEquipe).where(and(eq(contratosEquipe.espacoId, contexto.espacoId), eq(contratosEquipe.pessoaId, pessoaId))),
    alocacoes: await tx.select().from(alocacoes).where(and(eq(alocacoes.espacoId, contexto.espacoId), eq(alocacoes.pessoaId, pessoaId))),
  }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'equipe', ${pedidoId}::uuid)`)
}
