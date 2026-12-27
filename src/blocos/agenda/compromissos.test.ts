import { and, asc, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type ExecutorSql,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, gerarId, tarefas } from '../nucleo/index.ts'
import { presencas, presencasLigacoes } from '../presenca/index.ts'
import { gerarCompromissosNoBanco, listarSemanaAgenda } from './compromissos.ts'
import { compromissos, grupos, locais } from './esquema.ts'
import { executarGerarCompromissos, TIPO_TAREFA_GERAR_COMPROMISSOS } from './rotinas.ts'
import { atualizarGrupo, criarGrupo, encerrarGrupo } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigoEsperado: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

async function prepararAppHttp(banco: BancoTeste, agora?: () => Date) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-agenda-compromissos-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_agenda',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarAgendador: (_env, opcoes) => executarRodadaAgendadorNoBanco(banco.db, opcoes),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_agenda' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const reqPedir = new Request('http://localhost/api/auth/pedir-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
      body: JSON.stringify({ email }),
    })
    const resPedir = await app.fetch(reqPedir, env)
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))

    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

    const reqVerificar = new Request('http://localhost/api/auth/verificar-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
      body: JSON.stringify({ email, codigo }),
    })
    const resVerificar = await app.fetch(reqVerificar, env)
    expect(resVerificar.status).toBe(200)
    const setCookies = resVerificar.headers.getSetCookie()
    const cookieSessao = setCookies.map((c) => c.split(';', 1)[0]).join('; ')

    const reqEspaco = new Request('http://localhost/api/espacos/ativo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
      body: JSON.stringify({ espacoId }),
    })
    const resEspaco = await app.fetch(reqEspaco, env)
    expect(resEspaco.status).toBe(200)
    const cookieAtivo = resEspaco.headers
      .getSetCookie()
      .map((c) => c.split(';', 1)[0])
      .join('; ')

    return [cookieSessao, cookieAtivo].filter(Boolean).join('; ')
  }

  return { app, env, autenticar }
}

