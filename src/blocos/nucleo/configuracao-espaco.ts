import { eq } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos } from './esquema.ts'

// Metadados do espaço ativo sob a mesma RLS, inclusive para as tarefas do sistema.
export async function lerConfiguracaoEspacoNoBanco(tx: TransacaoNodePg, espacoId: string) {
  const [espaco] = await tx.select({ pacoteId: espacos.pacoteId, fuso: espacos.fuso, blocosLigados: espacos.blocosLigados })
    .from(espacos).where(eq(espacos.id, espacoId)).limit(1)
  if (!espaco) throw new Error('Espaço ativo não encontrado na transação.')
  return espaco
}
