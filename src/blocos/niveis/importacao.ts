import { eq } from 'drizzle-orm'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { registrarEventosEmLote } from '../nucleo/index.ts'
import { niveis, progressoes } from './esquema.ts'
export async function listarNiveisImportacao(tx: TransacaoNodePg, espacoId: string) {
  const resultado = await tx.select({ id: niveis.id, nome: niveis.nome }).from(niveis)
    .where(eq(niveis.espacoId, espacoId)).orderBy(niveis.ordem, niveis.id).limit(1001)
  if (resultado.length > 1000) throw new Error('IMPORTACAO_MUITOS_NIVEIS')
  return resultado
}

export async function gravarNiveisImportacao(tx: TransacaoNodePg, contexto: ContextoSessao, dados: (typeof progressoes.$inferInsert)[]) {
  if (!dados.length) return
  await tx.insert(progressoes).values(dados)
  await registrarEventosEmLote(tx, contexto, dados.map((p) => ({ tipo: 'niveis.progressao_registrada', pessoaId: p.pessoaId, alvoTipo: 'progressao', alvoId: p.id!, dados: { nivelId: p.nivelId, origem: 'importacao' } })))
}
