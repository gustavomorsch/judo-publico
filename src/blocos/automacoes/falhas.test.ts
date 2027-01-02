import { semearFalhasAutomacoes } from '../../../scripts/seed/automacoes.ts'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { formatarDiaLocalIso } from '../../lib/automacoes.ts'
import { textoImpedimento } from '../../lib/registro-automacoes.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, comTransacaoSistemaSemEspacoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { executarResumoFalhasRotinasNoBanco } from '../../servidor/resumo-falhas-rotinas.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { ErroTarefaCodigo, gerarId, tarefas, eventos } from '../nucleo/index.ts'
import { obterContatoPessoaNoBanco, obterContatoPessoaSistemaNoBanco, pessoas } from '../pessoas/index.ts'
import { aceites, termos, termoVersoes } from '../documentos/index.ts'
import { criarExecutoresEnvioApi, enviarPelaApiNoBanco, mensagens, registrarSituacaoEnvioApi, retomarEnvioRecusado } from '../comunicacao/index.ts'
import { criarExecutoresReceitas, revisaoPreviaReceita, rotinaDespacharReceitas, type DefinicaoReceita } from './receitas.ts'
import { execucoes, receitas } from './esquema.ts'
import { encaixeFalhas } from './encaixes.ts'
import { listarRegistroNoBanco, reprocessarFalhaNoBanco } from './registro.ts'
import { listarFalhasResumoNoBanco } from './servico.ts'
import { criarRotasRegistroAutomacoes } from './rotas-registro.ts'

const A = DEMO_IDS.espacoA
const P = DEMO_IDS.carlaA
const DONO = CENARIO_DEMO.donoA
const DIA = new Date(Date.now() + 86_400_000)
DIA.setUTCHours(15,0,0,0)
let banco: BancoTeste
const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>, espaco: string = A) =>
  comTransacaoSistemaNoBanco(banco.db, espaco, (tx) => fn(tx as unknown as TransacaoNodePg))
const usuario = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
async function aceitar() {
  const [t] = await banco.db.select().from(termos).where(and(eq(termos.espacoId, A), eq(termos.tipo, 'mensagens')))
  const [v] = await banco.db.select().from(termoVersoes).where(eq(termoVersoes.termoId, t!.id))
  await banco.db.insert(aceites).values({ espacoId: A, termoVersaoId: v!.id, aceitoPor: P, emNomeDe: DEMO_IDS.anaA, canal: 'link' })
  return t!.id
}

const execucaoId = '019a0000-0000-7000-8000-000000003602'
const tarefaId = '019a0000-0000-7000-8000-000000003605'
const agora = new Date()
const filtros = { falhas: '1' }
async function falhas(contexto = DONO, quando = agora) {
  const resultado = await usuario(contexto, (tx) => listarRegistroNoBanco(tx, contexto, filtros, { ambiente: 'teste', agora: quando }))
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados.execucoes
}
function tentar(id: string, versao: string, contexto = DONO) {
  return usuario(contexto, async (tx) => {
    const { rows } = await tx.execute<{ estado: string }>(sql`select privado.reprocessar_automacao(${id},${versao}) as estado`)
    return rows[0]?.estado
  })
}
const tarefa = (id: string) => banco.db.select().from(tarefas).where(eq(tarefas.id, id)).then(([linha]) => linha!)
const linha = () => banco.db.select().from(execucoes).where(eq(execucoes.id, execucaoId)).then(([item]) => item!)
const executar = (definicao: DefinicaoReceita) => processarTarefaAgoraNoBanco(banco.db, { espacoId: A, id: tarefaId },
  { agora: DIA, executores: criarExecutoresReceitas([definicao]) })

