import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../tests/isolamento/motor.ts'
import { gerarId, pedidosTitular } from '../blocos/nucleo/index.ts'
import { pessoas } from '../blocos/pessoas/index.ts'
import { apagarTitular, exportarTitular, listarPedidosTitular, previaTitular } from './dados-titular.ts'
import { criarRotasDadosTitular } from './rotas-dados-titular.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from './transacao.ts'

let banco: BancoTeste
const dono = CENARIO_DEMO.donoA
const todos = ['nucleo', 'pessoas', 'presenca', 'niveis', 'equipe', 'documentos', 'agenda'] as const
beforeEach(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) })
afterEach(async () => { await banco?.fechar() })
function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}
function appPara(contexto: ContextoSessao) {
  const app = new Hono<{ Variables: { contexto: ContextoSessao; espacoAtivo: { blocosLigados: readonly string[] } } }>()
  app.use('*', async (c, next) => { c.set('contexto', contexto); c.set('espacoAtivo', { blocosLigados: todos }); await next() })
  return app.route('/api/dados-titular', criarRotasDadosTitular({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn) }))
}

it('CA1: exporta todos os blocos ligados sem hashes e audita exportação e saúde, com data e dono confiáveis', async () => {
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.pessoaA1, todos))
  expect(Object.keys(exportado.blocos).sort()).toEqual(['atendimento', 'comunicacao', 'documentos', 'equipe', 'eventos', 'niveis', 'nucleo', 'pessoas', 'presenca', 'reputacao', 'retencao', 'vendas'])
  expect(exportado.blocos.pessoas!.cadastro![0]).toMatchObject({
    nome: 'Lucas Exemplo',
    telefone: '+5521999990001',
    camposExtras: { registro_federacao: 'RJ-10001' },
  })
  expect(exportado.blocos.pessoas!.observacoes!.length).toBeGreaterThan(0)
  expect(exportado.blocos.nucleo!.links).toHaveLength(1)
  expect(exportado.blocos.niveis!.progressoes).toHaveLength(2)
  expect(exportado.blocos.niveis!.progressoes![1]).toMatchObject({ pessoaId: DEMO_IDS.pessoaA1 })
  expect(JSON.stringify(exportado)).not.toContain('tokenHash')
  expect(JSON.stringify(exportado)).not.toContain('token_hash')
  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, exportado.pedidoId))
  expect(pedido[0]).toMatchObject({ feitoPor: dono.usuarioId, tipo: 'exportacao', resumo: { cadastro: 1 } })
  expect(pedido[0]!.feitoEm.toISOString()).toBe(exportado.exportadoEm)
  expect(JSON.stringify(pedido[0]!.resumo)).not.toContain('Lucas')
  const leituras = await banco.pglite.query('select count(*)::int as total from public.leituras_saude')
  expect(leituras.rows).toEqual([{ total: 3 }])
  const parcial = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.filhoA1, ['nucleo', 'pessoas']))
  expect(Object.keys(parcial.blocos).sort()).toEqual(['atendimento', 'comunicacao', 'eventos', 'nucleo', 'pessoas', 'reputacao', 'retencao', 'vendas'])
  expect(Object.keys(parcial.blocos.retencao!)).toEqual(['respostas_saida'])
})

it('CA2: mostra contagens antes, recusa nome diferente inclusive no servidor e revalida nome alterado', async () => {
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.filhoA1))
  expect(previa).toMatchObject({ nome: 'Gabriel Exemplo', impedimento: null, contagens: { cadastro: 1, vinculos: 1, relacoes: 1, presencas: 8, aceites: 1 } })
  await expect(executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.filhoA1, 'Gabriel'))).rejects.toMatchObject({ status: 400 })
  await banco.db.update(pessoas).set({ nome: 'Gabriel Nome Atual' }).where(eq(pessoas.id, DEMO_IDS.filhoA1))
  await expect(executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.filhoA1, previa.nome))).rejects.toMatchObject({ status: 400 })
  expect((await banco.db.select().from(pessoas).where(eq(pessoas.id, DEMO_IDS.filhoA1)))).toHaveLength(1)
})

