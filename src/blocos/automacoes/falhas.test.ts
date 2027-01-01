import { semearFalhasAutomacoes } from '../../../scripts/seed/automacoes.ts'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { executarResumoFalhasRotinasNoBanco } from '../../servidor/resumo-falhas-rotinas.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { gerarId, tarefas, eventos } from '../nucleo/index.ts'
import { aceites, termos, termoVersoes } from '../documentos/index.ts'
import { criarExecutoresEnvioApi, enviarPelaApiNoBanco, mensagens, registrarSituacaoEnvioApi } from '../comunicacao/index.ts'
import { criarExecutoresReceitas, type DefinicaoReceita } from './receitas.ts'
import { execucoes, receitas } from './esquema.ts'
import { listarRegistroNoBanco } from './registro.ts'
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
async function falhas(contexto = DONO) {
  const resultado = await usuario(contexto, (tx) => listarRegistroNoBanco(tx, contexto, filtros, { ambiente: 'teste', agora }))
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
})