describe('AUT.6', () => {
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora })
  }, 60_000)
  afterAll(() => banco.fechar())
  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.tarefas, public.mensagens cascade`)
    await banco.db.delete(aceites).where(eq(aceites.aceitoPor, P))
    await semearFalhasAutomacoes(banco.db, new Date())
  })

  it('Hoje e registro usam a mesma lista, com envio incerto sem botão, tarefa isolada e erro em português', async () => {
    const itens = await falhas()
    expect(itens).toHaveLength(2)
    expect(itens.find((i) => i.id === execucaoId)).toMatchObject({ resultado: 'Falhou. Houve um problema de conexão', versaoFalha: expect.any(String) })
    const incerta = itens.find((i) => i.id !== execucaoId)!
    expect(incerta.impedimento).toMatch(/pode ter chegado/)
    expect(incerta.versaoFalha).toBeUndefined()
    expect(await tentar(incerta.id, '1')).not.toBe('AGENDADA')
    expect(await falhas(CENARIO_DEMO.donoB)).toHaveLength(0)
    expect(await falhas(CENARIO_DEMO.membroAmbosAtivoB)).toHaveLength(0)
    expect(await falhas(CENARIO_DEMO.membroAmbosAtivoA)).toHaveLength(2)
    const versao = itens.find((i) => i.id === execucaoId)!.versaoFalha!
    for (const ctx of [CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
      expect(await tentar(execucaoId, versao, ctx)).toBe('INDISPONIVEL')
    }
    await expect(tentar(execucaoId, versao, CENARIO_DEMO.equipeA)).rejects.toThrow()
    const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    app.use('*', async (c, next) => { c.set('contexto', CENARIO_DEMO.equipeA); await next() })
    app.route('/', criarRotasRegistroAutomacoes({ executarTransacao: (_env, ctx, fn) => usuario(ctx, fn) }))
    expect((await app.request('/registro/reprocessar', { method: 'POST' })).status).toBe(403)
  })

  it('duas abas disputam a mesma tarefa, o gatilho volta para agendada e uma segunda falha tem outra versão', async () => {
    const versao = (await falhas()).find((i) => i.id === execucaoId)!.versaoFalha!
    const antes = await tarefa(tarefaId)
    const pedidos = await Promise.all([tentar(execucaoId, versao), tentar(execucaoId, versao, CENARIO_DEMO.membroAmbosAtivoA)])
    expect([...pedidos].sort()).toEqual(['AGENDADA','INDISPONIVEL'])
    expect(await tarefa(tarefaId)).toMatchObject({ chaveIdempotencia: antes.chaveIdempotencia, situacao: 'pendente', tentativas: 0 })
    expect(await linha()).toMatchObject({ situacao: 'agendada' })
    const auditoria = () => usuario(DONO, (tx) => tx.select().from(eventos).where(eq(eventos.tipo, 'automacoes.reprocessada')))
    const autor = pedidos[0] === 'AGENDADA' ? DONO : CENARIO_DEMO.membroAmbosAtivoA
    expect(await auditoria()).toMatchObject([{ atorId: autor.usuarioId, dados: { tarefaId, receitaId: DEMO_IDS.receitaTesteA } }])
    expect(await usuario(CENARIO_DEMO.equipeA, (tx) => tx.select().from(eventos).where(eq(eventos.tipo, 'automacoes.reprocessada')))).toHaveLength(0)
    await banco.db.update(tarefas).set({ situacao: 'desistiu', tentativas: 4, ultimoErro: 'FALHA_INEDITA' }).where(eq(tarefas.id, tarefaId))
    const segunda = (await falhas()).find((i) => i.id === execucaoId)!
    expect(segunda.resultado).not.toContain('FALHA_INEDITA')
    expect(segunda.versaoFalha).not.toBe(versao)
    expect(await tentar(execucaoId, versao)).toBe('INDISPONIVEL')
    expect(await tentar(execucaoId, segunda.versaoFalha!)).toBe('AGENDADA')
    await executar(receitaTeste)
    expect(await linha()).toMatchObject({ situacao: 'executada', resultado: { mensagemId: expect.any(String) } })
    expect(await falhas()).toHaveLength(1)
  })

  it('desligar ou apagar a execução impede retomar, mesmo com uma aba antiga', async () => {
    const { id, versaoFalha } = (await falhas()).find((i) => i.id === execucaoId)!
    await banco.db.update(receitas).set({ ligada: false }).where(eq(receitas.id, DEMO_IDS.receitaTesteA))
    expect(await tentar(id, versaoFalha!)).toBe('RECEITA_DESLIGADA')
    await banco.db.delete(execucoes).where(eq(execucoes.id, id))
    expect(await tentar(id, versaoFalha!)).toBe('INDISPONIVEL')
  })

  it('prévia alterada impedem a ação no motor', async () => {
    const { id, versaoFalha } = (await falhas()).find((i) => i.id === execucaoId)!
    await banco.db.update(execucoes).set({ aprovacaoId: gerarId(), previaAprovada: 'a'.repeat(64), aguardandoDesde: agora }).where(eq(execucoes.id,id))
    expect(await tentar(id, versaoFalha!)).toBe('AGENDADA')
    const acao = vi.fn(receitaTeste.acao)
    await executar({ ...receitaTeste, acao })
    expect(acao).not.toHaveBeenCalled()
    expect(await linha()).toMatchObject({ situacao: 'aguardando_aprovacao', resultado: { motivo: 'PREVIA_ALTERADA' } })
  })

  it('despacho que desistiu antes de criar execução aparece e reutiliza a própria tarefa', async () => {
    const [item] = await banco.db.insert(tarefas).values({ espacoId: A, tipo: 'automacoes.despachar_receitas',
      chaveIdempotencia: gerarId(), dados: { receita: receitaTeste.chave }, situacao: 'desistiu',
      tentativas: 4, ultimoErro: 'CONEXAO_BANCO_ERRO', concluidaEm: agora, proximaTentativaEm: agora }).returning()
    const despacho = (await falhas()).find((i) => i.id === item!.id)!
    expect(despacho.resultado).toContain('antes de criar')
    expect(await tentar(despacho.id, despacho.versaoFalha!)).toBe('AGENDADA')
    expect(await tarefa(item!.id)).toMatchObject({ situacao: 'pendente', chaveIdempotencia: item!.chaveIdempotencia })
  })
  it('a condição que deixou de valer encerra a tentativa sem executar a ação', async () => {
    const { id, versaoFalha } = (await falhas()).find((i) => i.id === execucaoId)!
    expect(await tentar(id, versaoFalha!)).toBe('AGENDADA')
    const acao = vi.fn(receitaTeste.acao)
    await executar({ ...receitaTeste, condicao: () => 'ORIGEM_RESOLVIDA', acao })
    expect(acao).not.toHaveBeenCalled()
    expect(await linha()).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'ORIGEM_RESOLVIDA' } })
  })

  async function recusaApi() {
    await aceitar()
    await banco.db.update(execucoes).set({ situacao: 'agendada', resultado: {}, concluidaEm: null }).where(eq(execucoes.id, execucaoId))
    await banco.db.update(tarefas).set({ situacao: 'pendente', tentativas: 0, proximaTentativaEm: DIA }).where(eq(tarefas.id, tarefaId))
    const definicao = { ...receitaTeste, acao: async ({ tx, execucaoId }: Parameters<DefinicaoReceita['acao']>[0]) => {
      const pedido = await enviarPelaApiNoBanco(tx, DONO, { pessoaId: P, modelo: 'hello_world',
        origem: { bloco: 'automacoes', id: execucaoId }, chave: `automacoes:${execucaoId}` }, { agora: DIA })
      if (!pedido.ok) throw new Error(pedido.code)
      return { mensagemId: pedido.dados.mensagemId }
    } }
    await executar(definicao)
    const item = await linha()
    expect(item.situacao).toBe('executada')
    const mensagemId = item.resultado.mensagemId!
    const [externa] = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, 'comunicacao.enviar_api'))
    const enviar = vi.fn(async () => ({ desfecho: 'recusada' as const, codigo: '131026' }))
    const processar = (executores = criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar }) })) =>
      processarTarefaAgoraNoBanco(banco.db, { espacoId: A, id: externa!.id }, { agora: DIA, executores })
    await processar()
    expect(enviar).toHaveBeenCalledOnce()
    const registro = (await falhas()).find((i) => i.id === execucaoId)!
    return { mensagemId, externa: externa!, enviar, processar, definicao, registro }
  }

  it('CA1 e CA3: recusa da Meta aparece na execução, conserva as duas chaves e isola aviso atrasado', async () => {
    const { mensagemId, externa, processar, definicao, registro } = await recusaApi()
    expect(registro.resultado).toMatch(/^Falhou\. /)
    expect(registro.resultado).not.toContain('131026')
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('AGENDADA')
    await executar(definicao)
    expect(await tarefa(externa.id)).toMatchObject({ chaveIdempotencia: externa.chaveIdempotencia, situacao: 'pendente' })
    const consultar = () => banco.db.select().from(mensagens).where(eq(mensagens.id, mensagemId)).then(([m]) => m!)
    expect(await consultar()).toMatchObject({ situacao: 'na_fila', chaveIdempotencia: `automacoes:${execucaoId}` })
    const enviada = vi.fn(async () => ({ desfecho: 'aceita' as const, resumoExterno: 'b'.repeat(64) }))
    const exec = criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar: async (entrada) => {
      expect(entrada.referencia).not.toBe(mensagemId)
      await sistema((tx) => registrarSituacaoEnvioApi({ tx, espacoId: A, status: 'failed',
        resumoExterno: 'c'.repeat(64), referencia: mensagemId, codigo: '131026' }))
      return enviada()
    } }) })
    await processar(exec)
    await processar(exec)
    expect(enviada).toHaveBeenCalledOnce()
    await sistema((tx) => registrarSituacaoEnvioApi({ tx, espacoId: A, status: 'delivered',
      resumoExterno: 'b'.repeat(64), referencia: null, codigo: null }))
    expect(await consultar()).toMatchObject({ situacao: 'entregue' })
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('INDISPONIVEL')
    expect(await falhas()).toHaveLength(1)
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.chaveIdempotencia, `automacoes:${execucaoId}`))).toHaveLength(1)
  })

  it('o bloqueio de envio não conta e o estado atual vence o botão antigo', async () => {
    const { mensagemId, registro } = await recusaApi()
    for (const codigo of ['PESSOA_SAIU', 'LIMITE_SEMANAL','ORIGEM_RESOLVIDA']) {
      await banco.db.update(mensagens).set({ falhaCodigo: codigo }).where(eq(mensagens.id, mensagemId))
      expect((await falhas()).some((i) => i.id === execucaoId)).toBe(false)
      expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('INDISPONIVEL')
    }
    for (const situacao of ['enviando','sem_confirmacao','enviada','entregue','lida'] as const) {
      await banco.db.update(mensagens).set({ situacao, falhaCodigo: null, enviadaEm: ['enviada','entregue','lida'].includes(situacao) ? DIA : null })
        .where(eq(mensagens.id,mensagemId))
      expect(await tentar(execucaoId, registro.versaoFalha!)).not.toBe('AGENDADA')
      expect((await falhas()).some((i) => i.id === execucaoId && i.versaoFalha)).toBe(false)
    }
  })

  it('uma receita com o prazo vencido não retoma a aprovação antiga', async () => {
    await banco.db.update(execucoes).set({ aprovacaoId: gerarId(), previaAprovada: 'a'.repeat(64),
      aguardandoDesde: new Date(agora.getTime() - 49 * 3_600_000) }).where(eq(execucoes.id, execucaoId))
    const antiga = (await falhas()).find((i) => i.id === execucaoId)!
    expect(antiga.versaoFalha).toBeUndefined()
    expect(antiga.impedimento).toContain('prazo')
    expect((await tarefa(tarefaId)).situacao).toBe('desistiu')
  })

  it('a retirada do aceite depois do clique impede o retorno à fila externa', async () => {
    const { externa, registro, definicao, enviar } = await recusaApi()
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('AGENDADA')
    await banco.db.delete(aceites).where(eq(aceites.aceitoPor, P))
    await executar(definicao)
    expect(await linha()).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'SEM_ACEITE' } })
    expect((await tarefa(externa.id)).situacao).toBe('feita')
    expect(enviar).toHaveBeenCalledOnce()
  })

  it('dados removidos depois do clique não deixam o motor usar o alvo antigo', async () => {
    const { versaoFalha } = (await falhas()).find((item) => item.id === execucaoId)!
    expect(await tentar(execucaoId, versaoFalha!)).toBe('AGENDADA')
    const execucao = await linha()
    await banco.db.delete(eventos).where(eq(eventos.id, execucao.gatilhoId))
    const acao = vi.fn(receitaTeste.acao)
    await executar({ ...receitaTeste, acao })
    expect(acao).not.toHaveBeenCalled()
    expect(await linha()).toMatchObject({ situacao: 'ignorada', resultado: { motivo: 'DADOS_REMOVIDOS' } })
  })

  it('não entrega outra mensagem quando volta sem aceite ou a origem já foi resolvida', async () => {
    const { externa, registro, definicao, enviar } = await recusaApi()
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('AGENDADA')
    await executar({ ...definicao, condicao: () => 'ORIGEM_RESOLVIDA' })
    expect((await linha()).resultado.motivo).toBe('ORIGEM_RESOLVIDA')
    expect((await tarefa(externa.id)).situacao).toBe('feita')
    expect(enviar).toHaveBeenCalledTimes(1)
  })

  it('CA4: resumo do dia inclui a API uma vez, sem conteúdo pessoal, e retoma depois de erro de e-mail', async () => {
    await recusaApi()
    const env = { RESEND_API_KEY: 'teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', EMAIL_ALERTAS_OPERACAO: 'operacao@demo.example' }
    const corpos: string[] = []
    const fetchEmail = vi.fn(async (_url: string, init?: RequestInit) => {
      corpos.push(String(init?.body))
      return new Response('{}', { status: corpos.length === 1 ? 503 : 200 })
    })
    const dia = new Date('2026-12-23T23:00:00Z')
    const enviar = (minutos: number) => executarResumoFalhasRotinasNoBanco(banco.db, { env, fetchEmail,
      agora: new Date(dia.getTime() + minutos * 60_000) })
    expect(await enviar(0)).toMatchObject({ alertaFalhou: true })
    expect(await enviar(6)).toMatchObject({ alertaEnviado: true })
    await enviar(10)
    expect(fetchEmail).toHaveBeenCalledTimes(2)
    expect(corpos[0]).toBe(corpos[1])
    expect(corpos[1]!.split(execucaoId)).toHaveLength(2)
    expect(corpos[1]).toContain('131026')
    expect(corpos[1]).not.toMatch(/hello_world|Clara|Judô Exemplo|telefone|Carla/)
  })

  const contatoOriginal = () => banco.db.select({ telefone: pessoas.telefone }).from(pessoas).where(eq(pessoas.id, P)).then(([p]) => p!.telefone!)
  const trocarTelefone = (telefone: string) => banco.db.update(pessoas).set({ telefone }).where(eq(pessoas.id, P))
  const daExecucao = async (quando = DIA) => (await falhas(DONO, quando)).find((i) => i.id === execucaoId)
  const naFila = (id: string) => banco.db.select().from(mensagens).where(eq(mensagens.id, id)).then(([m]) => m!)
  const hoje = (dataHoje: string) => usuario(DONO, (tx) => encaixeFalhas.carregar({ tx, espacoId: A, papel: 'dono',
    permiteTeste: true, dataHoje, fuso: 'America/Sao_Paulo' } as unknown as Parameters<typeof encaixeFalhas.carregar>[0], {} as Parameters<typeof encaixeFalhas.carregar>[1]))
    .then((cartoes) => Number(cartoes[0]?.titulo.split(' ')[0] ?? 0))

  // Depois da recusa, com uma prévia que acompanha o contato e o texto de agora.
  async function recusaComPrevia(modo: 'automatico' | 'aprovacao') {
    const base = await recusaApi()
    const telefone = await contatoOriginal()
    const estado = { texto: (await naFila(base.mensagemId)).textoFinal }
    const acao = vi.fn(base.definicao.acao)
    const definicao: DefinicaoReceita = { ...base.definicao, acao, previa: async ({ tx, espacoId, sistema }) => {
      const contato = sistema ? await obterContatoPessoaSistemaNoBanco(tx, P) : await obterContatoPessoaNoBanco(tx, espacoId, P)
      return { destinatario: 'Contato', destinatarioId: P, destino: contato!.telefone!, texto: estado.texto }
    } }
    const revisao = () => sistema(async (tx) => {
      const [receita] = await tx.select().from(receitas).where(eq(receitas.id, DEMO_IDS.receitaTesteA))
      return revisaoPreviaReceita(definicao, { tx, espacoId: A, sistema: true, parametros: receita!.parametros } as Parameters<typeof revisaoPreviaReceita>[1], receita!)
    })
    if (modo === 'aprovacao') await banco.db.update(execucoes).set({ aprovacaoId: gerarId(), previaAprovada: await revisao(),
      aguardandoDesde: new Date() }).where(eq(execucoes.id, execucaoId))
    const clicar = async (versao?: string) => {
      const atual = versao ?? (await daExecucao())!.versaoFalha!
      return usuario(DONO, (tx) => reprocessarFalhaNoBanco(tx, DONO, { id: execucaoId, versao: atual }, [definicao]))
    }
    return { ...base, telefone, estado, acao, definicao, revisao, clicar }
  }

  describe('contato ou texto alterado depois da recusa', () => {
    let telefone: string
    beforeEach(async () => { telefone = await contatoOriginal() })
    afterEach(() => trocarTelefone(telefone))

    it.each(['automatico', 'aprovacao'] as const)('sem mudança, o reenvio continua funcionando (%s)', async (modo) => {
      const c = await recusaComPrevia(modo)
      expect(await c.clicar()).toBe('AGENDADA')
      await executar(c.definicao)
      expect(await linha()).toMatchObject({ situacao: 'executada', resultado: { mensagemId: c.mensagemId } })
      await c.processar()
      expect(c.enviar).toHaveBeenCalledTimes(2)
      expect(c.acao).not.toHaveBeenCalled()
    })

    it.each(['automatico', 'aprovacao'] as const)('telefone trocado antes do clique é recusado ali e a falha continua aberta (%s)', async (modo) => {
      const c = await recusaComPrevia(modo)
      await trocarTelefone('+5511988887777')
      const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      app.use('*', async (ctx, next) => { ctx.set('contexto', DONO); await next() })
      app.route('/', criarRotasRegistroAutomacoes({ executarTransacao: (_env, ctx, fn) => usuario(ctx, fn) }))
      const resposta = await app.request('/registro/reprocessar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: execucaoId, versao: c.registro.versaoFalha }) })
      expect(resposta.status).toBe(409)
      expect((await resposta.json() as { error: { message: string } }).error.message).toMatch(/^O contato mudou depois da tentativa/)
      expect(await linha()).toMatchObject({ situacao: 'executada' })
      expect((await tarefa(tarefaId)).situacao).toBe('feita')
      await executar(c.definicao)
      await c.processar()
      expect(await daExecucao()).toBeDefined()
      expect(c.enviar).toHaveBeenCalledOnce()
    })

    it.each(['automatico', 'aprovacao'] as const)('telefone trocado depois do clique volta como falha, com o motivo, e some só quando sai (%s)', async (modo) => {
      const c = await recusaComPrevia(modo)
      expect(await c.clicar()).toBe('AGENDADA')
      await trocarTelefone('+5511988887777')
      await executar(c.definicao)
      await c.processar()
      expect(c.enviar).toHaveBeenCalledOnce()
      expect(await linha()).toMatchObject({ situacao: 'falhou', resultado: { motivo: 'CONTATO_ALTERADO', mensagemId: c.mensagemId } })
      const falha = (await daExecucao())!
      expect(falha.resultado).toMatch(/^Falhou ao reprocessar\. O contato mudou/)
      expect(falha.situacaoDestinatario).toBe('informado')
      expect(await hoje(DIA.toISOString().slice(0, 10))).toBe(2)
      expect(await tentar(execucaoId, c.registro.versaoFalha!)).toBe('INDISPONIVEL')
      expect(await c.clicar()).toBe('CONTATO_ALTERADO')
      // Com o contato de volta ao que era, a mesma mensagem pode sair.
      await trocarTelefone(c.telefone)
      expect(await c.clicar()).toBe('AGENDADA')
      await executar(c.definicao)
      await c.processar()
      expect(c.enviar).toHaveBeenCalledTimes(2)
    })

    it('telefone trocado enquanto o reenvio espera na fila não chega à Meta', async () => {
      const c = await recusaComPrevia('automatico')
      expect(await c.clicar()).toBe('AGENDADA')
      await executar(c.definicao)
      await trocarTelefone('+5511988887777')
      await c.processar()
      expect(c.enviar).toHaveBeenCalledOnce()
      expect(await naFila(c.mensagemId)).toMatchObject({ situacao: 'falhou', falhaCodigo: 'CONTATO_ALTERADO' })
      expect((await daExecucao(new Date()))!.resultado).toMatch(/^Falhou\. O contato mudou/)
    })

    it('texto trocado antes do clique é recusado ali e, depois do clique, volta como falha sem pedir aprovação', async () => {
      const c = await recusaComPrevia('aprovacao')
      const texto = c.estado.texto
      c.estado.texto = 'Texto novo.'
      expect(await c.clicar()).toBe('TEXTO_ALTERADO')
      expect(textoImpedimento('TEXTO_ALTERADO')).toMatch(/^O texto mudou/)
      expect(await daExecucao()).toBeDefined()
      c.estado.texto = texto
      expect(await c.clicar()).toBe('AGENDADA')
      c.estado.texto = 'Texto novo.'
      await executar(c.definicao)
      await c.processar()
      expect(await linha()).toMatchObject({ situacao: 'falhou', resultado: { motivo: 'TEXTO_ALTERADO' } })
      expect((await daExecucao())!.resultado).toMatch(/O texto mudou/)
      expect(c.enviar).toHaveBeenCalledOnce()
    })

    it.each([false, true])('ajuste da receita pede aprovação na retomada e a mensagem original é a única (contato trocado: %s)', async (trocar) => {
      const c = await recusaComPrevia('aprovacao')
      expect(await c.clicar()).toBe('AGENDADA')
      await banco.db.update(receitas).set({ modo: 'automatico' }).where(eq(receitas.id, DEMO_IDS.receitaTesteA))
      await executar(c.definicao)
      expect(await linha()).toMatchObject({ situacao: 'aguardando_aprovacao', resultado: { motivo: 'PREVIA_ALTERADA', retomarId: c.mensagemId } })
      const revisao = await c.revisao()
      await usuario(DONO, (tx) => tx.execute(sql`select privado.decidir_execucao_receita(${execucaoId}::uuid,'aprovar',${revisao})`))
      expect((await linha()).resultado).toMatchObject({ motivo: 'APROVADA', retomarId: c.mensagemId })
      if (trocar) await trocarTelefone('+5511988887777')
      const [aprovada] = await banco.db.select().from(tarefas).where(sql`${tarefas.chaveIdempotencia} like 'automacoes.aprovacao:%'`)
      await processarTarefaAgoraNoBanco(banco.db, { espacoId: A, id: aprovada!.id }, { agora: DIA, executores: criarExecutoresReceitas([c.definicao]) })
      await c.processar()
      expect(c.acao).not.toHaveBeenCalled()
      expect(c.enviar).toHaveBeenCalledTimes(trocar ? 1 : 2)
      expect((await linha()).situacao).toBe(trocar ? 'falhou' : 'executada')
      if (trocar) expect((await daExecucao())!.resultado).toMatch(/O contato mudou/)
      expect(await banco.db.select().from(mensagens).where(eq(mensagens.origemId, execucaoId))).toHaveLength(1)
    })
  })

  it('o motor que desiste depois da recusa mostra a falha nova, invalida a aba antiga e sai em uma linha no e-mail', async () => {
    const { registro, definicao, externa, enviar } = await recusaApi()
    const mensagemFalhou = (await daExecucao(new Date()))!
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('AGENDADA')
    await banco.db.update(tarefas).set({ tentativas: 3 }).where(eq(tarefas.id, tarefaId))
    await executar({ ...definicao, condicao: () => { throw new ErroTarefaCodigo('CONEXAO_BANCO_ERRO') } })
    expect(await tarefa(tarefaId)).toMatchObject({ situacao: 'desistiu' })
    const segunda = (await daExecucao())!
    expect(segunda.resultado).toBe('Falhou ao reprocessar. Houve um problema de conexão')
    expect(segunda.data).toBe(DIA.toISOString())
    expect(segunda.data).not.toBe(mensagemFalhou.data)
    expect(segunda.versaoFalha).not.toBe(registro.versaoFalha)
    const resumo = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => listarFalhasResumoNoBanco(tx))
    expect(resumo.filter((i) => [execucaoId, tarefaId, externa.id].includes(i.id)))
      .toMatchObject([{ id: execucaoId, tipo: 'automacoes.envio', ultimoErro: 'CONEXAO_BANCO_ERRO' }])
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('INDISPONIVEL')
    expect(await tentar(execucaoId, segunda.versaoFalha!)).toBe('AGENDADA')
    expect(enviar).toHaveBeenCalledOnce()
  })

  it('mensagem aceita pela Meta e depois marcada como falha por aviso nunca é reenviada', async () => {
    const { mensagemId, registro, definicao, processar } = await recusaApi()
    expect(await tentar(execucaoId, registro.versaoFalha!)).toBe('AGENDADA')
    await executar(definicao)
    const aceita = vi.fn(async () => ({ desfecho: 'aceita' as const, resumoExterno: 'd'.repeat(64) }))
    const exec = criarExecutoresEnvioApi({ abrirEnvio: async () => ({ ok: true, enviar: aceita }) })
    await processar(exec)
    await sistema((tx) => registrarSituacaoEnvioApi({ tx, espacoId: A, status: 'failed', resumoExterno: 'd'.repeat(64), referencia: null, codigo: '131026' }))
    expect(await naFila(mensagemId)).toMatchObject({ situacao: 'falhou', falhaCodigo: '131026' })
    const falha = (await daExecucao(new Date()))!
    expect(falha.versaoFalha).toBeUndefined()
    expect(falha.impedimento).toMatch(/já registrou o envio/)
    const { rows } = await banco.db.execute<{ versao: string }>(sql`select versao from privado.falhas_receitas where id = ${execucaoId}`)
    expect(await tentar(execucaoId, rows[0]!.versao)).toBe('ENVIO_REGISTRADO')
    // Mesmo que a execução volte ao motor por outro caminho, ele não libera a tarefa do canal.
    expect(await sistema((tx) => retomarEnvioRecusado(tx, A, mensagemId, DIA))).toBe('ENVIO_REGISTRADO')
    await processar(exec)
    expect(aceita).toHaveBeenCalledOnce()
  })

  it.each([0, 1])('receita por horário só é retomada no próprio dia (dias de atraso: %i)', async (atraso) => {
    const dia = formatarDiaLocalIso(new Date(DIA.getTime() - atraso * 86_400_000), 'America/Sao_Paulo')
    await banco.db.update(execucoes).set({ gatilhoTipo: 'horario', gatilhoId: P, chaveIdempotencia: `horario:${dia}:${P}` })
      .where(eq(execucoes.id, execucaoId))
    expect(await tentar(execucaoId, (await daExecucao(new Date()))!.versaoFalha!)).toBe('AGENDADA')
    const acao = vi.fn(async () => ({ pessoaId: P }))
    await executar({ chave: receitaTeste.chave, gatilho: { tipo: 'horario', hora: 9, alvos: async () => [P] }, acao })
    expect(acao).toHaveBeenCalledTimes(atraso ? 0 : 1)
    expect(await linha()).toMatchObject(atraso ? { situacao: 'ignorada', resultado: { motivo: 'NAO_ELEGIVEL' } } : { situacao: 'executada' })
  })

  it.each([47, 48])('o motor confere o prazo da aprovação na hora de agir (%i horas)', async (horas) => {
    const c = await recusaComPrevia('aprovacao')
    // O clique acontece dentro do prazo; quem decide é o relógio da execução.
    await banco.db.update(execucoes).set({ aguardandoDesde: new Date() }).where(eq(execucoes.id, execucaoId))
    expect(await c.clicar()).toBe('AGENDADA')
    await banco.db.update(execucoes).set({ aguardandoDesde: new Date(DIA.getTime() - horas * 3_600_000) }).where(eq(execucoes.id, execucaoId))
    await executar(c.definicao)
    await c.processar()
    expect(await linha()).toMatchObject(horas === 48 ? { situacao: 'cancelada', resultado: { motivo: 'SEM_APROVACAO' } } : { situacao: 'executada' })
    expect(c.enviar).toHaveBeenCalledTimes(horas === 48 ? 1 : 2)
  })

  it('despacho quebrado por várias rodadas conta 1 desde a primeira desistência e some quando termina bem', async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.tarefas, public.mensagens cascade`)
    let quebrado = true
    const definicao: DefinicaoReceita = { ...receitaTeste, gatilho: { tipo: 'horario', hora: 0, alvos: async () => {
      if (quebrado) throw new ErroTarefaCodigo('CONEXAO_BANCO_ERRO')
      return []
    } } }
    const dia = new Date(DIA.getTime() + 86_400_000).toISOString().slice(0, 10)
    const rodar = async (hora: number) => {
      await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: new Date(`${dia}T${String(hora).padStart(2, '0')}:00:00-03:00`),
        rotinas: [rotinaDespacharReceitas], executores: criarExecutoresReceitas([definicao]) })
      return hoje(dia)
    }
    const despachos = () => banco.db.select({ situacao: tarefas.situacao }).from(tarefas)
      .where(and(eq(tarefas.espacoId, A), sql`${tarefas.dados}->>'receita' = ${definicao.chave}`)).orderBy(tarefas.criadoEm)
    const contagens: number[] = []
    for (let hora = 7; hora <= 16; hora += 1) contagens.push(await rodar(hora))
    // Tentativas às 7h, 8h, 9h e 11h; a segunda tarefa nasce às 11h e desiste às 15h, quando nasce a terceira.
    expect(contagens).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    expect((await despachos()).map((d) => d.situacao)).toEqual(['desistiu', 'desistiu', 'falhou'])
    quebrado = false
    expect(await rodar(17)).toBe(0)
    expect((await despachos()).map((d) => d.situacao)).toEqual(['desistiu', 'desistiu', 'feita'])
  })

  it('reprocessar o despacho mais novo não traz de volta a desistência que ele já tinha substituído', async () => {
    const base = { espacoId: A, tipo: 'automacoes.despachar_receitas', dados: { receita: receitaTeste.chave }, proximaTentativaEm: agora }
    const em = (minutos: number) => new Date(agora.getTime() - minutos * 60_000)
    const [, nova] = await banco.db.insert(tarefas).values([
      { ...base, chaveIdempotencia: gerarId(), situacao: 'desistiu', tentativas: 4, concluidaEm: em(20), criadoEm: em(30) },
      { ...base, chaveIdempotencia: gerarId(), situacao: 'desistiu', tentativas: 4, concluidaEm: em(10), criadoEm: em(20) },
      { ...base, chaveIdempotencia: gerarId(), situacao: 'pendente', criadoEm: em(10) },
    ]).returning()
    const abertos = async () => (await falhas()).filter((i) => i.resultado.includes('antes de criar'))
    expect(await abertos()).toMatchObject([{ id: nova!.id }])
    expect(await tentar(nova!.id, (await abertos())[0]!.versaoFalha!)).toBe('AGENDADA')
    expect(await abertos()).toHaveLength(0)
  })

  it('em produção o resumo só sai a partir das 20h de Brasília', async () => {
    const fetchEmail = vi.fn(async () => new Response('{}', { status: 200 }))
    const rodar = (instante: string) => executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: new Date(instante), rotinas: [], executores: {},
      fetchEmail, env: { AMBIENTE: 'producao', RESEND_API_KEY: 'teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', EMAIL_ALERTAS_OPERACAO: 'operacao@demo.example' } })
    await rodar('2026-12-26T19:00:00-03:00')
    expect(fetchEmail).not.toHaveBeenCalled()
    await rodar('2026-12-26T20:00:00-03:00')
    expect(fetchEmail).toHaveBeenCalledOnce()
  })

  it.each([
    ['2026-11-21T02:59:59Z', 0], ['2026-11-21T03:00:00Z', 1], ['2026-12-21T02:59:59Z', 1], ['2026-12-21T03:00:00Z', 0],
  ])('o cartão conta 30 dias com hoje, no fuso do espaço: %s', async (momento, total) => {
    await banco.db.delete(execucoes).where(and(eq(execucoes.espacoId, A), sql`${execucoes.id} <> ${execucaoId}`))
    await banco.db.update(tarefas).set({ concluidaEm: new Date(momento) }).where(eq(tarefas.id, tarefaId))
    expect(await hoje('2026-12-20')).toBe(total)
  })
})
