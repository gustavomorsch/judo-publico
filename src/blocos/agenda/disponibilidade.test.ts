import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  alocacoes,
  contratosEquipe,
  listarAlocacoesPessoaNoPeriodoNoBanco,
} from '../equipe/index.ts'
import { gerarId, membros, authUsers } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import { cancelarCompromisso, criarCompromissoExtra, remarcarCompromisso } from './acoes-compromisso.ts'
import { compromissos, grupos } from './esquema.ts'
import {
  estaDisponivel,
  estaDisponivelNoBanco,
  MARGEM_DISPONIBILIDADE_MIN,
} from './disponibilidade.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const DATA_SEED_FIXA = new Date('2026-11-01T12:00:00.000Z')

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function criarPessoaComContrato(
  banco: BancoTeste,
  dados: { espacoId: string; nome: string; email: string; inicioEm?: string },
): Promise<{ pessoaId: string; usuarioId: string }> {
  const pessoaId = gerarId()
  const usuarioId = gerarId()
  await banco.db.insert(authUsers).values({
    id: usuarioId,
    name: dados.nome,
    email: dados.email,
    emailVerified: true,
  })
  await banco.db.insert(membros).values({
    espacoId: dados.espacoId,
    usuarioId,
    nome: dados.nome,
    papel: 'equipe',
    somenteSuporte: false,
  })
  await banco.db.insert(pessoas).values({
    id: pessoaId,
    espacoId: dados.espacoId,
    organizacaoId: null,
    nome: dados.nome,
    email: dados.email,
    telefone: '+5521999998888',
    origem: 'equipe',
  })
  await banco.db.insert(contratosEquipe).values({
    id: gerarId(),
    espacoId: dados.espacoId,
    pessoaId,
    usuarioId,
    funcao: 'principal',
    forma: 'clt',
    inicioEm: dados.inicioEm ?? '2026-01-01',
    fimEm: null,
  })
  return { pessoaId, usuarioId }
}

async function inserirCompromisso(
  banco: BancoTeste,
  dados: {
    espacoId: string
    grupoId: string
    localId: string
    dia: string
    horaInicio: string
    duracaoMin?: number
    situacao?: 'prevista' | 'realizada' | 'cancelada'
    tipo?: 'grupo' | 'extra'
    motivoCancelamento?: string | null
  },
): Promise<string> {
  const id = gerarId()
  await banco.db.insert(compromissos).values({
    id,
    espacoId: dados.espacoId,
    grupoId: dados.grupoId,
    localId: dados.localId,
    dia: dados.dia,
    horaInicio: dados.horaInicio,
    duracaoMin: dados.duracaoMin ?? 60,
    situacao: dados.situacao ?? 'prevista',
    tipo: dados.tipo ?? 'grupo',
    motivoCancelamento: dados.motivoCancelamento ?? null,
  })
  return id
}

