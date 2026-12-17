import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/index.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { aoCriarEspacoDinheiro, inicializarCategoriasNoBanco } from './config.ts'
import { contasPagar, pagamentos, categorias, lancamentos, recebimentos } from './esquema.ts'
import { alterarCategoria, criarCategoria, criarLancamento, listarCategorias, listarMovimentos, obterHojeLancamentos } from './lancamentos.ts'
import { criarRotasCategorias, criarRotasLancamentos } from './rotas-lancamentos.ts'
import { executarInicializarCategorias, rotinaInicializarCategorias } from './rotinas.ts'
import type { VariaveisRotasDinheiro } from './rotas.ts'

const AGORA = new Date('2026-06-15T15:00:00Z')
describe('categorias e lançamentos DIN.12', () => {
  let banco: BancoTeste
  const ctx = CENARIO_DEMO.donoA
  const executar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db, { agora: AGORA }) })
  afterAll(async () => { await banco?.fechar() })

  it('inicializa categorias do pacote no gancho e na tarefa sem duplicar nem reativar', async () => {
    const espacoId = DEMO_IDS.espacoB
    await banco.db.delete(pagamentos).where(eq(pagamentos.espacoId, espacoId))
    await banco.db.delete(contasPagar).where(eq(contasPagar.espacoId, espacoId))
    await banco.db.delete(lancamentos).where(eq(lancamentos.espacoId, espacoId))
    await banco.db.delete(categorias).where(eq(categorias.espacoId, espacoId))
    await executar(CENARIO_DEMO.donoB, (tx) => aoCriarEspacoDinheiro(tx, PACOTE_ARTES_MARCIAIS))
    const lista = await listarCategorias(executar, CENARIO_DEMO.donoB)
    expect(lista.filter((c) => c.tipo === 'receita').map((c) => c.nome).sort()).toEqual(PACOTE_ARTES_MARCIAIS.configuracao.dinheiro.categorias.filter((c) => c.tipo === 'receita').map((c) => c.nome).sort())
    expect(lista.filter((c) => c.tipo === 'receita')).toHaveLength(3)
    expect(lista.filter((c) => c.tipo === 'despesa').map((c) => c.nome).sort()).toEqual(PACOTE_ARTES_MARCIAIS.configuracao.dinheiro.categorias.filter((c) => c.tipo === 'despesa').map((c) => c.nome).sort())
    expect(lista.filter((c) => c.tipo === 'despesa')).toHaveLength(6)
    const material = lista.find((c) => c.nome === 'Material')!
    await alterarCategoria(executar, CENARIO_DEMO.donoB, material.id, { ativa: false })
    await comTransacaoSistemaNoBanco(banco.db, espacoId, async (tx) => {
      await inicializarCategoriasNoBanco(tx as unknown as TransacaoNodePg, espacoId, PACOTE_ARTES_MARCIAIS)
      await inicializarCategoriasNoBanco(tx as unknown as TransacaoNodePg, espacoId, PACOTE_ARTES_MARCIAIS)
    })
    const depois = await listarCategorias(executar, CENARIO_DEMO.donoB)
    expect(depois).toHaveLength(9)
    expect(depois.find((c) => c.id === material.id)?.ativa).toBe(false)
    expect((await rotinaInicializarCategorias.criarTarefas({} as never))[0]?.chaveIdempotencia).toBe('dinheiro.inicializar_categorias:v1')
    await comTransacaoSistemaNoBanco(banco.db, espacoId, async (tx) => executarInicializarCategorias({ tx: tx as unknown as TransacaoNodePg, tarefa: { espacoId } as never, agora: AGORA } as never))
    expect(await listarCategorias(executar, CENARIO_DEMO.donoB)).toHaveLength(9)
  })
  it('grava R$ 80,00 em Material na data informada e lista no mês correto', async () => {
    const categoria = (await listarCategorias(executar, ctx)).find((c) => c.nome === 'Material')!
    const r = await criarLancamento(executar, ctx, { categoriaId: categoria.id, valorCentavos: 8000, data: '2026-07-01', descricao: 'Texto livre confidencial' })
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('Lançamento não criado')
    const lista = await listarMovimentos(executar, ctx, '2026-07')
    expect(lista.movimentos).toContainEqual(expect.objectContaining({ id: r.dados.id, tipo: 'despesa', valorCentavos: 8000, categoriaNome: 'Material', data: '2026-07-01' }))
    expect((await listarMovimentos(executar, ctx, '2026-06')).movimentos.some((m) => m.id === r.dados.id)).toBe(false)
    const [evento] = await banco.db.select().from(eventos).where(eq(eventos.alvoId, r.dados.id))
    expect(evento?.dados).toEqual({ categoriaId: categoria.id, tipo: 'despesa', valorCentavos: 8000, data: '2026-07-01' })
  })
  it('cria Uniformes para o próximo lançamento e só permite desativar após uso', async () => {
    const r = await criarCategoria(executar, ctx, { nome: 'Uniformes', tipo: 'receita' })
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('Categoria não criada')
    expect((await listarCategorias(executar, ctx)).find((c) => c.id === r.dados.id)?.podeExcluir).toBe(true)
    expect((await criarLancamento(executar, ctx, { categoriaId: r.dados.id, valorCentavos: 12000, data: '2026-06-15' })).ok).toBe(true)
    expect((await listarCategorias(executar, ctx)).find((c) => c.id === r.dados.id)?.podeExcluir).toBe(false)
    expect(await alterarCategoria(executar, ctx, r.dados.id, 'excluir')).toMatchObject({ ok: false, status: 409 })
    expect((await alterarCategoria(executar, ctx, r.dados.id, { ativa: false })).ok).toBe(true)
    expect(await criarLancamento(executar, ctx, { categoriaId: r.dados.id, valorCentavos: 100, data: '2026-06-15' })).toMatchObject({ ok: false, status: 409 })
    expect(await criarCategoria(executar, ctx, { nome: 'Uniformes', tipo: 'receita' })).toMatchObject({ ok: false, status: 409 })
  })
  it('exclui categoria sem histórico e preserva as categorias do pacote', async () => {
    const r = await criarCategoria(executar, ctx, { nome: 'Temporária', tipo: 'despesa' })
    if (!r.ok) throw new Error('Categoria não criada')
    expect((await alterarCategoria(executar, ctx, r.dados.id, 'excluir')).ok).toBe(true)
    expect((await listarCategorias(executar, ctx)).some((c) => c.id === r.dados.id)).toBe(false)
    const mensalidades = (await listarCategorias(executar, ctx)).find((c) => c.nome === 'Mensalidades')!
    expect(await alterarCategoria(executar, ctx, mensalidades.id, 'excluir')).toMatchObject({ ok: false, status: 409 })
  })
  it('junta mensalidades recebidas sem copiar, usa o fuso e retira recebimentos desfeitos', async () => {
    const [base] = await banco.db.select().from(recebimentos).where(and(eq(recebimentos.id, DEMO_IDS.recebimentoParcialA), sql`${recebimentos.desfeitoEm} is null`)).limit(1)
    expect(base).toBeDefined()
    const [recebimento] = await banco.db.insert(recebimentos).values({ ...base!, id: gerarId(), recebidoEm: new Date('2026-07-01T01:00:00Z'), valorCentavos: 1 }).returning()
    const antes = await banco.db.select({ id: lancamentos.id }).from(lancamentos)
    expect((await listarMovimentos(executar, ctx, '2026-06')).movimentos).toContainEqual(expect.objectContaining({ id: recebimento!.id, origem: 'recebimento', categoriaNome: 'Mensalidades', data: '2026-06-30' }))
    expect((await listarMovimentos(executar, ctx, '2026-07')).movimentos.some((m) => m.id === recebimento!.id)).toBe(false)
    await banco.db.update(recebimentos).set({ desfeitoEm: AGORA, desfeitoPor: ctx.usuarioId }).where(eq(recebimentos.id, recebimento!.id))
    expect((await listarMovimentos(executar, ctx, '2026-06')).movimentos.some((m) => m.id === recebimento!.id)).toBe(false)
    expect(await banco.db.select({ id: lancamentos.id }).from(lancamentos)).toEqual(antes)
  })
  it('rejeita categoria de outro espaço, valor zero e dados de espaço no corpo', async () => {
    const categoria = (await listarCategorias(executar, CENARIO_DEMO.donoB))[0]!
    expect(await criarLancamento(executar, ctx, { categoriaId: categoria.id, valorCentavos: 100, data: '2026-06-15' })).toMatchObject({ ok: false, status: 404 })
    expect(await criarLancamento(executar, ctx, { categoriaId: categoria.id, valorCentavos: 0, data: '2026-06-15' })).toMatchObject({ ok: false, status: 400 })
    expect(await criarCategoria(executar, ctx, { nome: 'Teste', tipo: 'receita', espacoId: DEMO_IDS.espacoB })).toMatchObject({ ok: false, status: 400 })
  })
  it('pagina a lista sem omitir nem repetir movimentos', async () => {
    const categoria = (await listarCategorias(executar, ctx)).find((c) => c.nome === 'Material')!
    await banco.db.insert(lancamentos).values(Array.from({ length: 102 }, () => ({ id: gerarId(), espacoId: ctx.espacoId, criadoPor: ctx.usuarioId, categoriaId: categoria.id, tipo: 'despesa' as const, valorCentavos: 1, data: '2026-08-15' })))
    const a = await listarMovimentos(executar, ctx, '2026-08')
    const b = await listarMovimentos(executar, ctx, '2026-08', a.proximaPagina!)
    expect(a.movimentos).toHaveLength(100)
    expect(b.movimentos).toHaveLength(2)
    expect(b.proximaPagina).toBeNull()
    expect(new Set([...a.movimentos, ...b.movimentos].map((m) => m.id)).size).toBe(102)
  })
  it('exige dono em todas as rotas antes de executar transação', async () => {
    let acessos = 0
    const app = new Hono<{ Variables: VariaveisRotasDinheiro }>()
    app.use('*', async (c, next) => { c.set('contexto', CENARIO_DEMO.equipeA); await next() })
    const executarTransacao = async <T,>(_env: unknown, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => { acessos++; return executar(contexto, fn) }
    app.route('/api/categorias', criarRotasCategorias({ executarTransacao }))
    app.route('/api/lancamentos', criarRotasLancamentos({ executarTransacao }))
    for (const [method, url] of [['GET', '/api/categorias'], ['POST', '/api/categorias'], ['PATCH', `/api/categorias/${gerarId()}`], ['DELETE', `/api/categorias/${gerarId()}`], ['GET', '/api/lancamentos?mes=2026-06'], ['POST', '/api/lancamentos']]) {
      expect((await app.request(url!, { method })).status).toBe(403)
    }
    expect(acessos).toBe(0)
  })
  it('calcula hoje pelo fuso do espaço no servidor', async () => {
    expect(await obterHojeLancamentos(executar, ctx, new Date('2026-07-01T01:00:00Z'))).toBe('2026-06-30')
  })

  it('lista recebimentos avulsos sem atribuir uma categoria por comparação de texto', async () => {
    const [recebimento] = await banco.db.insert(recebimentos).values({
      espacoId: ctx.espacoId, cobrancaId: DEMO_IDS.cobrancaAvulsaA,
      recebidoEm: AGORA, valorCentavos: 100, forma: 'pix', origem: 'manual', registradoPor: ctx.usuarioId,
    }).returning()
    expect((await listarMovimentos(executar, ctx, '2026-06')).movimentos).toContainEqual(expect.objectContaining({
      id: recebimento!.id, origem: 'recebimento', categoriaId: null, categoriaNome: 'Recebimentos avulsos', valorCentavos: 100,
    }))
  })

})
