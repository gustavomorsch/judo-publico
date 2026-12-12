import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { categorias, lancamentos } from '../../src/blocos/dinheiro/index.ts'
import { eventos, gerarId, registrarEvento } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, comTransacaoSistemaSemEspacoNoBanco } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'
async function rejeita(fn: () => Promise<unknown>, codigo: string) {
  let erro: unknown
  try { await fn() } catch (e) { erro = e }
  expect(erro).toBeDefined()
  expect(extrairCodigoErroBanco(erro)).toBe(codigo)
}
describe('RLS de categorias e lançamentos DIN.12', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) })
  afterAll(async () => { await banco?.fechar() })
  it('dono A e B e membro dos dois só leem o espaço ativo; equipe não vê dinheiro', async () => {
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoA, CENARIO_DEMO.membroAmbosAtivoB]) {
      const dados = await comTransacaoNoBanco(banco.db, contexto, async (tx) => ({ c: await tx.select().from(categorias), l: await tx.select().from(lancamentos) }))
      expect(dados.c.length).toBeGreaterThan(0)
      expect(dados.l.length).toBeGreaterThan(0)
      expect(dados.c.every((c) => c.espacoId === contexto.espacoId)).toBe(true)
      expect(dados.l.every((l) => l.espacoId === contexto.espacoId)).toBe(true)
    }
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, async (tx) => {
      expect(await tx.select().from(categorias)).toEqual([])
      expect(await tx.select().from(lancamentos)).toEqual([])
      expect(await tx.update(categorias).set({ ativa: false }).returning()).toEqual([])
    })
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) => tx.insert(categorias).values({ nome: 'Proibida', tipo: 'receita', espacoId: DEMO_IDS.espacoA })), '42501')
    expect((await banco.db.select().from(categorias)).every((c) => c.ativa)).toBe(true)
  })
  it('sem usuário ou espaço ativo as duas tabelas ficam vazias', async () => {
    await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      expect(await tx.select().from(categorias)).toEqual([])
      expect(await tx.select().from(lancamentos)).toEqual([])
    })
    await comTransacaoSistemaSemEspacoNoBanco(banco.db, async (tx) => { expect(await tx.select().from(categorias)).toEqual([]) })
  })
  it('B não altera A, não insere em A nem referencia categoria A pela FK composta', async () => {
    const [cA] = await banco.db.select().from(categorias).where(eq(categorias.espacoId, DEMO_IDS.espacoA)).limit(1)
    const [cB] = await banco.db.select().from(categorias).where(eq(categorias.espacoId, DEMO_IDS.espacoB)).limit(1)
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, async (tx) => {
      expect(await tx.update(categorias).set({ ativa: false }).where(eq(categorias.id, cA!.id)).returning()).toEqual([])
      expect(await tx.delete(categorias).where(eq(categorias.id, cA!.id)).returning()).toEqual([])
    })
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) => tx.insert(categorias).values({ espacoId: DEMO_IDS.espacoA, nome: 'Invasão', tipo: 'receita' })), '42501')
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) => tx.insert(lancamentos).values({ espacoId: DEMO_IDS.espacoB, categoriaId: cA!.id, tipo: cA!.tipo, valorCentavos: 1, data: '2026-06-15', criadoPor: DEMO_IDS.donoB })), '23503')
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) => tx.update(categorias).set({ espacoId: DEMO_IDS.espacoA }).where(eq(categorias.id, cB!.id))), '42501')
    expect((await banco.db.select().from(categorias).where(eq(categorias.id, cA!.id)))[0]?.ativa).toBe(true)
  })
  it('sistema só inicializa categorias sob RLS e não lê nem grava lançamentos', async () => {
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      expect((await tx.select().from(categorias)).every((c) => c.espacoId === DEMO_IDS.espacoA)).toBe(true)
      await tx.insert(categorias).values({ id: gerarId(), espacoId: DEMO_IDS.espacoA, nome: 'Sistema', tipo: 'despesa' })
    })
    await rejeita(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.insert(categorias).values({ espacoId: DEMO_IDS.espacoB, nome: 'Invasão sistema', tipo: 'despesa' })), '42501')
    await rejeita(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.select().from(lancamentos)), '42501')
    await rejeita(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.update(categorias).set({ ativa: false })), '42501')
  })
  it('prova valor positivo, tipo obrigatório, FK de tipo e espaço imutável também em lançamentos', async () => {
    const [categoria] = await banco.db.select().from(categorias).where(eq(categorias.espacoId, DEMO_IDS.espacoA)).limit(1)
    const dados = { espacoId: DEMO_IDS.espacoA, categoriaId: categoria!.id, tipo: categoria!.tipo, valorCentavos: 10, data: '2026-06-15', criadoPor: DEMO_IDS.donoA }
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.insert(lancamentos).values({ ...dados, valorCentavos: 0 })), '23514')
    await rejeita(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.insert(lancamentos).values({ ...dados, tipo: dados.tipo === 'receita' ? 'despesa' : 'receita' })), '23503')
    await rejeita(() => banco.db.execute(sql`insert into public.categorias (id, espaco_id, nome, tipo) values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Sem tipo', null)`), '23502')
    // Como dono das tabelas, a tentativa atravessa a RLS e prova especificamente o gatilho.
    await rejeita(() => banco.db.update(lancamentos).set({ espacoId: DEMO_IDS.espacoB }).where(eq(lancamentos.id, DEMO_IDS.lancamentoA)), '42501')
    expect((await banco.db.select().from(lancamentos).where(eq(lancamentos.id, DEMO_IDS.lancamentoA)))[0]?.espacoId).toBe(DEMO_IDS.espacoA)
  })

  it('equipe também não lê valores financeiros pelos eventos novos deste card', async () => {
    const alvoId = gerarId()
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, async (tx) => {
      await registrarEvento(tx as unknown as import('../../src/servidor/transacao.ts').TransacaoNodePg, CENARIO_DEMO.donoA, {
        tipo: 'dinheiro.lancamento_criado', alvoTipo: 'lancamento', alvoId,
        dados: { valorCentavos: 8000 },
      })
    })
    const dono = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)))
    const equipe = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) => tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)))
    expect(dono).toHaveLength(1)
    expect(equipe).toEqual([])
  })

})
