import { and, eq, or, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { eventos, linksAcesso } from './esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  const historico = await tx.select().from(eventos).where(and(eq(eventos.espacoId, contexto.espacoId), or(eq(eventos.pessoaId, pessoaId), eq(eventos.alvoId, pessoaId), sql`jsonb_path_exists(${eventos.dados}, '$.** ? (@ == $id)', jsonb_build_object('id', ${pessoaId}::text))`)))
  const links = await tx.select({ id: linksAcesso.id, finalidade: linksAcesso.finalidade, criadoEm: linksAcesso.criadoEm, expiraEm: linksAcesso.expiraEm, revogadoEm: linksAcesso.revogadoEm, ultimoUsoEm: linksAcesso.ultimoUsoEm }).from(linksAcesso).where(and(eq(linksAcesso.espacoId, contexto.espacoId), eq(linksAcesso.pessoaId, pessoaId)))
  const importadas = await tx.execute<{ importacao_id: string; linha: Record<string, unknown> }>(sql`select * from privado.linhas_importacao_titular(${pessoaId}::uuid)`)
  return { eventos: historico, links, linhas_importacao: importadas.rows }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'nucleo', ${pedidoId}::uuid)`)
}
