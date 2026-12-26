import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { criarRotasRegistroAutomacoes, resumoDoPeriodo } from '../../src/blocos/automacoes/index.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

describe('AUT.5: registro com quatro usuários e troca de espaço', () => {
  let banco: BancoTeste
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-20T13:00:00Z') })
  }, 60_000)
  afterAll(() => banco.fechar())
  const executar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

  it('dono e rahz recebem somente o espaço ativo; equipe recebe 403 e lê zero linhas no banco', async () => {
    const ambos = (espacoId: string): ContextoSessao => ({ usuarioId: DEMO_IDS.membroAmbos, espacoId, papel: 'rahz' })
    const casos: { contexto: ContextoSessao; quantidade: number; realizadas: number }[] = [
      { contexto: CENARIO_DEMO.donoA, quantidade: 9, realizadas: 3 },
      { contexto: CENARIO_DEMO.equipeA, quantidade: 0, realizadas: 0 },
      { contexto: CENARIO_DEMO.donoB, quantidade: 1, realizadas: 0 },
      { contexto: ambos(DEMO_IDS.espacoA), quantidade: 9, realizadas: 3 },
      { contexto: ambos(DEMO_IDS.espacoB), quantidade: 1, realizadas: 0 },
    ]
    for (const { contexto, quantidade, realizadas } of casos) {
      const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      hono.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
      hono.route('/', criarRotasRegistroAutomacoes({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn) }))
      const resposta = await hono.request('/registro?inicio=2026-11-20&fim=2026-12-20', {}, { AMBIENTE: 'teste' })
      const resumo = await resumoDoPeriodo(executar, contexto, { inicio: '2026-11-20', fim: '2026-12-20' }, { ambiente: 'teste' })
      const linhas = await executar(contexto, (tx) => tx.execute<{ id: string }>(sql`select id from public.execucoes`))
      expect(linhas.rows).toHaveLength(quantidade)
      if (contexto.papel === 'equipe') {
        expect(resposta.status).toBe(403)
        expect(resumo).toMatchObject({ ok: false, status: 403 })
        expect(await resposta.json()).not.toHaveProperty('execucoes')
      } else {
        expect(resposta.status).toBe(200)
        const corpo = await resposta.json() as { execucoes: { id: string }[] }
        expect(corpo.execucoes.map((item) => item.id).sort()).toEqual(linhas.rows.map((item) => item.id).sort())
        expect(resumo).toMatchObject({ ok: true, dados: { realizadas } })
      }
    }
  })
})
