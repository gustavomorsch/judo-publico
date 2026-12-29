import { sql } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { criarTermo, listarFamiliasPendentes, listarTermos, temAceite } from '../../src/blocos/documentos/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, comTransacaoPublicaNoBanco, comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco, comTransacaoSistemaSemEspacoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

let banco: BancoTeste
const A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const E: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_B: ContextoSessao = { ...AMBOS_A, espacoId: DEMO_IDS.espacoB }
const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
const codigo = (p: Promise<unknown>) => p.then(() => 'permitiu').catch(extrairCodigoErroBanco)
afterEach(async () => { await banco?.fechar() })

it('DOC.4: quatro usuários isolam criação, consulta e filtro, com controle positivo no espaço ativo', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const criado = await criarTermo(executar, A, { titulo: 'Regulamento da escola A', texto: 'Regras do espaço A.' })
  expect(criado.ok).toBe(true)
  if (!criado.ok) return
  for (const ctx of [A, E, AMBOS_A]) {
    const termos = await listarTermos(executar, ctx)
    expect(termos.ok && termos.dados.some((t) => t.id === criado.dados.id)).toBe(true)
  }
  for (const ctx of [B, AMBOS_B, { ...A, espacoId: DEMO_IDS.espacoB }]) {
    const termos = await listarTermos(executar, ctx)
    expect(termos.ok && termos.dados.some((t) => t.id === criado.dados.id)).toBe(false)
    const lista = await listarFamiliasPendentes(executar, ctx, { termoId: criado.dados.id, agora: new Date('2026-12-24T15:00:00Z') })
    expect(lista.ok && lista.dados.familias).toEqual([])
    expect(await temAceite(executar, ctx, DEMO_IDS.maeA, 'consentimento_dados', DEMO_IDS.filhoA1)).toBe(false)
  }
  expect(await temAceite(executar, A, DEMO_IDS.maeA, 'consentimento_dados', DEMO_IDS.filhoA1)).toBe(true)
  expect(await codigo(criarTermo(executar, { ...E, papel: 'dono' }, { titulo: 'Forjado', texto: 'Equipe não pode criar.' }))).toBe('42501')
  for (const ctx of [B, AMBOS_B]) {
    expect(await codigo(executar(ctx, (tx) => tx.execute(sql`insert into public.termos (id, espaco_id, tipo, titulo, obrigatorio)
      values (gen_random_uuid(), ${DEMO_IDS.espacoA}::uuid, 'outro', 'Tentativa cruzada', true)`)))).toBe('42501')
  }
})

it('DOC.4: função de preenchimento tem apenas EXECUTE para sistema, espaço obrigatório e tipos limitados; público não amplia acesso', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const chamada = sql`select privado.acrescentar_termo_pacote(gen_random_uuid(), gen_random_uuid(), 'mensagens', 'Mensagens', 'Texto pessoal.')`
  const privilegios = await banco.db.execute<{ papel: string; executa: boolean }>(sql`
    select papel, has_function_privilege(papel, 'privado.acrescentar_termo_pacote(uuid,uuid,text,text,text)', 'EXECUTE') executa
    from unnest(array['app_usuario', 'app_publico', 'app_auth', 'app_sistema']) papel
    order by papel
  `)
  expect(privilegios.rows).toEqual([
    { papel: 'app_auth', executa: false }, { papel: 'app_publico', executa: false },
    { papel: 'app_sistema', executa: true }, { papel: 'app_usuario', executa: false },
  ])
  for (const ctx of [A, E, B, AMBOS_A, AMBOS_B]) expect(await codigo(executar(ctx, (tx) => tx.execute(chamada)))).toBe('42501')
  expect(await codigo(comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => tx.execute(chamada)))).toBe('42501')
  expect(await codigo(comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => tx.execute(chamada)))).toBe('42501')
  expect(await codigo(comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.execute(sql`
    select privado.acrescentar_termo_pacote(gen_random_uuid(), gen_random_uuid(), 'outro', 'Não pode', 'Fora do pacote.')
  `)))).toBe('42501')
  expect(await codigo(comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.execute(chamada)))).toBe('permitiu')
  const def = await banco.db.execute<{ prosecdef: boolean; proconfig: string[] }>(sql`select prosecdef, proconfig from pg_proc where oid = 'privado.acrescentar_termo_pacote(uuid,uuid,text,text,text)'::regprocedure`)
  expect(def.rows[0]).toEqual({ prosecdef: true, proconfig: ['search_path=""'] })
  const verPublico = (fn: (tx: TransacaoNodePg) => Promise<unknown>) => comTransacaoPublicaNoBanco(banco.db, { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.maeA, finalidade: 'aceite' as const }, (tx) => fn(tx as unknown as TransacaoNodePg))
  for (const tabela of ['pessoas', 'relacoes']) {
    const consulta = tabela === 'pessoas' ? sql`select id from public.pessoas` : sql`select id from public.relacoes`
    expect(await codigo(verPublico((tx) => tx.execute(consulta)))).toBe('42501')
  }
  const termos = await verPublico((tx) => tx.execute<{ espaco_id: string }>(sql`select espaco_id::text from public.termos`)) as { rows: { espaco_id: string }[] }
  expect(termos.rows).toHaveLength(4)
  expect(termos.rows.every((t) => t.espaco_id === DEMO_IDS.espacoA)).toBe(true)
})