describe('agenda.estaDisponivel (AGD.7)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.useRealTimers()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: devolve falso às 17h20 de uma terça com compromisso das 17h às 18h para titular, auxiliar e também quando realizado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    const titular = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Marcos Titular',
      email: 'marcos.titular@teste.local',
    })
    await banco.db.insert(alocacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: titular.pessoaId,
      grupoId: DEMO_IDS.grupoA,
      papel: 'titular',
      inicioEm: '2026-01-10',
      fimEm: null,
    })

    // Terça-feira 2026-12-01, 17:00 às 18:00 em America/Sao_Paulo (20:00Z às 21:00Z).
    const compromissoId = await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 America/Sao_Paulo

    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }
    expect(await estaDisponivel(executar, DONO_A, titular.pessoaId, new Date(), opcoes)).toBe(false)
    // Rodolfo (pessoaEquipeA) é auxiliar em grupoA no seed; também funciona em transação somente leitura.
    expect(
      await estaDisponivel(executarLeitura, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes),
    ).toBe(false)

    // Compromisso já realizado (presença registrada durante o horário) continua bloqueando disponibilidade.
    await banco.db
      .update(compromissos)
      .set({ situacao: 'realizada' })
      .where(eq(compromissos.id, compromissoId))

    expect(await estaDisponivel(executar, DONO_A, titular.pessoaId, new Date(), opcoes)).toBe(false)
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
  })

  it('CA2: devolve verdadeiro quando o compromisso está cancelado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const titular = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Marcos Titular',
      email: 'marcos.cancelado@teste.local',
    })
    await banco.db.insert(alocacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: titular.pessoaId,
      grupoId: DEMO_IDS.grupoA,
      papel: 'titular',
      inicioEm: '2026-01-10',
      fimEm: null,
    })

    const compromissoId = await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 America/Sao_Paulo

    const cancelado = await cancelarCompromisso(
      executar,
      DONO_A,
      compromissoId,
      { motivo: 'chuva' },
      { agora: new Date('2026-12-01T15:00:00.000Z') },
    )
    expect(cancelado.ok).toBe(true)

    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }
    expect(await estaDisponivel(executar, DONO_A, titular.pessoaId, new Date(), opcoes)).toBe(true)
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )
  })

  it('CA3 e limites exatos: devolve falso às 16h55 e às 18h05 e respeita o intervalo fechado [início - 10 min, fim + 10 min]', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    expect(MARGEM_DISPONIBILIDADE_MIN).toBe(10)

    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    const casos: Array<[string, string, boolean]> = [
      ['16:49:59 BRT (1s antes da margem)', '2026-12-01T19:49:59.000Z', true],
      ['16:50:00 BRT (exatamente 10 min antes)', '2026-12-01T19:50:00.000Z', false],
      ['16:55:00 BRT (CA3)', '2026-12-01T19:55:00.000Z', false],
      ['18:05:00 BRT (CA3)', '2026-12-01T21:05:00.000Z', false],
      ['18:10:00 BRT (exatamente 10 min depois)', '2026-12-01T21:10:00.000Z', false],
      ['18:10:01 BRT (1s depois da margem)', '2026-12-01T21:10:01.000Z', true],
    ]

    for (const [descricao, iso, esperado] of casos) {
      vi.setSystemTime(new Date(iso))
      const disponivel = await estaDisponivel(
        executar,
        DONO_A,
        DEMO_IDS.pessoaEquipeA,
        new Date(),
        opcoes,
      )
      expect(disponivel, descricao).toBe(esperado)
    }
  })

  it('CA4: devolve verdadeiro para membro da equipe sem alocação no grupo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const semAlocacao = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Helena Sem Grupo',
      email: 'helena.livre@teste.local',
    })
    const outroGrupoPessoa = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Bruno Outro Grupo',
      email: 'bruno.outro@teste.local',
    })
    const outroGrupoId = gerarId()
    await banco.db.insert(grupos).values({
      id: outroGrupoId,
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localA,
      nome: 'Avançado Manhã',
      diasSemana: [2],
      horaInicio: '08:00',
      duracaoMin: 60,
      inicioEm: '2026-01-01',
      fimEm: null,
    })
    await banco.db.insert(alocacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: outroGrupoPessoa.pessoaId,
      grupoId: outroGrupoId,
      papel: 'titular',
      inicioEm: '2026-01-10',
      fimEm: null,
    })

    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: outroGrupoId,
      localId: DEMO_IDS.localA,
      dia: '2026-12-01',
      horaInicio: '08:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 BRT

    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }
    expect(await estaDisponivel(executar, DONO_A, semAlocacao.pessoaId, new Date(), opcoes)).toBe(
      true,
    )
    expect(
      await estaDisponivel(executar, DONO_A, outroGrupoPessoa.pessoaId, new Date(), opcoes),
    ).toBe(true)
  })

  it('respeita o período [inicio_em, fim_em) da alocação vigente no dia do compromisso', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const pessoaPeriodo = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Daniela Período',
      email: 'daniela.periodo@teste.local',
    })
    const pessoaMesmoDia = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Lucas Encerrado No Início',
      email: 'lucas.vazio@teste.local',
    })

    await banco.db.insert(alocacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaPeriodo.pessoaId,
        grupoId: DEMO_IDS.grupoA,
        papel: 'titular',
        inicioEm: '2026-12-01',
        fimEm: '2026-12-08',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaMesmoDia.pessoaId,
        grupoId: DEMO_IDS.grupoA,
        papel: 'auxiliar',
        inicioEm: '2026-12-10',
        fimEm: '2026-12-10',
      },
    ])

    for (const dia of ['2026-11-30', '2026-12-01', '2026-12-07', '2026-12-08', '2026-12-10']) {
      await inserirCompromisso(banco, {
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia,
        horaInicio: '17:00',
        duracaoMin: 60,
      })
    }

    vi.useFakeTimers({ toFake: ['Date'] })
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    vi.setSystemTime(new Date('2026-11-30T20:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaPeriodo.pessoaId, new Date(), opcoes)).toBe(
      true,
    )

    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaPeriodo.pessoaId, new Date(), opcoes)).toBe(
      false,
    )

    vi.setSystemTime(new Date('2026-12-07T20:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaPeriodo.pessoaId, new Date(), opcoes)).toBe(
      false,
    )

    // fim_em é exclusivo: em 2026-12-08 a alocação já não vigora.
    vi.setSystemTime(new Date('2026-12-08T20:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaPeriodo.pessoaId, new Date(), opcoes)).toBe(
      true,
    )

    // Intervalo vazio [2026-12-10, 2026-12-10) não vigora no dia 10.
    vi.setSystemTime(new Date('2026-12-10T20:20:00.000Z'))
    expect(
      await estaDisponivel(executar, DONO_A, pessoaMesmoDia.pessoaId, new Date(), opcoes),
    ).toBe(true)
  })

  it('trata momento UTC em dia diferente do fuso do espaço e compromissos perto da meia-noite (inclusive troca de vigência)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const pessoaVirada = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Camila Virada',
      email: 'camila.virada@teste.local',
    })
    const pessoaMadrugada = await criarPessoaComContrato(banco, {
      espacoId: DEMO_IDS.espacoA,
      nome: 'Tiago Madrugada',
      email: 'tiago.madrugada@teste.local',
    })

    // Camila tem alocação [2026-12-01, 2026-12-02): vigente no dia 01, encerrada no dia 02.
    // Tiago começa em [2026-12-03, null): não vigente no dia 02, vigente a partir do dia 03.
    await banco.db.insert(alocacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaVirada.pessoaId,
        grupoId: DEMO_IDS.grupoA,
        papel: 'titular',
        inicioEm: '2026-12-01',
        fimEm: '2026-12-02',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaMadrugada.pessoaId,
        grupoId: DEMO_IDS.grupoA,
        papel: 'titular',
        inicioEm: '2026-12-03',
        fimEm: null,
      },
    ])

    // 1) Dia 01 às 22:00 BRT (2026-12-02T01:00Z): dia em UTC já é 02, mas no espaço ainda é 01.
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '22:00',
      duracaoMin: 60,
    })
    // 2) Dia 01 às 23:30 BRT (60 min -> termina dia 02 às 00:30 BRT; margem vai até 00:40 BRT).
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '23:30',
      duracaoMin: 60,
    })
    // 3) Dia 03 às 00:05 BRT (60 min -> margem anterior começa no dia 02 às 23:55 BRT).
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-03',
      horaInicio: '00:05',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    // UTC = 2026-12-02 01:20 (dia seguinte em UTC), local = 2026-12-01 22:20 BRT.
    vi.setSystemTime(new Date('2026-12-02T01:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaVirada.pessoaId, new Date(), opcoes)).toBe(
      false,
    )

    // Cruzou a meia-noite local (2026-12-02 00:15 BRT): vale a alocação vigente no dia do compromisso (01/12).
    vi.setSystemTime(new Date('2026-12-02T03:15:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaVirada.pessoaId, new Date(), opcoes)).toBe(
      false,
    )

    // Exatamente 10 min após o fim (2026-12-02 00:40:00 BRT) e 1s depois.
    vi.setSystemTime(new Date('2026-12-02T03:40:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaVirada.pessoaId, new Date(), opcoes)).toBe(
      false,
    )
    vi.setSystemTime(new Date('2026-12-02T03:40:01.000Z'))
    expect(await estaDisponivel(executar, DONO_A, pessoaVirada.pessoaId, new Date(), opcoes)).toBe(
      true,
    )

    // Compromisso do dia 03 às 00:05 BRT: margem anterior às 23:55 do dia 02 BRT usa alocação vigente em 03/12.
    vi.setSystemTime(new Date('2026-12-03T02:54:59.000Z')) // 2026-12-02 23:54:59 BRT
    expect(
      await estaDisponivel(executar, DONO_A, pessoaMadrugada.pessoaId, new Date(), opcoes),
    ).toBe(true)

    vi.setSystemTime(new Date('2026-12-03T02:55:00.000Z')) // 2026-12-02 23:55:00 BRT
    expect(
      await estaDisponivel(executar, DONO_A, pessoaMadrugada.pessoaId, new Date(), opcoes),
    ).toBe(false)
  })

  it('considera compromisso remarcado (libera original e bloqueia o novo) e compromisso extra', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const originalId = await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    const remarcado = await remarcarCompromisso(
      executar,
      DONO_A,
      originalId,
      { dia: '2026-12-02', horaInicio: '19:00' },
      { agora: new Date('2026-12-01T12:00:00.000Z') },
    )
    expect(remarcado.ok).toBe(true)

    const extra = await criarCompromissoExtra(
      executar,
      DONO_A,
      { grupoId: DEMO_IDS.grupoA, dia: '2026-12-05', horaInicio: '10:00' },
      { agora: new Date('2026-12-01T12:00:00.000Z') },
    )
    expect(extra.ok).toBe(true)

    vi.useFakeTimers({ toFake: ['Date'] })
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    // Horário original cancelado pela remarcação fica disponível.
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )

    // Novo horário remarcado (quarta 19:00-20:00 BRT) bloqueia de 18:50 a 20:10 BRT.
    vi.setSystemTime(new Date('2026-12-02T21:50:00.000Z')) // 18:50 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
    vi.setSystemTime(new Date('2026-12-02T23:10:00.000Z')) // 20:10 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
    vi.setSystemTime(new Date('2026-12-02T23:10:01.000Z')) // 20:10:01 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )

    // Compromisso extra (sábado 10:00-11:00 BRT) bloqueia de 09:50 a 11:10 BRT.
    vi.setSystemTime(new Date('2026-12-05T12:50:00.000Z')) // 09:50 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
    vi.setSystemTime(new Date('2026-12-05T14:10:01.000Z')) // 11:10:01 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )
  })

  it('trata dois compromissos seguidos e intervalo livre entre compromissos no mesmo dia', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    const segundoGrupoId = gerarId()
    const terceiroGrupoId = gerarId()
    await banco.db.insert(grupos).values([
      {
        id: segundoGrupoId,
        espacoId: DEMO_IDS.espacoA,
        localId: DEMO_IDS.localA,
        nome: 'Juvenil Noite',
        diasSemana: [2],
        horaInicio: '18:00',
        duracaoMin: 60,
        inicioEm: '2026-01-01',
        fimEm: null,
      },
      {
        id: terceiroGrupoId,
        espacoId: DEMO_IDS.espacoA,
        localId: DEMO_IDS.localA,
        nome: 'Adulto Noite',
        diasSemana: [2],
        horaInicio: '19:30',
        duracaoMin: 60,
        inicioEm: '2026-01-01',
        fimEm: null,
      },
    ])
    await banco.db.insert(alocacoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.pessoaEquipeA,
        grupoId: segundoGrupoId,
        papel: 'titular',
        inicioEm: '2026-01-11',
        fimEm: null,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.pessoaEquipeA,
        grupoId: terceiroGrupoId,
        papel: 'auxiliar',
        inicioEm: '2026-01-11',
        fimEm: null,
      },
    ])

    // 17:00-18:00 (auxiliar), 18:00-19:00 (titular) seguidos, e 19:30-20:30 (auxiliar) após 30 min.
    const primeiroId = await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: segundoGrupoId,
      localId: DEMO_IDS.localA,
      dia: '2026-12-01',
      horaInicio: '18:00',
      duracaoMin: 60,
    })
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: terceiroGrupoId,
      localId: DEMO_IDS.localA,
      dia: '2026-12-01',
      horaInicio: '19:30',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    // Na transição exata 18:00 BRT entre dois compromissos seguidos -> indisponível.
    vi.setSystemTime(new Date('2026-12-01T21:00:00.000Z'))
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )

    // Entre 19:10 e 19:20 BRT há brecha livre (19:15 BRT -> disponível; 19:10 e 19:20 -> indisponível).
    vi.setSystemTime(new Date('2026-12-01T22:10:00.000Z')) // 19:10 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
    vi.setSystemTime(new Date('2026-12-01T22:15:00.000Z')) // 19:15 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )
    vi.setSystemTime(new Date('2026-12-01T22:20:00.000Z')) // 19:20 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )

    // Cancelando o primeiro (17:00-18:00), 17:20 e 17:49:59 ficam livres, mas 17:50 já bloqueia pelo segundo.
    await cancelarCompromisso(
      executar,
      DONO_A,
      primeiroId,
      { motivo: 'chuva' },
      { agora: new Date('2026-12-01T15:00:00.000Z') },
    )
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )
    vi.setSystemTime(new Date('2026-12-01T20:49:59.000Z')) // 17:49:59 BRT
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      true,
    )
    vi.setSystemTime(new Date('2026-12-01T20:50:00.000Z')) // 17:50:00 BRT (margem do segundo)
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )
  })

  it('isola por espaço (pessoa de outro espaço devolve verdadeiro no espaço ativo)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    // Ativa alocação de pessoaEquipeB em espacoB para 2026-12-01 e cria compromisso no mesmo horário.
    await banco.db.execute(
      sql`update public.contratos_equipe set fim_em = null where espaco_id = ${DEMO_IDS.espacoB}::uuid and pessoa_id = ${DEMO_IDS.pessoaEquipeB}::uuid`,
    )
    await banco.db.execute(
      sql`update public.alocacoes set fim_em = null where espaco_id = ${DEMO_IDS.espacoB}::uuid and pessoa_id = ${DEMO_IDS.pessoaEquipeB}::uuid`,
    )
    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoB,
      grupoId: DEMO_IDS.grupoB,
      localId: DEMO_IDS.localB,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 BRT

    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }
    // Em B, pessoaEquipeB está ocupada.
    expect(await estaDisponivel(executar, DONO_B, DEMO_IDS.pessoaEquipeB, new Date(), opcoes)).toBe(
      false,
    )
    // Em A, pessoaEquipeB pertence a outro espaço: consulta real não enxerga nada e devolve verdadeiro.
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeB, new Date(), opcoes)).toBe(
      true,
    )
    // Defesa em profundidade: mesmo que uma consulta injetada devolva grupoB no espaço A, RLS e filtro de espaco_id bloqueiam.
    expect(
      await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeB, new Date(), {
        consultarAlocacoes: async () => [
          { grupoId: DEMO_IDS.grupoB, inicioEm: '2026-01-01', fimEm: null },
        ],
      }),
    ).toBe(true)
  })

  it('conferência para ATD.3 (app_sistema): estaDisponivelNoBanco lê espacos e compromissos sob app_sistema, mas public.alocacoes ainda recusa com 42501', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })

    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 BRT

    // 1) A parte do bloco agenda já funciona sob app_sistema (espacos e compromissos têm SELECT + RLS por espaco_id).
    const ocupadoSistema = await comTransacaoSistemaNoBanco(
      banco.db,
      DEMO_IDS.espacoA,
      (tx) =>
        estaDisponivelNoBanco(
          tx as unknown as TransacaoNodePg,
          DEMO_IDS.espacoA,
          DEMO_IDS.pessoaEquipeA,
          new Date(),
          {
            consultarAlocacoes: async () => [
              { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-01-11', fimEm: null },
            ],
          },
        ),
    )
    expect(ocupadoSistema).toBe(false)

    // 2) Já a leitura direta de public.alocacoes sob app_sistema falha com 42501 (sem GRANT SELECT nem função estreita).
    let erroCapturado: unknown
    try {
      await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        listarAlocacoesPessoaNoPeriodoNoBanco(
          tx as unknown as TransacaoNodePg,
          DEMO_IDS.espacoA,
          DEMO_IDS.pessoaEquipeA,
          { diaInicio: '2026-11-30', diaFim: '2026-12-02' },
        ),
      )
    } catch (erro) {
      erroCapturado = erro
    }
    expect(extrairCodigoErroBanco(erroCapturado)).toBe('42501')
  })

  it('rejeita identificadores inválidos e momento inválido sem consultar o banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)
    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }

    await expect(
      estaDisponivel(executar, DONO_A, 'invalido', new Date('2026-12-01T20:20:00.000Z'), opcoes),
    ).rejects.toThrow('Identificador de pessoa inválido.')

    await expect(
      estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date('invalido'), opcoes),
    ).rejects.toThrow('Momento inválido.')
  })

  it('recusa sessão com papel equipe antes de consultar o banco (dono recebe falso às 17h20; equipe recebe erro e nunca verdadeiro)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })
    const executar = criarExecutor(banco)

    await inserirCompromisso(banco, {
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z')) // 17:20 BRT

    const opcoes = { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco }
    expect(await estaDisponivel(executar, DONO_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes)).toBe(
      false,
    )

    // Confirma o motivo da recusa: sob papel equipe, public.alocacoes devolve lista vazia via RLS.
    const alocacoesComoEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      listarAlocacoesPessoaNoPeriodoNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        DEMO_IDS.pessoaEquipeA,
        { diaInicio: '2026-11-30', diaFim: '2026-12-02' },
      ),
    )
    expect(alocacoesComoEquipe).toEqual([])

    // Sessão do próprio membro da equipe (papel equipe) recebe erro explícito antes de tocar o banco.
    let chamouBanco = false
    const executarEspiao: typeof executar = (contexto, fn) => {
      chamouBanco = true
      return executar(contexto, fn)
    }
    await expect(
      estaDisponivel(executarEspiao, EQUIPE_A, DEMO_IDS.pessoaEquipeA, new Date(), opcoes),
    ).rejects.toThrow('Permissão insuficiente para consultar disponibilidade.')
    expect(chamouBanco).toBe(false)
  })

  it('lança erro quando o espaço não é visível na transação, em vez de devolver verdadeiro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: DATA_SEED_FIXA })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:20:00.000Z'))

    // Transação aberta no espaço A tentando consultar espaço B: RLS oculta espaço B.
    await expect(
      comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
        estaDisponivelNoBanco(
          tx as unknown as TransacaoNodePg,
          DEMO_IDS.espacoB,
          DEMO_IDS.pessoaEquipeB,
          new Date(),
          { consultarAlocacoes: listarAlocacoesPessoaNoPeriodoNoBanco },
        ),
      ),
    ).rejects.toThrow('Espaço ativo não encontrado na transação.')
  })
})
