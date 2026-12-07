import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

let banco: BancoTeste
beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  await banco.db.execute(sql`update public.membros set papel = 'dono' where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoA}::uuid`)
  await banco.db.execute(sql`update public.membros set papel = 'equipe' where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid`)
})
afterAll(async () => { await banco?.fechar() })

async function papel(usuario: string | null, espaco: string | null) {
  return banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    if (usuario !== null) await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', ${usuario}, true)`)
    if (espaco !== null) await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${espaco}, true)`)
    await tx.execute(sql`select pg_catalog.set_config('app.papel', 'rahz', true)`)
    const resultado = await tx.execute<{ papel: string | null }>(sql`select privado.papel_atual() as papel`)
    return resultado.rows[0]?.papel
  })
}

describe('papel do vínculo no espaço ativo, com RLS real', () => {
  it('acompanha os quatro usuários e muda de dono em A para equipe em B sem aceitar app.papel', async () => {
    for (const [usuario, espaco, esperado] of [
      [DEMO_IDS.donoA, DEMO_IDS.espacoA, 'dono'],
      [DEMO_IDS.equipeA, DEMO_IDS.espacoA, 'equipe'],
      [DEMO_IDS.donoB, DEMO_IDS.espacoB, 'dono'],
      [DEMO_IDS.membroAmbos, DEMO_IDS.espacoA, 'dono'],
      [DEMO_IDS.membroAmbos, DEMO_IDS.espacoB, 'equipe'],
      [DEMO_IDS.membroAmbos, DEMO_IDS.espacoA, 'dono'],
    ] as const) expect(await papel(usuario, espaco)).toBe(esperado)
  })

  it('não concede papel sem usuário, espaço, vínculo ou UUID válido', async () => {
    for (const [usuario, espaco] of [
      [null, null], ['', ''], [DEMO_IDS.donoA, null], [null, DEMO_IDS.espacoA],
      ['invalido', DEMO_IDS.espacoA], [DEMO_IDS.donoA, 'invalido'],
      [DEMO_IDS.donoA, DEMO_IDS.espacoB],
    ] as const) expect(await papel(usuario, espaco)).toBeNull()
  })

  it('deriva rahz de vínculo fictício e deixa de conceder após a revogação', async () => {
    try {
      await banco.db.execute(sql`update public.membros set papel = 'rahz' where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid`)
      expect(await papel(DEMO_IDS.membroAmbos, DEMO_IDS.espacoB)).toBe('rahz')
      await banco.db.execute(sql`delete from public.membros where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid`)
      expect(await papel(DEMO_IDS.membroAmbos, DEMO_IDS.espacoB)).toBeNull()
    } finally {
      await banco.db.execute(sql`insert into public.membros (espaco_id, usuario_id, nome, papel)
        values (${DEMO_IDS.espacoB}::uuid, ${DEMO_IDS.membroAmbos}::uuid, 'Operador Rahz', 'equipe')
        on conflict (espaco_id, usuario_id) do update set papel = 'equipe'`)
    }
  })

  it('usa STABLE, search_path vazio, SECURITY DEFINER e execução mínima', async () => {
    const resultado = await banco.db.execute(sql`
      select p.provolatile, p.prosecdef, p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'execute') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'execute') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'execute') as sistema
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'papel_atual'
    `)
    expect(resultado.rows).toEqual([{
      provolatile: 's', prosecdef: true, proconfig: ['search_path=""'], usuario: true, auth: false, sistema: false,
    }])
  })
})
