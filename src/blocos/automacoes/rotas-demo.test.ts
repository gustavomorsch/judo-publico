import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { CLASSIFICACAO_ROTAS } from '../../servidor/autorizacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarRotasDemoAutomacoes, ROTINAS_AUTOMACOES } from './index.ts'

const ROTAS = [
  ['POST', '/receita'],
  ['POST', '/evento'],
  ['GET', '/execucoes'],
] as const

describe('AUT.2: rotas de demonstração', () => {
  let banco: BancoTeste
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 60_000)
  afterAll(() => banco.fechar())

  function criarAppTeste(contexto: ContextoSessao) {
    const app = new Hono<{ Bindings: Bindings; Variables: { contexto: ContextoSessao } }>()
    app.use('*', async (c, next) => {
      c.set('contexto', contexto)
      await next()
    })
    app.route('/', criarRotasDemoAutomacoes({
      chaveReceita: receitaTeste.chave,
      executarTransacao: (_env, ctx, fn) =>
        comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
    }))
    return app
  }
  const enviar = (contexto: ContextoSessao, metodo: string, caminho: string, corpo?: unknown) =>
    criarAppTeste(contexto).request(caminho, {
      method: metodo,
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { 'Content-Type': 'application/json' } }),
    })

  it('dono liga a receita, gera o evento e vê a execução depois da rodada', async () => {
    const ligada = await enviar(CENARIO_DEMO.donoA, 'POST', '/receita', { ligada: true })
    expect(ligada.status).toBe(200)
    expect(await ligada.json()).toMatchObject({ receita: { ligada: true, modo: 'automatico' } })
    const evento = await enviar(CENARIO_DEMO.donoA, 'POST', '/evento', { pessoaId: DEMO_IDS.maeA })
    expect(evento.status).toBe(201)
    const { eventoId } = (await evento.json()) as { eventoId: string }

    await executarRodadaAgendadorNoBanco(banco.db, {
      // Meio-dia no Brasil, um dia à frente: dentro da janela horária seja qual for a hora do teste.
      agora: new Date(`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T15:00:00Z`),
      gatilho: 'hora', rotinas: ROTINAS_AUTOMACOES, env: { AMBIENTE: 'teste' } as Bindings,
    })
    const resposta = await enviar(CENARIO_DEMO.donoA, 'GET', '/execucoes')
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    const { execucoes } = (await resposta.json()) as { execucoes: Array<{ gatilhoId: string; situacao: string }> }
    expect(execucoes[0]).toMatchObject({ gatilhoId: eventoId, situacao: 'executada' })
  })

  it('equipe recebe 403 em todas as rotas', async () => {
    for (const [metodo, caminho] of ROTAS) {
      expect((await enviar(CENARIO_DEMO.equipeA, metodo, caminho, metodo === 'POST' ? {} : undefined)).status).toBe(403)
    }
  })

  it('recusa corpo inválido com 400 e pessoa de outro espaço com 404', async () => {
    expect((await enviar(CENARIO_DEMO.donoA, 'POST', '/receita', { ligada: 'sim' })).status).toBe(400)
    expect((await enviar(CENARIO_DEMO.donoA, 'POST', '/evento', {})).status).toBe(400)
    expect((await enviar(CENARIO_DEMO.donoA, 'POST', '/evento', { pessoaId: DEMO_IDS.pessoaB1 })).status).toBe(404)
  })

  it('não existem em produção e são classificadas só para desenvolvimento e teste', async () => {
    const app = criarApp()
    for (const [metodo, caminho] of ROTAS) {
      const url = `/api/demo/automacoes${caminho}`
      expect((await app.request(`http://localhost${url}`, { method: metodo }, { AMBIENTE: 'producao' } as Bindings)).status).toBe(404)
      expect(CLASSIFICACAO_ROTAS[`${metodo} ${url}` as keyof typeof CLASSIFICACAO_ROTAS]).toEqual({
        bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'],
      })
    }
  })
})
