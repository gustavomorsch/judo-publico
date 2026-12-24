import { and, eq, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { riscos, riscosFinanceiros } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
): Promise<ColecoesTitular> {
  const listaRiscos = await tx
    .select()
    .from(riscos)
    .where(and(eq(riscos.espacoId, contexto.espacoId), eq(riscos.pessoaId, pessoaId)))
  const listaFinanceiros = await tx
    .select()
    .from(riscosFinanceiros)
    .where(and(eq(riscosFinanceiros.espacoId, contexto.espacoId), eq(riscosFinanceiros.pessoaId, pessoaId)))
  return { riscos: listaRiscos, riscos_financeiros: listaFinanceiros }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'retencao', ${pedidoId}::uuid)`,
  )
}
