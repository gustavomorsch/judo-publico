import { eq, sql } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos } from './esquema.ts'

// Metadados do espaço ativo sob a mesma RLS, inclusive para as tarefas do sistema.
export async function lerConfiguracaoEspacoNoBanco(tx: TransacaoNodePg, espacoId: string) {
  const [espaco] = await tx.select({ pacoteId: espacos.pacoteId, fuso: espacos.fuso, blocosLigados: espacos.blocosLigados })
    .from(espacos).where(eq(espacos.id, espacoId)).limit(1)
  if (!espaco) throw new Error('Espaço ativo não encontrado na transação.')
  return espaco
}

export interface LocalizacaoEspaco {
  uf: string | null
  municipioIbge: string | null
}

export async function lerLocalizacaoEspacoNoBanco(tx: TransacaoNodePg, espacoId: string): Promise<LocalizacaoEspaco> {
  const [espaco] = await tx.select({ uf: espacos.uf, municipioIbge: espacos.municipioIbge })
    .from(espacos).where(eq(espacos.id, espacoId)).limit(1)
  if (!espaco) throw new Error('Espaço ativo não encontrado na transação.')
  return espaco
}

// Grava no espaço ativo da transação, só como dono ou rahz: espacos não aceita UPDATE de app_usuario.
export async function definirLocalizacaoEspacoNoBanco(
  tx: TransacaoNodePg, { uf, municipioIbge }: LocalizacaoEspaco,
): Promise<void> {
  await tx.execute(sql`select privado.definir_localizacao_espaco(${uf}::text, ${municipioIbge}::text)`)
}
