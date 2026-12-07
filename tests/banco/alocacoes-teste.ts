import { sql } from 'drizzle-orm'
import { DEMO_IDS as D } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import type { BancoTeste } from './preparar.ts'

// Cenários antigos de leitura pela equipe agora precisam declarar o vínculo com o grupo alocado.
export async function vincularPessoasAlocadas(banco: BancoTeste, ids: string[]) {
 for (const id of ids) await banco.db.execute(sql`
  insert into public.vinculos(id,espaco_id,pessoa_id,grupo_id,local_id,inicio_em)
  values (${gerarId()}::uuid,${D.espacoA}::uuid,${id}::uuid,${D.grupoA}::uuid,${D.localColegioX}::uuid,'2026-01-01')`)
}
