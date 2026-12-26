import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { criarRotasReceitas } from '../../src/blocos/automacoes/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { CLASSIFICACAO_ROTAS } from '../../src/servidor/autorizacao.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import type { RespostaReceitasEspacoDto } from '../../src/lib/receitas.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

describe('AUT.3: quatro usuários, catálogo e ajustes sob RLS', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 60_000)
  afterAll(() => banco.fechar())
  function app(contexto: ContextoSessao) {
    const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    hono.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    hono.route('/', criarRotasReceitas({ executarTransacao: (_env, ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
    return hono
  }
  async function ler(contexto: ContextoSessao) {
    const resposta = await app(contexto).request('/receitas')
    expect(resposta.status).toBe(200)
    return await resposta.json() as RespostaReceitasEspacoDto
  }
  const valor = (resposta: RespostaReceitasEspacoDto) => resposta.receitas.find((item) => item.chave === 'retencao.cuidado')!.parametros.faltasSeguidas
  const salvar = (contexto: ContextoSessao, faltasSeguidas: number) => app(contexto).request('/receitas/retencao.cuidado', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas } }),
  })

  it('dono A vê ajuste do seed, dono B vê padrão, ambos só veem o espaço ativo e equipe recebe 403', async () => {
    expect(CLASSIFICACAO_ROTAS['GET /api/automacoes/receitas']).toMatchObject({ papelMinimo: 'dono' })
    expect(CLASSIFICACAO_ROTAS['PATCH /api/automacoes/receitas/:chave']).toMatchObject({ papelMinimo: 'dono' })
    expect(valor(await ler(CENARIO_DEMO.donoA))).toBe(3)
    expect(valor(await ler(CENARIO_DEMO.donoB))).toBe(2)
    expect((await salvar(CENARIO_DEMO.donoB, 5)).status).toBe(200)
    expect(valor(await ler(CENARIO_DEMO.donoA))).toBe(3)
    expect(valor(await ler(CENARIO_DEMO.donoB))).toBe(5)
    const ambos = (espacoId: string): ContextoSessao => ({ usuarioId: DEMO_IDS.membroAmbos, espacoId, papel: 'rahz' })
    expect(valor(await ler(ambos(DEMO_IDS.espacoA)))).toBe(3)
    expect(valor(await ler(ambos(DEMO_IDS.espacoB)))).toBe(5)
    expect((await salvar(ambos(DEMO_IDS.espacoB), 6)).status).toBe(200)
    expect(valor(await ler(CENARIO_DEMO.donoA))).toBe(3)
    expect(valor(await ler(CENARIO_DEMO.donoB))).toBe(6)
    expect((await app(CENARIO_DEMO.equipeA).request('/receitas')).status).toBe(403)
    expect((await salvar(CENARIO_DEMO.equipeA, 7)).status).toBe(403)
  })

  it('banco barra equipe e dono de outro espaço mesmo sem a rota', async () => {
    const como = (contexto: ContextoSessao, comando: ReturnType<typeof sql>) => comTransacaoNoBanco(banco.db, contexto, (tx) => tx.execute(comando))
    expect((await como(CENARIO_DEMO.equipeA, sql`select * from public.receitas`)).rows).toEqual([])
    expect((await como(CENARIO_DEMO.equipeA, sql`update public.receitas set parametros = '{"faltasSeguidas":7}'::jsonb returning id`)).rows).toEqual([])
    const erro = await como(CENARIO_DEMO.equipeA, sql`insert into public.receitas (espaco_id, chave) values (${DEMO_IDS.espacoA}::uuid, 'prova.equipe_aut3')`).catch(extrairCodigoErroBanco)
    expect(erro).toBe('42501')
    expect((await como(CENARIO_DEMO.donoB, sql`update public.receitas set parametros = '{"faltasSeguidas":8}'::jsonb where id = ${DEMO_IDS.receitaCuidadoA}::uuid returning id`)).rows).toEqual([])
    const ambosB: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
    expect((await como(ambosB, sql`select * from public.receitas where espaco_id = ${DEMO_IDS.espacoA}::uuid`)).rows).toEqual([])
    expect((await como(ambosB, sql`update public.receitas set parametros = '{"faltasSeguidas":8}'::jsonb where id = ${DEMO_IDS.receitaCuidadoA}::uuid returning id`)).rows).toEqual([])
    expect(valor(await ler(CENARIO_DEMO.donoA))).toBe(3)
  })
})
