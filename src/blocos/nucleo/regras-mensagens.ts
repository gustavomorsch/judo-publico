import { eq, sql } from 'drizzle-orm'
import type { RegrasMensagens } from '../../lib/regras-mensagens.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos } from './esquema.ts'

export async function lerRegrasMensagensNoBanco(tx: TransacaoNodePg, espacoId: string) {
  const [config] = await tx.select({ fuso: espacos.fuso, silencioInicio: espacos.silencioInicio,
    silencioFim: espacos.silencioFim, limiteSemanalMensagens: espacos.limiteSemanalMensagens })
    .from(espacos).where(eq(espacos.id, espacoId)).limit(1)
  return config ?? null
}
export async function salvarRegrasMensagensNoBanco(tx: TransacaoNodePg, contexto: ContextoSessao, regras: RegrasMensagens) {
  await tx.execute(sql`select privado.salvar_regras_mensagens(${regras.silencioInicio}::smallint, ${regras.silencioFim}::smallint, ${regras.limiteSemanalMensagens}::smallint)`)
  return lerRegrasMensagensNoBanco(tx, contexto.espacoId)
}