it('CA3: apaga referências de todos os blocos e anonimiza eventos próprios e cruzados, preservando o outro espaço', async () => {
  const p = DEMO_IDS.filhoA1
  const evento = gerarId()
  await banco.pglite.query(`insert into public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, dados) values ($1,$2,'pessoas.relacao_atualizada',$3,'pessoa',$3,$4)`, [evento, dono.espacoId, DEMO_IDS.maeA, JSON.stringify({ relacionadaId: p })])
  const antesB = await banco.pglite.query('select to_jsonb(p) as linha from public.pessoas p where espaco_id = $1 order by id', [DEMO_IDS.espacoB])
  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, p, 'Gabriel Exemplo'))
  for (const tabela of ['pessoas', 'vinculos', 'observacoes', 'presencas', 'progressoes']) {
    const coluna = tabela === 'pessoas' ? 'id' : 'pessoa_id'
    const linhas = await banco.pglite.query(`select count(*)::int as total from public.${tabela} where espaco_id = $1 and ${coluna} = $2`, [dono.espacoId, p])
    expect(linhas.rows, tabela).toEqual([{ total: 0 }])
  }
  expect((await banco.pglite.query('select id from public.aceites where em_nome_de = $1 or aceito_por = $1', [p])).rows).toEqual([])
  expect((await banco.pglite.query('select id from public.relacoes where pessoa_id = $1 or relacionada_id = $1', [p])).rows).toEqual([])
  const mantido = await banco.pglite.query('select pessoa_id, dados, alvo_id, alvo_tipo from public.eventos where id = $1', [evento])
  expect(mantido.rows).toEqual([{ pessoa_id: null, dados: {}, alvo_id: resultado.pedidoId, alvo_tipo: 'pedido_titular' }])
  expect(await banco.pglite.query('select to_jsonb(p) as linha from public.pessoas p where espaco_id = $1 order by id', [DEMO_IDS.espacoB])).toEqual(antesB)
  await expect(executar(dono, (tx) => previaTitular(tx, dono, p))).rejects.toMatchObject({ status: 404 })
  const historico = await executar(dono, (tx) => listarPedidosTitular(tx, dono, 0))
  expect(historico.pedidos[0]).toMatchObject({ id: resultado.pedidoId, tipo: 'exclusao', autor: 'Mestre Exemplo', resumo: { cadastro: 1, presencas: 8 } })
})

it('CA4: recusa responsável com filhos ativos, permite após o fim exclusivo de todos os vínculos e assinaturas, e preserva filhos e histórico', async () => {
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.maeA))
  expect(previa.impedimento).toBe('Primeiro troque o responsável dos filhos ou apague os filhos')
  await expect(executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.maeA, 'Clara Exemplo'))).rejects.toMatchObject({ status: 409, message: previa.impedimento })
  await banco.pglite.query(`update public.vinculos set fim_em = (now() at time zone 'America/Sao_Paulo')::date, motivo_saida = 'outro' where espaco_id = $1 and pessoa_id in ($2,$3)`, [dono.espacoId, DEMO_IDS.filhoA1, DEMO_IDS.filhoA2])
  // Com os vínculos encerrados mas assinaturas ainda abertas, o impedimento de pagador bloqueia a exclusão.
  const previaPagadora = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.maeA))
  expect(previaPagadora.impedimento).toBe('Primeiro troque o pagador das assinaturas')
  await expect(executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.maeA, 'Clara Exemplo'))).rejects.toMatchObject({ status: 409, message: 'Primeiro troque o pagador das assinaturas' })
  // Após encerrar as assinaturas dos filhos na data exclusiva de hoje, a exclusão apaga apenas a mãe e preserva as assinaturas encerradas dos filhos sem pagador_id.
  await banco.pglite.query(`update public.assinaturas set fim_em = (now() at time zone 'America/Sao_Paulo')::date where espaco_id = $1 and id in ($2,$3)`, [dono.espacoId, DEMO_IDS.assinaturaA1, DEMO_IDS.assinaturaA2])
  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.maeA, 'Clara Exemplo'))
  expect((await banco.db.select().from(pessoas).where(and(eq(pessoas.espacoId, dono.espacoId), eq(pessoas.id, DEMO_IDS.filhoA1))))).toHaveLength(1)
  const assinaturasFilhos = await banco.pglite.query(
    `select id, pagador_id from public.assinaturas where espaco_id = $1 and id in ($2,$3) order by id`,
    [dono.espacoId, DEMO_IDS.assinaturaA1, DEMO_IDS.assinaturaA2],
  )
  expect(assinaturasFilhos.rows).toHaveLength(2)
  expect(assinaturasFilhos.rows.every((row) => (row as { pagador_id: string | null }).pagador_id === null)).toBe(true)
})

it('CA5: equipe recebe 403 em prévia, exportação, exclusão e pedidos antes de ler dados; suporte também não executa', async () => {
  for (const ctx of [CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoA]) {
    const app = appPara(ctx)
    for (const [metodo, caminho] of [['GET', DEMO_IDS.filhoA1], ['POST', `${DEMO_IDS.filhoA1}/exportar`], ['POST', `${DEMO_IDS.filhoA1}/apagar`], ['GET', 'pedidos']]) {
      const resposta = await app.request(`/api/dados-titular/${caminho}`, { method: metodo })
      expect(resposta.status).toBe(403)
      expect(await resposta.text()).not.toContain('Gabriel')
    }
  }
})

