import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import type { LinkAceiteGeradoDto } from '../../lib/documentos.ts'
import { salvarModeloMensagem } from '../comunicacao/index.ts'
import { resolverNomeRotina } from '../../lib/automacoes.ts'
import { criarApp } from '../../servidor/app.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { comTransacaoNoBanco, comTransacaoPublicaNoBanco, comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarTradutorDoEspaco, gerarId, gerarLink } from '../nucleo/index.ts'
import { consultarAceitesDoLink, registrarAceiteDoLink } from './aceite-link.ts'
import { termos, termoVersoes } from './esquema.ts'
import { criarRotasDocumentos, type VariaveisRotasDocumentos } from './rotas.ts'
import { acrescentarTermosDoPacote, EXECUTORES_DOCUMENTOS, ROTINAS_DOCUMENTOS } from './rotinas.ts'
import { criarTermo, listarFamiliasPendentes, listarTermos, publicarVersao, situacaoAceites, temAceite } from './servico.ts'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const AGORA = new Date('2026-12-24T15:00:00Z')
let banco: BancoTeste
const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
const publico = <T>(fn: (tx: TransacaoNodePg) => Promise<T>, pessoaId = DEMO_IDS.carlaA) =>
  comTransacaoPublicaNoBanco(banco.db, { espacoId: DEMO_IDS.espacoA, pessoaId, finalidade: 'aceite' }, (tx) => fn(tx as unknown as TransacaoNodePg))
async function preparar() { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }
async function termo(tipo: string) {
  const lista = await listarTermos(executar, DONO)
  if (!lista.ok) throw new Error('Lista indisponível')
  return lista.dados.find((t) => t.tipo === tipo)!
}

