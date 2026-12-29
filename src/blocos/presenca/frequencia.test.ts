import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { compromissos, grupos } from '../agenda/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import { presencas, presencasLigacoes } from './esquema.ts'
import {
  ausenciasSeguidas,
  frequencia,
  frequenciaGrupo,
  listarFrequenciaGrupos,
  obterFrequenciaMediaEspacoNoBanco,
  obterResumoFrequenciaPessoa,
} from './frequencia.ts'

const SEGREDO = 'segredo-teste-com-mais-de-32-caracteres-pre7-frequencia-123'
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

const ENV_TESTE: Bindings = {
  AMBIENTE: 'teste',
  BETTER_AUTH_SECRET: SEGREDO,
  RESEND_API_KEY: 're_teste_pre7',
  EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
  LIMITE_SAUDE: { limit: async () => ({ success: true }) },
}

function extrairCookies(resposta: Response): string {
  const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
  return lista.map((item) => item.split(';', 1)[0]!).join('; ')
}

function mesclarCookies(...partes: string[]): string {
  const mapa = new Map<string, string>()
  for (const parte of partes) {
    for (const par of parte.split(';')) {
      const limpo = par.trim()
      const idx = limpo.indexOf('=')
      if (idx > 0) mapa.set(limpo.slice(0, idx), limpo.slice(idx + 1))
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function limparPresencasECompromissosA(banco: BancoTeste) {
  await banco.db.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(presencas).where(eq(presencas.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA))
}

async function criarCompromisso(
  banco: BancoTeste,
  dados: {
    espacoId?: string
    grupoId?: string | null
    localId?: string
    dia: string
    horaInicio?: string
    situacao?: 'prevista' | 'realizada' | 'cancelada'
    motivoCancelamento?: string | null
  },
): Promise<string> {
  const id = gerarId()
  await banco.db.insert(compromissos).values({
    id,
    espacoId: dados.espacoId ?? DEMO_IDS.espacoA,
    grupoId: dados.grupoId === undefined ? DEMO_IDS.grupoA : dados.grupoId,
    localId: dados.localId ?? DEMO_IDS.localColegioX,
    dia: dados.dia,
    horaInicio: dados.horaInicio ?? '17:00',
    duracaoMin: 60,
    situacao: dados.situacao ?? 'realizada',
    tipo: 'extra',
    motivoCancelamento: dados.motivoCancelamento ?? null,
  })
  return id
}

async function marcarPresenca(
  banco: BancoTeste,
  dados: {
    espacoId?: string
    compromissoId: string
    pessoaId: string | null
    nomeVisitante?: string | null
    situacao: 'presente' | 'falta' | 'falta_justificada' | 'experimental' | 'visitante'
    marcadoEm?: Date
  },
): Promise<string> {
  const id = gerarId()
  await banco.db.insert(presencas).values({
    id,
    espacoId: dados.espacoId ?? DEMO_IDS.espacoA,
    compromissoId: dados.compromissoId,
    pessoaId: dados.pessoaId,
    nomeVisitante: dados.nomeVisitante ?? null,
    situacao: dados.situacao,
    marcadoEm: dados.marcadoEm ?? new Date('2026-11-28T18:00:00.000Z'),
  })
  return id
}

async function montarAppHttp(banco: BancoTeste, agora: () => Date) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.push({ email: corpo.to[0], codigo: match[1] })
      return new Response(JSON.stringify({ id: 'email_pre7' }), { status: 200 })
    },
    agendarSegundoPlano: (p) => {
      tarefas.push(p)
    },
    agora,
  })

  async function entrar(email: string, espacoId?: string): Promise<string> {
    await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      ENV_TESTE,
    )
    await Promise.all(tarefas.splice(0))
    const ultimo = [...codigos].reverse().find((c) => c.email === email)!
    const ver = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo: ultimo.codigo }),
      },
      ENV_TESTE,
    )
    let cookie = extrairCookies(ver)
    if (espacoId) {
      const sel = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        ENV_TESTE,
      )
      cookie = mesclarCookies(cookie, extrairCookies(sel))
    }
    return cookie
  }

  return { app, entrar }
}

