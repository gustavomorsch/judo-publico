import { and, eq, or, sql } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { pessoas, relacoes, vinculos } from './esquema.ts'
import { observacoes, leiturasSaude } from './observacoes-esquema.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  const filtro = and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, pessoaId))
  const cadastro = await tx.select().from(pessoas).where(filtro)
  const familia = await tx.select().from(relacoes).where(and(eq(relacoes.espacoId, contexto.espacoId), or(eq(relacoes.pessoaId, pessoaId), eq(relacoes.relacionadaId, pessoaId))))
  const periodos = await tx.select().from(vinculos).where(and(eq(vinculos.espacoId, contexto.espacoId), eq(vinculos.pessoaId, pessoaId)))
  const notas = await tx.select().from(observacoes).where(and(eq(observacoes.espacoId, contexto.espacoId), eq(observacoes.pessoaId, pessoaId)))
  const leituras = await tx.select({ id: leiturasSaude.id, observacaoId: leiturasSaude.observacaoId, leitorId: leiturasSaude.leitorId, lidoEm: leiturasSaude.lidoEm }).from(leiturasSaude).innerJoin(observacoes, and(eq(observacoes.espacoId, leiturasSaude.espacoId), eq(observacoes.id, leiturasSaude.observacaoId))).where(and(eq(observacoes.espacoId, contexto.espacoId), eq(observacoes.pessoaId, pessoaId)))
  const saude = notas.filter((nota) => nota.saude)
  if (saude.length) await tx.insert(leiturasSaude).values(saude.map((nota) => ({ espacoId: contexto.espacoId, observacaoId: nota.id, leitorId: contexto.usuarioId })))
  return { cadastro, relacoes: familia, vinculos: periodos, observacoes: notas, leituras_saude: leituras }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'pessoas', ${pedidoId}::uuid)`)
}