describe('compromissos da semana e rotina diária (AGD.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('valida CHECKs, índice único parcial, FKs compostas, ON DELETE RESTRICT, gatilhos e RLS da equipe no banco', async () => {
    banco = await prepararBanco()
    const relogio = new Date('2026-11-27T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: relogio })

    // CHECK situacao fora do domínio fechado -> 23514
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'adiada', 'grupo')
        `),
      '23514',
    )

    // CHECK tipo fora do domínio fechado -> 23514
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'prevista', 'avulso')
        `),
      '23514',
    )

    // CHECK duracao_min fora da faixa [15..480] -> 23514
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 10, 'prevista', 'grupo')
        `),
      '23514',
    )

    // CHECK grupo_id obrigatório quando tipo = 'grupo' -> 23514
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
          values (${DEMO_IDS.espacoA}::uuid, null, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'prevista', 'grupo')
        `),
      '23514',
    )

    // CHECK motivo_cancelamento obrigatório só quando cancelada (e sem espaços nas pontas)
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo, motivo_cancelamento)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'cancelada', 'grupo', null)
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo, motivo_cancelamento)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'cancelada', 'grupo', ' chuva forte ')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo, motivo_cancelamento)
          values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-12-20', '17:00', 60, 'prevista', 'grupo', 'motivo indevido')
        `),
      '23514',
    )

    // Índice único parcial: recusa duplicata de tipo 'grupo' no mesmo dia e horário (23505)
    await banco.db.insert(compromissos).values({
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-22',
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'grupo',
    })
    await esperarErroPg(
      () =>
        banco!.db.insert(compromissos).values({
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          dia: '2026-12-22',
          horaInicio: '17:00',
          duracaoMin: 60,
          situacao: 'prevista',
          tipo: 'grupo',
        }),
      '23505',
    )

    // Índice único é parcial: tipo 'extra' aceita grupo_id nulo e registros no mesmo horário
    const [extra1, extra2] = await banco.db
      .insert(compromissos)
      .values([
        {
          espacoId: DEMO_IDS.espacoA,
          grupoId: null,
          localId: DEMO_IDS.localA,
          dia: '2026-12-22',
          horaInicio: '19:00',
          duracaoMin: 45,
          situacao: 'prevista',
          tipo: 'extra',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          grupoId: null,
          localId: DEMO_IDS.localA,
          dia: '2026-12-22',
          horaInicio: '19:00',
          duracaoMin: 45,
          situacao: 'prevista',
          tipo: 'extra',
        },
      ])
      .returning({ id: compromissos.id })
    expect(extra1?.id).toBeDefined()
    expect(extra2?.id).toBeDefined()

    // FKs compostas bloqueiam referência a grupo ou local de outro espaço (23503)
    await esperarErroPg(
      () =>
        banco!.db.insert(compromissos).values({
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localA,
          dia: '2026-12-23',
          horaInicio: '18:00',
          duracaoMin: 60,
          situacao: 'prevista',
          tipo: 'grupo',
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(compromissos).values({
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localB,
          dia: '2026-12-23',
          horaInicio: '18:00',
          duracaoMin: 60,
          situacao: 'prevista',
          tipo: 'grupo',
        }),
      '23503',
    )

    // ON DELETE RESTRICT impede excluir grupo ou local com compromissos vinculados (23001 restrict_violation)
    await esperarErroPg(
      () => banco!.db.delete(grupos).where(eq(grupos.id, DEMO_IDS.grupoA)),
      '23001',
    )
    await esperarErroPg(
      () => banco!.db.delete(locais).where(eq(locais.id, DEMO_IDS.localColegioX)),
      '23001',
    )

    // Gatilho impedir_troca_de_espaco bloqueia trocar espaco_id mesmo como dono da tabela (42501)
    const [amostra] = await banco.db
      .select()
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.tipo, 'grupo')))
      .limit(1)
    expect(amostra).toBeDefined()
    await esperarErroPg(
      () =>
        banco!.db
          .update(compromissos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(compromissos.id, amostra!.id)),
      '42501',
    )

    // Prova obrigatória: papel 'equipe' lê compromissos, mas NÃO insere, NÃO altera e NÃO apaga direto no banco.
    const visiveisEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select({ id: compromissos.id }).from(compromissos),
    )
    expect(visiveisEquipe.length).toBeGreaterThan(0)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, (tx) =>
          tx.insert(compromissos).values({
            espacoId: DEMO_IDS.espacoA,
            grupoId: DEMO_IDS.grupoA,
            localId: DEMO_IDS.localColegioX,
            dia: '2026-12-29',
            horaInicio: '17:00',
            duracaoMin: 60,
            situacao: 'prevista',
            tipo: 'grupo',
          }),
        ),
      '42501',
    )

    const atualizadosEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx
        .update(compromissos)
        .set({ duracaoMin: 90 })
        .where(eq(compromissos.id, amostra!.id))
        .returning({ id: compromissos.id }),
    )
    expect(atualizadosEquipe).toEqual([])

    const apagadosEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx
        .delete(compromissos)
        .where(eq(compromissos.id, amostra!.id))
        .returning({ id: compromissos.id }),
    )
    expect(apagadosEquipe).toEqual([])

    // RLS compromissos_delete impede até 'dono' de apagar registro 'realizada', 'cancelada' ou 'extra'.
    const [realizada, cancelada] = await banco.db
      .insert(compromissos)
      .values([
        {
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          dia: '2026-11-10',
          horaInicio: '17:00',
          duracaoMin: 60,
          situacao: 'realizada',
          tipo: 'grupo',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          dia: '2026-11-12',
          horaInicio: '17:00',
          duracaoMin: 60,
          situacao: 'cancelada',
          tipo: 'grupo',
          motivoCancelamento: 'feriado',
        },
      ])
      .returning({ id: compromissos.id })

    const apagadosProtegidosDono = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx
        .delete(compromissos)
        .where(
          sql`${compromissos.id} in (${realizada!.id}::uuid, ${cancelada!.id}::uuid, ${extra1!.id}::uuid)`,
        )
        .returning({ id: compromissos.id }),
    )
    expect(apagadosProtegidosDono).toEqual([])
  })

  it('CA1 e idempotência: rotina diária cria os próximos 14 dias em 1 instrução SQL por espaço e repetir no mesmo dia cria 0 extras', async () => {
    banco = await prepararBanco()
    // Sexta-feira 2026-11-27 09:00 em America/Sao_Paulo.
    const agora = new Date('2026-11-27T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    // Limpa compromissos semeados para provar geração integral pela rotina diária.
    // A seed grava uma aula passada com presença (PRE.1): a presença sai antes das aulas.
    await banco.db.delete(presencasLigacoes)
    await banco.db.delete(presencas)
    await banco.db.delete(compromissos)

    // Cria mais dois grupos ativos no espaço A (total 3 grupos no espaço A) para medir a SQL única.
    await banco.db.insert(grupos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        localId: DEMO_IDS.localA,
        nome: 'Adulto Noite',
        diasSemana: [1, 3, 5],
        horaInicio: '20:00',
        duracaoMin: 90,
        inicioEm: '2026-01-01',
        fimEm: null,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        localId: DEMO_IDS.localA,
        nome: 'Início Futuro',
        diasSemana: [1, 2, 3, 4, 5, 6, 7],
        horaInicio: '08:00',
        duracaoMin: 60,
        // Só começa em hoje + 5 (2026-12-02)
        inicioEm: '2026-12-02',
        fimEm: null,
      },
    ])

    // 1a rodada diária: cria e processa 7 tarefas por espaço (agenda.gerar_compromissos, dinheiro.gerar_cobrancas, dinheiro.inicializar_categorias, dinheiro.gerar_contas_pagar, dinheiro.preparar_lembretes_pagamento, retencao.calcular_riscos e vendas.encerrar_experimentais).
    const rodada1 = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora,
    })
    expect(rodada1.espacosAvaliados).toBe(2)
    expect(rodada1.tarefasCriadas).toBe(14)
    expect(rodada1.tarefasProcessadas).toBe(14)
    expect(rodada1.feitas).toBe(14)

    // Janela de 14 dias: 2026-11-27 (sex) até 2026-12-10 (qui).
    // Infantil 6 a 9 (ter=2, qui=4): 2026-12-01, 2026-12-03, 2026-12-08, 2026-12-10 (4 datas).
    const diasInfantil = await banco.db
      .select({ dia: compromissos.dia, horaInicio: compromissos.horaInicio, localId: compromissos.localId })
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.grupoId, DEMO_IDS.grupoA)))
      .orderBy(asc(compromissos.dia))
    expect(diasInfantil).toEqual([
      { dia: '2026-12-01', horaInicio: '17:00:00', localId: DEMO_IDS.localColegioX },
      { dia: '2026-12-03', horaInicio: '17:00:00', localId: DEMO_IDS.localColegioX },
      { dia: '2026-12-08', horaInicio: '17:00:00', localId: DEMO_IDS.localColegioX },
      { dia: '2026-12-10', horaInicio: '17:00:00', localId: DEMO_IDS.localColegioX },
    ])

    // Grupo com início futuro (2026-12-02) só recebe compromissos de 2026-12-02 a 2026-12-10 (9 dias).
    const diasFuturo = await banco.db
      .select({ dia: compromissos.dia })
      .from(compromissos)
      .innerJoin(grupos, and(eq(grupos.espacoId, compromissos.espacoId), eq(grupos.id, compromissos.grupoId)))
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(grupos.nome, 'Início Futuro')))
      .orderBy(asc(compromissos.dia))
    expect(diasFuturo[0]?.dia).toBe('2026-12-02')
    expect(diasFuturo.at(-1)?.dia).toBe('2026-12-10')
    expect(diasFuturo).toHaveLength(9)

    const totalAntesSegundaRodada = (await banco.db.select({ id: compromissos.id }).from(compromissos)).length

    // 2a rodada no mesmo dia: chave de idempotência impede nova tarefa e nenhum compromisso extra é criado.
    const rodada2 = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-11-27T18:00:00.000Z'),
    })
    expect(rodada2.tarefasCriadas).toBe(0)
    expect(rodada2.tarefasProcessadas).toBe(0)

    // Chamada direta ao executor contando instruções SQL executadas no espaço A com 3 grupos ativos.
    await banco.db.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, DEMO_IDS.espacoA))
    await banco.db.delete(presencas).where(eq(presencas.espacoId, DEMO_IDS.espacoA))
    await banco.db.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA))
    let instrucoesSqlNoExecutor = 0
    const [tarefaA] = await banco.db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.tipo, TIPO_TAREFA_GERAR_COMPROMISSOS)))
      .limit(1)
    expect(tarefaA).toBeDefined()

    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const txInstrumentada: ExecutorSql = {
        execute: (query) => {
          instrucoesSqlNoExecutor += 1
          return tx.execute(query)
        },
      }
      await executarGerarCompromissos({
        tx: txInstrumentada as unknown as TransacaoNodePg,
        tarefa: tarefaA!,
        agora,
      })
    })
    // A trava da agenda (AGD.9) e a gravação em lote.
    expect(instrucoesSqlNoExecutor).toBe(2)

    // 2a execução direta no mesmo dia: 0 linhas inseridas.
    const inseridosRepeticao = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCompromissosNoBanco(tx, { espacoId: DEMO_IDS.espacoA, agora }),
    )
    expect(inseridosRepeticao).toBe(0)

    const totalDepoisSegundaRodada = (await banco.db.select({ id: compromissos.id }).from(compromissos)).length
    expect(totalDepoisSegundaRodada).toBe(totalAntesSegundaRodada)
  })

  it('CA2 e POST /api/grupos: criar gera 14 dias e mudar dia/horário/local refaz futuras previstas mantendo passadas e realizadas', async () => {
    banco = await prepararBanco()
    // Terça-feira 2026-11-24 14:00 em America/Sao_Paulo (antes da aula das 17:00 de hoje).
    const agora = new Date('2026-11-24T17:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    const executar = criarExecutor(banco)

    // Cria grupo novo às terças 17:00 e verifica geração imediata dos 14 dias na mesma transação.
    const criado = await criarGrupo(
      executar,
      DONO_A,
      {
        localId: DEMO_IDS.localA,
        nome: 'Juvenil Terça',
        diasSemana: [2],
        horaInicio: '17:00',
        duracaoMin: 60,
        inicioEm: '2026-11-01',
      },
      { agora },
    )
    expect(criado.ok).toBe(true)
    if (!criado.ok) return
    const grupoId = criado.dados.id

    // Registra uma aula passada (terça 2026-11-17, prevista), uma realizada futura e uma de hoje já passada (10:00).
    await banco.db.insert(compromissos).values([
      {
        espacoId: DEMO_IDS.espacoA,
        grupoId,
        localId: DEMO_IDS.localA,
        dia: '2026-11-17',
        horaInicio: '17:00',
        duracaoMin: 60,
        situacao: 'prevista',
        tipo: 'grupo',
      },
      {
        espacoId: DEMO_IDS.espacoA,
        grupoId,
        localId: DEMO_IDS.localA,
        dia: '2026-11-24',
        horaInicio: '10:00',
        duracaoMin: 60,
        situacao: 'prevista',
        tipo: 'grupo',
      },
      {
        espacoId: DEMO_IDS.espacoA,
        grupoId,
        localId: DEMO_IDS.localA,
        dia: '2026-12-01',
        horaInicio: '18:30',
        duracaoMin: 60,
        situacao: 'realizada',
        tipo: 'grupo',
      },
    ])

    const antes = await banco.db
      .select({ dia: compromissos.dia, horaInicio: compromissos.horaInicio, situacao: compromissos.situacao })
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.grupoId, grupoId)))
      .orderBy(asc(compromissos.dia), asc(compromissos.horaInicio))
    // 2026-11-24 (17:00) e 2026-12-01 (17:00) foram geradas pelo POST na janela [2026-11-24..2026-12-07].
    expect(antes.map((x) => `${x.dia} ${x.horaInicio} ${x.situacao}`)).toEqual([
      '2026-11-17 17:00:00 prevista',
      '2026-11-24 10:00:00 prevista',
      '2026-11-24 17:00:00 prevista',
      '2026-12-01 17:00:00 prevista',
      '2026-12-01 18:30:00 realizada',
    ])

    // PATCH muda de terça [2] para quarta [3], horário 19:00 e local Colégio X.
    const editado = await atualizarGrupo(
      executar,
      DONO_A,
      grupoId,
      {
        diasSemana: [3],
        horaInicio: '19:00',
        localId: DEMO_IDS.localColegioX,
        duracaoMin: 75,
      },
      { agora },
    )
    expect(editado.ok).toBe(true)

    const depois = await banco.db
      .select({
        dia: compromissos.dia,
        horaInicio: compromissos.horaInicio,
        duracaoMin: compromissos.duracaoMin,
        localId: compromissos.localId,
        situacao: compromissos.situacao,
      })
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.grupoId, grupoId)))
      .orderBy(asc(compromissos.dia), asc(compromissos.horaInicio))

    // Passada (17/11), hoje já ocorrida (24/11 10:00) e realizada (01/12 18:30) ficam intactas;
    // futuras previstas de terça (24/11 17:00 e 01/12 17:00) somem e entram as quartas (25/11 e 02/12 às 19:00).
    expect(depois).toEqual([
      {
        dia: '2026-11-17',
        horaInicio: '17:00:00',
        duracaoMin: 60,
        localId: DEMO_IDS.localA,
        situacao: 'prevista',
      },
      {
        dia: '2026-11-24',
        horaInicio: '10:00:00',
        duracaoMin: 60,
        localId: DEMO_IDS.localA,
        situacao: 'prevista',
      },
      {
        dia: '2026-11-25',
        horaInicio: '19:00:00',
        duracaoMin: 75,
        localId: DEMO_IDS.localColegioX,
        situacao: 'prevista',
      },
      {
        dia: '2026-12-01',
        horaInicio: '18:30:00',
        duracaoMin: 60,
        localId: DEMO_IDS.localA,
        situacao: 'realizada',
      },
      {
        dia: '2026-12-02',
        horaInicio: '19:00:00',
        duracaoMin: 75,
        localId: DEMO_IDS.localColegioX,
        situacao: 'prevista',
      },
    ])
  })

  it('POST /api/grupos às 20h de terça com horário às 17h não cria compromisso de hoje e cria o da próxima terça', async () => {
    banco = await prepararBanco()
    // Terça-feira 2026-11-24 às 20:00 em America/Sao_Paulo (23:00Z).
    const agoraNoite = new Date('2026-11-24T23:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraNoite })
    const executar = criarExecutor(banco)

    const criado = await criarGrupo(
      executar,
      DONO_A,
      {
        localId: DEMO_IDS.localA,
        nome: 'Tarde Terça',
        diasSemana: [2],
        horaInicio: '17:00',
        duracaoMin: 60,
      },
      { agora: agoraNoite },
    )
    expect(criado.ok).toBe(true)
    if (!criado.ok) return

    const gerados = await banco.db
      .select({ dia: compromissos.dia, horaInicio: compromissos.horaInicio })
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.grupoId, criado.dados.id)))
      .orderBy(asc(compromissos.dia))

    expect(gerados).toEqual([{ dia: '2026-12-01', horaInicio: '17:00:00' }])
  })

  it('CA3: agenda não mostra compromissos de grupo encerrado em 30/11 nessa data nem depois', async () => {
    banco = await prepararBanco()
    // Segunda-feira 2026-11-23 09:00 em America/Sao_Paulo.
    const agora = new Date('2026-11-23T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    const executar = criarExecutor(banco)

    // Cria grupo todos os dias (seg a dom) e verifica geração até 2026-12-06.
    const criado = await criarGrupo(
      executar,
      DONO_A,
      {
        localId: DEMO_IDS.localA,
        nome: 'Intensivo Novembro',
        diasSemana: [1, 2, 3, 4, 5, 6, 7],
        horaInicio: '16:00',
        duracaoMin: 60,
        inicioEm: '2026-11-01',
      },
      { agora },
    )
    expect(criado.ok).toBe(true)
    if (!criado.ok) return
    const grupoId = criado.dados.id
    await banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values(${gerarId()}::uuid,${DEMO_IDS.espacoA}::uuid,${DEMO_IDS.pessoaEquipeA}::uuid,${grupoId}::uuid,'auxiliar','2026-01-10')`)

    // Encerra em 2026-11-30 (exclusivo: último dia com compromisso é 2026-11-29).
    const encerrado = await encerrarGrupo(executar, DONO_A, grupoId, { fimEm: '2026-11-30' }, { agora })
    expect(encerrado.ok).toBe(true)

    // Rodar a rotina diária novamente não recria compromissos em 30/11 nem depois.
    await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'diaria', agora })

    const semanaAntes = await listarSemanaAgenda(executar, EQUIPE_A, {
      inicio: '2026-11-23',
      grupoId,
      agora,
    })
    expect(semanaAntes?.compromissos.map((c) => c.dia)).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ])

    const semanaDepois = await listarSemanaAgenda(executar, EQUIPE_A, {
      inicio: '2026-11-30',
      grupoId,
      agora,
    })
    expect(semanaDepois?.semana.inicio).toBe('2026-11-30')
    expect(semanaDepois?.semana.fim).toBe('2026-12-06')
    expect(semanaDepois?.compromissos).toEqual([])
  })

  it('CA4: compromisso às 22h de Brasília fica gravado com o dia local mesmo quando em UTC já é o dia seguinte', async () => {
    banco = await prepararBanco()
    // 2026-11-28T01:00:00Z = sexta-feira 2026-11-27 22:00 em America/Sao_Paulo (ISODOW = 5).
    const agoraViradaUtc = new Date('2026-11-28T01:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraViradaUtc })
    // A seed grava uma aula passada com presença (PRE.1): a presença sai antes das aulas.
    await banco.db.delete(presencasLigacoes)
    await banco.db.delete(presencas)
    await banco.db.delete(compromissos)

    const grupoNoiteId = gerarId()
    await banco.db.insert(grupos).values({
      id: grupoNoiteId,
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localA,
      nome: 'Noturno Sexta',
      diasSemana: [5],
      horaInicio: '22:00',
      duracaoMin: 60,
      inicioEm: '2026-11-01',
      fimEm: null,
    })

    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: agoraViradaUtc,
    })

    const gerados = await banco.db
      .select({ dia: compromissos.dia, horaInicio: compromissos.horaInicio })
      .from(compromissos)
      .where(and(eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.grupoId, grupoNoiteId)))
      .orderBy(asc(compromissos.dia))

    expect(gerados).toEqual([
      { dia: '2026-11-27', horaInicio: '22:00:00' },
      { dia: '2026-12-04', horaInicio: '22:00:00' },
    ])
  })

  it('não enfileira tarefa nem gera compromissos quando o bloco agenda está desligado no espaço', async () => {
    banco = await prepararBanco()
    const agora = new Date('2026-11-27T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    // A seed grava uma aula passada com presença (PRE.1): a presença sai antes das aulas.
    await banco.db.delete(presencasLigacoes)
    await banco.db.delete(presencas)
    await banco.db.delete(compromissos)

    // Desliga o bloco 'agenda' no espaço A mantendo ligado no espaço B.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora,
    })
    // Só espaço B enfileira e executa as rotinas diárias (agenda.gerar_compromissos, dinheiro.gerar_cobrancas, dinheiro.inicializar_categorias, dinheiro.gerar_contas_pagar, dinheiro.preparar_lembretes_pagamento, retencao.calcular_riscos e vendas.encerrar_experimentais).
    expect(rodada.tarefasCriadas).toBe(7)
    expect(rodada.feitas).toBe(7)

    const compromissosA = await banco.db
      .select({ id: compromissos.id })
      .from(compromissos)
      .where(eq(compromissos.espacoId, DEMO_IDS.espacoA))
    const compromissosB = await banco.db
      .select({ id: compromissos.id })
      .from(compromissos)
      .where(eq(compromissos.espacoId, DEMO_IDS.espacoB))
    expect(compromissosA).toEqual([])
    expect(compromissosB.length).toBeGreaterThan(0)

    // Defesa em profundidade: mesmo chamando o gerador diretamente, 0 linhas são criadas com o bloco desligado.
    const inseridosDireto = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCompromissosNoBanco(tx, { espacoId: DEMO_IDS.espacoA, agora }),
    )
    expect(inseridosDireto).toBe(0)
  })

  it('GET /api/agenda/semana respeita autorização (equipe 200, bloco desligado 404, sem sessão 401), filtros e isolamento', async () => {
    banco = await prepararBanco()
    const agora = new Date('2026-11-27T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    const { app, env, autenticar } = await prepararAppHttp(banco, () => agora)

    // Sem sessão -> 401
    const resAnon = await app.fetch(new Request('http://localhost/api/agenda/semana'), env)
    expect(resAnon.status).toBe(401)

    // Equipe do espaço A lê semana seguinte (2026-11-30 a 2026-12-06) -> 200 com Infantil 6 a 9
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const resOk = await app.fetch(
      new Request(
        `http://localhost/api/agenda/semana?inicio=2026-12-02&grupoId=${DEMO_IDS.grupoA}`,
        { headers: { Cookie: cookieEquipe } },
      ),
      env,
    )
    expect(resOk.status).toBe(200)
    const corpoOk = (await resOk.json()) as {
      semana: { inicio: string; fim: string; hoje: string; fuso: string }
      compromissos: Array<{ dia: string; horaInicio: string; grupoNome: string | null; localNome: string }>
    }
    expect(corpoOk.semana).toEqual({
      inicio: '2026-11-30',
      fim: '2026-12-06',
      hoje: '2026-11-27',
      fuso: 'America/Sao_Paulo',
    })
    expect(corpoOk.compromissos).toEqual([
      expect.objectContaining({
        dia: '2026-12-01',
        horaInicio: '17:00',
        grupoNome: 'Infantil 6 a 9',
        localNome: 'Colégio X',
      }),
      expect.objectContaining({
        dia: '2026-12-03',
        horaInicio: '17:00',
        grupoNome: 'Infantil 6 a 9',
        localNome: 'Colégio X',
      }),
    ])

    // Filtro inválido -> 400
    const resInvalido = await app.fetch(
      new Request('http://localhost/api/agenda/semana?inicio=2026-02-30', {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(resInvalido.status).toBe(400)

    // Espaço B nunca vê registros do espaço A
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const resB = await app.fetch(
      new Request(`http://localhost/api/agenda/semana?inicio=2026-12-01&grupoId=${DEMO_IDS.grupoA}`, {
        headers: { Cookie: cookieDonoB },
      }),
      env,
    )
    expect(resB.status).toBe(200)
    const corpoB = (await resB.json()) as { compromissos: unknown[] }
    expect(corpoB.compromissos).toEqual([])

    // Bloco agenda desligado -> 404
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const resDesligado = await app.fetch(
      new Request('http://localhost/api/agenda/semana', { headers: { Cookie: cookieEquipe } }),
      env,
    )
    expect(resDesligado.status).toBe(404)

    // Dono B continua vendo seus próprios registros
    const semanaB = await listarSemanaAgenda(criarExecutor(banco), DONO_B, {
      inicio: '2026-12-01',
      agora,
    })
    expect(semanaB?.compromissos.length).toBeGreaterThan(0)
  })
})
