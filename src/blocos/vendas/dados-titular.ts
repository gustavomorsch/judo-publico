import { and, eq, inArray, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { oportunidades } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  // A mesma regra da prévia e da exclusão: viraram o cadastro da pessoa ou têm o telefone dela.
  const linhas = await tx
    .select()
    .from(oportunidades)
    .where(
      and(
        eq(oportunidades.espacoId, contexto.espacoId),
        inArray(oportunidades.id, sql`(select privado.oportunidades_titular(${pessoaId}::uuid))`),
      ),
    )
  return { oportunidades: linhas }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'vendas', ${pedidoId}::uuid)`)
}
