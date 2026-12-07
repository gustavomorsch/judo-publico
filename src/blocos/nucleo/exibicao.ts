import { and, eq, inArray } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, membros } from './esquema.ts'

// Só para composição dentro da transação autenticada, sem expor outros dados dos membros.
export async function lerExibicaoEspacoNoBanco(tx: TransacaoNodePg, espacoId: string, usuarios: readonly string[]) {
  const [espaco] = await tx.select({ fuso: espacos.fuso }).from(espacos).where(eq(espacos.id, espacoId)).limit(1)
  if (!espaco) throw new Error('CONTEXTO_INVALIDO')
  const autores = usuarios.length === 0 ? [] : await tx.select({ id: membros.usuarioId, nome: membros.nome }).from(membros)
    .where(and(eq(membros.espacoId, espacoId), inArray(membros.usuarioId, [...new Set(usuarios)]))).limit(20)
  return { fuso: espaco.fuso, nomes: new Map(autores.map((a) => [a.id, a.nome])) }
}
