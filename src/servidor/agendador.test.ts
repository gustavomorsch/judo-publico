import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  espacos,
  EXECUTORES_NUCLEO,
  gerarId,
  ROTINAS_NUCLEO,
  tarefas,
  TIPO_TAREFA_BATIMENTO,
  type ExecutorTarefa,
  type RotinaAgendada,
} from '../blocos/nucleo/index.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import {
  estaNaJanelaHoraria,
  executarRodadaAgendadorNoBanco,
  processarTarefaAgoraNoBanco,
  resolverMomentoLocal,
} from './agendador.ts'
import { extrairCodigoErroBanco } from './banco.ts'
import {
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type TransacaoNodePg,
} from './transacao.ts'

describe('Agendador e tarefas (FUN.8)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: cria 1 tarefa por hora entre 7h e 22h (inclusivo) no fuso do espaço e nenhuma fora, inclusive nas bordas e viradas de hora e dia', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Bordas explícitas em America/Sao_Paulo (UTC-3): 06:59 (fora), 07:00 (dentro), 22:00 (dentro), 23:00 (fora).
    expect(estaNaJanelaHoraria(resolverMomentoLocal(DEMO_IDS.espacoA, 'America/Sao_Paulo', new Date('2026-11-20T09:59:00.000Z')).horaLocal)).toBe(false)
    expect(estaNaJanelaHoraria(resolverMomentoLocal(DEMO_IDS.espacoA, 'America/Sao_Paulo', new Date('2026-11-20T10:00:00.000Z')).horaLocal)).toBe(true)
    expect(estaNaJanelaHoraria(resolverMomentoLocal(DEMO_IDS.espacoA, 'America/Sao_Paulo', new Date('2026-11-21T01:00:00.000Z')).horaLocal)).toBe(true)
    expect(estaNaJanelaHoraria(resolverMomentoLocal(DEMO_IDS.espacoA, 'America/Sao_Paulo', new Date('2026-11-21T02:00:00.000Z')).horaLocal)).toBe(false)

    // Simula todas as 24 horas do dia local 2026-11-20 em America/Sao_Paulo (03:00 UTC do dia 20 até 02:00 UTC do dia 21).
    for (let horaLocal = 0; horaLocal < 24; horaLocal += 1) {
      const instante = new Date(Date.UTC(2026, 10, 20, 3 + horaLocal, 0, 0))
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: instante,
      })
    }

    const doEspacoA = await banco.db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.tipo, TIPO_TAREFA_BATIMENTO)))

    // 1 do seed + 16 das horas 07..22 locais.
    const criadasNoDia = doEspacoA.filter((t) => t.chaveIdempotencia.startsWith('nucleo.batimento:2026-11-20T'))
    expect(criadasNoDia).toHaveLength(16)
    expect(criadasNoDia.map((t) => t.chaveIdempotencia).sort()).toEqual(
      Array.from({ length: 16 }, (_, idx) => `nucleo.batimento:2026-11-20T${String(idx + 7).padStart(2, '0')}`),
    )
    expect(criadasNoDia.every((t) => t.situacao === 'feita')).toBe(true)

    // Virada de dia em UTC: 2026-11-21T01:00:00Z ainda é 2026-11-20T22 em America/Sao_Paulo (chave do dia 20).
    expect(criadasNoDia.some((t) => t.chaveIdempotencia === 'nucleo.batimento:2026-11-20T22')).toBe(true)
    // Virada de hora: 07:59 ainda cai na chave T07 (não duplica), 08:00 cai em T08.
    const resumo0759 = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-11-20T10:59:00.000Z'),
    })
    expect(resumo0759.tarefasCriadas).toBe(0)
  })

  it('respeita fuso diferente de America/Sao_Paulo (America/Manaus) e dispara rotinas diária, segunda e dia1 no fuso local', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const espacoManaus = gerarId()
    await banco.db.insert(espacos).values({
      id: espacoManaus,
      nome: 'Judô Manaus',
      fuso: 'America/Manaus',
    })

    // 10:00 UTC = 07:00 em São Paulo (dentro da janela) e 06:00 em Manaus (fora da janela).
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-11-20T10:00:00.000Z'),
    })
    const tarefasManaus10 = await banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.espacoId, espacoManaus))
    expect(tarefasManaus10).toHaveLength(0)

    // 11:00 UTC = 08:00 em São Paulo e 07:00 em Manaus (agora Manaus entra na janela).
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-11-20T11:00:00.000Z'),
    })
    const tarefasManaus11 = await banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.espacoId, espacoManaus))
    expect(tarefasManaus11.map((t) => t.chaveIdempotencia).sort()).toEqual([
      'automacoes.despachar_receitas:2026-11-20T07',
      'dinheiro.sincronizar_assinaturas_vinculos:2026-11-20T07',
      'documentos.completar_termos_doc4',
      'nucleo.batimento:2026-11-20T07',
    ])
    expect(tarefasManaus11.every((t) => t.situacao === 'feita')).toBe(true)

    // Rotinas diária, segunda e dia1: 2026-06-01 é segunda-feira e dia 1.
    const rotinasDiarias: RotinaAgendada[] = [
      {
        nome: 'teste.diaria',
        quando: 'diaria',
        criarTarefas: (c) => [{ tipo: 'teste.noop', chaveIdempotencia: `d:${c.dataLocal}` }],
      },
      {
        nome: 'teste.segunda',
        quando: 'segunda',
        criarTarefas: (c) => [{ tipo: 'teste.noop', chaveIdempotencia: `s:${c.dataLocal}` }],
      },
      {
        nome: 'teste.dia1',
        quando: 'dia1',
        criarTarefas: (c) => [{ tipo: 'teste.noop', chaveIdempotencia: `m:${c.dataLocal}` }],
      },
    ]
    const executoresDiarios: Record<string, ExecutorTarefa> = { 'teste.noop': async () => undefined }

    // 2026-06-01 09:00 UTC (06:00 SP, 05:00 Manaus): segunda e dia 1 -> cria as 3 por espaço.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-06-01T09:00:00.000Z'),
      rotinas: rotinasDiarias,
      executores: executoresDiarios,
    })
    const chavesSegDia1 = (
      await banco.db.select().from(tarefas).where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.tipo, 'teste.noop')))
    ).map((t) => t.chaveIdempotencia).sort()
    expect(chavesSegDia1).toEqual(['d:2026-06-01', 'm:2026-06-01', 's:2026-06-01'])

    // 2026-06-02 09:00 UTC (terça, dia 2): cria apenas a diária.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: new Date('2026-06-02T09:00:00.000Z'),
      rotinas: rotinasDiarias,
      executores: executoresDiarios,
    })
    const chavesTerca = (
      await banco.db.select().from(tarefas).where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.tipo, 'teste.noop')))
    ).map((t) => t.chaveIdempotencia).sort()
    expect(chavesTerca).toEqual(['d:2026-06-01', 'd:2026-06-02', 'm:2026-06-01', 's:2026-06-01'])
  })

  it('isola falha de espaço com fuso inválido, registra só código e espacoId, e segue processando os outros espaços', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const espacoFusoRuim = gerarId()
    await banco.db.insert(espacos).values({
      id: espacoFusoRuim,
      nome: 'Espaço Fuso Inválido',
      fuso: 'Fuso/Inexistente',
    })

    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const resumo = await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: new Date('2026-11-20T13:00:00.000Z'),
      })

      expect(resumo.espacosAvaliados).toBe(3)
      expect(resumo.espacosComErro).toBe(1)
      // Inclui a tarefa única de documentos por espaço ligado (DOC.4) e o despacho de receitas (AUT.2).
      expect(resumo.tarefasCriadas).toBe(8)
      expect(resumo.feitas).toBe(8)
      expect(erroConsole).toHaveBeenCalledWith(
        JSON.stringify({ rota: 'agendador', codigo: 'FUSO_INVALIDO', espacoId: espacoFusoRuim }),
      )
    } finally {
      erroConsole.mockRestore()
    }
  })

  it('CA2: grava uma só tarefa para mesma chave de idempotência no mesmo espaço e recusa ultimo_erro com texto livre no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const agora = new Date('2026-11-20T13:00:00.000Z')
    const primeira = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      enfileirarTarefaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        { tipo: TIPO_TAREFA_BATIMENTO, chaveIdempotencia: 'chave-duplicada-1', dados: { lote: 1 } },
        agora,
      ),
    )
    const segunda = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      enfileirarTarefaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        { tipo: TIPO_TAREFA_BATIMENTO, chaveIdempotencia: 'chave-duplicada-1', dados: { lote: 2 } },
        agora,
      ),
    )
    expect(primeira.criada).toBe(true)
    expect(segunda.criada).toBe(false)

    const encontradas = await banco.db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.chaveIdempotencia, 'chave-duplicada-1')))
    expect(encontradas).toHaveLength(1)

    // Segundo disparo na mesma hora não cria tarefas novas.
    const r1 = await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora })
    const r2 = await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora })
    expect(r1.tarefasCriadas).toBe(8)
    expect(r2.tarefasCriadas).toBe(0)

    // CHECK no banco impede gravar texto livre (potencial dado pessoal) em ultimo_erro.
    let erroCheck: unknown
    try {
      await banco.db.insert(tarefas).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        tipo: TIPO_TAREFA_BATIMENTO,
        chaveIdempotencia: 'teste-ultimo-erro-livre',
        ultimoErro: 'Erro com nome Fulano e email teste@exemplo.invalid',
      })
    } catch (erro) {
      erroCheck = erro
    }
    expect(extrairCodigoErroBanco(erroCheck)).toBe('23514')
  })

  it('CA3: retenta em 5 min, 30 min e 2 h com relógio simulado, desiste na 4ª falha com código sanitizado e recupera tarefa presa em rodando após 15 min', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const t0 = new Date('2026-11-20T14:00:00.000Z')
    const idTarefa = (
      await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        enfileirarTarefaNoBanco(
          tx as unknown as TransacaoNodePg,
          DEMO_IDS.espacoA,
          { tipo: 'teste.falha', chaveIdempotencia: 'retry-1' },
          t0,
        ),
      )
    ).id!

    let chamadas = 0
    const executores: Record<string, ExecutorTarefa> = {
      ...EXECUTORES_NUCLEO,
      'teste.falha': async () => {
        chamadas += 1
        throw new ErroTarefaCodigo('PROVEDOR_INDISPONIVEL', 'Nunca gravar nome Fulano ou email sigiloso@exemplo.invalid')
      },
    }

    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      // 1ª falha em t0 -> próxima em t0 + 5 min.
      await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: t0, rotinas: [], executores })
      let linha = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idTarefa)))[0]!
      expect(linha.situacao).toBe('falhou')
      expect(linha.tentativas).toBe(1)
      expect(linha.ultimoErro).toBe('PROVEDOR_INDISPONIVEL')
      expect(linha.proximaTentativaEm.getTime()).toBe(t0.getTime() + 5 * 60_000)

      // 4 min depois ainda não vence.
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: new Date(t0.getTime() + 4 * 60_000),
        rotinas: [],
        executores,
      })
      expect(chamadas).toBe(1)

      // 2ª falha em t0 + 5 min -> próxima em + 30 min.
      const t1 = new Date(t0.getTime() + 5 * 60_000)
      await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: t1, rotinas: [], executores })
      linha = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idTarefa)))[0]!
      expect(linha.situacao).toBe('falhou')
      expect(linha.tentativas).toBe(2)
      expect(linha.proximaTentativaEm.getTime()).toBe(t1.getTime() + 30 * 60_000)

      // 3ª falha em t1 + 30 min -> próxima em + 2 h.
      const t2 = new Date(t1.getTime() + 30 * 60_000)
      await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: t2, rotinas: [], executores })
      linha = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idTarefa)))[0]!
      expect(linha.situacao).toBe('falhou')
      expect(linha.tentativas).toBe(3)
      expect(linha.proximaTentativaEm.getTime()).toBe(t2.getTime() + 2 * 60 * 60_000)

      // 4ª falha em t2 + 2 h -> desistiu com concluida_em preenchida.
      const t3 = new Date(t2.getTime() + 2 * 60 * 60_000)
      await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: t3, rotinas: [], executores })
      linha = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idTarefa)))[0]!
      expect(linha.situacao).toBe('desistiu')
      expect(linha.tentativas).toBe(4)
      expect(linha.ultimoErro).toBe('PROVEDOR_INDISPONIVEL')
      expect(linha.concluidaEm?.getTime()).toBe(t3.getTime())

      // Nenhuma linha de log pode conter dados da mensagem de erro.
      for (const chamada of erroConsole.mock.calls) {
        const texto = String(chamada[0] ?? '')
        expect(texto).not.toContain('Fulano')
        expect(texto).not.toContain('sigiloso')
      }

      // Não volta a rodar depois de desistir.
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: new Date(t3.getTime() + 24 * 60 * 60_000),
        rotinas: [],
        executores,
      })
      expect(chamadas).toBe(4)
    } finally {
      erroConsole.mockRestore()
    }

    // Tarefa presa em rodando: 14 min continua rodando; 15 min volta a pendente e roda até feita.
    const idPresa = gerarId()
    await banco.db.insert(tarefas).values({
      id: idPresa,
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPO_TAREFA_BATIMENTO,
      chaveIdempotencia: 'presa-rodando-1',
      situacao: 'rodando',
      tentativas: 0,
      proximaTentativaEm: t0,
      iniciadaEm: t0,
      criadoEm: t0,
      atualizadoEm: t0,
    })

    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date(t0.getTime() + 14 * 60_000),
      rotinas: [],
    })
    let presa = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idPresa)))[0]!
    expect(presa.situacao).toBe('rodando')

    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date(t0.getTime() + 15 * 60_000),
      rotinas: [],
    })
    presa = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idPresa)))[0]!
    expect(presa.situacao).toBe('feita')
    expect(presa.tentativas).toBe(1)

    // Se ficar presa na 4ª tentativa (tentativas = 3), vira desistiu com EXECUCAO_INTERROMPIDA.
    const idPresaFinal = gerarId()
    await banco.db.insert(tarefas).values({
      id: idPresaFinal,
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPO_TAREFA_BATIMENTO,
      chaveIdempotencia: 'presa-rodando-final',
      situacao: 'rodando',
      tentativas: 3,
      proximaTentativaEm: t0,
      iniciadaEm: t0,
      criadoEm: t0,
      atualizadoEm: t0,
    })
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date(t0.getTime() + 15 * 60_000),
      rotinas: [],
    })
    const presaFinal = (await banco.db.select().from(tarefas).where(eq(tarefas.id, idPresaFinal)))[0]!
    expect(presaFinal.situacao).toBe('desistiu')
    expect(presaFinal.tentativas).toBe(4)
    expect(presaFinal.ultimoErro).toBe('EXECUCAO_INTERROMPIDA')
  })

  it('CA4: tarefa do espaço A só lê e grava A como app_sistema, conexão reusada não vaza espaço e processarTarefaAgora roda na hora sem duplicar', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Sequência de transações na mesma conexão db (mesmo padrão da conexão única do agendador): A -> B -> sem espaço.
    const vistasEmA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ espacoId: tarefas.espacoId }).from(tarefas),
    )
    const vistasEmB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.select({ espacoId: tarefas.espacoId }).from(tarefas),
    )
    const vistasSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ espacoId: tarefas.espacoId }).from(tarefas),
    )

    expect(vistasEmA.length).toBeGreaterThan(0)
    expect(vistasEmA.every((r) => r.espacoId === DEMO_IDS.espacoA)).toBe(true)
    expect(vistasEmB.length).toBeGreaterThan(0)
    expect(vistasEmB.every((r) => r.espacoId === DEMO_IDS.espacoB)).toBe(true)
    expect(vistasSemEspaco).toEqual([])

    // Durante a execução de uma tarefa do espaço A, ler B retorna 0 e gravar em B falha com 42501.
    const t0 = new Date('2026-11-20T15:00:00.000Z')
    const nova = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      enfileirarTarefaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        { tipo: 'teste.isolamento_exec', chaveIdempotencia: 'iso-exec-1' },
        t0,
      ),
    )
    expect(nova.criada).toBe(true)

    let viuEspacoB = true
    let codigoGravacaoB = ''
    const executores: Record<string, ExecutorTarefa> = {
      'teste.isolamento_exec': async ({ tx }) => {
        const linhasB = await tx.select().from(tarefas).where(eq(tarefas.espacoId, DEMO_IDS.espacoB))
        viuEspacoB = linhasB.length > 0
        await tx.execute(sql`savepoint tentativa_cruzada`)
        try {
          await tx.insert(tarefas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            tipo: TIPO_TAREFA_BATIMENTO,
            chaveIdempotencia: 'intruso-em-b',
          })
        } catch (erro) {
          codigoGravacaoB = extrairCodigoErroBanco(erro)
          await tx.execute(sql`rollback to savepoint tentativa_cruzada`)
        } finally {
          await tx.execute(sql`release savepoint tentativa_cruzada`)
        }
      },
    }

    // Executa imediatamente via processarTarefaAgoraNoBanco (fluxo waitUntil para FUN.9).
    const imediato = await processarTarefaAgoraNoBanco(
      banco.db,
      { id: nova.id!, espacoId: DEMO_IDS.espacoA },
      { agora: t0, executores },
    )
    expect(imediato).toEqual({ processada: true, situacao: 'feita' })
    expect(viuEspacoB).toBe(false)
    expect(codigoGravacaoB).toBe('42501')

    // Segunda chamada imediata não reprocessa.
    const repetido = await processarTarefaAgoraNoBanco(
      banco.db,
      { id: nova.id!, espacoId: DEMO_IDS.espacoA },
      { agora: t0, executores },
    )
    expect(repetido).toEqual({ processada: false })
  })

  it('CA5: processa no máximo 50 tarefas por rodada, trata dois disparos simultâneos sem duplicar e cabe no teto de 10 ms de CPU na lógica do agendador', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const t0 = new Date('2026-11-20T16:00:00.000Z')
    const lotes = Array.from({ length: 65 }, (_, idx) => ({
      id: gerarId(),
      espacoId: idx % 2 === 0 ? DEMO_IDS.espacoA : DEMO_IDS.espacoB,
      tipo: 'teste.lote',
      chaveIdempotencia: `lote-${String(idx).padStart(3, '0')}`,
      dados: { indice: idx },
      situacao: 'pendente' as const,
      tentativas: 0,
      proximaTentativaEm: t0,
      criadoEm: t0,
      atualizadoEm: t0,
    }))
    await banco.db.insert(tarefas).values(lotes)

    const executadas: string[] = []
    const executores: Record<string, ExecutorTarefa> = {
      'teste.lote': async ({ tarefa }) => {
        executadas.push(tarefa.id)
      },
    }

    const rodada1 = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: t0,
      rotinas: [],
      executores,
    })
    expect(rodada1.tarefasProcessadas).toBe(50)
    expect(rodada1.feitas).toBe(50)

    const rodada2 = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: t0,
      rotinas: [],
      executores,
    })
    expect(rodada2.tarefasProcessadas).toBe(15)
    expect(rodada2.feitas).toBe(15)
    expect(new Set(executadas).size).toBe(65)

    // Dois disparos simultâneos (ex.: cron horário e diário no mesmo minuto): nenhuma tarefa executa duas vezes.
    const simultaneas = Array.from({ length: 20 }, (_, idx) => ({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      tipo: 'teste.concorrente',
      chaveIdempotencia: `conc-${String(idx).padStart(2, '0')}`,
      dados: { indice: idx },
      situacao: 'pendente' as const,
      tentativas: 0,
      proximaTentativaEm: t0,
      criadoEm: t0,
      atualizadoEm: t0,
    }))
    await banco.db.insert(tarefas).values(simultaneas)

    const executadasConc: string[] = []
    const executoresConc: Record<string, ExecutorTarefa> = {
      'teste.concorrente': async ({ tarefa }) => {
        executadasConc.push(tarefa.id)
      },
    }

    const [a, b] = await Promise.all([
      executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: t0, rotinas: [], executores: executoresConc }),
      executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'diaria', agora: t0, rotinas: [], executores: executoresConc }),
    ])
    expect(a.tarefasProcessadas + b.tarefasProcessadas).toBe(20)
    expect(executadasConc).toHaveLength(20)
    expect(new Set(executadasConc).size).toBe(20)

    // Medição de CPU da lógica de agendamento para 50 espaços/tarefas (descontando o motor WASM do PGlite):
    // precisa ficar bem abaixo do limite de 10 ms do plano gratuito da Cloudflare Workers.
    const cpuInicio = process.cpuUsage()
    for (let i = 0; i < 50; i += 1) {
      const momento = resolverMomentoLocal(DEMO_IDS.espacoA, 'America/Sao_Paulo', t0)
      if (estaNaJanelaHoraria(momento.horaLocal)) {
        for (const rotina of ROTINAS_NUCLEO) {
          await rotina.criarTarefas(momento)
        }
      }
    }
    const cpuDelta = process.cpuUsage(cpuInicio)
    const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000
    expect(cpuMs).toBeLessThan(10)
  })
})
