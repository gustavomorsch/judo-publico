import { sql } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

// A função estreita confere o espaço da transação e a versão vigente, sem abrir aceites ao agendador.
export async function temAceiteMensagensNoBanco(tx: TransacaoNodePg, pessoaId: string): Promise<boolean> {
  const resultado = await tx.execute<{ tem: boolean }>(sql`select privado.tem_aceite_mensagens(${pessoaId}::uuid) as tem`)
  return resultado.rows[0]?.tem ?? false
}
