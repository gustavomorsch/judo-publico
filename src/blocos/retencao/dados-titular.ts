import { and, eq, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { respostasSaida } from './esquema-pesquisa-saida.ts'
import { riscos, riscosFinanceiros } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
  opcoes: { incluirRiscos?: boolean; incluirRespostasSaida?: boolean } = {},
): Promise<ColecoesTitular> {
  const incluirRiscos = opcoes.incluirRiscos ?? true
  const incluirRespostasSaida = opcoes.incluirRespostasSaida ?? true
  const resultado: ColecoesTitular = {}
  if (incluirRiscos) {
    resultado.riscos = await tx
      .select()
      .from(riscos)
      .where(and(eq(riscos.espacoId, contexto.espacoId), eq(riscos.pessoaId, pessoaId)))
    resultado.riscos_financeiros = await tx
      .select()
      .from(riscosFinanceiros)
      .where(and(eq(riscosFinanceiros.espacoId, contexto.espacoId), eq(riscosFinanceiros.pessoaId, pessoaId)))
  }
  if (incluirRespostasSaida) {
    resultado.respostas_saida = await tx
      .select()
      .from(respostasSaida)
      .where(and(eq(respostasSaida.espacoId, contexto.espacoId), eq(respostasSaida.pessoaId, pessoaId)))
  }
  return resultado
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'retencao', ${pedidoId}::uuid)`,
  )
}
