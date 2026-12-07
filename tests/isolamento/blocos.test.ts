import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { BLOCOS } from '../../src/pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

let banco: BancoTeste
beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
}, 30_000)
afterAll(async () => { await banco?.fechar() })
afterEach(async () => {
  await banco.db.execute(sql`update public.espacos set blocos_ligados = default`)
})

async function conferirRecusa(operacao: Promise<unknown>, codigo: string): Promise<void> {
  let erro: unknown
  try { await operacao } catch (capturado) { erro = capturado }
  expect(extrairCodigoErroBanco(erro)).toBe(codigo)
}

it.each([
  ['dono A', DEMO_IDS.donoA, DEMO_IDS.espacoA],
  ['equipe A', DEMO_IDS.equipeA, DEMO_IDS.espacoA],
  ['dono B', DEMO_IDS.donoB, DEMO_IDS.espacoB],
  ['dono A com B alheio', DEMO_IDS.donoA, DEMO_IDS.espacoB],
])('recusa %s mesmo com app.papel e papel do contexto forjados', async (_nome, usuarioId, espacoId) => {
  const antes = await banco.db.execute(sql`select * from public.espacos order by id`)
  await conferirRecusa(comTransacaoNoBanco(banco.db, { usuarioId, espacoId, papel: 'rahz' }, async (tx) => {
    await tx.execute(sql`select pg_catalog.set_config('app.papel', 'rahz', true)`)
    return tx.execute(sql`select privado.alterar_bloco('presenca', false)`)
  }), '42501')
  expect((await banco.db.execute(sql`select * from public.espacos order by id`)).rows).toEqual(antes.rows)
})

it.each([
  ['', ''], [DEMO_IDS.membroAmbos, ''], ['', DEMO_IDS.espacoA],
  ['invalido', DEMO_IDS.espacoA], [DEMO_IDS.membroAmbos, 'invalido'],
])('recusa contexto ausente ou malformado: usuário %s, espaço %s', async (usuario, espaco) => {
  const antes = await banco.db.execute(sql`select * from public.espacos order by id`)
  await conferirRecusa(banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', ${usuario}, true)`)
    await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${espaco}, true)`)
    return tx.execute(sql`select privado.alterar_bloco('presenca', false)`)
  }), '42501')
  expect((await banco.db.execute(sql`select * from public.espacos order by id`)).rows).toEqual(antes.rows)
})

it.each([
  ['financeiro', true], ['nucleo', false], [null, true], ['presenca', null],
] as const)('recusa parâmetro inválido (%s, %s) com 22023', async (bloco, ligado) => {
  const antes = await banco.db.execute(sql`select * from public.espacos order by id`)
  await conferirRecusa(comTransacaoNoBanco(banco.db, {
    usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz',
  }, (tx) => tx.execute(sql`select privado.alterar_bloco(${bloco}::text, ${ligado}::boolean)`)), '22023')
  expect((await banco.db.execute(sql`select * from public.espacos order by id`)).rows).toEqual(antes.rows)
})

it('membro dos dois com B ativo muda B sem tocar A e aceita manter núcleo ligado', async () => {
  const antes = await banco.db.execute(sql`select * from public.espacos where id = ${DEMO_IDS.espacoA}::uuid`)
  await comTransacaoNoBanco(banco.db, {
    usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'equipe',
  }, async (tx) => {
    await tx.execute(sql`select privado.alterar_bloco('nucleo', true)`)
    await tx.execute(sql`select privado.alterar_bloco('agenda', false)`)
    await tx.execute(sql`select privado.alterar_bloco('presenca', false)`)
  })
  expect((await banco.db.execute(sql`select * from public.espacos where id = ${DEMO_IDS.espacoA}::uuid`)).rows).toEqual(antes.rows)
  expect((await banco.db.execute(sql`select blocos_ligados from public.espacos where id = ${DEMO_IDS.espacoB}::uuid`)).rows)
    .toEqual([{ blocos_ligados: BLOCOS.filter((b) => b !== 'agenda' && b !== 'presenca') }])
})

it('revoga imediatamente o vínculo rahz removido', async () => {
  await banco.db.execute(sql`delete from public.membros where espaco_id = ${DEMO_IDS.espacoA}::uuid and usuario_id = ${DEMO_IDS.membroAmbos}::uuid`)
  try {
    await conferirRecusa(comTransacaoNoBanco(banco.db, {
      usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz',
    }, (tx) => tx.execute(sql`select privado.alterar_bloco('agenda', false)`)), '42501')
  } finally {
    await banco.db.execute(sql`insert into public.membros (espaco_id, usuario_id, nome, papel)
      values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.membroAmbos}::uuid, 'Operador Rahz', 'rahz')`)
  }
})

it.each(['privado.alterar_bloco(text,boolean)', 'privado.meus_espacos_com_pacote()'])(
  'só app_usuario executa %s, sem ganhar UPDATE geral ou por coluna em espacos', async (funcao) => {
  const funcoes = await banco.db.execute(sql`
    select p.prosecdef, p.proconfig,
      pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
      pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
      pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
      exists (select 1 from pg_catalog.aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as publico
    from pg_catalog.pg_proc p where p.oid = ${funcao}::regprocedure
  `)
  expect(funcoes.rows).toEqual([{
    prosecdef: true, proconfig: ['search_path=""'], usuario: true, auth: false, sistema: false, publico: false,
  }])
  const grants = await banco.db.execute(sql`
    select pg_catalog.has_table_privilege('app_usuario', 'public.espacos', 'UPDATE') as tabela,
      pg_catalog.has_any_column_privilege('app_usuario', 'public.espacos', 'UPDATE') as coluna
  `)
  expect(grants.rows).toEqual([{ tabela: false, coluna: false }])
  await conferirRecusa(comTransacaoNoBanco(banco.db, {
    usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz',
  }, (tx) => tx.execute(sql`update public.espacos set blocos_ligados = array['nucleo'] where id = ${DEMO_IDS.espacoA}::uuid`)), '42501')
})

it('rahz desliga e religa idempotentemente só o espaço ativo sem perder dados', async () => {
  const antes = await banco.db.execute(sql`select * from public.demo_marcacoes order by espaco_id, id`)
  const contexto = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' as const }
  for (const ligado of [false, false, true, true]) {
    const resultado = await comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(sql`
      select privado.alterar_bloco('presenca', ${ligado}) as blocos
    `))
    const esperado = ligado ? [...BLOCOS.filter((b) => b !== 'presenca'), 'presenca'] : BLOCOS.filter((b) => b !== 'presenca')
    expect(resultado.rows).toEqual([{ blocos: esperado }])
    expect((await banco.db.execute(sql`select blocos_ligados from public.espacos where id = ${DEMO_IDS.espacoB}::uuid`)).rows)
      .toEqual([{ blocos_ligados: BLOCOS }])
  }
  expect((await banco.db.execute(sql`select * from public.demo_marcacoes order by espaco_id, id`)).rows).toEqual(antes.rows)
})