describe('frequência (PRE.7)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('cria o índice presencas_espaco_pessoa_compromisso_idx em (espaco_id, pessoa_id, compromisso_id)', async () => {
    banco = await prepararBanco()
    const res = await banco.db.execute<{ indexname: string; indexdef: string }>(sql`
      select indexname, indexdef
      from pg_catalog.pg_indexes
      where schemaname = 'public'
        and tablename = 'presencas'
        and indexname = 'presencas_espaco_pessoa_compromisso_idx'
    `)
    expect(res.rows).toHaveLength(1)
    expect(res.rows[0]?.indexdef).toContain('(espaco_id, pessoa_id, compromisso_id)')
  })

  it('CA1 e CA2: 7 de 8 (88%), falta justificada conta como aula com número à parte, exclui canceladas, previstas, experimentais e anteriores à matrícula', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-28T15:00:00.000Z') })
    await limparPresencasECompromissosA(banco)

    const alunaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: alunaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Helena Exemplo',
      telefone: '+5521999991111',
    })
    // Matrícula começa em 2026-11-05 (aulas antes disso não entram na conta).
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: alunaId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-11-05',
      fimEm: null,
    })

    // Aula regular da turma anterior à matrícula (2026-11-01), com chamada de colega e sem marcação da Helena: NÃO conta.
    const aulaRegularAntes = await criarCompromisso(banco, { dia: '2026-11-01' })
    await marcarPresenca(banco, {
      compromissoId: aulaRegularAntes,
      pessoaId: DEMO_IDS.filhoA1,
      situacao: 'presente',
    })

    // Aula anterior à matrícula (2026-11-03) com experimental: NÃO conta.
    const aulaAntes = await criarCompromisso(banco, { dia: '2026-11-03' })
    await marcarPresenca(banco, { compromissoId: aulaAntes, pessoaId: alunaId, situacao: 'experimental' })

    // Aula cancelada no mês (2026-11-06): NÃO conta.
    await criarCompromisso(banco, {
      dia: '2026-11-06',
      situacao: 'cancelada',
      motivoCancelamento: 'chuva',
    })

    // Aula prevista futura no mês (2026-11-30): NÃO conta.
    await criarCompromisso(banco, { dia: '2026-11-30', situacao: 'prevista' })

    // 8 aulas realizadas com vínculo ativo: 7 presentes + 1 falta justificada.
    const dias = [
      '2026-11-05',
      '2026-11-10',
      '2026-11-12',
      '2026-11-17',
      '2026-11-19',
      '2026-11-24',
      '2026-11-26',
      '2026-11-28',
    ]
    for (let i = 0; i < dias.length; i += 1) {
      const cId = await criarCompromisso(banco, { dia: dias[i]! })
      if (i === 2) {
        // Marca inicialmente como falta e corrige depois para falta_justificada: presenca_atual deve prevalecer.
        await marcarPresenca(banco, {
          compromissoId: cId,
          pessoaId: alunaId,
          situacao: 'falta',
          marcadoEm: new Date('2026-11-12T18:00:00.000Z'),
        })
        await marcarPresenca(banco, {
          compromissoId: cId,
          pessoaId: alunaId,
          situacao: 'falta_justificada',
          marcadoEm: new Date('2026-11-12T19:00:00.000Z'),
        })
      } else {
        await marcarPresenca(banco, { compromissoId: cId, pessoaId: alunaId, situacao: 'presente' })
      }
    }

    const executar = criarExecutorLeitura(banco)
    const res = await frequencia(
      executar,
      DONO_A,
      alunaId,
      { inicio: '2026-11-01', fim: '2026-11-30' },
      { agora: () => new Date('2026-11-28T15:00:00.000Z') },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.dados).toMatchObject({
      pessoaId: alunaId,
      periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
      presencas: 7,
      realizadas: 8,
      justificadas: 1,
      faltas: 0,
      percentual: 88,
    })

    // Equipe alocada no grupoA vê o mesmo número.
    const resEquipe = await frequencia(
      executar,
      EQUIPE_A,
      alunaId,
      { inicio: '2026-11-01', fim: '2026-11-30' },
      { agora: () => new Date('2026-11-28T15:00:00.000Z') },
    )
    expect(resEquipe).toEqual(res)
  })

  it('CA3: conta faltas seguidas sem justificativa até a última aula, ignorando canceladas e parando em presença ou justificada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-03T15:00:00.000Z') })
    await limparPresencasECompromissosA(banco)

    const c1 = await criarCompromisso(banco, { dia: '2026-11-24' })
    const c2 = await criarCompromisso(banco, { dia: '2026-11-26' })
    const c3 = await criarCompromisso(banco, { dia: '2026-12-01' })
    await criarCompromisso(banco, { dia: '2026-12-03', situacao: 'cancelada', motivoCancelamento: 'feriado' })

    // filhoA1: presente -> falta (nov) -> falta (dez) + cancelada depois => 2 faltas seguidas atravessando mês!
    await marcarPresenca(banco, { compromissoId: c1, pessoaId: DEMO_IDS.filhoA1, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: c2, pessoaId: DEMO_IDS.filhoA1, situacao: 'falta' })
    await marcarPresenca(banco, { compromissoId: c3, pessoaId: DEMO_IDS.filhoA1, situacao: 'falta' })

    // filhoA2: falta -> falta_justificada -> falta => apenas 1 (a justificada interrompe a sequência).
    await marcarPresenca(banco, { compromissoId: c1, pessoaId: DEMO_IDS.filhoA2, situacao: 'falta' })
    await marcarPresenca(banco, { compromissoId: c2, pessoaId: DEMO_IDS.filhoA2, situacao: 'falta_justificada' })
    await marcarPresenca(banco, { compromissoId: c3, pessoaId: DEMO_IDS.filhoA2, situacao: 'falta' })

    const executar = criarExecutorLeitura(banco)
    const agora = () => new Date('2026-12-03T15:00:00.000Z')
    expect(await ausenciasSeguidas(executar, DONO_A, DEMO_IDS.filhoA1, { agora })).toEqual({
      ok: true,
      dados: 2,
    })
    expect(await ausenciasSeguidas(executar, DONO_A, DEMO_IDS.filhoA2, { agora })).toEqual({
      ok: true,
      dados: 1,
    })

    // Se a última vira falta_justificada, zera as ausências seguidas sem justificativa.
    await marcarPresenca(banco, {
      compromissoId: c3,
      pessoaId: DEMO_IDS.filhoA1,
      situacao: 'falta_justificada',
      marcadoEm: new Date('2026-12-01T21:00:00.000Z'),
    })
    expect(await ausenciasSeguidas(executar, DONO_A, DEMO_IDS.filhoA1, { agora })).toEqual({
      ok: true,
      dados: 0,
    })
  })

  it('CA4: frequenciaGrupo calcula a média do mês da turma com matrícula no meio do mês e visitantes não alteram a média', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-28T15:00:00.000Z') })
    await limparPresencasECompromissosA(banco)

    // Novo aluno matriculado em grupoA depois da primeira aula (início em 2026-11-12):
    // entra só na aula 2, nunca na aula 1 (anterior à sua matrícula).
    const alunoMeioMesId = gerarId()
    await banco.db.insert(pessoas).values({
      id: alunoMeioMesId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Mateus Meio do Mês',
      telefone: '+5521999993333',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: alunoMeioMesId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-11-12',
      fimEm: null,
    })

    // 2 aulas realizadas para grupoA:
    // Aula 1 (10/11): filhoA1 e filhoA2 ativos e presentes (2/2).
    // Aula 2 (12/11): filhoA1 presente, filhoA2 falta, alunoMeioMes presente (2/3).
    // Total agregado = 4/5 = 80%.
    const c1 = await criarCompromisso(banco, { dia: '2026-11-10' })
    const c2 = await criarCompromisso(banco, { dia: '2026-11-12' })
    await marcarPresenca(banco, { compromissoId: c1, pessoaId: DEMO_IDS.filhoA1, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: c1, pessoaId: DEMO_IDS.filhoA2, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: c2, pessoaId: DEMO_IDS.filhoA1, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: c2, pessoaId: DEMO_IDS.filhoA2, situacao: 'falta' })
    await marcarPresenca(banco, { compromissoId: c2, pessoaId: alunoMeioMesId, situacao: 'presente' })

    const executar = criarExecutorLeitura(banco)
    const periodo = { inicio: '2026-11-01', fim: '2026-11-30' }
    const antes = await frequenciaGrupo(executar, DONO_A, DEMO_IDS.grupoA, periodo, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
    })
    expect(antes).toEqual({
      ok: true,
      dados: {
        grupoId: DEMO_IDS.grupoA,
        periodo,
        presencas: 4,
        realizadas: 5,
        justificadas: 0,
        faltas: 1,
        percentual: 80,
        compromissosRealizados: 2,
      },
    })

    // Acrescenta 2 visitantes na aula 1, 1 experimental (pessoaA2 sem vínculo) na aula 2, e 1 aula só com visitante.
    await marcarPresenca(banco, {
      compromissoId: c1,
      pessoaId: null,
      nomeVisitante: 'Visitante Um',
      situacao: 'visitante',
    })
    await marcarPresenca(banco, {
      compromissoId: c1,
      pessoaId: null,
      nomeVisitante: 'Visitante Dois',
      situacao: 'visitante',
    })
    await marcarPresenca(banco, {
      compromissoId: c2,
      pessoaId: DEMO_IDS.pessoaA2,
      situacao: 'experimental',
    })
    const cSoVisitante = await criarCompromisso(banco, { dia: '2026-11-15' })
    await marcarPresenca(banco, {
      compromissoId: cSoVisitante,
      pessoaId: null,
      nomeVisitante: 'Visitante Avulso',
      situacao: 'visitante',
    })

    const depois = await frequenciaGrupo(executar, DONO_A, DEMO_IDS.grupoA, periodo, {
      agora: () => new Date('2026-11-28T15:00:00.000Z'),
    })
    expect(depois).toEqual(antes)
  })

  it('frequência média do espaço: conta por pessoa e aula, com visitante, experimental, cancelada, matrícula reaberta e aluno em duas turmas', async () => {
    banco = await prepararBanco()
    const db = banco.db
    await semearEspacosDemo(db, { agora: new Date('2026-11-28T15:00:00.000Z') })
    await limparPresencasECompromissosA(banco)
    await db.execute(sql`truncate public.vinculos cascade`)
    const [duasTurmas, reaberta, semMatricula] = [DEMO_IDS.filhoA1, DEMO_IDS.filhoA2, DEMO_IDS.pessoaA2]
    const matricular = (pessoaId: string, grupoId: string, inicioEm: string, fimEm: string | null = null) =>
      db.insert(vinculos).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId,
        grupoId,
        localId: DEMO_IDS.localColegioX,
        inicioEm,
        fimEm,
        motivoSaida: fimEm ? 'horario' : null,
      })
    await matricular(duasTurmas, DEMO_IDS.grupoA, '2026-11-01')
    await matricular(duasTurmas, DEMO_IDS.grupoHojeSemEquipe, '2026-11-01')
    await matricular(reaberta, DEMO_IDS.grupoA, '2026-11-01', '2026-11-10')
    await matricular(reaberta, DEMO_IDS.grupoA, '2026-11-20')

    // Turma da equipe: 4 presenças em 8.
    const a1 = await criarCompromisso(banco, { dia: '2026-11-05' }) // 1 de 2
    await marcarPresenca(banco, { compromissoId: a1, pessoaId: duasTurmas, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: a1, pessoaId: reaberta, situacao: 'falta' })
    const a2 = await criarCompromisso(banco, { dia: '2026-11-12' }) // 1 de 1: a outra matrícula está encerrada
    await marcarPresenca(banco, { compromissoId: a2, pessoaId: duasTurmas, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: a2, pessoaId: null, nomeVisitante: 'Visita', situacao: 'visitante' })
    await marcarPresenca(banco, { compromissoId: a2, pessoaId: semMatricula, situacao: 'experimental' })
    const a3 = await criarCompromisso(banco, { dia: '2026-11-24' }) // 1 de 2: sem marcação conta como ausência
    await marcarPresenca(banco, { compromissoId: a3, pessoaId: reaberta, situacao: 'presente' })
    await criarCompromisso(banco, { dia: '2026-11-25', situacao: 'cancelada', motivoCancelamento: 'feriado' })
    const soVisitante = await criarCompromisso(banco, { dia: '2026-11-26' }) // fora da conta
    await marcarPresenca(banco, {
      compromissoId: soVisitante,
      pessoaId: null,
      nomeVisitante: 'Visita',
      situacao: 'visitante',
    })
    const a4 = await criarCompromisso(banco, { dia: '2026-11-27' }) // 1 de 1: experimental de matriculado não conta
    await marcarPresenca(banco, { compromissoId: a4, pessoaId: duasTurmas, situacao: 'experimental' })
    await marcarPresenca(banco, { compromissoId: a4, pessoaId: reaberta, situacao: 'presente' })
    await criarCompromisso(banco, { dia: '2026-11-28' }) // 0 de 2: aula sem nenhuma marcação

    // Turma em que a equipe não está: 2 de 2.
    for (const dia of ['2026-11-06', '2026-11-13']) {
      const id = await criarCompromisso(banco, { dia, grupoId: DEMO_IDS.grupoHojeSemEquipe })
      await marcarPresenca(banco, { compromissoId: id, pessoaId: duasTurmas, situacao: 'presente' })
    }

    const executar = criarExecutorLeitura(banco)
    const media = (contexto: ContextoSessao, inicio: string) =>
      executar(contexto, (tx) =>
        obterFrequenciaMediaEspacoNoBanco(tx, contexto.espacoId, { inicio, fim: '2026-11-30' }),
      )
    expect(await media(DONO_A, '2026-11-01')).toBe(60) // 6 de 10
    expect(await media(EQUIPE_A, '2026-11-01')).toBe(50) // 4 de 8
    expect(await media(DONO_A, '2026-11-29')).toBeNull()
  })

  it('CA5: frequencia devolve a média dos 3 meses anteriores da própria pessoa (incluindo virada de ano e período vazio)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-28T15:00:00.000Z') })
    await limparPresencasECompromissosA(banco)

    // Meses anteriores a novembro/2026: agosto, setembro e outubro/2026.
    // Julho (fora da janela de 3 meses): 1 falta que NÃO deve entrar.
    const cJul = await criarCompromisso(banco, { dia: '2026-07-15' })
    await marcarPresenca(banco, { compromissoId: cJul, pessoaId: DEMO_IDS.filhoA1, situacao: 'falta' })

    // Agosto: 2 de 2. Setembro: 1 de 2 (1 falta_justificada). Outubro: 2 de 2. Total 3 meses = 5 de 6 (83%).
    const aulasAnteriores: Array<{ dia: string; situacao: 'presente' | 'falta_justificada' }> = [
      { dia: '2026-08-10', situacao: 'presente' },
      { dia: '2026-08-17', situacao: 'presente' },
      { dia: '2026-09-10', situacao: 'presente' },
      { dia: '2026-09-17', situacao: 'falta_justificada' },
      { dia: '2026-10-10', situacao: 'presente' },
      { dia: '2026-10-17', situacao: 'presente' },
    ]
    for (const item of aulasAnteriores) {
      const id = await criarCompromisso(banco, { dia: item.dia })
      await marcarPresenca(banco, {
        compromissoId: id,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: item.situacao,
      })
    }

    // Novembro (mês atual): 1 de 2 (50%).
    const cNov1 = await criarCompromisso(banco, { dia: '2026-11-10' })
    const cNov2 = await criarCompromisso(banco, { dia: '2026-11-17' })
    await marcarPresenca(banco, { compromissoId: cNov1, pessoaId: DEMO_IDS.filhoA1, situacao: 'presente' })
    await marcarPresenca(banco, { compromissoId: cNov2, pessoaId: DEMO_IDS.filhoA1, situacao: 'falta' })

    const executar = criarExecutorLeitura(banco)
    const res = await frequencia(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      undefined,
      { agora: () => new Date('2026-11-28T15:00:00.000Z') },
    )
    expect(res).toEqual({
      ok: true,
      dados: {
        pessoaId: DEMO_IDS.filhoA1,
        periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
        presencas: 1,
        realizadas: 2,
        justificadas: 0,
        faltas: 1,
        percentual: 50,
        mediaTresMesesAnteriores: {
          inicio: '2026-08-01',
          fim: '2026-10-31',
          presencas: 5,
          realizadas: 6,
          justificadas: 1,
          faltas: 0,
          percentual: 83,
        },
      },
    })

    // Pessoa sem aulas nos 3 meses anteriores recebe percentual null (nunca NaN).
    const semHistorico = await frequencia(
      executar,
      DONO_A,
      DEMO_IDS.pessoaA2,
      undefined,
      { agora: () => new Date('2026-11-28T15:00:00.000Z') },
    )
    expect(semHistorico.ok).toBe(true)
    if (semHistorico.ok) {
      expect(semHistorico.dados.percentual).toBeNull()
      expect(semHistorico.dados.mediaTresMesesAnteriores.percentual).toBeNull()
    }
  })

  it('EQP.2 e isolamento: equipe só lê frequência dos grupos em que está alocada; dono vê todos; outro espaço e membro compartilhado ficam isolados', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-28T15:00:00.000Z') })

    // Cria grupoA2 (sem alocação para equipeA) e uma pessoa matriculada só em grupoA2.
    const grupoA2 = gerarId()
    await banco.db.insert(grupos).values({
      id: grupoA2,
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localA,
      nome: 'Juvenil Sem Rodolfo',
      diasSemana: [1, 3],
      horaInicio: '19:00',
      duracaoMin: 60,
      inicioEm: '2026-01-01',
      fimEm: null,
    })
    const alunaOutroGrupo = gerarId()
    await banco.db.insert(pessoas).values({
      id: alunaOutroGrupo,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Beatriz Outro Grupo',
      telefone: '+5521999992222',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: alunaOutroGrupo,
      grupoId: grupoA2,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-02-01',
      fimEm: null,
    })
    const aulaA2 = await criarCompromisso(banco, {
      grupoId: grupoA2,
      localId: DEMO_IDS.localA,
      dia: '2026-11-20',
    })
    await marcarPresenca(banco, { compromissoId: aulaA2, pessoaId: alunaOutroGrupo, situacao: 'presente' })

    const executar = criarExecutorLeitura(banco)
    const agora = () => new Date('2026-11-28T15:00:00.000Z')

    // Dono vê todos os grupos do espaço A (inclusive grupoHojeSemEquipe da seed) e a pessoa do grupoA2.
    const gruposDono = await listarFrequenciaGrupos(executar, DONO_A, undefined, { agora })
    expect(gruposDono.ok).toBe(true)
    if (gruposDono.ok) {
      expect(gruposDono.dados.grupos.map((g) => g.grupoId).sort()).toEqual(
        [DEMO_IDS.grupoA, DEMO_IDS.grupoHojeSemEquipe, DEMO_IDS.grupoPaginaResponsavelManha, DEMO_IDS.grupoPaginaResponsavelTarde, grupoA2].sort(),
      )
    }
    expect((await frequencia(executar, DONO_A, alunaOutroGrupo, undefined, { agora })).ok).toBe(true)

    // EquipeA (Rodolfo) só vê grupoA; recebe 404 para grupoA2 e para alunaOutroGrupo.
    const gruposEquipe = await listarFrequenciaGrupos(executar, EQUIPE_A, undefined, { agora })
    expect(gruposEquipe.ok).toBe(true)
    if (gruposEquipe.ok) {
      expect(gruposEquipe.dados.grupos.map((g) => g.grupoId)).toEqual([DEMO_IDS.grupoA])
    }
    expect(await frequenciaGrupo(executar, EQUIPE_A, grupoA2, undefined, { agora })).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await obterResumoFrequenciaPessoa(executar, EQUIPE_A, alunaOutroGrupo, undefined, { agora })).toMatchObject({
      ok: false,
      status: 404,
    })

    // Dono B não acessa nada do espaço A; membroAmbos vê só o espaço ativo.
    expect(await frequencia(executar, DONO_B, DEMO_IDS.filhoA1, undefined, { agora })).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await frequenciaGrupo(executar, DONO_B, DEMO_IDS.grupoA, undefined, { agora })).toMatchObject({
      ok: false,
      status: 404,
    })
    expect((await frequencia(executar, AMBOS_A, DEMO_IDS.filhoA1, undefined, { agora })).ok).toBe(true)
    expect(await frequencia(executar, AMBOS_B, DEMO_IDS.filhoA1, undefined, { agora })).toMatchObject({
      ok: false,
      status: 404,
    })
    expect((await frequencia(executar, AMBOS_B, DEMO_IDS.filhoB1, undefined, { agora })).ok).toBe(true)
  })

  it('rotas HTTP: valida parâmetros, exige autenticação/bloco/papel, retorna Cache-Control: no-store e dados corretos da seed', async () => {
    banco = await prepararBanco()
    const agora = new Date('2026-11-28T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora })
    const { app, entrar } = await montarAppHttp(banco, () => agora)

    // Sem sessão -> 401.
    const semSessao = await app.request(
      `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoA1}/frequencia`,
      undefined,
      ENV_TESTE,
    )
    expect(semSessao.status).toBe(401)

    // Autenticado como equipeA (Rodolfo) no espaço A.
    const cookieEquipe = await entrar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const rPessoa = await app.request(
      `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoA1}/frequencia`,
      { headers: { Cookie: cookieEquipe } },
      ENV_TESTE,
    )
    expect(rPessoa.status).toBe(200)
    expect(rPessoa.headers.get('cache-control')).toBe('no-store')
    const corpoPessoa = (await rPessoa.json()) as {
      presencas: number
      realizadas: number
      justificadas: number
      percentual: number
      ausenciasSeguidas: number
    }
    // Seed em 28/11: 8 aulas entre 03/11 e 27/11 -> filhoA1 tem 7 de 8 (88%) e 1 falta justificada.
    expect(corpoPessoa).toMatchObject({
      presencas: 7,
      realizadas: 8,
      justificadas: 1,
      percentual: 88,
      ausenciasSeguidas: 0,
    })

    // filhoA2 na seed tem 2 faltas seguidas nas 2 últimas aulas.
    const rPessoa2 = await app.request(
      `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoA2}/frequencia`,
      { headers: { Cookie: cookieEquipe } },
      ENV_TESTE,
    )
    expect(rPessoa2.status).toBe(200)
    expect(await rPessoa2.json()).toMatchObject({
      presencas: 6,
      realizadas: 8,
      faltas: 2,
      percentual: 75,
      ausenciasSeguidas: 2,
    })

    // Grupos do espaço A: média de 13/16 = 81% (visitante da aula 8 não muda a média!).
    const rGrupos = await app.request(
      'http://localhost/api/presencas/grupos/frequencia',
      { headers: { Cookie: cookieEquipe } },
      ENV_TESTE,
    )
    expect(rGrupos.status).toBe(200)
    expect(rGrupos.headers.get('cache-control')).toBe('no-store')
    expect(await rGrupos.json()).toMatchObject({
      grupos: [{ grupoId: DEMO_IDS.grupoA, presencas: 13, realizadas: 16, percentual: 81 }],
    })

    // Rota individual do grupo.
    const rGrupo = await app.request(
      `http://localhost/api/presencas/grupos/${DEMO_IDS.grupoA}/frequencia`,
      { headers: { Cookie: cookieEquipe } },
      ENV_TESTE,
    )
    expect(rGrupo.status).toBe(200)
    expect(await rGrupo.json()).toMatchObject({ grupoId: DEMO_IDS.grupoA, percentual: 81 })

    // Validação 400: UUID inválido e início sem fim.
    expect(
      (
        await app.request(
          'http://localhost/api/presencas/pessoas/nao-uuid/frequencia',
          { headers: { Cookie: cookieEquipe } },
          ENV_TESTE,
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await app.request(
          `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoA1}/frequencia?inicio=2026-11-01`,
          { headers: { Cookie: cookieEquipe } },
          ENV_TESTE,
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await app.request(
          `http://localhost/api/presencas/grupos/${DEMO_IDS.grupoA}/frequencia?inicio=2026-12-01&fim=2026-11-01`,
          { headers: { Cookie: cookieEquipe } },
          ENV_TESTE,
        )
      ).status,
    ).toBe(400)

    // Pessoa/grupo de outro espaço -> 404.
    expect(
      (
        await app.request(
          `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoB1}/frequencia`,
          { headers: { Cookie: cookieEquipe } },
          ENV_TESTE,
        )
      ).status,
    ).toBe(404)

    // Bloco presenca desligado -> 404 (exigirBloco).
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas', 'agenda'] })
      .where(and(eq(espacos.id, DEMO_IDS.espacoA)))
    const rDesligado = await app.request(
      `http://localhost/api/presencas/pessoas/${DEMO_IDS.filhoA1}/frequencia`,
      { headers: { Cookie: cookieEquipe } },
      ENV_TESTE,
    )
    expect(rDesligado.status).toBe(404)
  })
})
