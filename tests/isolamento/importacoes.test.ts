import { afterAll, beforeAll, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { comTransacaoNoBanco } from '../../src/servidor/transacao.ts'
import { sql } from 'drizzle-orm'

let banco: BancoTeste
beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 30_000)
afterAll(async () => { await banco?.fechar() })
it('isola importações para quatro usuários, nega equipe e sessão ausente', async () => {
  const cenarios = [
    { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' as const, esperado: 1 },
    { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' as const, esperado: 0 },
    { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' as const, esperado: 1 },
    { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' as const, esperado: 1 },
  ]
  for (const { esperado, ...contexto } of cenarios) {
    const resultado = await comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute<{ espaco_id: string }>(sql`select espaco_id from public.importacoes`))
    expect(resultado.rows).toHaveLength(esperado)
    expect(resultado.rows.every((r) => r.espaco_id === contexto.espacoId)).toBe(true)
  }
  await banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    expect((await tx.execute(sql`select * from public.importacoes`)).rows).toEqual([])
  })
})
it('impede troca de espaço por gatilho e FK composta de criador de outro espaço', async () => {
  await expect(banco.pglite.query('update public.importacoes set espaco_id = $1 where espaco_id = $2', [DEMO_IDS.espacoB, DEMO_IDS.espacoA])).rejects.toMatchObject({ code: '42501' })
  await expect(banco.pglite.query("insert into public.importacoes (id, espaco_id, criado_por, arquivo, linhas, situacao, resumo) values (gen_random_uuid(), $1, $2, 'modelo.xlsx', '[]', 'previa', '{}')", [DEMO_IDS.espacoA, DEMO_IDS.donoB])).rejects.toMatchObject({ code: '23503' })
})