it('HTTP: valida UUID, corpo e tamanho, devolve 404 para outro espaço e no-store em dados pessoais', async () => {
  const app = appPara(dono)
  expect((await app.request('/api/dados-titular/invalido/exportar', { method: 'POST' })).status).toBe(400)
  expect((await app.request(`/api/dados-titular/${DEMO_IDS.filhoB1}`)).status).toBe(404)
  expect((await app.request(`/api/dados-titular/${DEMO_IDS.filhoA1}/apagar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome: 'Gabriel Exemplo', espacoId: DEMO_IDS.espacoB }) })).status).toBe(400)
  expect((await app.request(`/api/dados-titular/${DEMO_IDS.filhoA1}/apagar`, { method: 'POST', body: 'x'.repeat(4097) })).status).toBe(413)
  const exportado = await app.request(`/api/dados-titular/${DEMO_IDS.filhoA1}/exportar`, { method: 'POST' })
  expect(exportado.status).toBe(200)
  expect(exportado.headers.get('cache-control')).toBe('no-store')
})

it('reverte exclusão e pedido inteiros se um bloco falhar, sem abrir DELETE geral', async () => {
  await banco.pglite.exec(`create function privado.impedir_exclusao_teste() returns trigger language plpgsql as $$ begin raise exception 'falha sintética'; end $$;
    create trigger falha_exclusao before delete on public.presencas for each row execute function privado.impedir_exclusao_teste();`)
  const antes = await banco.db.select().from(pedidosTitular)
  await expect(executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.filhoA1, 'Gabriel Exemplo'))).rejects.toThrow()
  expect(await banco.db.select().from(pedidosTitular)).toEqual(antes)
  expect((await banco.db.select().from(pessoas).where(eq(pessoas.id, DEMO_IDS.filhoA1)))).toHaveLength(1)
  expect((await banco.pglite.query('select count(*)::int as total from public.aceites where em_nome_de = $1', [DEMO_IDS.filhoA1])).rows).toEqual([{ total: 1 }])
  await expect(executar(dono, (tx) => tx.execute(sql`delete from public.presencas where pessoa_id = ${DEMO_IDS.filhoA1}::uuid`))).rejects.toThrow()
})

it('limpa saúde, links e prévias que poderiam conservar ou recriar o titular, inclusive sem blocos ligados', async () => {
  await banco.pglite.query(`update public.importacoes set linhas = $1 where espaco_id = $2`, [JSON.stringify([{ nome: 'Lucas Exemplo', telefone: '+5521999990001' }]), dono.espacoId])
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.pessoaA1))
  expect(previa.contagens).toMatchObject({ observacoes: 2, leituras_saude: 1, links: 1, linhas_importacao: 1 })
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.pessoaA1, todos))
  expect(exportado.blocos.nucleo!.linhas_importacao).toHaveLength(1)
  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.pessoaA1, 'Lucas Exemplo'))
  expect((await banco.pglite.query('select id from public.links_acesso where pessoa_id = $1', [DEMO_IDS.pessoaA1])).rows).toEqual([])
  expect((await banco.pglite.query('select id from public.progressoes where pessoa_id = $1', [DEMO_IDS.pessoaA1])).rows).toEqual([])
  expect((await banco.pglite.query('select id from public.observacoes where pessoa_id = $1', [DEMO_IDS.pessoaA1])).rows).toEqual([])
  expect((await banco.pglite.query('select id from public.pessoas where id = $1', [DEMO_IDS.pessoaA1])).rows).toEqual([])
  expect((await banco.pglite.query('select linhas, arquivo from public.importacoes where espaco_id = $1', [dono.espacoId])).rows).toEqual([{ linhas: [], arquivo: 'Dados removidos a pedido do titular' }])
})

it('EQP.2: professor alocado tem alocações na prévia e na exportação, e a exclusão apaga as alocações antes do cadastro', async () => {
  const p = DEMO_IDS.pessoaEquipeA
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, p))
  expect(previa.contagens).toMatchObject({ contratos_equipe: 1, alocacoes: 1 })
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, p, todos))
  expect(exportado.blocos.equipe!.alocacoes).toHaveLength(1)
  expect(exportado.blocos.equipe!.alocacoes![0]).toMatchObject({ pessoaId: p, grupoId: DEMO_IDS.grupoA, papel: 'auxiliar' })
  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, p, previa.nome))
  for (const tabela of ['alocacoes', 'contratos_equipe']) {
    const linhas = await banco.pglite.query(`select count(*)::int as total from public.${tabela} where espaco_id = $1 and pessoa_id = $2`, [dono.espacoId, p])
    expect(linhas.rows, tabela).toEqual([{ total: 0 }])
  }
  expect((await banco.db.select().from(pessoas).where(eq(pessoas.id, p)))).toHaveLength(0)
  const outroEspaco = await banco.pglite.query('select count(*)::int as total from public.alocacoes where espaco_id = $1', [DEMO_IDS.espacoB])
  expect(outroEspaco.rows).toEqual([{ total: 1 }])
  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, resultado.pedidoId))
  expect(pedido[0]!.resumo).toMatchObject({ alocacoes: 1, contratos_equipe: 1 })
})

it('NUC.11: exportação inclui camposExtras e exclusão remove o cadastro e os dados extras do titular', async () => {
  const { gerarCsvTitular } = await import('../lib/dados-titular.ts')
  const { atualizarCamposExtras } = await import('../blocos/pessoas/index.ts')
  const registroUnico = 'FED-LGPD-99887'
  const salvo = await atualizarCamposExtras(executar, dono, DEMO_IDS.filhoA2, { registro_federacao: registroUnico })
  expect(salvo.ok).toBe(true)

  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.filhoA2, todos))
  expect(exportado.blocos.pessoas!.cadastro![0]).toMatchObject({
    nome: 'Davi Exemplo',
    camposExtras: { registro_federacao: registroUnico },
  })
  const csv = gerarCsvTitular(exportado)
  expect(csv).toContain('camposExtras')
  expect(csv).toContain(registroUnico)

  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.filhoA2, 'Davi Exemplo'))
  const restante = await banco.pglite.query(
    `select id from public.pessoas where espaco_id = $1 and campos_extras::text like $2`,
    [dono.espacoId, `%${registroUnico}%`],
  )
  expect(restante.rows).toEqual([])
  const eventos = await banco.pglite.query(
    `select id from public.eventos where espaco_id = $1 and dados::text like $2`,
    [dono.espacoId, `%${registroUnico}%`],
  )
  expect(eventos.rows).toEqual([])
})

it('DIN.4: assinaturas entram na prévia e na exportação do titular e saem antes dos vínculos na exclusão', async () => {
  const p = DEMO_IDS.filhoA1
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, p))
  expect(previa.contagens).toMatchObject({ vinculos: 1, assinaturas: 1 })
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, p, [...todos, 'dinheiro']))
  expect(exportado.blocos.dinheiro!.assinaturas).toHaveLength(1)
  expect(exportado.blocos.dinheiro!.assinaturas![0]).toMatchObject({
    id: DEMO_IDS.assinaturaA1,
    vinculoId: DEMO_IDS.vinculoA1,
  })
  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, p, previa.nome))
  const restantesA = await banco.pglite.query(
    `select id from public.assinaturas where espaco_id = $1 and vinculo_id = $2`,
    [dono.espacoId, DEMO_IDS.vinculoA1],
  )
  expect(restantesA.rows).toEqual([])
  const outroEspaco = await banco.pglite.query(
    `select count(*)::int as total from public.assinaturas where espaco_id = $1`,
    [DEMO_IDS.espacoB],
  )
  expect(outroEspaco.rows).toEqual([{ total: 1 }])
  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, resultado.pedidoId))
  expect(pedido[0]!.resumo).toMatchObject({ assinaturas: 1, vinculos: 1 })
})

it('DIN.4 (LGPD): pagador sem relação com assinatura aberta de outro aluno recebe impedimento e nada é apagado; assinatura do próprio vínculo continua sendo apagada', async () => {
  const { criarAssinatura } = await import('../blocos/dinheiro/index.ts')
  const { abrirVinculo, criar: criarPessoa } = await import('../blocos/pessoas/index.ts')

  // 1. Cria pagador sem nenhuma relação familiar com Bento (vinculoA4).
  const pagadorSemRelacao = await criarPessoa(executar, dono, {
    nome: 'Pagador Sem Relação',
    telefone: '+5521988887766',
  })
  expect(pagadorSemRelacao.ok).toBe(true)
  if (!pagadorSemRelacao.ok) return

  const assinaturaAlheia = await criarAssinatura(executar, dono, {
    vinculoId: DEMO_IDS.vinculoA4,
    ofertaId: DEMO_IDS.ofertaMensalSedeA,
    pagadorId: pagadorSemRelacao.dados.id,
    diaVencimento: 10,
  })
  expect(assinaturaAlheia.ok).toBe(true)
  if (!assinaturaAlheia.ok) return

  // Prévia e exclusão são impedidas enquanto a assinatura de outro aluno estiver aberta.
  const previaAberta = await executar(dono, (tx) => previaTitular(tx, dono, pagadorSemRelacao.dados.id))
  expect(previaAberta.impedimento).toBe('Primeiro troque o pagador das assinaturas')
  await expect(
    executar(dono, (tx) => apagarTitular(tx, dono, pagadorSemRelacao.dados.id, 'Pagador Sem Relação')),
  ).rejects.toMatchObject({ status: 409, message: 'Primeiro troque o pagador das assinaturas' })

  // Nada foi apagado: pagador, aluno e assinatura permanecem intactos.
  expect(
    (await banco.db.select().from(pessoas).where(eq(pessoas.id, pagadorSemRelacao.dados.id))),
  ).toHaveLength(1)
  const assinaturaMantida = await banco.pglite.query(
    `select id, pagador_id, fim_em from public.assinaturas where espaco_id = $1 and id = $2`,
    [dono.espacoId, assinaturaAlheia.dados.id],
  )
  expect(assinaturaMantida.rows).toEqual([
    { id: assinaturaAlheia.dados.id, pagador_id: pagadorSemRelacao.dados.id, fim_em: null },
  ])

  // Assinatura com fim_em futuro (fim_em > dia) ainda vigente também impede a exclusão.
  await banco.pglite.query(
    `update public.assinaturas set fim_em = ((now() at time zone 'America/Sao_Paulo')::date + 1) where espaco_id = $1 and id = $2`,
    [dono.espacoId, assinaturaAlheia.dados.id],
  )
  const previaFutura = await executar(dono, (tx) => previaTitular(tx, dono, pagadorSemRelacao.dados.id))
  expect(previaFutura.impedimento).toBe('Primeiro troque o pagador das assinaturas')

  // Quando a assinatura alheia já está encerrada (fim_em <= dia), o pagador pode ser apagado e a assinatura do outro aluno é preservada com pagador_id = null.
  await banco.pglite.query(
    `update public.assinaturas set fim_em = (now() at time zone 'America/Sao_Paulo')::date where espaco_id = $1 and id = $2`,
    [dono.espacoId, assinaturaAlheia.dados.id],
  )
  const previaEncerrada = await executar(dono, (tx) => previaTitular(tx, dono, pagadorSemRelacao.dados.id))
  expect(previaEncerrada.impedimento).toBeNull()
  await executar(dono, (tx) => apagarTitular(tx, dono, pagadorSemRelacao.dados.id, 'Pagador Sem Relação'))

  expect(
    (await banco.db.select().from(pessoas).where(eq(pessoas.id, pagadorSemRelacao.dados.id))),
  ).toHaveLength(0)
  const assinaturaPreservada = await banco.pglite.query(
    `select id, pagador_id, vinculo_id from public.assinaturas where espaco_id = $1 and id = $2`,
    [dono.espacoId, assinaturaAlheia.dados.id],
  )
  expect(assinaturaPreservada.rows).toEqual([
    { id: assinaturaAlheia.dados.id, pagador_id: null, vinculo_id: DEMO_IDS.vinculoA4 },
  ])

  // 2. Titular adulto que paga a assinatura do próprio vínculo continua sendo apagado por inteiro.
  const adultoProprio = await criarPessoa(executar, dono, {
    nome: 'Adulto Próprio Pagador',
    telefone: '+5521977776655',
  })
  expect(adultoProprio.ok).toBe(true)
  if (!adultoProprio.ok) return

  const vinculoAdulto = await abrirVinculo(executar, dono, adultoProprio.dados.id, {
    grupoId: DEMO_IDS.grupoA,
  })
  expect(vinculoAdulto.ok).toBe(true)
  if (!vinculoAdulto.ok) return

  const assinaturaPropria = await criarAssinatura(executar, dono, {
    vinculoId: vinculoAdulto.dados.vinculo.id,
    ofertaId: DEMO_IDS.ofertaMensalSedeA,
    pagadorId: adultoProprio.dados.id,
    diaVencimento: 15,
  })
  expect(assinaturaPropria.ok).toBe(true)
  if (!assinaturaPropria.ok) return

  const previaProprio = await executar(dono, (tx) => previaTitular(tx, dono, adultoProprio.dados.id))
  expect(previaProprio.impedimento).toBeNull()
  await executar(dono, (tx) => apagarTitular(tx, dono, adultoProprio.dados.id, 'Adulto Próprio Pagador'))

  expect(
    (await banco.db.select().from(pessoas).where(eq(pessoas.id, adultoProprio.dados.id))),
  ).toHaveLength(0)
  const assinaturaPropriaRestante = await banco.pglite.query(
    `select id from public.assinaturas where espaco_id = $1 and id = $2`,
    [dono.espacoId, assinaturaPropria.dados.id],
  )
  expect(assinaturaPropriaRestante.rows).toEqual([])
})

it('DIN.6 (LGPD): bloqueia exclusão com cobrança aberta ou parcial, exporta cobranças/itens/recebimentos e preserva histórico pago/cancelado com pagador_id e assinatura_id desligados', async () => {
  const { cancelarCobranca, registrarRecebimento } = await import('../blocos/dinheiro/index.ts')
  const { gerarCsvTitular } = await import('../lib/dados-titular.ts')

  // 1. Exportação de Carla (pagadora com cobranças do seed, incluindo lembretes do DIN.15) inclui as coleções financeiras.
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.carlaA, [...todos, 'dinheiro']))
  expect(exportado.blocos.dinheiro!.cobrancas).toHaveLength(5)
  expect(exportado.blocos.dinheiro!.cobranca_itens).toHaveLength(5)
  expect(exportado.blocos.dinheiro!.recebimentos).toHaveLength(2)
  const csv = gerarCsvTitular(exportado)
  expect(csv).toContain('cobrancas')
  expect(csv).toContain('recebimentos')

  // 2. Remove os vínculos dos filhos e encerra a assinatura da Ana para isolar o impedimento de cobrança em aberto.
  await banco.pglite.query(
    `delete from public.relacoes where espaco_id = $1 and relacionada_id = $2`,
    [dono.espacoId, DEMO_IDS.carlaA],
  )
  await banco.pglite.query(
    `update public.assinaturas set fim_em = (now() at time zone 'America/Sao_Paulo')::date where espaco_id = $1 and id = $2`,
    [dono.espacoId, DEMO_IDS.assinaturaA3],
  )

  const previaComAberto = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.carlaA))
  expect(previaComAberto.impedimento).toBe('Primeiro resolva as cobranças em aberto')
  expect(previaComAberto.contagens).toMatchObject({ cobrancas: 5, cobranca_itens: 5, recebimentos: 2 })
  await expect(
    executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.carlaA, 'Carla Souza')),
  ).rejects.toMatchObject({ status: 409, message: 'Primeiro resolva as cobranças em aberto' })

  // 3. Quita a parcial e cancela as abertas: agora a exclusão é permitida e preserva as cobranças sem pagador_id.
  const quitacao = await registrarRecebimento(executar, dono, DEMO_IDS.cobrancaParcialA, {
    valorCentavos: 6200,
    forma: 'pix',
  })
  expect(quitacao.ok).toBe(true)
  const cancelamento = await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaAtrasoA, {
    motivo: 'isencao',
  })
  expect(cancelamento.ok).toBe(true)
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaLembreteAntesA, { motivo: 'isencao' })).ok,
  ).toBe(true)
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaLembreteDepoisA, { motivo: 'isencao' })).ok,
  ).toBe(true)

  const previaResolvida = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.carlaA))
  expect(previaResolvida.impedimento).toBeNull()
  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.carlaA, 'Carla Souza'))

  expect((await banco.db.select().from(pessoas).where(eq(pessoas.id, DEMO_IDS.carlaA)))).toHaveLength(0)
  const cobrancasPreservadas = await banco.pglite.query(
    `select id, pagador_id, situacao, valor_total_centavos from public.cobrancas where espaco_id = $1 and id in ($2, $3) order by id`,
    [dono.espacoId, DEMO_IDS.cobrancaParcialA, DEMO_IDS.cobrancaAtrasoA],
  )
  expect(cobrancasPreservadas.rows).toEqual([
    { id: DEMO_IDS.cobrancaParcialA, pagador_id: null, situacao: 'paga', valor_total_centavos: 16200 },
    { id: DEMO_IDS.cobrancaAtrasoA, pagador_id: null, situacao: 'cancelada', valor_total_centavos: 12000 },
  ])
  const recebimentosPreservados = await banco.pglite.query(
    `select count(*)::int as total from public.recebimentos where espaco_id = $1 and cobranca_id = $2`,
    [dono.espacoId, DEMO_IDS.cobrancaParcialA],
  )
  expect(recebimentosPreservados.rows).toEqual([{ total: 2 }])

  // 4. Excluir Gabriel (filhoA1), cuja assinaturaA1 aparece em cobrancaItemPagaA (cobrança paga), desliga assinatura_id = null sem apagar o item financeiro.
  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.filhoA1, 'Gabriel Exemplo'))
  const itemPreservado = await banco.pglite.query(
    `select id, assinatura_id, valor_centavos from public.cobranca_itens where espaco_id = $1 and id = $2`,
    [dono.espacoId, DEMO_IDS.cobrancaItemPagaA],
  )
  expect(itemPreservado.rows).toEqual([
    { id: DEMO_IDS.cobrancaItemPagaA, assinatura_id: null, valor_centavos: 18000 },
  ])
})

it('DIN.9 LGPD: exporta acordos, conta na prévia e desliga pagador_id em acordos sem apagar o histórico financeiro', async () => {
  const { cancelarCobranca } = await import('../blocos/dinheiro/index.ts')
  const { gerarCsvTitular } = await import('../lib/dados-titular.ts')

  // 1. Exportação de pessoaA2 (Marina Exemplo) inclui os dois acordos do seed (nova_data e parcelamento).
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.pessoaA2, [...todos, 'dinheiro']))
  expect(exportado.blocos.dinheiro!.acordos).toHaveLength(2)
  const csv = gerarCsvTitular(exportado)
  expect(csv).toContain('acordos')

  // 2. Prévia contabiliza acordos e bloqueia enquanto cobrancaAtrasoAntigoA e parcelas estão abertas.
  const previaBloqueada = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.pessoaA2))
  expect(previaBloqueada.contagens.acordos).toBe(2)
  expect(previaBloqueada.impedimento).toBe('Primeiro resolva as cobranças em aberto')

  // 3. Quita/cancela as cobranças abertas de pessoaA2 e apaga o titular: acordos permanecem com pagador_id = NULL.
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaAtrasoAntigoA, { motivo: 'isencao' })).ok,
  ).toBe(true)
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaParcelaA1, { motivo: 'isencao' })).ok,
  ).toBe(true)
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaParcelaA2, { motivo: 'isencao' })).ok,
  ).toBe(true)
  expect(
    (await cancelarCobranca(executar, dono, DEMO_IDS.cobrancaAvulsaA, { motivo: 'isencao' })).ok,
  ).toBe(true)

  const previaLivre = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.pessoaA2))
  expect(previaLivre.impedimento).toBeNull()
  expect(previaLivre.contagens.acordos).toBe(2)

  await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.pessoaA2, 'Marina Exemplo'))
  expect((await banco.db.select().from(pessoas).where(eq(pessoas.id, DEMO_IDS.pessoaA2)))).toHaveLength(0)

  const acordosPreservados = await banco.pglite.query(
    `select id, pagador_id, tipo from public.acordos where espaco_id = $1 and id in ($2, $3) order by id`,
    [dono.espacoId, DEMO_IDS.acordoNovaDataA, DEMO_IDS.acordoParcelamentoA],
  )
  expect(acordosPreservados.rows).toEqual([
    { id: DEMO_IDS.acordoNovaDataA, pagador_id: null, tipo: 'nova_data' },
    { id: DEMO_IDS.acordoParcelamentoA, pagador_id: null, tipo: 'parcelamento' },
  ])
})

it('COM.2 (LGPD): mensagens entram na prévia e na exportação do titular e são apagadas na exclusão sem afetar outro espaço', async () => {
  const { gerarCsvTitular } = await import('../lib/dados-titular.ts')
  const { prepararMensagem } = await import('../blocos/comunicacao/index.ts')

  const preparada = await prepararMensagem(executar, dono, {
    pessoaId: DEMO_IDS.pessoaA1,
    modelo: 'boas_vindas',
    origem: { bloco: 'pessoas' },
    chave: 'lgpd:com2:pessoaA1',
  })
  expect(preparada.ok).toBe(true)

  const previa = await executar(dono, (tx) => previaTitular(tx, dono, DEMO_IDS.pessoaA1))
  expect(previa.contagens.mensagens).toBe(1)

  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, DEMO_IDS.pessoaA1, todos))
  expect(exportado.blocos.comunicacao!.mensagens).toHaveLength(1)
  expect(exportado.blocos.comunicacao!.mensagens![0]).toMatchObject({
    pessoaId: DEMO_IDS.pessoaA1,
    telefone: '+5521999990001',
    modeloChave: 'boas_vindas',
  })
  const csv = gerarCsvTitular(exportado)
  expect(csv).toContain('mensagens')
  expect(csv).toContain('+5521999990001')

  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, DEMO_IDS.pessoaA1, 'Lucas Exemplo'))
  const restantesA = await banco.pglite.query(
    `select id from public.mensagens where espaco_id = $1 and pessoa_id = $2`,
    [dono.espacoId, DEMO_IDS.pessoaA1],
  )
  expect(restantesA.rows).toEqual([])

  const outroEspaco = await banco.pglite.query(
    `select count(*)::int as total from public.mensagens where espaco_id = $1`,
    [DEMO_IDS.espacoB],
  )
  expect(outroEspaco.rows).toEqual([{ total: 1 }])

  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, resultado.pedidoId))
  expect(pedido[0]!.resumo).toMatchObject({ mensagens: 1 })
})

it('RET.2 (LGPD): riscos entram na prévia e na exportação e somem na exclusão, sem afetar outra pessoa nem outro espaço', async () => {
  const p = DEMO_IDS.filhoA1
  const contar = async (filtro: string, valor: string) => {
    const { rows } = await banco.pglite.query<{ frequencia: number; financeiros: number }>(
      `select (select count(*)::int from public.riscos where ${filtro}) as frequencia,
        (select count(*)::int from public.riscos_financeiros where ${filtro}) as financeiros`, [valor])
    return rows[0]!
  }
  const espacoBAntes = await contar('espaco_id = $1', DEMO_IDS.espacoB)
  expect(espacoBAntes.frequencia).toBeGreaterThan(0)
  const previa = await executar(dono, (tx) => previaTitular(tx, dono, p))
  expect(previa.contagens).toMatchObject({ riscos: 1, riscos_financeiros: 1 })
  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, p, todos))
  expect(exportado.blocos.retencao).toMatchObject({ riscos: [{ pessoaId: p }], riscos_financeiros: [{ pessoaId: p }] })

  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, p, 'Gabriel Exemplo'))
  expect(await contar('pessoa_id = $1', p)).toEqual({ frequencia: 0, financeiros: 0 })
  expect(await contar('pessoa_id = $1', DEMO_IDS.filhoA2)).toEqual({ frequencia: 1, financeiros: 1 })
  expect(await contar('espaco_id = $1', DEMO_IDS.espacoB)).toEqual(espacoBAntes)
  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, resultado.pedidoId))
  expect(pedido[0]!.resumo).toMatchObject({ riscos: 1, riscos_financeiros: 1 })
})

it('ATD.1 (LGPD): contatos recebidos reconhecidos e desconhecidos pelo telefone do titular entram na prévia, exportação e exclusão, sem afetar outra pessoa ou espaço', async () => {
  const { gerarCsvTitular } = await import('../lib/dados-titular.ts')
  const { contatosRecebidos } = await import('../blocos/atendimento/index.ts')

  // Titular cadastrado sem o nono dígito no celular para provar equivalência canônica na LGPD.
  const titularId = gerarId()
  await banco.db.insert(pessoas).values({
    id: titularId,
    espacoId: dono.espacoId,
    nome: 'Titular WhatsApp Teste',
    telefone: '+552198887777',
    origem: 'whatsapp',
  })

  const contatoReconhecidoId = gerarId()
  const contatoDesconhecidoMesmoNumeroId = gerarId()
  const contatoOutraPessoaId = gerarId()
  const base = new Date('2026-12-26T12:00:00.000Z')
  await banco.db.insert(contatosRecebidos).values([
    {
      id: contatoReconhecidoId,
      espacoId: dono.espacoId,
      canal: 'whatsapp',
      telefone: '+5521998887777',
      pessoaId: titularId,
      tipoReconhecido: 'cliente',
      recebidoEm: base,
      ultimaMensagemEm: base,
      situacao: 'pendente',
    },
    {
      id: contatoDesconhecidoMesmoNumeroId,
      espacoId: dono.espacoId,
      canal: 'whatsapp',
      telefone: '+5521998887777',
      pessoaId: null,
      tipoReconhecido: 'desconhecido',
      recebidoEm: new Date(base.getTime() - 6 * 60 * 60 * 1000),
      ultimaMensagemEm: new Date(base.getTime() - 6 * 60 * 60 * 1000),
      situacao: 'pendente',
    },
    {
      id: contatoOutraPessoaId,
      espacoId: dono.espacoId,
      canal: 'whatsapp',
      telefone: '+5521998887777',
      pessoaId: DEMO_IDS.pessoaA2,
      tipoReconhecido: 'cliente',
      recebidoEm: new Date(base.getTime() - 12 * 60 * 60 * 1000),
      ultimaMensagemEm: new Date(base.getTime() - 12 * 60 * 60 * 1000),
      situacao: 'pendente',
    },
  ])

  const espacoBAntes = await banco.pglite.query<{ total: number }>(
    `select count(*)::int as total from public.contatos_recebidos where espaco_id = $1`,
    [DEMO_IDS.espacoB],
  )

  const previa = await executar(dono, (tx) => previaTitular(tx, dono, titularId))
  expect(previa.contagens.contatos_recebidos).toBe(2)

  const exportado = await executar(dono, (tx) => exportarTitular(tx, dono, titularId, todos))
  const idsExportados = (exportado.blocos.atendimento?.contatos_recebidos ?? []).map((r) => r.id).sort()
  expect(idsExportados).toEqual([contatoReconhecidoId, contatoDesconhecidoMesmoNumeroId].sort())
  const csv = gerarCsvTitular(exportado)
  expect(csv).toContain('contatos_recebidos')
  expect(csv).toContain('+5521998887777')

  const resultado = await executar(dono, (tx) => apagarTitular(tx, dono, titularId, 'Titular WhatsApp Teste'))
  const restantesTitular = await banco.pglite.query(
    `select id from public.contatos_recebidos where espaco_id = $1 and id in ($2, $3)`,
    [dono.espacoId, contatoReconhecidoId, contatoDesconhecidoMesmoNumeroId],
  )
  expect(restantesTitular.rows).toEqual([])

  // Contato vinculado explicitamente a outra pessoa e contatos do espaço B permanecem intactos.
  const restanteOutraPessoa = await banco.pglite.query(
    `select id from public.contatos_recebidos where espaco_id = $1 and id = $2`,
    [dono.espacoId, contatoOutraPessoaId],
  )
  expect(restanteOutraPessoa.rows).toEqual([{ id: contatoOutraPessoaId }])

  const espacoBDepois = await banco.pglite.query<{ total: number }>(
    `select count(*)::int as total from public.contatos_recebidos where espaco_id = $1`,
    [DEMO_IDS.espacoB],
  )
  expect(espacoBDepois.rows).toEqual(espacoBAntes.rows)

  const pedido = await banco.db.select().from(pedidosTitular).where(eq(pedidosTitular.id, resultado.pedidoId))
  expect(pedido[0]!.resumo).toMatchObject({ contatos_recebidos: 2 })
})
