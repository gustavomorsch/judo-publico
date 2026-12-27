import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { execucoes, receitas, criarRotasAprovacoes, ENCAIXES_AUTOMACOES } from '../../src/blocos/automacoes/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { executarEncaixesHoje } from '../../src/encaixes/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoLeituraNoBanco, comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

const id = DEMO_IDS.execucaoRegistroAprovacao
const encaixeAprovacoes = ENCAIXES_AUTOMACOES[0]!

describe('AUT.4: função estreita e rotas com quatro usuários', () => {
  let banco: BancoTeste
  beforeAll(async () => {
    banco = await prepararBanco(); await semearEspacosDemo(banco.db)
    await banco.db.update(receitas).set({ ligada: true }).where(eq(receitas.id, DEMO_IDS.receitaTesteA))
    await banco.db.update(receitas).set({ ligadaEm: new Date('2000-01-01Z') }).where(eq(receitas.id, DEMO_IDS.receitaTesteA))
    await banco.db.update(execucoes).set({ aguardandoDesde: new Date() }).where(eq(execucoes.id, id))
  }, 60_000)
  afterAll(() => banco.fechar())
  const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  const ambos = (espacoId: string): ContextoSessao => ({ usuarioId: DEMO_IDS.membroAmbos, espacoId, papel: 'rahz' })
  const decisao = sql`select privado.decidir_execucao_receita(${id}::uuid, 'descartar', null) as resultado`
  const app = (contexto: ContextoSessao) => {
    const rotas = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    rotas.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    rotas.route('/', criarRotasAprovacoes({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn),
      executarTransacaoLeitura: (_env, ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
    return rotas
  }
  const post = (corpo: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })

  it('equipe tem 403 nas três rotas, não lê receitas ou execuções, nem vê cartão mesmo com pendente', async () => {
    const rotas = app(CENARIO_DEMO.equipeA)
    expect((await rotas.request('/aprovacoes')).status).toBe(403)
    expect((await rotas.request('/aprovacoes', post({ decisao: 'descartar', itens: [{ id }] }))).status).toBe(403)
    expect((await rotas.request('/aprovacoes/resultado', post({ ids: [id] }))).status).toBe(403)
    expect((await executar(CENARIO_DEMO.equipeA, (tx) => tx.select().from(execucoes)))).toEqual([])
    expect((await executar(CENARIO_DEMO.equipeA, (tx) => tx.select().from(receitas)))).toEqual([])
    expect(await executar(CENARIO_DEMO.equipeA, (tx) => tx.execute(decisao)).catch(extrairCodigoErroBanco)).toBe('42501')
    const hoje = await executar(CENARIO_DEMO.equipeA, (tx) => executarEncaixesHoje({ tx, contexto: CENARIO_DEMO.equipeA,
      espaco: { id: DEMO_IDS.espacoA, nome: 'Exemplo', pacoteId: 'artes-marciais', blocosLigados: ['nucleo'], dicionario: {} }, agora: new Date(), encaixes: [encaixeAprovacoes] }))
    expect(hoje.cartoes).toEqual([])
  })

  it('sem contexto não decide; dono de B e membro dos dois com B ativo não alcançam A', async () => {
    const semContexto = () => banco.db.transaction(async (tx) => { await tx.execute(sql`set local role app_usuario`); return tx.execute(decisao) })
    expect(await semContexto().catch(extrairCodigoErroBanco)).toBe('42501')
    for (const contexto of [CENARIO_DEMO.donoB, ambos(DEMO_IDS.espacoB)]) {
      expect((await executar(contexto, (tx) => tx.execute(decisao))).rows).toEqual([{ resultado: 'NAO_ENCONTRADA' }])
      expect((await executar(contexto, (tx) => tx.select().from(execucoes).where(eq(execucoes.id, id))))).toEqual([])
      const resposta = await app(contexto).request('/aprovacoes/resultado', post({ ids: [id] }))
      expect(await resposta.json()).toEqual({ preparadas: 0, falhas: 0, ignoradas: 0, canceladas: 0, pendentes: 0, aguardandoAprovacao: 0 })
    }
    expect((await banco.db.select().from(execucoes).where(eq(execucoes.id, id)))[0]?.situacao).toBe('aguardando_aprovacao')
  })

  it('dono e rahz no espaço ativo podem decidir; a repetição não ganha outro evento', async () => {
    for (const contexto of [CENARIO_DEMO.donoA, ambos(DEMO_IDS.espacoA)]) {
      await banco.db.update(execucoes).set({ situacao: 'aguardando_aprovacao', concluidaEm: null }).where(eq(execucoes.id, id))
      const resposta = await app(contexto).request('/aprovacoes', post({ decisao: 'descartar', itens: [{ id }] }))
      expect(resposta.status).toBe(200)
      expect(resposta.headers.get('Cache-Control')).toBe('no-store')
      expect(await resposta.json()).toMatchObject({ aceitas: 1, falhas: 0 })
      expect((await executar(contexto, (tx) => tx.execute(decisao))).rows).toEqual([{ resultado: 'JA_DECIDIDA' }])
    }
    const eventos = await banco.db.execute<{ ator_id: string }>(sql`select ator_id::text from public.eventos where tipo = 'automacoes.execucao_descartada'`)
    expect(eventos.rows.map((item) => item.ator_id)).toEqual([CENARIO_DEMO.donoA.usuarioId, DEMO_IDS.membroAmbos])
  })

  it('nem dono recebe UPDATE livre, INSERT ou DELETE; a função recusa dados inválidos e não concede acesso a outros papéis', async () => {
    for (const comando of [sql`update public.execucoes set situacao = 'cancelada'`, sql`update public.execucoes set aprovacao_id = gen_random_uuid()`,
      sql`delete from public.execucoes`, sql`insert into public.execucoes select * from public.execucoes`]) {
      expect(await executar(CENARIO_DEMO.donoA, (tx) => tx.execute(comando)).catch(extrairCodigoErroBanco)).toBe('42501')
    }
    for (const comando of [sql`select privado.decidir_execucao_receita(${id}::uuid, 'executada', null)`, sql`select privado.decidir_execucao_receita(${id}::uuid, 'aprovar', null)`]) {
      expect(await executar(CENARIO_DEMO.donoA, (tx) => tx.execute(comando)).catch(extrairCodigoErroBanco)).toBe('22023')
    }
    const privilegios = await banco.db.execute(sql`select r, has_function_privilege(r, 'privado.decidir_execucao_receita(uuid,text,text)', 'EXECUTE') as pode from unnest(array['app_usuario','app_sistema','app_auth','app_publico']) r`)
    expect(privilegios.rows).toEqual([{ r: 'app_usuario', pode: true }, { r: 'app_sistema', pode: false }, { r: 'app_auth', pode: false }, { r: 'app_publico', pode: false }])
    const rota = app(CENARIO_DEMO.donoA)
    const grande = await rota.request('/aprovacoes', post({ excesso: 'x'.repeat(8193) }))
    expect(grande.status).toBe(413)
    expect(grande.headers.get('Cache-Control')).toBe('no-store')
    for (const corpo of [{ decisao: 'aprovar', itens: [{ id }] }, { decisao: 'descartar', itens: [{ id }], espacoId: DEMO_IDS.espacoB },
      { decisao: 'descartar', itens: [{ id }, { id }] }, { decisao: 'descartar', itens: Array.from({ length: 21 }, () => ({ id })) }]) {
      expect((await rota.request('/aprovacoes', post(corpo))).status).toBe(400)
    }
  })
  it('erro técnico devolve resposta genérica sem conteúdo pessoal no log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      hono.use('*', async (c, next) => { c.set('contexto', CENARIO_DEMO.donoA); await next() })
      const falhar = async () => { throw new Error('conteudo_privado_sintetico') }
      hono.route('/', criarRotasAprovacoes({ executarTransacao: falhar, executarTransacaoLeitura: falhar }))
      const resposta = await hono.request('/aprovacoes')
      expect(resposta.status).toBe(500)
      expect(resposta.headers.get('Cache-Control')).toBe('no-store')
      expect(JSON.stringify(await resposta.json())).not.toContain('conteudo_privado_sintetico')
      expect(JSON.stringify(log.mock.calls)).not.toContain('conteudo_privado_sintetico')
      expect(log).toHaveBeenCalledTimes(1)
    } finally { log.mockRestore() }
  })

  it('lote misto decide só A e retorna NAO_ENCONTRADA para B sem alterar a execução de B', async () => {
    const novos = await banco.db.insert(execucoes).values([
      { espacoId: DEMO_IDS.espacoA, receitaId: DEMO_IDS.receitaTesteA, gatilhoTipo: 'horario', gatilhoId: gerarId(), chaveIdempotencia: gerarId(), situacao: 'aguardando_aprovacao' as const, executarEm: new Date() },
      { espacoId: DEMO_IDS.espacoB, receitaId: DEMO_IDS.receitaTesteB, gatilhoTipo: 'horario', gatilhoId: gerarId(), chaveIdempotencia: gerarId(), situacao: 'aguardando_aprovacao' as const, executarEm: new Date() },
    ]).returning()
    const [doA, doB] = novos
    const resposta = await app(CENARIO_DEMO.donoA).request('/aprovacoes', post({ decisao: 'descartar', itens: [{ id: doA!.id }, { id: doB!.id }] }))
    expect(await resposta.json()).toEqual({ aceitas: 1, falhas: 1, itens: [{ id: doA!.id, resultado: 'DESCARTADA' }, { id: doB!.id, resultado: 'NAO_ENCONTRADA' }] })
    expect((await banco.db.select().from(execucoes).where(eq(execucoes.id, doA!.id)))[0]?.situacao).toBe('cancelada')
    expect((await banco.db.select().from(execucoes).where(eq(execucoes.id, doB!.id)))[0]).toEqual(doB)
  })

  it('eventos de aprovação e descarte são legíveis somente por dono e rahz no espaço ativo', async () => {
    const novos = await banco.db.insert(execucoes).values(Array.from({ length: 2 }, () => ({
      espacoId: DEMO_IDS.espacoA, receitaId: DEMO_IDS.receitaTesteA, gatilhoTipo: 'horario', gatilhoId: gerarId(), chaveIdempotencia: gerarId(), situacao: 'aguardando_aprovacao' as const, executarEm: new Date(),
    }))).returning()
    const [aprovada, descartada] = novos
    const aprovar = await app(CENARIO_DEMO.donoA).request('/aprovacoes', post({ decisao: 'aprovar', itens: [{ id: aprovada!.id, revisao: 'a'.repeat(64) }] }))
    expect(await aprovar.json()).toMatchObject({ aceitas: 1 })
    const descartar = await app(ambos(DEMO_IDS.espacoA)).request('/aprovacoes', post({ decisao: 'descartar', itens: [{ id: descartada!.id }] }))
    expect(await descartar.json()).toMatchObject({ aceitas: 1 })
    const comando = sql`select tipo, ator_id::text from public.eventos where alvo_id in (${aprovada!.id}::uuid, ${descartada!.id}::uuid) order by tipo`
    for (const contexto of [CENARIO_DEMO.donoA, ambos(DEMO_IDS.espacoA)]) {
      expect((await executar(contexto, tx => tx.execute(comando))).rows).toEqual([
        { tipo: 'automacoes.execucao_aprovada', ator_id: CENARIO_DEMO.donoA.usuarioId },
        { tipo: 'automacoes.execucao_descartada', ator_id: DEMO_IDS.membroAmbos },
      ])
    }
    for (const contexto of [CENARIO_DEMO.equipeA, CENARIO_DEMO.donoB, ambos(DEMO_IDS.espacoB)]) {
      expect((await executar(contexto, tx => tx.execute(comando))).rows).toEqual([])
    }
  })

})