describe('DOC.4: demais termos', () => {
  afterEach(async () => { await banco?.fechar() })

  it('CA2: Carla aceita mensagens para si pela rota pública; versão antiga, outro responsável e outro espaço não servem', async () => {
    await preparar()
    const mensagens = await termo('mensagens')
    // Um segundo responsável da mesma criança não herda o opt-in pessoal da Carla.
    await banco.db.execute(sql`insert into public.relacoes (id, espaco_id, pessoa_id, relacionada_id, tipo, contato_principal)
      values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.anaA}::uuid, ${DEMO_IDS.maeA}::uuid, 'outro', false)`)
    const gerado = await gerarLink(executar, DONO, { pessoaId: DEMO_IDS.carlaA, finalidade: 'aceite' })
    if (!gerado.ok) throw new Error('Link indisponível')
    const app = criarApp({
      executarTransacaoPublicaSemLink: (_env, fn) => comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    })
    const env: Bindings = { AMBIENTE: 'teste', LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) } }
    const aceitar = (criancaId: string, termoVersaoId = mensagens.versaoAtual.id) => app.request('http://localhost/api/publico/aceite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: gerado.dados.token, criancaId, termoVersaoId }),
    }, env)
    expect(await temAceite(executar, DONO, DEMO_IDS.carlaA, 'mensagens')).toBe(false)
    const antes = await publico(consultarAceitesDoLink)
    expect(antes?.pessoal?.pendentes).toEqual([expect.objectContaining({ titulo: mensagens.titulo, obrigatorio: false })])
    expect(antes?.criancas.every((c) => c.pendentes.every((t) => t.termoVersaoId !== mensagens.versaoAtual.id))).toBe(true)
    const aceito = await aceitar(DEMO_IDS.anaA)
    expect(aceito.status).toBe(200)
    const registro = await aceito.json()
    expect((await aceitar(DEMO_IDS.bentoA)).status).toBe(200)
    expect(await (await aceitar(DEMO_IDS.bentoA)).json()).toEqual(registro)
    const gravados = await banco.db.execute<{ total: number }>(sql`select count(*)::int total from public.aceites where termo_versao_id = ${mensagens.versaoAtual.id}::uuid`)
    expect(gravados.rows[0]?.total).toBe(1)
    expect(await temAceite(executar, DONO, DEMO_IDS.carlaA, 'mensagens')).toBe(true)
    expect(await temAceite(executar, DONO, DEMO_IDS.maeA, 'mensagens')).toBe(false)
    expect(await temAceite(executar, { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }, DEMO_IDS.carlaA, 'mensagens')).toBe(false)
    expect((await publico(consultarAceitesDoLink))?.pessoal).toBeUndefined()
    const v2 = await publicarVersao(executar, DONO, mensagens.id, { texto: 'Autorizo pessoalmente mensagens da escola com o novo texto.' })
    expect(v2.ok).toBe(true)
    expect(await temAceite(executar, DONO, DEMO_IDS.carlaA, 'mensagens')).toBe(false)
    expect((await aceitar(DEMO_IDS.anaA)).status).toBe(409)
    expect((await publico(consultarAceitesDoLink))?.pessoal?.pendentes[0]?.versao).toBe(2)
  })

  it('CA3: cria título, texto e versão 1 atomicamente, obrigatório por padrão para todas as famílias ativas; equipe recebe 403', async () => {
    await preparar()
    const app = new Hono<{ Variables: VariaveisRotasDocumentos }>()
    let contexto = DONO
    app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    app.route('/api/documentos', criarRotasDocumentos({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn) }))
    const criar = () => app.request('/api/documentos/termos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ titulo: 'Regulamento da escola', texto: 'Regras de convivência da escola.' }) })
    contexto = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
    expect((await criar()).status).toBe(403)
    contexto = DONO
    const res = await criar()
    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const corpo = await res.json()
    expect(corpo.termo).toMatchObject({ tipo: 'outro', titulo: 'Regulamento da escola', obrigatorio: true,
      versaoAtual: { versao: 1, texto: 'Regras de convivência da escola.' } })
    const pendentes = await listarFamiliasPendentes(executar, DONO, { agora: AGORA, termoId: corpo.termo.id })
    expect(pendentes.ok && pendentes.dados.totalPessoas).toBe(4)
    expect(pendentes.ok && pendentes.dados.totalFamilias).toBe(2)
    const opcional = await criarTermo(executar, DONO, { titulo: 'Atividade opcional', texto: 'Leitura opcional.', obrigatorio: false })
    expect(opcional.ok).toBe(true)
    const situacao = await situacaoAceites(executar, DONO, DEMO_IDS.filhoA1)
    expect(situacao.ok && situacao.dados.map((t) => t.titulo)).toEqual(['Consentimento para os dados da criança', 'Regulamento da escola'])
  })

  it('CA4: filtro por termo inclui opcionais sem torná-los pendência obrigatória; imagem vale por criança e mensagens pelo contato principal', async () => {
    await preparar()
    const imagem = await termo('uso_imagem')
    const mensagens = await termo('mensagens')
    const semFiltro = await listarFamiliasPendentes(executar, DONO, { agora: AGORA })
    expect(semFiltro.ok && semFiltro.dados.totalPessoas).toBe(3)
    const filtro = await listarFamiliasPendentes(executar, DONO, { agora: AGORA, termoId: imagem.id })
    expect(filtro.ok && filtro.dados.totalPessoas).toBe(4)
    expect(await publico((tx) => registrarAceiteDoLink(tx, { criancaId: DEMO_IDS.anaA, termoVersaoId: imagem.versaoAtual.id }))).toMatchObject({ ok: true })
    expect(await temAceite(executar, DONO, DEMO_IDS.carlaA, 'uso_imagem', DEMO_IDS.anaA)).toBe(true)
    expect(await temAceite(executar, DONO, DEMO_IDS.carlaA, 'uso_imagem', DEMO_IDS.bentoA)).toBe(false)
    expect(await temAceite(executar, DONO, DEMO_IDS.maeA, 'uso_imagem', DEMO_IDS.anaA)).toBe(false)
    expect((await listarFamiliasPendentes(executar, DONO, { agora: AGORA, termoId: imagem.id })).ok).toBe(true)
    await publico((tx) => registrarAceiteDoLink(tx, { criancaId: DEMO_IDS.anaA, termoVersaoId: mensagens.versaoAtual.id }))
    const apos = await listarFamiliasPendentes(executar, DONO, { agora: AGORA, termoId: mensagens.id })
    expect(apos.ok && apos.dados.familias.map((f) => f.responsavel?.id)).toEqual([DEMO_IDS.maeA])
    expect(await listarFamiliasPendentes(executar, DONO, { termoId: 'invalido' })).toMatchObject({ ok: false, status: 400 })
  })

  it('viagem permanece marcada nas configurações e fica fora do link até COM.12; nem inserção direta no banco contorna a confirmação', async () => {
    await preparar()
    const viagem = await termo('viagem')
    expect(viagem).toMatchObject({ obrigatorio: false, exigeConfirmacao: true })
    expect((await publico(consultarAceitesDoLink))?.criancas.flatMap((c) => c.pendentes)).not.toContainEqual(expect.objectContaining({ termoVersaoId: viagem.versaoAtual.id }))
    expect(viagem.versaoAtual.texto).not.toContain('Este texto é uma base provisória')
    expect(await publico((tx) => registrarAceiteDoLink(tx, { criancaId: DEMO_IDS.anaA, termoVersaoId: viagem.versaoAtual.id }))).toEqual({ ok: false, motivo: 'indisponivel' })
    const inserir = (tx: TransacaoNodePg) => tx.execute(sql`insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
      values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${viagem.versaoAtual.id}::uuid, ${DEMO_IDS.carlaA}::uuid, ${DEMO_IDS.anaA}::uuid, 'link')`)
    for (const tentar of [() => publico(inserir), () => inserir(banco.db as unknown as TransacaoNodePg)]) {
      expect(await tentar().then(() => 'gravou').catch(extrairCodigoErroBanco)).toBe('23514')
    }
    const situacao = await situacaoAceites(executar, DONO, DEMO_IDS.filhoA1)
    expect(situacao.ok && situacao.dados).toEqual([expect.objectContaining({ pendente: false })])
  })

  it('tarefa de espaços existentes roda como app_sistema, é idempotente e preserva os ajustes do dono', async () => {
    await preparar()
    const lista = await listarTermos(executar, DONO)
    if (!lista.ok) throw new Error('Lista indisponível')
    const remover = lista.dados.filter((t) => ['mensagens', 'viagem'].includes(t.tipo))
    // O evento de demonstração (EVT.1) exige o termo de viagem; um espaço antigo não tem essa referência.
    await banco.db.execute(sql`update public.eventos_espaco set termo_exigido_id = null`)
    for (const t of remover) {
      await banco.db.delete(termoVersoes).where(eq(termoVersoes.termoId, t.id))
      await banco.db.delete(termos).where(eq(termos.id, t.id))
    }
    const imagem = await termo('uso_imagem')
    await publicarVersao(executar, DONO, imagem.id, { texto: 'Texto de imagem ajustado pelo dono.' })
    expect(ROTINAS_DOCUMENTOS[0]?.criarTarefas({} as never)).toEqual([expect.objectContaining({ chaveIdempotencia: 'documentos.completar_termos_doc4' })])
    expect(Object.keys(EXECUTORES_DOCUMENTOS)).toEqual(['documentos.completar_termos_doc4'])
    expect(resolverNomeRotina('documentos.completar_termos_doc4', criarTradutorDoEspaco({ pacoteId: 'artes-marciais' }))).toBe('Acrescentar termos iniciais')
    for (let i = 0; i < 2; i++) await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => acrescentarTermosDoPacote(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA))
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: AGORA,
      rotinas: ROTINAS_DOCUMENTOS, executores: EXECUTORES_DOCUMENTOS })
    expect(rodada).toMatchObject({ tarefasCriadas: 2, feitas: 2, falharam: 0 })
    const repetida = await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: AGORA,
      rotinas: ROTINAS_DOCUMENTOS, executores: EXECUTORES_DOCUMENTOS })
    expect(repetida).toMatchObject({ tarefasCriadas: 0, tarefasProcessadas: 0 })
    const depois = await listarTermos(executar, DONO)
    expect(depois.ok && depois.dados).toHaveLength(4)
    expect(depois.ok && depois.dados.find((t) => t.tipo === 'uso_imagem')?.versaoAtual).toMatchObject({ versao: 2, texto: 'Texto de imagem ajustado pelo dono.' })
    const b = await banco.db.select().from(termos).where(eq(termos.espacoId, DEMO_IDS.espacoB))
    expect(b).toHaveLength(4)
    const versoesImagem = await banco.db.select().from(termoVersoes).where(and(eq(termoVersoes.espacoId, DEMO_IDS.espacoA), eq(termoVersoes.termoId, imagem.id)))
    expect(versoesImagem).toHaveLength(2)
  })
  it('revisão 1: Carla aceita tudo que o link oferece e a consulta fica sem pendências', async () => {
    await preparar()
    const antes = await publico(consultarAceitesDoLink)
    expect(antes).not.toBeNull()
    expect(antes?.criancas.flatMap((c) => c.pendentes).some((t) => t.exigeConfirmacao)).toBe(false)
    for (const c of antes!.criancas) {
      for (const t of c.pendentes) {
        expect(await publico((tx) => registrarAceiteDoLink(tx, { criancaId: c.id, termoVersaoId: t.termoVersaoId }))).toMatchObject({ ok: true })
      }
    }
    for (const t of antes!.pessoal?.pendentes ?? []) {
      expect(await publico((tx) => registrarAceiteDoLink(tx, { criancaId: antes!.pessoal!.referenciaCriancaId, termoVersaoId: t.termoVersaoId }))).toMatchObject({ ok: true })
    }
    const depois = await publico(consultarAceitesDoLink)
    expect(depois?.criancas).toEqual([])
    expect(depois?.pessoal).toBeUndefined()
  })

  it('revisão 2: termo opcional envia mensagem neutra aos dois irmãos, sem reutilizar o modelo de consentimento', async () => {
    await preparar()
    const app = new Hono<{ Variables: VariaveisRotasDocumentos }>()
    app.use('*', async (c, next) => { c.set('contexto', DONO); await next() })
    // O prazo do link é conferido pelo relógio do banco: esta rota usa o dia real.
    app.route('/api/documentos', criarRotasDocumentos({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => new Date() }))
    const consentimento = await termo('consentimento_dados')
    const imagem = await termo('uso_imagem')
    const enviar = (termoId: string) => app.request('/api/documentos/links-aceite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA, responsavelId: DEMO_IDS.carlaA, escopo: 'familia', termoId }),
    })
    const obrigatorio = await enviar(consentimento.id)
    expect(obrigatorio.status).toBe(201)
    const dadosObrigatorios = await obrigatorio.json() as { link: LinkAceiteGeradoDto }
    expect(dadosObrigatorios.link.mensagem).toContain('Para as matrículas de Ana e Bento, precisamos do seu aceite:')
    expect((await salvarModeloMensagem(executar, DONO, 'consentimento', { texto: 'Consentimento personalizado obrigatório: {{link}}' })).ok).toBe(true)
    const personalizado = await enviar(consentimento.id)
    expect(personalizado.status).toBe(201)
    expect((await personalizado.json() as { link: LinkAceiteGeradoDto }).link.mensagem).toContain('Consentimento personalizado obrigatório:')
    for (const criancaId of [DEMO_IDS.anaA, DEMO_IDS.bentoA]) {
      expect(await publico((tx) => registrarAceiteDoLink(tx, { criancaId, termoVersaoId: consentimento.versaoAtual.id }))).toMatchObject({ ok: true })
    }
    const opcional = await enviar(imagem.id)
    expect(opcional.status).toBe(201)
    const { link } = await opcional.json() as { link: LinkAceiteGeradoDto }
    expect(link.criancas.map((c) => c.primeiroNome)).toEqual(['Ana', 'Bento'])
    expect(link.mensagem).toContain('Ana e Bento')
    expect(link.mensagem).toContain('opcionais')
    expect(link.mensagem).not.toMatch(/matrícula|precisamos|Consentimento personalizado/i)
    expect(link.mensagem).toContain(link.url)
    await publico((tx) => registrarAceiteDoLink(tx, { criancaId: DEMO_IDS.anaA, termoVersaoId: imagem.versaoAtual.id }))
    const restante = await enviar(imagem.id)
    expect(restante.status).toBe(201)
    expect((await restante.json() as { link: LinkAceiteGeradoDto }).link.criancas.map((c) => c.primeiroNome)).toEqual(['Bento'])
  })

  it('revisão 2: termo de outro espaço e viagem são recusados antes de gerar qualquer link', async () => {
    await preparar()
    const app = new Hono<{ Variables: VariaveisRotasDocumentos }>()
    app.use('*', async (c, next) => { c.set('contexto', DONO); await next() })
    app.route('/api/documentos', criarRotasDocumentos({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => AGORA }))
    const viagem = await termo('viagem')
    const totalLinks = async () => (await banco.db.execute<{ total: number }>(sql`select count(*)::int total from public.links_acesso`)).rows[0]!.total
    const antes = await totalLinks()
    for (const [termoId, status] of [[DEMO_IDS.termoB, 404], [viagem.id, 409], ['invalido', 400]] as const) {
      const res = await app.request('/api/documentos/links-aceite', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ criancaId: DEMO_IDS.anaA, escopo: 'familia', termoId }) })
      expect(res.status).toBe(status)
    }
    expect(await totalLinks()).toBe(antes)
  })

})
