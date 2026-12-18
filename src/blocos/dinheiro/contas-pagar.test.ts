import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { semearEspacosDemo, DEMO_IDS } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, eventos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import { categorias, contasPagar, pagamentos } from './esquema.ts'
import { alterarRecorrenciaConta, criarContaPagar, gerarContasPagarNoBanco, pagarConta } from './contas-pagar.ts'
import { alterarCategoria, criarCategoria, listarCategorias } from './lancamentos.ts'
import { dadosDaPessoa, apagarDadosDaPessoa } from './dados-titular.ts'
import { criarRotasContasPagar, criarRotasDemoContasPagar } from './rotas-contas-pagar.ts'
import { executarGerarContasPagar, rotinaGerarContasPagar } from './rotinas.ts'
import type { VariaveisRotasDinheiro } from './rotas.ts'

const AGORA = new Date('2026-06-15T15:00:00Z')
describe('contas a pagar DIN.13', () => {
  let banco: BancoTeste
  let categoriaId: string
  const ctx = CENARIO_DEMO.donoA
  const executar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoSistemaNoBanco(banco.db, ctx.espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))
  const gerar = (dataReferencia: string) => sistema((tx) => gerarContasPagarNoBanco(tx, ctx.espacoId, { dataReferencia }))
  async function criar(vencimento: string, extra: Record<string, unknown> = {}) {
    const r = await criarContaPagar(executar, ctx, { categoriaId, favorecidoTexto: 'Locador privado', descricao: 'Aluguel da sede', valorCentavos: 150000, vencimento, recorrente: true, ...extra })
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('Conta não criada')
    return r.dados.id
  }
  const ocorrencias = (id: string) => banco.db.select().from(contasPagar).where(eq(contasPagar.recorrenciaOrigemId, id))
  beforeEach(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })
    categoriaId = (await banco.db.select().from(categorias).where(and(eq(categorias.espacoId, ctx.espacoId), eq(categorias.tipo, 'despesa'))).limit(1))[0]!.id
  }, 30000)
  afterEach(async () => { await banco?.fechar() })

  it('cria o aluguel do dia 5 exatamente 15 dias antes e repetição não duplica (CA1 e CA2)', async () => {
    const id = await criar('2026-06-05')
    await gerar('2026-06-19')
    expect(await ocorrencias(id)).toHaveLength(0)
    await gerar('2026-06-20')
    await Promise.all([gerar('2026-06-20'), gerar('2026-06-20')])
    const lista = await ocorrencias(id)
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ vencimento: '2026-07-05', competencia: '2026-07-01', valorCentavos: 150000, situacao: 'aberta', recorrente: false })
    // A UNIQUE protege inclusive inserção direta fora da rotina.
    await expect(banco.db.insert(contasPagar).values({ ...lista[0]!, id: gerarId() })).rejects.toThrow()
  })
  it('conserva o dia 31 depois de fevereiro e limita meses curtos ao último dia', async () => {
    const id = await criar('2027-01-31')
    await gerar('2027-02-12')
    expect(await ocorrencias(id)).toHaveLength(0)
    await gerar('2027-02-13')
    await gerar('2027-03-16')
    await gerar('2027-04-15')
    expect((await ocorrencias(id)).map((c) => c.vencimento).sort()).toEqual(['2027-02-28', '2027-03-31', '2027-04-30'])
    const bissexto = await criar('2028-01-31')
    await gerar('2028-02-14')
    expect((await ocorrencias(bissexto))[0]?.vencimento).toBe('2028-02-29')
  })
  it('pagar antecipadamente não desativa a série; desativar interrompe apenas próximas ocorrências', async () => {
    const id = await criar('2026-09-05')
    expect((await pagarConta(executar, ctx, id, { pagoEm: '2026-08-01T12:00:00Z', valorCentavos: 150000, forma: 'pix' })).ok).toBe(true)
    await gerar('2026-09-20')
    expect(await ocorrencias(id)).toHaveLength(1)
    expect((await alterarRecorrenciaConta(executar, ctx, id, false)).ok).toBe(true)
    await gerar('2026-10-21')
    expect(await ocorrencias(id)).toHaveLength(1)
    expect(await alterarRecorrenciaConta(executar, ctx, (await ocorrencias(id))[0]!.id, true)).toMatchObject({ ok: false, status: 409 })
    await expect(banco.db.delete(contasPagar).where(eq(contasPagar.id, id))).rejects.toThrow()
  })
  it('usa o dia do espaço, não a virada UTC, e registra a tarefa diária', async () => {
    const id = await criar('2026-11-05')
    await sistema((tx) => gerarContasPagarNoBanco(tx, ctx.espacoId, { agora: new Date('2026-11-20T01:00:00Z') }))
    expect(await ocorrencias(id)).toHaveLength(0)
    await sistema(async (tx) => executarGerarContasPagar({ tx, tarefa: { espacoId: ctx.espacoId }, agora: new Date('2026-11-20T12:00:00Z') } as never))
    expect((await ocorrencias(id))[0]?.vencimento).toBe('2026-12-05')
    const tarefas = await rotinaGerarContasPagar.criarTarefas({ dataLocal: '2026-11-20' } as never)
    expect(tarefas[0]?.chaveIdempotencia).toBe('dinheiro.gerar_contas_pagar:2026-11-20')
  })
  it('recupera o mês atual após interrupção, sem gerar meses antigos nem antes da origem', async () => {
    const id = await criar('2025-01-05')
    await gerar('2026-08-01')
    expect((await ocorrencias(id)).map((c) => c.vencimento)).toEqual(['2026-08-05'])
    const futuro = await criar('2030-01-05')
    await gerar('2026-08-20')
    expect(await ocorrencias(futuro)).toHaveLength(0)
  })
  it('grava pagamento integral e situação na mesma transação e recusa parcial e repetido (CA3)', async () => {
    const id = await criar('2026-07-10', { recorrente: false })
    const entrada = { pagoEm: '2026-07-10T12:30:00-03:00', valorCentavos: 150000, forma: 'pix' }
    expect(await pagarConta(executar, ctx, id, { ...entrada, valorCentavos: 100 })).toMatchObject({ ok: false, status: 409 })
    expect(await pagarConta(executar, ctx, id, { ...entrada, valorCentavos: 160000 })).toMatchObject({ ok: false, status: 409 })
    expect((await pagarConta(executar, ctx, id, entrada)).ok).toBe(true)
    expect(await pagarConta(executar, ctx, id, entrada)).toMatchObject({ ok: false, status: 409 })
    expect((await banco.db.select().from(contasPagar).where(eq(contasPagar.id, id)))[0]?.situacao).toBe('paga')
    const lista = await banco.db.select().from(pagamentos).where(eq(pagamentos.contaId, id))
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ valorCentavos: 150000, pagoEm: new Date('2026-07-10T15:30:00Z') })
    const historico = await banco.db.select().from(eventos).where(eq(eventos.alvoId, id))
    expect(historico.find((e) => e.tipo === 'dinheiro.conta_paga')?.dados).toEqual({ pagamentoId: lista[0]!.id, situacao: 'paga', valorCentavos: 150000, forma: 'pix' })
    expect(JSON.stringify(historico)).not.toContain('Locador privado')
    expect(JSON.stringify(historico)).not.toContain('Aluguel da sede')
  })
  it('categoria personalizada com conta só pode ser desativada e categoria inativa não aceita conta nova', async () => {
    const r = await criarCategoria(executar, ctx, { nome: 'Serviço contratado', tipo: 'despesa' })
    if (!r.ok) throw new Error('Categoria não criada')
    await criar('2026-06-05', { categoriaId: r.dados.id })
    expect((await listarCategorias(executar, ctx)).find((c) => c.id === r.dados.id)?.podeExcluir).toBe(false)
    expect(await alterarCategoria(executar, ctx, r.dados.id, 'excluir')).toMatchObject({ ok: false, status: 409 })
    expect((await alterarCategoria(executar, ctx, r.dados.id, { ativa: false })).ok).toBe(true)
    expect(await criarContaPagar(executar, ctx, { categoriaId: r.dados.id, favorecidoTexto: 'Prestador', valorCentavos: 1, vencimento: '2026-06-05' })).toMatchObject({ ok: false, status: 404 })
  })
  it('não gera para bloco dinheiro desligado mesmo ao executar tarefa já enfileirada', async () => {
    const id = await criar('2026-06-05')
    await banco.db.update(espacos).set({ blocosLigados: ['nucleo', 'pessoas'] }).where(eq(espacos.id, ctx.espacoId))
    expect(await gerar('2026-06-20')).toEqual({ criadas: 0, limiteAtingido: false })
    expect(await ocorrencias(id)).toHaveLength(0)
  })
  it('aceita favorecido pessoa e organização do próprio espaço e recusa entrada ambígua', async () => {
    const pessoa = (await banco.db.execute<{ id: string }>(sql`select id from public.pessoas where espaco_id = ${ctx.espacoId}::uuid limit 1`)).rows[0]!
    const organizacao = (await banco.db.execute<{ id: string }>(sql`select id from public.organizacoes where espaco_id = ${ctx.espacoId}::uuid limit 1`)).rows[0]!
    const base = { categoriaId, valorCentavos: 1, vencimento: '2026-06-15' }
    expect((await criarContaPagar(executar, ctx, { ...base, favorecidoPessoaId: pessoa.id })).ok).toBe(true)
    expect((await criarContaPagar(executar, ctx, { ...base, favorecidoOrganizacaoId: organizacao.id })).ok).toBe(true)
    expect(await criarContaPagar(executar, ctx, { ...base, favorecidoPessoaId: pessoa.id, favorecidoTexto: 'Ambíguo' })).toMatchObject({ ok: false, status: 400 })
    expect(await criarContaPagar(executar, ctx, base)).toMatchObject({ ok: false, status: 400 })
    expect(await criarContaPagar(executar, ctx, { ...base, favorecidoTexto: 'Teste', vencimento: '2026-02-30' })).toMatchObject({ ok: false, status: 400 })
  })
  it('falha de evento reverte o pagamento e a mudança de situação', async () => {
    const id = await criar('2026-07-11', { recorrente: false })
    await banco.db.execute(sql`create function privado.falhar_pagamento_teste() returns trigger language plpgsql as $$ begin if NEW.tipo = 'dinheiro.conta_paga' then raise exception 'Falha simulada'; end if; return NEW; end; $$`)
    await banco.db.execute(sql`create trigger falhar_pagamento_teste before insert on public.eventos for each row execute function privado.falhar_pagamento_teste()`)
    try {
      await expect(pagarConta(executar, ctx, id, { pagoEm: AGORA.toISOString(), valorCentavos: 150000, forma: 'pix' })).rejects.toThrow()
      expect(await banco.db.select().from(pagamentos).where(eq(pagamentos.contaId, id))).toHaveLength(0)
      expect((await banco.db.select().from(contasPagar).where(eq(contasPagar.id, id)))[0]?.situacao).toBe('aberta')
    } finally {
      await banco.db.execute(sql`drop trigger falhar_pagamento_teste on public.eventos`)
      await banco.db.execute(sql`drop function privado.falhar_pagamento_teste()`)
    }
  })
  it('exporta contas e pagamentos do titular e anonimiza a série sem apagar histórico', async () => {
    const pessoaId = gerarId()
    await banco.db.insert(pessoas).values({ id: pessoaId, espacoId: ctx.espacoId, nome: 'Pessoa de teste' })
    const id = await criar('2026-10-05', { favorecidoTexto: undefined, favorecidoPessoaId: pessoaId })
    await pagarConta(executar, ctx, id, { pagoEm: AGORA.toISOString(), valorCentavos: 150000, forma: 'pix' })
    await gerar('2026-10-21')
    const exportados = await executar(ctx, (tx) => dadosDaPessoa(tx, ctx, pessoaId))
    expect(exportados.contas_pagar).toHaveLength(2)
    expect(exportados.pagamentos).toHaveLength(1)
    // Mesmo protocolo de confirmação e pedido usado pelo fluxo LGPD.
    await executar(ctx, async (tx) => {
      const previa = await tx.execute<{ dados: { contagens: Record<string, number> } }>(sql`select privado.previa_titular(${pessoaId}::uuid, 'Pessoa de teste') as dados`)
      expect(previa.rows[0]?.dados.contagens.contas_pagar).toBe(2)
      const pedidoId = gerarId()
      await tx.execute(sql`insert into public.pedidos_titular (id, espaco_id, tipo, feito_por, resumo) values (${pedidoId}::uuid, ${ctx.espacoId}::uuid, 'exclusao', ${ctx.usuarioId}::uuid, '{"contas_pagar":2,"pagamentos":1}'::jsonb)`)
      await apagarDadosDaPessoa(tx, pessoaId, pedidoId)
      await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'pessoas', ${pedidoId}::uuid)`)
    })
    const historico = await banco.db.select().from(contasPagar).where(eq(contasPagar.id, id))
    expect(historico[0]).toMatchObject({ favorecidoPessoaId: null, favorecidoTexto: 'Dados removidos a pedido do titular', descricao: null, recorrente: false, situacao: 'paga' })
    expect(await banco.db.select().from(pagamentos).where(eq(pagamentos.contaId, id))).toHaveLength(1)
    await gerar('2026-11-20')
    expect(await ocorrencias(id)).toHaveLength(1)
  })
  it('limita lote a 100 e uma nova execução avança sem duplicar', async () => {
    const origemIds = Array.from({ length: 102 }, () => gerarId())
    await banco.db.insert(contasPagar).values(origemIds.map((id) => ({ id, espacoId: ctx.espacoId, categoriaId, favorecidoTexto: 'Serviço de demonstração', valorCentavos: 1, vencimento: '2031-01-05', competencia: '2031-01-01', recorrente: true })))
    const a = await gerar('2031-01-21')
    expect(a).toEqual({ criadas: 100, limiteAtingido: true })
    await gerar('2031-01-21')
    const linhas = await banco.db.select().from(contasPagar).where(sql`${contasPagar.recorrenciaOrigemId} in (${sql.join(origemIds.map((id) => sql`${id}::uuid`), sql`,`)})`)
    expect(linhas).toHaveLength(102)
  })
  it('rotas exigem dono, demo funciona com banco e fica oculta em produção', async () => {
    const montar = (contexto: ContextoSessao) => {
      const app = new Hono<{ Variables: VariaveisRotasDinheiro }>()
      app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
      const deps = {
        executarTransacao: <T,>(_env: unknown, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => executar(contexto, fn),
        executarTransacaoSistema: <T,>(_env: unknown, _id: string, fn: (tx: TransacaoNodePg) => Promise<T>) => sistema(fn),
        agora: () => AGORA,
      }
      app.route('/api/contas-pagar', criarRotasContasPagar(deps))
      app.route('/api/demo/contas-pagar', criarRotasDemoContasPagar(deps))
      return app
    }
    const init = (method: string, body?: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const equipe = montar(CENARIO_DEMO.equipeA)
    for (const [method, caminho] of [['GET', ''], ['POST', ''], ['PATCH', '/'+gerarId()+'/recorrencia'], ['POST', '/'+gerarId()+'/pagamentos']]) {
      expect((await equipe.request('/api/contas-pagar'+caminho, init(method!))).status).toBe(403)
      expect((await equipe.request('/api/demo/contas-pagar'+caminho, init(method!), { AMBIENTE: 'teste' })).status).toBe(403)
    }
    expect((await equipe.request('/api/demo/contas-pagar/gerar', init('POST', {}), { AMBIENTE: 'teste' })).status).toBe(403)
    const app = montar(ctx)
    expect((await app.request('/api/demo/contas-pagar/gerar', init('POST', {}), { AMBIENTE: 'producao' })).status).toBe(404)
    expect((await app.request('/api/demo/contas-pagar', init('POST', {}), { AMBIENTE: 'producao' })).status).toBe(404)
    const resposta = await app.request('/api/demo/contas-pagar', init('POST', { categoriaId, favorecidoTexto: 'Locador demo', descricao: 'Aluguel da sede', valorCentavos: 150000, vencimento: '2032-01-05', recorrente: true }), { AMBIENTE: 'teste' })
    expect(resposta.status).toBe(201)
    const { conta } = await resposta.json() as { conta: { id: string } }
    expect((await app.request('/api/demo/contas-pagar/gerar', init('POST', { data: '2032-01-21' }), { AMBIENTE: 'teste' })).status).toBe(200)
    expect((await ocorrencias(conta.id))[0]?.vencimento).toBe('2032-02-05')
    expect((await app.request('/api/contas-pagar', init('POST', { espacoId: DEMO_IDS.espacoB }))).status).toBe(400)
    expect((await equipe.request('/api/contas-pagar?escopo=proximos_30_dias', init('GET'))).status).toBe(403)
    expect((await equipe.request('/api/contas-pagar?escopo=pagas', init('GET'))).status).toBe(403)
  })

  it('GET /api/contas-pagar filtra próximos 30 dias com vencidas no topo, enriquece favorecido/categoria e lista pagas (DIN.14)', async () => {
    const app = new Hono<{ Variables: VariaveisRotasDinheiro }>()
    app.use('*', async (c, next) => { c.set('contexto', ctx); await next() })
    app.route('/api/contas-pagar', criarRotasContasPagar({
      executarTransacao: <T,>(_env: unknown, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => executar(contexto, fn),
      agora: () => AGORA,
    }))

    // AGORA = 2026-06-15 -> até 2026-07-15. Seed já tem Aluguel da sede em 2026-06-05 (vencida) e 1 paga em 2026-06-05.
    await criar('2026-06-20', {
      recorrente: false,
      favorecidoTexto: undefined,
      favorecidoOrganizacaoId: DEMO_IDS.organizacaoFederacaoA,
      descricao: 'Federação',
      valorCentavos: 25000,
    })
    await criar('2026-07-15', {
      recorrente: false,
      favorecidoTexto: undefined,
      favorecidoPessoaId: DEMO_IDS.pessoaA1,
      descricao: 'Serviço limite 30 dias',
      valorCentavos: 30000,
    })
    await criar('2026-07-16', {
      recorrente: false,
      favorecidoTexto: 'Fora da janela',
      descricao: 'Conta além de 30 dias',
      valorCentavos: 40000,
    })

    const respProximos = await app.request('/api/contas-pagar?escopo=proximos_30_dias')
    expect(respProximos.status).toBe(200)
    const dadosProximos = (await respProximos.json()) as {
      hoje: string
      ate: string
      fuso: string
      contas: Array<{
        descricao: string | null
        favorecidoNome: string
        categoriaNome: string
        vencimento: string
        situacao: string
      }>
    }
    expect(dadosProximos.hoje).toBe('2026-06-15')
    expect(dadosProximos.ate).toBe('2026-07-15')
    expect(dadosProximos.fuso).toBe('America/Sao_Paulo')
    expect(dadosProximos.contas.map((c) => [c.descricao, c.vencimento, c.favorecidoNome])).toEqual([
      ['Aluguel da sede', '2026-06-05', 'Locador da sede'],
      ['Federação', '2026-06-20', 'Federação de Judô do RJ'],
      ['Serviço limite 30 dias', '2026-07-15', 'Lucas Exemplo'],
    ])
    expect(dadosProximos.contas.every((c) => c.categoriaNome.length > 0 && c.situacao === 'aberta')).toBe(true)

    const respPagas = await app.request('/api/contas-pagar?escopo=pagas')
    expect(respPagas.status).toBe(200)
    const dadosPagas = (await respPagas.json()) as {
      contas: Array<{
        descricao: string | null
        situacao: string
        pagamento: { valorCentavos: number; forma: string; pagoEm: string } | null
      }>
    }
    expect(dadosPagas.contas).toHaveLength(1)
    expect(dadosPagas.contas[0]).toMatchObject({
      descricao: 'Conta paga de demonstração',
      situacao: 'paga',
      pagamento: { valorCentavos: 150000, forma: 'pix' },
    })
  })
})
