import { sql } from 'drizzle-orm'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

// Usado exclusivamente pela demonstração, depois da autorização de dono e ambiente.
export async function obterResponsavelDemoNoBanco(tx: TransacaoNodePg, espacoId: string) {
  const res = await tx.execute<{ id: string; nome: string }>(sql`
    select p.id::text, p.nome from public.pessoas p
    where p.espaco_id = ${espacoId}::uuid
      and exists (select 1 from public.relacoes r where r.espaco_id = p.espaco_id and r.relacionada_id = p.id)
    order by p.nome, p.id limit 1
  `)
  return res.rows[0] ?? null
}
