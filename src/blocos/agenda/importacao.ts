import { and, eq, isNull } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { grupos } from './esquema.ts'
export async function listarGruposImportacao(tx: TransacaoNodePg, espacoId: string) {
  const resultado = await tx.select({ id: grupos.id, nome: grupos.nome }).from(grupos)
    .where(and(eq(grupos.espacoId, espacoId), isNull(grupos.fimEm))).orderBy(grupos.nome, grupos.id).limit(1001)
  if (resultado.length > 1000) throw new Error('IMPORTACAO_MUITOS_GRUPOS')
  return resultado
}

export async function gruposParaGravacaoImportacao(tx: TransacaoNodePg, espacoId: string) {
  return tx.select({ id: grupos.id, nome: grupos.nome, localId: grupos.localId, inicioEm: grupos.inicioEm }).from(grupos)
    .where(and(eq(grupos.espacoId, espacoId), isNull(grupos.fimEm))).limit(1001)
}
