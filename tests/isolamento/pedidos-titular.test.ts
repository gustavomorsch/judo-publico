import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'
let banco: BancoTeste
beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) })
afterAll(async () => { await banco?.fechar() })
async function negar(acao: () => Promise<unknown>, codigo = '42501') {
  let erro: unknown
  try { await acao() } catch (e) { erro = e }
  expect(erro).toBeDefined()
  expect(extrairCodigoErroBanco(erro)).toBe(codigo)
}
it('quatro usuários e espaço ativo isolam pedidos e funções, inclusive contexto sem usuário', async () => {
  for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.equipeA, CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoA, CENARIO_DEMO.membroAmbosAtivoB]) {
    const linhas = await comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute<{ espaco_id: string }>(sql`select espaco_id from public.pedidos_titular`))
    expect(linhas.rows).toEqual(contexto.papel === 'dono' ? [{ espaco_id: contexto.espacoId }] : [])
    const alvo = contexto.espacoId === DEMO_IDS.espacoA ? DEMO_IDS.filhoB1 : DEMO_IDS.filhoA1
    if (contexto.papel === 'dono') {
      const resultado = await comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(sql`select privado.previa_titular(${alvo}::uuid) as previa`))
      expect(resultado.rows).toEqual([{ previa: null }])
    } else {
      await negar(() => comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(sql`select privado.previa_titular(${DEMO_IDS.filhoA1}::uuid)`)))
      await negar(() => comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(sql`select privado.apagar_dados_titular_bloco(${DEMO_IDS.filhoA1}::uuid, 'pessoas', ${gerarId()}::uuid)`)))
    }
  }
  await banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    expect((await tx.execute(sql`select id from public.pedidos_titular`)).rows).toEqual([])
  })
  await negar(() => banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    return tx.execute(sql`select privado.previa_titular(${DEMO_IDS.filhoA1}::uuid)`)
  }))
})
it('pedido só aceita contagens, carimba autor/data reais e não permite editar, apagar ou trocar espaço', async () => {
  const dono = CENARIO_DEMO.donoA
  await comTransacaoNoBanco(banco.db, dono, async (tx) => {
    const inserido = await tx.execute<{ feito_por: string; feito_em: string }>(sql`insert into public.pedidos_titular (id, espaco_id, tipo, feito_por, feito_em, resumo) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, 'exportacao', ${DEMO_IDS.donoB}::uuid, '2000-01-01', '{"cadastro":1}') returning feito_por, feito_em`)
    expect(inserido.rows[0]!.feito_por).toBe(dono.usuarioId)
    expect(new Date(inserido.rows[0]!.feito_em).getFullYear()).toBeGreaterThan(2000)
  })
  for (const resumo of ['{"nome":1}', '{"cadastro":"Pessoa sintética"}', '{"cadastro":-1}', '{"cadastro":1.5}']) {
    await negar(() => comTransacaoNoBanco(banco.db, dono, (tx) => tx.execute(sql`insert into public.pedidos_titular (id, espaco_id, tipo, feito_por, resumo) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, 'exportacao', ${dono.usuarioId}::uuid, ${resumo}::jsonb)`)), '23514')
  }
  for (const comando of [sql`update public.pedidos_titular set espaco_id = ${DEMO_IDS.espacoB}::uuid`, sql`delete from public.pedidos_titular`]) {
    await negar(() => comTransacaoNoBanco(banco.db, dono, (tx) => tx.execute(comando)))
  }
  for (const contexto of [CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoB]) {
    await negar(() => comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(sql`insert into public.pedidos_titular (id, espaco_id, tipo, feito_por, resumo) values (${gerarId()}::uuid, ${contexto.espacoId}::uuid, 'exportacao', ${contexto.usuarioId}::uuid, '{}')`)))
  }
})
it('bloqueia exclusão parcial sem confirmação e pedido auditável, sem conceder UPDATE geral de eventos', async () => {
  await negar(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`select privado.apagar_dados_titular_bloco(${DEMO_IDS.filhoA1}::uuid, 'pessoas', ${gerarId()}::uuid)`)))
  await negar(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`update public.eventos set dados = '{}'`)))
  const permissoes = await banco.pglite.query(`select p.proname, p.proconfig, has_function_privilege('app_publico', p.oid, 'EXECUTE') as publico, has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema, has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'privado' and p.proname in ('espaco_titular','previa_titular','apagar_dados_titular_bloco','linhas_importacao_titular')`)
  expect(permissoes.rows).toHaveLength(4)
  for (const p of permissoes.rows) expect(p).toMatchObject({ proconfig: ['search_path=""'], publico: false, sistema: false, auth: false })
})
