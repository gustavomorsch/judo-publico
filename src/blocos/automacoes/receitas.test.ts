import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { receitasDoAmbiente, RECEITAS_PRODUCAO } from '../../receitas/index.ts'
import { receitaTeste } from '../../receitas/teste.ts'
import { EXECUTORES_PRODUCAO, ROTINAS_PRODUCAO } from '../../rotinas/index.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { mensagens } from '../comunicacao/index.ts'
import { ErroTarefaCodigo, eventos, gerarId, registrarEvento, tarefas, type ExecutorTarefa } from '../nucleo/index.ts'
import {
  criarExecutoresReceitas,
  definirReceitaNoBanco,
  despacharReceitasNoBanco,
  execucoes,
  LIMITE_EXECUCOES_POR_DESPACHO,
  receitas,
  ROTINAS_AUTOMACOES,
  TIPO_EVENTO_TESTE_AUTOMACOES,
  TIPO_TAREFA_DESPACHAR_RECEITAS,
  TIPO_TAREFA_EXECUTAR_RECEITA,
  type ContextoReceita,
  type DefinicaoReceita,
} from './index.ts'

const ESPACO = DEMO_IDS.espacoA
const TIPO = 'prova.aconteceu'
const CHAVE = 'prova.receita'
// Relógio simulado sempre no passado: ligada_em é ajustada para antes dele.
const LIGADA_EM = '2026-03-01T12:00:00.000Z'
const brt = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-03:00`)

describe('AUT.2: motor de receitas', () => {
  let banco: BancoTeste

  // Um banco só para o arquivo: aplicar as migrations a cada teste custaria minutos. Cada teste começa limpando.
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 60_000)
  afterAll(() => banco.fechar())

  afterEach(() => vi.restoreAllMocks())
  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await banco.db.execute(sql`truncate table public.execucoes, public.receitas, public.tarefas`)
    await banco.db.execute(sql`delete from public.mensagens where origem_bloco = 'automacoes'`)
    await banco.db.execute(sql`delete from public.eventos where tipo in (${TIPO}, ${TIPO_EVENTO_TESTE_AUTOMACOES})`)
    await banco.db.execute(sql`alter table public.eventos enable trigger eventos_autoria_confiavel`)
    await banco.db.execute(sql`update public.espacos set fuso = 'America/Sao_Paulo' where id = ${ESPACO}::uuid`)
  })

  const comoSistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoSistemaNoBanco(banco.db, ESPACO, (tx) => fn(tx as unknown as TransacaoNodePg))
  const comoDono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))

  function criarReceita(extra: Partial<DefinicaoReceita> = {}) {
    const acao = vi.fn<DefinicaoReceita['acao']>(async ({ evento }) => ({ alvoId: evento?.alvoId ?? gerarId() }))
    const definicao: DefinicaoReceita = { chave: CHAVE, gatilho: { tipo: 'evento', eventos: [TIPO] }, acao, ...extra }
    return { acao, definicao }
  }

  async function definir(ligada: boolean, modo: 'automatico' | 'aprovacao' = 'automatico', chave = CHAVE) {
    return comoDono((tx) => definirReceitaNoBanco(tx, { espacoId: ESPACO }, { chave, ligada, modo }))
  }

  async function ligar(modo: 'automatico' | 'aprovacao' = 'automatico', chave = CHAVE) {
    const receita = await definir(true, modo, chave)
    await banco.db.update(receitas).set({ ligadaEm: new Date(LIGADA_EM) }).where(eq(receitas.id, receita.id))
    return receita
  }

  // O banco fixa ocorrido_em na inserção; o ajuste depois, como dono das tabelas, simula o relógio.
  async function gerarEvento(ocorridoEm: Date, tipo = TIPO, dados: Record<string, unknown> = {}) {
    const evento = await comoDono((tx) => registrarEvento(tx, { espacoId: ESPACO }, {
      tipo, pessoaId: DEMO_IDS.maeA, alvoTipo: 'pessoa', alvoId: DEMO_IDS.maeA, dados,
    }))
    await banco.db.update(eventos).set({ ocorridoEm: ocorridoEm.toISOString() }).where(eq(eventos.id, evento.id))
    return evento.id
  }

  const rodar = (agora: Date, ...definicoes: DefinicaoReceita[]) => executarRodadaAgendadorNoBanco(banco.db, {
    gatilho: 'hora', agora, rotinas: ROTINAS_AUTOMACOES, executores: criarExecutoresReceitas(definicoes),
  })
  const despachar = (agora: Date, ...definicoes: DefinicaoReceita[]) =>
    comoSistema((tx) => despacharReceitasNoBanco(tx, ESPACO, definicoes, agora))

  const listar = (chave = CHAVE) => banco.db.select({
    id: execucoes.id, gatilhoId: execucoes.gatilhoId, situacao: execucoes.situacao, resultado: execucoes.resultado,
    executarEm: execucoes.executarEm, concluidaEm: execucoes.concluidaEm,
  }).from(execucoes).innerJoin(receitas, eq(receitas.id, execucoes.receitaId))
    .where(and(eq(receitas.chave, chave), eq(execucoes.espacoId, ESPACO)))
    .orderBy(asc(execucoes.criadoEm), asc(execucoes.id))
  const tarefaDe = async (execucaoId: string) => (await banco.db.select().from(tarefas)
    .where(sql`${tarefas.dados} ->> 'execucaoId' = ${execucaoId}`))[0]!

  it('CA1: o evento cria uma execução e a receita de teste prepara a mensagem uma vez, na mesma rodada', async () => {
    await ligar('automatico', receitaTeste.chave)
    const agora = brt('2026-03-02', '10:00')
    const eventoId = await gerarEvento(brt('2026-03-02', '09:20'), TIPO_EVENTO_TESTE_AUTOMACOES)

    await rodar(agora, receitaTeste)
    await rodar(brt('2026-03-02', '11:00'), receitaTeste)

    const lista = await listar(receitaTeste.chave)
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ gatilhoId: eventoId, situacao: 'executada', concluidaEm: agora })
    const preparadas = await banco.db.select({ id: mensagens.id, pessoaId: mensagens.pessoaId })
      .from(mensagens).where(eq(mensagens.origemBloco, 'automacoes'))
    expect(preparadas).toEqual([{ id: lista[0]!.resultado.mensagemId, pessoaId: DEMO_IDS.maeA }])
    expect(lista[0]!.resultado).toEqual({ mensagemId: preparadas[0]!.id })
  })

  it('CA2: o mesmo evento processado de novo, com o cursor voltado, continua com uma execução só', async () => {
    const { acao, definicao } = criarReceita()
    const receita = await ligar()
    const eventoId = await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)

    await banco.db.update(receitas).set({ cursorEm: null }).where(eq(receitas.id, receita.id))
    expect(await despachar(brt('2026-03-02', '11:00'), definicao)).toEqual({ criadas: 0 })
    await rodar(brt('2026-03-02', '12:00'), definicao)

    expect(await listar()).toHaveLength(1)
    expect(acao).toHaveBeenCalledTimes(1)
    // A garantia final é do banco, não da leitura anterior.
    const repetida = await comoSistema((tx) => tx.insert(execucoes).values({
      espacoId: ESPACO, receitaId: receita.id, gatilhoTipo: TIPO, gatilhoId: eventoId,
      chaveIdempotencia: `evento:${eventoId}`, executarEm: new Date(),
    })).catch(extrairCodigoErroBanco)
    expect(repetida).toBe('23505')
  })

  it('dois despachantes ao mesmo tempo criam uma execução e uma tarefa por evento', async () => {
    const { acao, definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    const agora = brt('2026-03-02', '10:00')

    const resultados = await Promise.all([despachar(agora, definicao), despachar(agora, definicao)])
    expect(resultados.map((r) => r.criadas).sort()).toEqual([0, 1])
    await Promise.all([rodar(agora, definicao), rodar(agora, definicao)])

    const lista = await listar()
    expect(lista).toHaveLength(1)
    expect(await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_EXECUTAR_RECEITA))).toHaveLength(1)
    expect(acao).toHaveBeenCalledTimes(1)
  })

  it('CA3: receita desligada, ou que nunca foi ligada, não cria execução', async () => {
    const { acao, definicao } = criarReceita()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    await definir(false)
    await rodar(brt('2026-03-02', '11:00'), definicao)
    expect(await listar()).toEqual([])
    expect(acao).not.toHaveBeenCalled()
  })

  it('ligar e religar não disparam para o histórico, nem para o que aconteceu enquanto estava desligada', async () => {
    const { definicao } = criarReceita()
    await gerarEvento(new Date(Date.parse(LIGADA_EM) - 60_000))
    const receita = await ligar()
    expect(await despachar(brt('2026-03-02', '10:00'), definicao)).toEqual({ criadas: 0 })
    await gerarEvento(brt('2026-03-02', '10:10'))
    expect(await despachar(brt('2026-03-02', '11:00'), definicao)).toEqual({ criadas: 1 })

    await definir(false)
    await gerarEvento(new Date(Date.now() - 60_000))
    await definir(true)
    const [religada] = await banco.db.select().from(receitas).where(eq(receitas.id, receita.id))
    expect(religada!.cursorEm).toBeNull()
    expect(religada!.ligadaEm!.getTime()).toBeGreaterThan(Date.now() - 60_000)
    expect(await despachar(new Date(), definicao)).toEqual({ criadas: 0 })
  })

  it('ajustar a receita sem desligar não perde o ponto de partida nem o cursor', async () => {
    const { definicao } = criarReceita()
    const receita = await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await despachar(brt('2026-03-02', '10:00'), definicao)
    await definir(true, 'aprovacao')
    const [depois] = await banco.db.select().from(receitas).where(eq(receitas.id, receita.id))
    expect(depois).toMatchObject({
      modo: 'aprovacao', ligadaEm: new Date(LIGADA_EM), cursorEm: brt('2026-03-02', '09:20'),
    })
  })

  it('CA4: espera até as 9h do dia seguinte no fuso do espaço, inclusive na virada do dia', async () => {
    const { acao, definicao } = criarReceita({ espera: { dias: 1, hora: 9 } })
    await ligar()
    // 23h30 de segunda em São Paulo já é terça em UTC: o dia seguinte continua sendo terça.
    await gerarEvento(brt('2026-03-02', '23:30'))
    // 0h10 de terça: o dia seguinte é quarta.
    await gerarEvento(brt('2026-03-03', '00:10'))

    await rodar(brt('2026-03-03', '07:00'), definicao)
    await rodar(brt('2026-03-03', '08:00'), definicao)
    expect(acao).not.toHaveBeenCalled()
    expect((await listar()).map((e) => [e.situacao, e.executarEm])).toEqual([
      ['agendada', brt('2026-03-03', '09:00')],
      ['agendada', brt('2026-03-04', '09:00')],
    ])

    await rodar(brt('2026-03-03', '09:00'), definicao)
    expect((await listar()).map((e) => [e.situacao, e.concluidaEm])).toEqual([
      ['executada', brt('2026-03-03', '09:00')],
      ['agendada', null],
    ])
    await rodar(brt('2026-03-04', '09:00'), definicao)
    expect(acao).toHaveBeenCalledTimes(2)
    expect((await listar())[1]).toMatchObject({ situacao: 'executada', concluidaEm: brt('2026-03-04', '09:00') })
  })

  it('a espera segue o fuso do espaço, não o de São Paulo', async () => {
    await banco.db.execute(sql`update public.espacos set fuso = 'America/Manaus' where id = ${ESPACO}::uuid`)
    const { definicao } = criarReceita({ espera: { dias: 1, hora: 9 } })
    await ligar()
    // 0h30 de terça em São Paulo ainda é segunda em Manaus.
    await gerarEvento(brt('2026-03-03', '00:30'))
    await despachar(brt('2026-03-03', '08:00'), definicao)
    expect((await listar())[0]!.executarEm).toEqual(new Date('2026-03-03T09:00:00-04:00'))
  })

  it('CA5: condição falsa deixa a execução ignorada com o motivo e a ação não roda', async () => {
    await ligar('automatico', receitaTeste.chave)
    await gerarEvento(brt('2026-03-02', '09:20'), TIPO_EVENTO_TESTE_AUTOMACOES, { elegivel: false })
    await rodar(brt('2026-03-02', '10:00'), receitaTeste)
    expect(await listar(receitaTeste.chave)).toMatchObject([
      { situacao: 'ignorada', resultado: { motivo: 'NAO_ELEGIVEL' }, concluidaEm: brt('2026-03-02', '10:00') },
    ])
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.origemBloco, 'automacoes'))).toEqual([])
  })

  it('evento confirmado depois de o cursor passar por ele não se perde nem roda duas vezes', async () => {
    const { acao, definicao } = criarReceita()
    const receita = await ligar()
    await gerarEvento(brt('2026-03-02', '09:30'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    const cursor = async () => (await banco.db.select().from(receitas).where(eq(receitas.id, receita.id)))[0]!.cursorEm
    expect(await cursor()).toEqual(brt('2026-03-02', '09:30'))

    const atrasado = await gerarEvento(brt('2026-03-02', '09:10'))
    await rodar(brt('2026-03-02', '11:00'), definicao)
    await rodar(brt('2026-03-02', '12:00'), definicao)

    const lista = await listar()
    expect(lista.map((e) => e.situacao)).toEqual(['executada', 'executada'])
    expect(lista[1]!.gatilhoId).toBe(atrasado)
    expect(acao).toHaveBeenCalledTimes(2)
    expect(await cursor()).toEqual(brt('2026-03-02', '09:30'))
  })

  it('a leitura volta 24 horas a partir do cursor: 23h59 entra, 24h01 não', async () => {
    const { definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-03', '10:00'))
    expect(await despachar(brt('2026-03-03', '10:30'), definicao)).toEqual({ criadas: 1 })

    const dentro = await gerarEvento(brt('2026-03-02', '10:01'))
    await gerarEvento(brt('2026-03-02', '09:59'))
    expect(await despachar(brt('2026-03-03', '11:00'), definicao)).toEqual({ criadas: 1 })
    expect((await listar()).at(-1)!.gatilhoId).toBe(dentro)
  })

  it.each([
    ['erro no código de alvos()', async () => { throw new ErroTarefaCodigo('ALVOS_PROVA') }, 'ALVOS_PROVA'],
    ['erro de SQL dentro de alvos()', async ({ tx }) => {
      await tx.execute(sql`select 1 / 0`)
      return []
    }, '22012'],
  ] satisfies Array<[string, (ctx: ContextoReceita) => Promise<string[]>, string]>)(
    '%s não impede as outras receitas, aparece no registro com a chave e é tentado de novo',
    async (_nome, falhar, codigo) => {
      let quebrada = true
      const boa = criarReceita()
      const ruim = criarReceita({
        chave: 'prova.quebrada',
        gatilho: { tipo: 'horario', hora: 9, alvos: async (ctx) => (quebrada ? falhar(ctx) : [DEMO_IDS.maeA]) },
      })
      await ligar()
      await ligar('automatico', 'prova.quebrada')
      const repeticoes = () => banco.db.select().from(tarefas)
        .where(sql`${tarefas.dados} ->> 'receita' = 'prova.quebrada'`).orderBy(asc(tarefas.criadoEm))

      // A receita que começa muda a cada hora: em duas rodadas seguidas a quebrada vem antes e depois da boa.
      await gerarEvento(brt('2026-03-02', '09:20'))
      await rodar(brt('2026-03-02', '10:00'), boa.definicao, ruim.definicao)
      expect(boa.acao).toHaveBeenCalledTimes(1)
      expect(await repeticoes()).toMatchObject([{
        espacoId: ESPACO, tipo: TIPO_TAREFA_DESPACHAR_RECEITAS, situacao: 'falhou', tentativas: 1, ultimoErro: codigo,
        chaveIdempotencia: expect.stringContaining('prova.quebrada'), dados: { receita: 'prova.quebrada', motivo: codigo },
      }])
      await gerarEvento(brt('2026-03-02', '10:20'))
      await rodar(brt('2026-03-02', '11:00'), boa.definicao, ruim.definicao)
      expect(boa.acao).toHaveBeenCalledTimes(2)
      // A falha da hora seguinte não abre outra tarefa enquanto a primeira ainda tem tentativa.
      expect(await repeticoes()).toMatchObject([{ situacao: 'falhou', tentativas: 2 }])

      // Sem conserto, as tentativas acabam e o registro fica em desistiu.
      await rodar(brt('2026-03-02', '12:00'), boa.definicao, ruim.definicao)
      await rodar(brt('2026-03-02', '14:00'), boa.definicao, ruim.definicao)
      expect((await repeticoes())[0]).toMatchObject({ situacao: 'desistiu', tentativas: 4, ultimoErro: codigo })

      quebrada = false
      await rodar(brt('2026-03-02', '15:00'), boa.definicao, ruim.definicao)
      expect(await listar('prova.quebrada')).toMatchObject([{ gatilhoId: DEMO_IDS.maeA, situacao: 'executada' }])
      expect(ruim.acao).toHaveBeenCalledTimes(1)
    },
  )

  it('a repetição conclui sozinha a receita que falhou, sem esperar o próximo despacho', async () => {
    let chamadas = 0
    const { acao, definicao } = criarReceita({
      gatilho: { tipo: 'horario', hora: 9, alvos: async () => {
        chamadas += 1
        if (chamadas === 1) throw new ErroTarefaCodigo('ALVOS_PROVA')
        return [DEMO_IDS.maeA]
      } },
    })
    await ligar()
    await despachar(brt('2026-03-02', '10:00'), definicao)
    expect(await listar()).toEqual([])

    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora', agora: brt('2026-03-02', '10:05'), rotinas: [], executores: criarExecutoresReceitas([definicao]),
    })
    expect(await listar()).toMatchObject([{ situacao: 'executada' }])
    expect(acao).toHaveBeenCalledTimes(1)
    // A tarefa concluída ainda guarda o código da falha que a criou.
    expect(await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_DESPACHAR_RECEITAS)))
      .toMatchObject([{ situacao: 'feita', dados: { receita: CHAVE, motivo: 'ALVOS_PROVA' } }])
  })

  it('execução de evento passado entra na fila com a hora do despacho e não fura a vez de outro espaço', async () => {
    const { acao, definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-02', '07:00'))
    const agora = brt('2026-03-02', '10:00')
    await despachar(agora, definicao)
    const [execucao] = await listar()
    expect(execucao!.executarEm).toEqual(brt('2026-03-02', '07:00'))
    expect((await tarefaDe(execucao!.id)).proximaTentativaEm).toEqual(agora)

    const outra = vi.fn(async () => undefined)
    await banco.db.insert(tarefas).values({
      espacoId: DEMO_IDS.espacoB, tipo: 'prova.outra', chaveIdempotencia: 'prova.outra', proximaTentativaEm: brt('2026-03-02', '09:00'),
    })
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora', agora, limite: 1, rotinas: [],
      executores: { ...criarExecutoresReceitas([definicao]), 'prova.outra': outra },
    })
    expect(outra).toHaveBeenCalledTimes(1)
    expect(acao).not.toHaveBeenCalled()
  })

  // RET.2 (diária) e DOC.4 (de hora em hora, uma tarefa única por espaço) usam a mesma fila que o despacho.
  describe('com as rotinas de retenção e de documentos ligadas', () => {
    const TIPO_RISCOS = 'retencao.calcular_riscos'
    const TIPO_TERMOS = 'documentos.completar_termos_doc4'
    const rotinas = ROTINAS_PRODUCAO.filter((r) => [TIPO_RISCOS, TIPO_TERMOS, TIPO_TAREFA_DESPACHAR_RECEITAS].includes(r.nome))
    const falharNoBanco: ExecutorTarefa = async ({ tx }) => { await tx.execute(sql`select 1 / 0`) }
    const rodarTudo = (
      gatilho: 'hora' | 'diaria', agora: Date, definicoes: DefinicaoReceita[],
      { limite, trocar }: { limite?: number; trocar?: Record<string, ExecutorTarefa> } = {},
    ) => executarRodadaAgendadorNoBanco(banco.db, {
      gatilho, agora, limite, rotinas,
      executores: { ...EXECUTORES_PRODUCAO, ...criarExecutoresReceitas(definicoes), ...trocar },
    })
    const situacoes = async (tipo: string) => (await banco.db.select({ situacao: tarefas.situacao }).from(tarefas)
      .where(and(eq(tarefas.espacoId, ESPACO), eq(tarefas.tipo, tipo))).orderBy(asc(tarefas.criadoEm), asc(tarefas.id)))
      .map((linha) => linha.situacao)

    it('a falha de uma rotina não para a receita, e a falha da receita não para as rotinas', async () => {
      const boa = criarReceita()
      const ruim = criarReceita({
        chave: 'prova.quebrada',
        gatilho: { tipo: 'horario', hora: 9, alvos: async ({ tx }) => { await tx.execute(sql`select 1 / 0`); return [] } },
      })
      const definicoes = [boa.definicao, ruim.definicao]
      await ligar()
      await ligar('automatico', 'prova.quebrada')

      await gerarEvento(brt('2026-03-02', '09:20'))
      await rodarTudo('hora', brt('2026-03-02', '10:00'), definicoes, { trocar: { [TIPO_TERMOS]: falharNoBanco } })
      expect(boa.acao).toHaveBeenCalledTimes(1)
      expect(await situacoes(TIPO_TERMOS)).toEqual(['falhou'])
      await rodarTudo('hora', brt('2026-03-02', '11:00'), definicoes)
      expect(await situacoes(TIPO_TERMOS)).toEqual(['feita'])

      // Na rodada diária não há despacho, mas uma execução que já venceu roda junto com o cálculo de riscos.
      await gerarEvento(brt('2026-03-02', '11:20'))
      await despachar(brt('2026-03-02', '11:30'), boa.definicao)
      await rodarTudo('diaria', brt('2026-03-03', '06:00'), definicoes, { trocar: { [TIPO_RISCOS]: falharNoBanco } })
      expect(boa.acao).toHaveBeenCalledTimes(2)
      expect(await situacoes(TIPO_RISCOS)).toEqual(['falhou'])
      await rodarTudo('hora', brt('2026-03-03', '07:00'), definicoes)
      expect(await situacoes(TIPO_RISCOS)).toEqual(['feita'])
    })

    it('o limite da rodada vale para todas juntas, e o que sobrou passa na frente na hora seguinte', async () => {
      const { acao, definicao } = criarReceita()
      await ligar()
      for (const hora of ['09:10', '09:20', '09:30']) await gerarEvento(brt('2026-03-02', hora))

      // Dois espaços com duas tarefas cada: das cinco vagas, só uma sobra para a segunda reserva.
      const primeira = await rodarTudo('hora', brt('2026-03-02', '10:00'), [definicao], { limite: 5 })
      expect(primeira).toMatchObject({ tarefasCriadas: 4, tarefasProcessadas: 5, feitas: 5 })
      expect(acao).toHaveBeenCalledTimes(1)
      expect(await situacoes(TIPO_TERMOS)).toEqual(['feita'])

      // A tarefa única de documentos não volta; as duas execuções atrasadas vão antes dos despachos das 11h.
      const segunda = await rodarTudo('hora', brt('2026-03-02', '11:00'), [definicao], { limite: 2 })
      expect(segunda).toMatchObject({ tarefasCriadas: 2, tarefasProcessadas: 2, feitas: 2 })
      expect(acao).toHaveBeenCalledTimes(3)
      expect(await situacoes(TIPO_TAREFA_DESPACHAR_RECEITAS)).toEqual(['feita', 'pendente'])
    })
  })

  it('execução já concluída não roda de novo se a tarefa voltar para a fila', async () => {
    const { acao, definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    const [antes] = await listar()
    const tarefa = await tarefaDe(antes!.id)
    await banco.db.update(tarefas).set({ situacao: 'pendente', concluidaEm: null, proximaTentativaEm: brt('2026-03-02', '10:30') })
      .where(eq(tarefas.id, tarefa.id))

    await rodar(brt('2026-03-02', '11:00'), definicao)
    expect((await tarefaDe(antes!.id)).situacao).toBe('feita')
    expect(await listar()).toEqual([antes])
    expect(acao).toHaveBeenCalledTimes(1)
  })

  it.each([{ execucaoId: 'invalido' }, {}])('tarefa com dados inválidos (%j) não derruba a fila dos outros espaços', async (dados) => {
    const outra = vi.fn(async () => undefined)
    await banco.db.insert(tarefas).values([
      {
        espacoId: ESPACO, tipo: TIPO_TAREFA_EXECUTAR_RECEITA, chaveIdempotencia: 'prova.invalida', dados,
        situacao: 'rodando', tentativas: 3, iniciadaEm: brt('2026-03-02', '09:00'), proximaTentativaEm: brt('2026-03-02', '09:00'),
      },
      { espacoId: DEMO_IDS.espacoB, tipo: 'prova.outra', chaveIdempotencia: 'prova.outra', proximaTentativaEm: brt('2026-03-02', '09:00') },
    ])
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora', agora: brt('2026-03-02', '10:00'), rotinas: [], executores: { 'prova.outra': outra },
    })
    expect(outra).toHaveBeenCalledTimes(1)
    const invalida = () => banco.db.select().from(tarefas).where(eq(tarefas.chaveIdempotencia, 'prova.invalida'))
    expect(await invalida()).toMatchObject([{ situacao: 'desistiu', ultimoErro: 'EXECUCAO_INTERROMPIDA' }])
    // O caminho de volta (tentar de novo) usa a mesma conversão.
    await banco.db.update(tarefas).set({ situacao: 'pendente' }).where(eq(tarefas.chaveIdempotencia, 'prova.invalida'))
    expect(await invalida()).toMatchObject([{ situacao: 'pendente' }])
  })

  it('queda entre criar a execução e rodar a ação: a tarefa interrompida é retomada e a ação roda uma vez', async () => {
    const { acao, definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await despachar(brt('2026-03-02', '10:00'), definicao)
    const [execucao] = await listar()
    // O Worker reservou a tarefa e caiu antes de concluir.
    await banco.db.update(tarefas).set({ situacao: 'rodando', iniciadaEm: brt('2026-03-02', '10:00') })
      .where(eq(tarefas.id, (await tarefaDe(execucao!.id)).id))

    await rodar(brt('2026-03-02', '10:05'), definicao)
    expect(acao).not.toHaveBeenCalled()
    await rodar(brt('2026-03-02', '11:00'), definicao)
    await rodar(brt('2026-03-02', '12:00'), definicao)
    expect(acao).toHaveBeenCalledTimes(1)
    expect((await listar())[0]).toMatchObject({ situacao: 'executada' })
  })

  it('falha no meio da ação desfaz o que ela gravou e a nova tentativa conclui uma vez só', async () => {
    let falhar = true
    const { definicao } = criarReceita({
      acao: async (ctx) => {
        const resultado = await receitaTeste.acao(ctx)
        if (falhar) throw new ErroTarefaCodigo('FALHA_PROVA')
        return resultado
      },
    })
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    const preparadas = () => banco.db.select().from(mensagens).where(eq(mensagens.origemBloco, 'automacoes'))

    await rodar(brt('2026-03-02', '10:00'), definicao)
    expect(await preparadas()).toEqual([])
    expect(await listar()).toMatchObject([{ situacao: 'agendada', resultado: {} }])
    falhar = false
    await rodar(brt('2026-03-02', '11:00'), definicao)
    expect(await preparadas()).toHaveLength(1)
    expect(await listar()).toMatchObject([{ situacao: 'executada' }])
  })

  it('depois da última tentativa a execução fica como falhou, e tentar de novo a devolve para a fila', async () => {
    let falhar = true
    const { definicao } = criarReceita({
      acao: async () => {
        if (falhar) throw new ErroTarefaCodigo('FALHA_PROVA')
        return {}
      },
    })
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    for (const hora of ['10:00', '11:00', '12:00', '15:00']) await rodar(brt('2026-03-02', hora), definicao)
    const [falha] = await listar()
    expect(falha).toMatchObject({
      situacao: 'falhou', resultado: { motivo: 'FALHA_PROVA' }, concluidaEm: brt('2026-03-02', '15:00'),
    })

    falhar = false
    await banco.db.update(tarefas).set({
      situacao: 'pendente', tentativas: 0, ultimoErro: null, concluidaEm: null, proximaTentativaEm: brt('2026-03-02', '15:30'),
    }).where(eq(tarefas.id, (await tarefaDe(falha!.id)).id))
    expect(await listar()).toMatchObject([{ situacao: 'agendada', resultado: {}, concluidaEm: null }])
    await rodar(brt('2026-03-02', '16:00'), definicao)
    expect(await listar()).toMatchObject([{ situacao: 'executada' }])
  })

  it('quatro quedas seguidas também terminam em falhou, sem passar pelo executor', async () => {
    const { acao, definicao } = criarReceita()
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await despachar(brt('2026-03-02', '10:00'), definicao)
    const [execucao] = await listar()
    await banco.db.update(tarefas).set({ situacao: 'rodando', tentativas: 3, iniciadaEm: brt('2026-03-02', '10:00') })
      .where(eq(tarefas.id, (await tarefaDe(execucao!.id)).id))
    await rodar(brt('2026-03-02', '11:00'), definicao)
    expect(await listar()).toMatchObject([{ situacao: 'falhou', resultado: { motivo: 'EXECUCAO_INTERROMPIDA' } }])
    expect(acao).not.toHaveBeenCalled()
  })

  it('no modo aprovação a execução para em aguardando aprovação e nunca roda sozinha', async () => {
    const { acao, definicao } = criarReceita()
    await ligar('aprovacao')
    await gerarEvento(brt('2026-03-02', '09:20'))
    for (const hora of ['10:00', '11:00', '12:00']) await rodar(brt('2026-03-02', hora), definicao)
    expect(await listar()).toMatchObject([{ situacao: 'aguardando_aprovacao', concluidaEm: null }])
    expect(acao).not.toHaveBeenCalled()
  })

  it.each([false, true])('desligar cancela o que estava agendado (religada antes da hora: %s)', async (religar) => {
    const { acao, definicao } = criarReceita({ espera: { dias: 1, hora: 9 } })
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    await definir(false)
    if (religar) await definir(true)
    await rodar(brt('2026-03-03', '09:00'), definicao)
    expect(await listar()).toMatchObject([{ situacao: 'cancelada', resultado: { motivo: 'RECEITA_DESLIGADA' } }])
    expect(acao).not.toHaveBeenCalled()
  })

  it('gatilho de horário cria uma execução por alvo e por dia, só depois da hora', async () => {
    const alvos = [DEMO_IDS.maeA, DEMO_IDS.carlaA]
    const { acao, definicao } = criarReceita({ gatilho: { tipo: 'horario', hora: 9, alvos: async () => alvos } })
    await ligar()
    await rodar(brt('2026-03-02', '08:00'), definicao)
    expect(await listar()).toEqual([])
    await rodar(brt('2026-03-02', '09:00'), definicao)
    await rodar(brt('2026-03-02', '10:00'), definicao)
    expect((await listar()).map((e) => e.gatilhoId).sort()).toEqual([...alvos].sort())
    await rodar(brt('2026-03-03', '09:00'), definicao)
    expect(acao).toHaveBeenCalledTimes(4)
  })

  it('receita de horário ligada depois da hora só começa no dia seguinte', async () => {
    const { definicao } = criarReceita({ gatilho: { tipo: 'horario', hora: 8, alvos: async () => [DEMO_IDS.maeA] } })
    const receita = await ligar()
    await banco.db.update(receitas).set({ ligadaEm: brt('2026-03-02', '08:30') }).where(eq(receitas.id, receita.id))
    expect(await despachar(brt('2026-03-02', '10:00'), definicao)).toEqual({ criadas: 0 })
    expect(await despachar(brt('2026-03-03', '08:00'), definicao)).toEqual({ criadas: 1 })
  })

  it('respeita o limite por despacho e continua de onde parou', async () => {
    const { definicao } = criarReceita()
    await ligar()
    const total = LIMITE_EXECUCOES_POR_DESPACHO + 10
    await banco.db.execute(sql`alter table public.eventos disable trigger eventos_autoria_confiavel`)
    await banco.db.insert(eventos).values(Array.from({ length: total }, (_, i) => ({
      espacoId: ESPACO, tipo: TIPO, alvoTipo: 'pessoa', alvoId: DEMO_IDS.maeA,
      ocorridoEm: new Date(brt('2026-03-02', '09:00').getTime() + i).toISOString(),
    })))
    expect(await despachar(brt('2026-03-02', '10:00'), definicao)).toEqual({ criadas: LIMITE_EXECUCOES_POR_DESPACHO })
    expect(await despachar(brt('2026-03-02', '11:00'), definicao)).toEqual({ criadas: 10 })
    expect(new Set((await listar()).map((e) => e.gatilhoId)).size).toBe(total)
  })

  it('recusa resultado que não seja ID ou código', async () => {
    const { definicao } = criarReceita({ acao: async () => ({ contato: 'Maria da Silva' }) })
    await ligar()
    await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    const [execucao] = await listar()
    expect(execucao).toMatchObject({ situacao: 'agendada', resultado: {} })
    expect((await tarefaDe(execucao!.id)).ultimoErro).toBe('RESULTADO_INVALIDO')
  })

  it('LGPD: apagar a pessoa apaga a execução com ela como alvo e limpa o ID dela dos resultados', async () => {
    const receita = await ligar()
    const pessoaId = gerarId()
    await banco.db.execute(sql`insert into public.pessoas (id, espaco_id, nome) values (${pessoaId}::uuid, ${ESPACO}::uuid, 'Pessoa Sintética')`)
    const base = {
      espacoId: ESPACO, receitaId: receita.id, executarEm: new Date(), concluidaEm: new Date(),
      situacao: 'executada' as const,
    }
    await banco.db.insert(execucoes).values([
      { ...base, gatilhoTipo: 'horario', gatilhoId: pessoaId, chaveIdempotencia: `horario:2026-03-02:${pessoaId}` },
      { ...base, gatilhoTipo: TIPO, gatilhoId: gerarId(), chaveIdempotencia: 'evento:a', resultado: { pessoaId } },
      { ...base, gatilhoTipo: TIPO, gatilhoId: gerarId(), chaveIdempotencia: 'evento:b', resultado: { pessoaId: DEMO_IDS.maeA } },
    ])
    await banco.db.execute(sql`delete from public.pessoas where id = ${pessoaId}::uuid`)
    expect((await listar()).map((e) => e.resultado).sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length))
      .toEqual([{}, { pessoaId: DEMO_IDS.maeA }])
  })

  it('LGPD: evento anonimizado não dispara, e o que já estava agendado é ignorado', async () => {
    const { acao, definicao } = criarReceita({ espera: { dias: 1, hora: 9 } })
    await ligar()
    const anonimizar = (id: string) => banco.db.update(eventos)
      .set({ pessoaId: null, dados: {}, alvoTipo: 'pedido_titular', alvoId: gerarId() }).where(eq(eventos.id, id))
    const agendado = await gerarEvento(brt('2026-03-02', '09:20'))
    await rodar(brt('2026-03-02', '10:00'), definicao)
    await anonimizar(agendado)
    await anonimizar(await gerarEvento(brt('2026-03-02', '10:20')))
    await rodar(brt('2026-03-03', '09:00'), definicao)
    expect(await listar()).toMatchObject([{ situacao: 'ignorada', resultado: { motivo: 'DADOS_REMOVIDOS' } }])
    expect(acao).not.toHaveBeenCalled()
  })

  it('a receita de teste só existe em desenvolvimento e teste, e a rodada de produção não a executa', async () => {
    for (const ambiente of ['producao', undefined, 'outro']) expect(receitasDoAmbiente(ambiente)).toBe(RECEITAS_PRODUCAO)
    for (const ambiente of ['desenvolvimento', 'teste']) expect(receitasDoAmbiente(ambiente)).toContain(receitaTeste)
    expect(RECEITAS_PRODUCAO).not.toContain(receitaTeste)
    expect(ROTINAS_PRODUCAO.map((r) => r.nome)).toContain(TIPO_TAREFA_DESPACHAR_RECEITAS)
    expect(EXECUTORES_PRODUCAO).toHaveProperty([TIPO_TAREFA_EXECUTAR_RECEITA])

    await ligar('automatico', receitaTeste.chave)
    await gerarEvento(brt('2026-03-02', '09:20'), TIPO_EVENTO_TESTE_AUTOMACOES)
    const rodarEm = (AMBIENTE: string, agora: Date) => executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora', agora, rotinas: ROTINAS_AUTOMACOES, env: { AMBIENTE } as Bindings,
    })
    await rodarEm('producao', brt('2026-03-02', '10:00'))
    expect(await listar(receitaTeste.chave)).toEqual([])
    await rodarEm('teste', brt('2026-03-02', '11:00'))
    expect(await listar(receitaTeste.chave)).toMatchObject([{ situacao: 'executada' }])
  })
})
