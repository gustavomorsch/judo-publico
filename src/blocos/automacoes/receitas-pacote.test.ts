import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { lerParametrosReceita, type ReceitaPacote } from '../../lib/receitas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/index.ts'
import { RECEITAS_PRODUCAO } from '../../receitas/index.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, eventos, registrarEvento, tarefas } from '../nucleo/index.ts'
import { receitas, execucoes } from './esquema.ts'
import { ajustarReceitaPacoteNoBanco, listarReceitasPacoteNoBanco } from './receitas-pacote.ts'
import { definirReceitaNoBanco, despacharReceitasNoBanco, executarReceitaNoBanco, type DefinicaoReceita } from './receitas.ts'
import { criarRotasReceitas } from './rotas-receitas.ts'

const CUIDADO = PACOTE_ARTES_MARCIAIS.receitas.find((item) => item.chave === 'retencao.cuidado')!
const ANIVERSARIO = PACOTE_ARTES_MARCIAIS.receitas.find((item) => item.chave === 'comunicacao.aniversario')!
const AGORA = new Date('2026-03-02T15:00:00Z')

describe('AUT.3: catálogo, ajustes e contrato do motor real', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 60_000)
  afterAll(() => banco.fechar())
  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.receitas`)
    await banco.db.execute(sql`delete from public.eventos where tipo = 'prova.aut3'`)
    await banco.db.update(espacos).set({ blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos], dicionario: {} }).where(eq(espacos.id, DEMO_IDS.espacoA))
  })
  const dono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))
  const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => fn(tx as unknown as TransacaoNodePg))
  const ajustar = (item: ReceitaPacote, parametros: Record<string, unknown>) => dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, item.chave, { ligada: false, modo: 'aprovacao', parametros }))
  async function ligar(chave: string) {
    const linha = await dono((tx) => definirReceitaNoBanco(tx, CENARIO_DEMO.donoA, { chave, ligada: true, modo: 'aprovacao' }))
    await banco.db.update(receitas).set({ ligadaEm: new Date('2026-03-01T00:00:00Z') }).where(eq(receitas.id, linha.id))
  }
  async function evento(faltas: number) {
    const linha = await dono((tx) => registrarEvento(tx, CENARIO_DEMO.donoA, {
      tipo: 'prova.aut3', alvoTipo: 'pessoa', alvoId: DEMO_IDS.maeA, pessoaId: DEMO_IDS.maeA, dados: { faltas },
    }))
    await banco.db.update(eventos).set({ ocorridoEm: '2026-03-02T14:00:00Z' }).where(eq(eventos.id, linha.id))
    return linha
  }
  const listarExecucoes = () => banco.db.select().from(execucoes).where(eq(execucoes.espacoId, DEMO_IDS.espacoA))
  async function executarTodas(definicao: DefinicaoReceita) {
    for (const linha of await listarExecucoes()) await sistema((tx) => executarReceitaNoBanco(tx, DEMO_IDS.espacoA, linha.id, [definicao], AGORA))
  }
  function definicaoCuidado(): DefinicaoReceita {
    return {
      chave: CUIDADO.chave, blocosNecessarios: CUIDADO.blocosNecessarios, camposParametros: CUIDADO.campos,
      gatilho: { tipo: 'evento', eventos: ['prova.aut3'] },
      condicao: ({ parametros, evento }) => Number(evento?.dados.faltas) >= Number(parametros.faltasSeguidas) ? null : 'FALTAS_INSUFICIENTES',
      acao: receitaTeste.acao,
    }
  }

  it('CA1: lista as oito receitas com padrões, só retencao.cuidado disponível, sem inserir linha na leitura', async () => {
    const resultado = await dono((tx) => listarReceitasPacoteNoBanco(tx, CENARIO_DEMO.donoA))
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) throw new Error('Lista recusada')
    expect(resultado.dados.receitas).toHaveLength(8)
    expect(resultado.dados.receitas.every((item) => !item.ligada && item.modo === 'aprovacao')).toBe(true)
    expect(resultado.dados.receitas.filter((item) => item.disponivel).map((item) => item.chave)).toEqual(['retencao.cuidado'])
    expect(resultado.dados.receitas.filter((item) => !item.disponivel)).toHaveLength(7)
    expect(resultado.dados.receitas.find((item) => item.chave === CUIDADO.chave)?.parametros).toEqual({ faltasSeguidas: 2 })
    expect(await banco.db.select().from(receitas)).toEqual([])
    expect(RECEITAS_PRODUCAO.map((item) => item.chave)).toEqual(['retencao.cuidado'])
  })

  it('nomes e descrições respeitam os termos e o gênero do dicionário do espaço', async () => {
    await banco.db.update(espacos).set({ dicionario: {
      cliente: { singular: 'praticante', plural: 'praticantes', genero: 'f' },
      grupo: { singular: 'equipe', plural: 'equipes', genero: 'f' },
      contato_relacionado: { singular: 'família', plural: 'famílias', genero: 'f' },
    } }).where(eq(espacos.id, DEMO_IDS.espacoA))
    const resultado = await dono((tx) => listarReceitasPacoteNoBanco(tx, CENARIO_DEMO.donoA))
    if (!resultado.ok) throw new Error('Lista recusada')
    expect(resultado.dados.receitas.find((item) => item.chave === ANIVERSARIO.chave)?.descricao).toContain('da praticante')
    expect(resultado.dados.receitas.find((item) => item.chave === 'agenda.compromisso_cancelado')?.descricao).toContain('as famílias da equipe')
  })

  it('CA4: catálogo ampliado aparece desligado sem alterar o ajuste do dono nem gravar na leitura', async () => {
    expect(await ajustar(CUIDADO, { faltasSeguidas: 3 })).toMatchObject({ ok: true })
    const antes = await banco.db.select().from(receitas)
    const nova = { ...ANIVERSARIO, chave: 'prova.nova' }
    const resolver = () => ({ ...PACOTE_ARTES_MARCIAIS, receitas: [...PACOTE_ARTES_MARCIAIS.receitas, nova] })
    for (let vez = 0; vez < 2; vez++) {
      const resultado = await dono((tx) => listarReceitasPacoteNoBanco(tx, CENARIO_DEMO.donoA, resolver))
      if (!resultado.ok) throw new Error('Lista recusada')
      expect(resultado.dados.receitas).toHaveLength(9)
      expect(resultado.dados.receitas.find((item) => item.chave === nova.chave)).toMatchObject({ ligada: false, modo: 'aprovacao', parametros: { hora: 9 } })
      expect(resultado.dados.receitas.find((item) => item.chave === CUIDADO.chave)).toMatchObject({ parametros: { faltasSeguidas: 3 } })
    }
    expect(await banco.db.select().from(receitas)).toEqual(antes)
  })

  it('valida limites por receita, inteiros e campos desconhecidos ao gravar', async () => {
    for (const item of PACOTE_ARTES_MARCIAIS.receitas) {
      const padrao = lerParametrosReceita(item.campos)
      expect(await ajustar(item, padrao)).toMatchObject({ ok: true })
      for (const campo of item.campos) {
        for (const valor of [campo.minimo - 1, campo.maximo + 1, 1.5, '3', null]) {
          expect(await ajustar(item, { ...padrao, [campo.chave]: valor })).toMatchObject({ ok: false, status: 400 })
        }
        for (const valor of [campo.minimo, campo.maximo]) expect(await ajustar(item, { ...padrao, [campo.chave]: valor })).toMatchObject({ ok: true })
      }
      expect(await ajustar(item, { ...padrao, desconhecido: 1 })).toMatchObject({ ok: false, status: 400 })
    }
  })

  it('CA2: a próxima execução usa três faltas salvas pelo dono e a mesma validação do catálogo', async () => {
    const definicao = definicaoCuidado()
    await ajustar(CUIDADO, { faltasSeguidas: 2 })
    await ligar(CUIDADO.chave)
    await evento(2)
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], AGORA))
    // Ajuste após o despacho: a execução precisa ler o valor atual, não uma cópia da tarefa.
    const pacoteTeste = () => ({ ...PACOTE_ARTES_MARCIAIS, receitas: [{ ...CUIDADO, disponivel: true }] })
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, { ligada: true, modo: 'aprovacao', parametros: { faltasSeguidas: 3 } }, pacoteTeste))).toMatchObject({ ok: true })
    await executarTodas(definicao)
    expect(await listarExecucoes()).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'FALTAS_INSUFICIENTES' } }])
    await evento(3)
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], AGORA))
    await executarTodas(definicao)
    expect((await listarExecucoes()).map((linha) => linha.situacao).sort()).toEqual(['aguardando_aprovacao', 'ignorada'])
  })

  it('CA3: aniversário desligado cancela o agendado e não gera execução no dia seguinte', async () => {
    await ajustar(ANIVERSARIO, { hora: 9 })
    await ligar(ANIVERSARIO.chave)
    const alvos = vi.fn(async ({ parametros }: { parametros: Record<string, unknown> }) => parametros.hora === 9 ? [DEMO_IDS.maeA] : [])
    const acao = vi.fn(receitaTeste.acao)
    const definicao: DefinicaoReceita = {
      chave: ANIVERSARIO.chave, camposParametros: ANIVERSARIO.campos, blocosNecessarios: ANIVERSARIO.blocosNecessarios,
      gatilho: { tipo: 'horario', hora: 9, alvos }, acao,
    }
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], AGORA))
    expect(alvos).toHaveBeenCalledWith(expect.objectContaining({ parametros: { hora: 9 } }))
    expect(await listarExecucoes()).toHaveLength(1)
    await ajustar(ANIVERSARIO, { hora: 9 })
    await executarTodas(definicao)
    expect(await listarExecucoes()).toMatchObject([{ situacao: 'cancelada', resultado: { motivo: 'RECEITA_DESLIGADA' } }])
    expect(await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], new Date('2026-03-03T15:00:00Z')))).toEqual({ criadas: 0 })
    expect(await listarExecucoes()).toHaveLength(1)
    expect(acao).not.toHaveBeenCalled()
  })

  it('bloco desligado impede despacho antes de buscar alvos', async () => {
    await ajustar(CUIDADO, { faltasSeguidas: 2 }); await ligar(CUIDADO.chave); await evento(3)
    await banco.db.update(espacos).set({ blocosLigados: ['nucleo', 'pessoas'] }).where(eq(espacos.id, DEMO_IDS.espacoA))
    expect(await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicaoCuidado()], AGORA))).toEqual({ criadas: 0 })
    expect(await listarExecucoes()).toEqual([])
    expect((await banco.db.select().from(receitas).where(eq(receitas.chave, CUIDADO.chave)))[0]?.cursorEm).toBeNull()
  })

  it('desligar bloco depois do despacho impede condição, aprovação e ação', async () => {
    await ajustar(CUIDADO, { faltasSeguidas: 2 }); await ligar(CUIDADO.chave); await evento(3)
    const condicao = vi.fn(() => null), acao = vi.fn(receitaTeste.acao)
    const definicao = { ...definicaoCuidado(), condicao, acao }
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], AGORA))
    await banco.db.update(espacos).set({ blocosLigados: ['nucleo', 'pessoas'] }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await executarTodas(definicao)
    expect(await listarExecucoes()).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'BLOCO_DESLIGADO' } }])
    expect(condicao).not.toHaveBeenCalled(); expect(acao).not.toHaveBeenCalled()
  })

  it('parâmetro inválido alterado no banco não chega à condição nem à ação', async () => {
    await ajustar(CUIDADO, { faltasSeguidas: 2 }); await ligar(CUIDADO.chave); await evento(3)
    const definicao = definicaoCuidado()
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao], AGORA))
    await banco.db.update(receitas).set({ parametros: { faltasSeguidas: 11 } }).where(eq(receitas.chave, CUIDADO.chave))
    const [linha] = await listarExecucoes()
    await expect(sistema((tx) => executarReceitaNoBanco(tx, DEMO_IDS.espacoA, linha!.id, [definicao], AGORA)))
      .rejects.toThrow('PARAMETROS_RECEITA_INVALIDOS')
    expect(await listarExecucoes()).toMatchObject([{ situacao: 'agendada' }])
  })

  it('parâmetros inválidos no despacho não avançam cursor nem buscam alvos e geram tentativa com código', async () => {
    await ajustar(CUIDADO, { faltasSeguidas: 2 }); await ligar(CUIDADO.chave); await evento(3)
    await banco.db.update(receitas).set({ parametros: { faltasSeguidas: 11 } }).where(eq(receitas.chave, CUIDADO.chave))
    expect(await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicaoCuidado()], AGORA))).toEqual({ criadas: 0 })
    expect(await listarExecucoes()).toEqual([])
    expect((await banco.db.select().from(receitas).where(eq(receitas.chave, CUIDADO.chave)))[0]?.cursorEm).toBeNull()
    const tentativas = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, 'automacoes.despachar_receitas'))
    expect(tentativas).toEqual(expect.arrayContaining([expect.objectContaining({ dados: { receita: CUIDADO.chave, motivo: 'PARAMETROS_RECEITA_INVALIDOS' } })]))
  })

  function app(contexto: ContextoSessao) {
    const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    hono.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    hono.route('/', criarRotasReceitas({ executarTransacao: (_env, ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
    return hono
  }
  it('rota recusa ligar cada indisponível, permite ligar retencao.cuidado e exige confirmação de risco no automático', async () => {
    for (const item of PACOTE_ARTES_MARCIAIS.receitas) {
      const patch = (corpo: unknown) => app(CENARIO_DEMO.donoA).request(`/receitas/${item.chave}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
      })
      const parametros = lerParametrosReceita(item.campos)
      expect((await patch({ ligada: true, modo: 'aprovacao', parametros })).status).toBe(item.chave === 'retencao.cuidado' ? 200 : 409)
      const risco = item.blocosNecessarios.includes('dinheiro') || item.envioEmMassa
      const entrada = { ligada: false, modo: 'automatico', parametros }
      const semConfirmacao = await patch(entrada)
      expect(semConfirmacao.status).toBe(risco ? 409 : 200)
      if (risco) {
        expect(await semConfirmacao.json()).toMatchObject({ error: { code: 'CONFIRMACAO_NECESSARIA' } })
        expect((await patch({ ...entrada, confirmarAutomatico: false })).status).toBe(400)
        expect((await patch({ ...entrada, confirmarAutomatico: true })).status).toBe(200)
      }
    }
    expect((await banco.db.select().from(receitas)).every((item) => !item.ligada && item.modo === 'automatico')).toBe(true)
  })
  it('rota exige dono nas duas operações, rejeita corpo malformado, campo desconhecido e chave fora do pacote', async () => {
    for (const metodo of ['GET', 'PATCH']) expect((await app(CENARIO_DEMO.equipeA).request('/receitas' + (metodo === 'PATCH' ? '/retencao.cuidado' : ''), { method: metodo })).status).toBe(403)
    for (const corpo of ['{', JSON.stringify({ ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 3 }, espacoId: DEMO_IDS.espacoB })]) {
      expect((await app(CENARIO_DEMO.donoA).request('/receitas/retencao.cuidado', { method: 'PATCH', body: corpo, headers: { 'Content-Type': 'application/json' } })).status).toBe(400)
    }
    expect((await app(CENARIO_DEMO.donoA).request('/receitas/prova.fora', { method: 'PATCH', body: JSON.stringify({ ligada: false, modo: 'aprovacao', parametros: {} }), headers: { 'Content-Type': 'application/json' } })).status).toBe(404)
    const leitura = await app(CENARIO_DEMO.donoA).request('/receitas')
    expect(leitura.status).toBe(200); expect(leitura.headers.get('Cache-Control')).toBe('no-store')
  })
  it('falha técnica na rota devolve 500 genérico sem expor erro ou dados em log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
      hono.use('*', async (c, next) => { c.set('contexto', CENARIO_DEMO.donoA); await next() })
      hono.route('/', criarRotasReceitas({ executarTransacao: async () => { throw new Error('conteudo_privado_aut3') } }))
      const resposta = await hono.request('/receitas')
      expect(resposta.status).toBe(500)
      expect(resposta.headers.get('Cache-Control')).toBe('no-store')
      expect(await resposta.json()).toEqual({ error: { code: 'INTERNAL', message: 'Não foi possível carregar ou salvar as receitas no momento.' } })
      expect(JSON.stringify(log.mock.calls)).not.toContain('conteudo_privado_aut3')
    } finally { log.mockRestore() }
  })

})
