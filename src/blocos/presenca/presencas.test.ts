import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { DEMO_IDS_PRESENCAS_A as PRESENCAS_A_PRE1 } from '../../../scripts/seed/presenca.ts'
import { DEMO_IDS_PRESENCAS_RETENCAO_A } from '../../../scripts/seed/retencao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  MENSAGEM_AULA_CANCELADA,
  MENSAGEM_AULA_FUTURA,
  MENSAGEM_PRAZO_ENCERRADO,
  MENSAGEM_SEM_VINCULO,
  TIPO_EVENTO_AUSENCIA_REGISTRADA,
  TIPO_EVENTO_REGISTRO_DA_AULA,
} from '../../lib/presencas.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { compromissos } from '../agenda/index.ts'
import { gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import { presencas } from './esquema.ts'
import { listarPresencaAtual } from './servico.ts'

const DEMO_IDS_PRESENCAS_A = [...PRESENCAS_A_PRE1, ...DEMO_IDS_PRESENCAS_RETENCAO_A]

const SEGREDO_TESTE = 'segredo-teste-presencas-chamada-com-mais-de-32-caracteres-1'
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function extrairCookies(resposta: Response): string {
  const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
  return lista.map((item) => item.split(';', 1)[0]!).filter(Boolean).join('; ')
}

function mesclarCookies(atual: string, novo: string): string {
  const mapa = new Map<string, string>()
  for (const bloco of [atual, novo]) {
    for (const parte of bloco.split(';')) {
      const limpo = parte.trim()
      if (!limpo) continue
      const idx = limpo.indexOf('=')
      if (idx > 0) mapa.set(limpo.slice(0, idx), limpo.slice(idx + 1))
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_presencas',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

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
      return new Response(JSON.stringify({ id: 'msg_presencas' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.42' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.findLast((item) => item.email === email)?.codigo
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.42' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })

    const selecionar = await app.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ espacoId }),
      },
      env,
    )
    expect(selecionar.status).toBe(200)
    cookie = mesclarCookies(cookie, extrairCookies(selecionar))
    return cookie
  }

  return { app, env, autenticar }
}

type ItemLote = { id: string; criadoEm: string; dados: Record<string, unknown> }
type Resultado = { id: string; situacao: 'aceito' | 'repetido' | 'recusado'; codigo?: string; mensagem?: string }

// Dia local do espaço com deslocamento em dias, pelo relógio do banco (o mesmo da janela de correção).
async function diaLocal(banco: BancoTeste, espacoId: string, deslocamento = 0): Promise<string> {
  const res = await banco.db.execute<{ dia: string }>(sql`
    select ((now() at time zone e.fuso)::date + ${deslocamento}::int)::text as dia
    from public.espacos e where e.id = ${espacoId}::uuid
  `)
  return res.rows[0]!.dia
}

async function criarAula(
  banco: BancoTeste,
  opcoes: { espacoId: string; grupoId: string; localId: string; dia: string; hora?: string },
): Promise<string> {
  const [aula] = await banco.db
    .insert(compromissos)
    .values({
      espacoId: opcoes.espacoId,
      grupoId: opcoes.grupoId,
      localId: opcoes.localId,
      dia: opcoes.dia,
      horaInicio: opcoes.hora ?? '06:30',
      duracaoMin: 60,
      tipo: 'grupo',
    })
    .returning({ id: compromissos.id })
  return aula!.id
}

async function criarAlunosNoGrupoA(banco: BancoTeste, quantidade: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < quantidade; i += 1) {
    const id = gerarId()
    ids.push(id)
    await banco.db.insert(pessoas).values({ id, espacoId: DEMO_IDS.espacoA, nome: `Pessoa de teste ${i + 1}` })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: id,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-01',
      fimEm: null,
      motivoSaida: null,
      observacaoSaida: null,
    })
  }
  return ids
}

function item(dados: Record<string, unknown>, id = gerarId()): ItemLote {
  return { id, criadoEm: new Date().toISOString(), dados }
}

function marcacao(compromissoId: string, pessoaId: string | null, situacao: string, marcadoEm: string, extra: Record<string, unknown> = {}) {
  return { compromissoId, pessoaId, situacao, marcadoEm, ...extra }
}

async function prepararCenario() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const http = await prepararAppHttp(banco)
  async function enviar(cookie: string, espacoId: string, itens: ItemLote[]) {
    const resposta = await http.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ espacoId, itens }),
      },
      http.env,
    )
    return { status: resposta.status, corpo: (await resposta.json()) as { resultados?: Resultado[] } }
  }
  return { banco, ...http, enviar }
}

async function contarPresencasDaAula(banco: BancoTeste, compromissoId: string): Promise<number> {
  const linhas = await banco.db.select({ id: presencas.id }).from(presencas).where(eq(presencas.compromissoId, compromissoId))
  return linhas.length
}

describe('presenças no banco pela fila (PRE.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: o mesmo lote de 25 marcações enviado 2 vezes grava 25 linhas; o segundo envio volta todo como repetido', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const aula = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    const alunos = await criarAlunosNoGrupoA(banco, 25)
    const lote = alunos.map((pessoaId, i) =>
      item(marcacao(aula, pessoaId, i % 5 === 0 ? 'falta' : 'presente', new Date(Date.now() - 60_000).toISOString())),
    )

    const cookie = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const primeiro = await cenario.enviar(cookie, DEMO_IDS.espacoA, lote)
    expect(primeiro.status).toBe(200)
    expect(primeiro.corpo.resultados?.map((r) => r.situacao)).toEqual(Array(25).fill('aceito'))

    const segundo = await cenario.enviar(cookie, DEMO_IDS.espacoA, lote)
    expect(segundo.status).toBe(200)
    expect(segundo.corpo.resultados?.map((r) => r.situacao)).toEqual(Array(25).fill('repetido'))
    expect(await contarPresencasDaAula(banco, aula)).toBe(25)

    // Autor e recebimento vêm do servidor.
    const autores = await banco.db.select({ marcadoPor: presencas.marcadoPor }).from(presencas).where(eq(presencas.compromissoId, aula))
    expect(new Set(autores.map((a) => a.marcadoPor))).toEqual(new Set([DEMO_IDS.equipeA]))
  })

  it('CA2: com 2 marcações da mesma criança, presenca_atual mostra a de horário mais recente mesmo chegando antes', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const aula = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    const cookie = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const maisRecente = new Date(Date.now() - 60_000).toISOString()
    const maisAntiga = new Date(Date.now() - 10 * 60_000).toISOString()

    // A marcação mais recente (falta) chega primeiro; a mais antiga (presente) chega depois.
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [item(marcacao(aula, DEMO_IDS.filhoA1, 'falta', maisRecente))])
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [item(marcacao(aula, DEMO_IDS.filhoA1, 'presente', maisAntiga))])

    expect(await contarPresencasDaAula(banco, aula)).toBe(2)
    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
    const atual = await listarPresencaAtual(executar, DONO_A, aula)
    expect(atual).toHaveLength(1)
    expect(atual[0]).toMatchObject({ pessoaId: DEMO_IDS.filhoA1, situacao: 'falta' })

    // Relógio adiantado do celular: a marcação "do futuro" fica no horário de recebimento e não vence as próximas.
    const futuro = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [item(marcacao(aula, DEMO_IDS.filhoA2, 'falta', futuro))])
    const [linhaFutura] = await banco.db
      .select({ marcadoEm: presencas.marcadoEm, recebidoEm: presencas.recebidoEm })
      .from(presencas)
      .where(and(eq(presencas.compromissoId, aula), eq(presencas.pessoaId, DEMO_IDS.filhoA2)))
    expect(linhaFutura!.marcadoEm.getTime()).toBeLessThanOrEqual(linhaFutura!.recebidoEm.getTime())
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [item(marcacao(aula, DEMO_IDS.filhoA2, 'presente', new Date().toISOString()))])
    const depois = await listarPresencaAtual(executar, DONO_A, aula)
    expect(depois.find((p) => p.pessoaId === DEMO_IDS.filhoA2)?.situacao).toBe('presente')
  })

  it('CA3: aula de outro espaço é recusada só naquele item do lote; os outros itens gravam', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const aulaA = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    const aulaB = await criarAula(banco, { espacoId: DEMO_IDS.espacoB, grupoId: DEMO_IDS.grupoB, localId: DEMO_IDS.localB, dia: hoje })
    const cookie = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const agora = new Date(Date.now() - 60_000).toISOString()
    const lote = [
      item(marcacao(aulaA, DEMO_IDS.filhoA1, 'presente', agora)),
      item(marcacao(aulaB, DEMO_IDS.filhoA1, 'presente', agora)),
      item(marcacao(aulaA, DEMO_IDS.filhoA2, 'presente', agora)),
    ]
    const resposta = await cenario.enviar(cookie, DEMO_IDS.espacoA, lote)
    expect(resposta.status).toBe(200)
    expect(resposta.corpo.resultados?.map((r) => r.situacao)).toEqual(['aceito', 'recusado', 'aceito'])
    expect(resposta.corpo.resultados?.[1]).toMatchObject({ id: lote[1]!.id, codigo: 'ITEM_RECUSADO' })
    expect(await contarPresencasDaAula(banco, aulaA)).toBe(2)
    expect(await contarPresencasDaAula(banco, aulaB)).toBe(0)
  })

  it('CA4: equipe recebe "Prazo de correção encerrado" numa aula de 2 dias atrás e o dono grava a mesma marcação', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const anteontem = await diaLocal(banco, DEMO_IDS.espacoA, -2)
    const ontem = await diaLocal(banco, DEMO_IDS.espacoA, -1)
    const aulaAntiga = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: anteontem })
    const aulaOntem = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: ontem })
    const cookieEquipe = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const marcacaoAntiga = item(marcacao(aulaAntiga, DEMO_IDS.filhoA1, 'presente', new Date(Date.now() - 60_000).toISOString()))

    const equipe = await cenario.enviar(cookieEquipe, DEMO_IDS.espacoA, [marcacaoAntiga])
    expect(equipe.corpo.resultados).toEqual([
      { id: marcacaoAntiga.id, situacao: 'recusado', codigo: 'PRAZO_ENCERRADO', mensagem: MENSAGEM_PRAZO_ENCERRADO },
    ])
    expect(await contarPresencasDaAula(banco, aulaAntiga)).toBe(0)

    const dono = await cenario.enviar(cookieDono, DEMO_IDS.espacoA, [marcacaoAntiga])
    expect(dono.corpo.resultados?.[0]?.situacao).toBe('aceito')
    expect(await contarPresencasDaAula(banco, aulaAntiga)).toBe(1)

    // A equipe reenviando uma marcação já gravada recebe "repetido", não o prazo.
    const reenvio = await cenario.enviar(cookieEquipe, DEMO_IDS.espacoA, [marcacaoAntiga])
    expect(reenvio.corpo.resultados?.[0]?.situacao).toBe('repetido')

    // Até o fim do dia seguinte ao da aula, a equipe ainda grava.
    const ontemEquipe = await cenario.enviar(cookieEquipe, DEMO_IDS.espacoA, [
      item(marcacao(aulaOntem, DEMO_IDS.filhoA1, 'presente', new Date(Date.now() - 60_000).toISOString())),
    ])
    expect(ontemEquipe.corpo.resultados?.[0]?.situacao).toBe('aceito')
  })

  it('CA5: a primeira marcação muda a aula para realizada, com um evento por aula e um por falta, sem nome', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const aula = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    const situacaoAula = async () =>
      (await banco!.db.select({ situacao: compromissos.situacao }).from(compromissos).where(eq(compromissos.id, aula)))[0]?.situacao
    expect(await situacaoAula()).toBe('prevista')

    const cookie = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const agora = new Date(Date.now() - 60_000).toISOString()
    const falta = item(marcacao(aula, DEMO_IDS.filhoA1, 'falta', agora))
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [falta])
    expect(await situacaoAula()).toBe('realizada')
    await cenario.enviar(cookie, DEMO_IDS.espacoA, [
      item(marcacao(aula, DEMO_IDS.filhoA2, 'presente', agora)),
      item(marcacao(aula, null, 'visitante', agora, { nomeVisitante: 'Primo do Lucas' })),
    ])
    expect(await situacaoAula()).toBe('realizada')

    const eventos = await banco.db.execute<{ tipo: string; pessoa_id: string | null; alvo_id: string; dados: Record<string, unknown> }>(sql`
      select tipo, pessoa_id::text as pessoa_id, alvo_id::text as alvo_id, dados
      from public.eventos
      where tipo in (${TIPO_EVENTO_REGISTRO_DA_AULA}, ${TIPO_EVENTO_AUSENCIA_REGISTRADA})
        and (alvo_id = ${aula}::uuid or dados->>'compromissoId' = ${aula})
      order by tipo
    `)
    expect(eventos.rows).toEqual([
      { tipo: TIPO_EVENTO_REGISTRO_DA_AULA, pessoa_id: null, alvo_id: aula, dados: {} },
      { tipo: TIPO_EVENTO_AUSENCIA_REGISTRADA, pessoa_id: DEMO_IDS.filhoA1, alvo_id: falta.id, dados: { compromissoId: aula, situacao: 'falta' } },
    ].sort((a, b) => a.tipo.localeCompare(b.tipo)))
    expect(JSON.stringify(eventos.rows)).not.toContain('Primo')
  })

  it('recusa sem vínculo ativo na data, id que não é v7 e dados malformados; aceita experimental e visitante sem vínculo', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const aula = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    const cookie = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const agora = new Date(Date.now() - 60_000).toISOString()

    // Lucas (pessoaA1) não tem vínculo no grupo A.
    const semVinculo = item(marcacao(aula, DEMO_IDS.pessoaA1, 'presente', agora))
    const experimental = item(marcacao(aula, DEMO_IDS.pessoaA1, 'experimental', agora))
    const visitante = item(marcacao(aula, null, 'visitante', agora, { nomeVisitante: 'Visitante' }))
    const idV4 = item(marcacao(aula, DEMO_IDS.filhoA1, 'presente', agora), '0b3c1f6e-2d4a-4e5f-9a8b-7c6d5e4f3a2b')
    const visitanteComPessoa = item(marcacao(aula, DEMO_IDS.filhoA1, 'visitante', agora, { nomeVisitante: 'X' }))
    const resposta = await cenario.enviar(cookie, DEMO_IDS.espacoA, [semVinculo, experimental, visitante, idV4, visitanteComPessoa])
    expect(resposta.corpo.resultados).toEqual([
      { id: semVinculo.id, situacao: 'recusado', codigo: 'SEM_VINCULO', mensagem: MENSAGEM_SEM_VINCULO },
      { id: experimental.id, situacao: 'aceito' },
      { id: visitante.id, situacao: 'aceito' },
      { id: idV4.id, situacao: 'recusado', codigo: 'ID_INVALIDO', mensagem: 'Identificador da marcação inválido.' },
      { id: visitanteComPessoa.id, situacao: 'recusado', codigo: 'VALIDATION_FAILED', mensagem: 'Dados do item inválidos.' },
    ])
    expect(await contarPresencasDaAula(banco, aula)).toBe(2)
  })

  it('RLS: ninguém edita nem apaga marcação; a equipe grava, mas não fora do espaço ativo', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const executarComo = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
    const esperar42501 = async (fn: () => Promise<unknown>) => {
      let erro: unknown
      try {
        await fn()
      } catch (e) {
        erro = e
      }
      expect((erro as { cause?: { code?: string }; code?: string })?.cause?.code ?? (erro as { code?: string })?.code).toBe('42501')
    }
    await esperar42501(() => executarComo(DONO_A, (tx) => tx.update(presencas).set({ situacao: 'falta' }).where(eq(presencas.id, DEMO_IDS.presencaA))))
    await esperar42501(() => executarComo(DONO_A, (tx) => tx.delete(presencas).where(eq(presencas.id, DEMO_IDS.presencaA))))
    await esperar42501(() => executarComo(DONO_A, (tx) => tx.execute(sql`truncate table public.presencas`)))
    // A visão também respeita a RLS: o dono A não vê a presença do espaço B.
    const visao = await executarComo(DONO_A, (tx) =>
      tx.execute<{ id: string }>(sql`select id::text as id from public.presenca_atual where id = ${DEMO_IDS.presencaB}::uuid`),
    )
    expect(visao.rows).toEqual([])
  })

  it('revisão: recusa marcação em aula cancelada e em aula de dia futuro, mesmo do dono, sem mudar a aula', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocal(banco, DEMO_IDS.espacoA)
    const amanha = await diaLocal(banco, DEMO_IDS.espacoA, 1)
    const cancelada = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: hoje })
    await banco.db.update(compromissos).set({ situacao: 'cancelada', motivoCancelamento: 'chuva' }).where(eq(compromissos.id, cancelada))
    const futura = await criarAula(banco, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX, dia: amanha })
    const cookie = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const agora = new Date(Date.now() - 60_000).toISOString()
    const naCancelada = item(marcacao(cancelada, DEMO_IDS.filhoA1, 'presente', agora))
    const naFutura = item(marcacao(futura, null, 'visitante', agora, { nomeVisitante: 'Visitante' }))

    const resposta = await cenario.enviar(cookie, DEMO_IDS.espacoA, [naCancelada, naFutura])
    expect(resposta.corpo.resultados).toEqual([
      { id: naCancelada.id, situacao: 'recusado', codigo: 'CANCELADO', mensagem: MENSAGEM_AULA_CANCELADA },
      { id: naFutura.id, situacao: 'recusado', codigo: 'FUTURO', mensagem: MENSAGEM_AULA_FUTURA },
    ])
    expect(await contarPresencasDaAula(banco, cancelada)).toBe(0)
    expect(await contarPresencasDaAula(banco, futura)).toBe(0)
    const situacoes = await banco.db
      .select({ id: compromissos.id, situacao: compromissos.situacao })
      .from(compromissos)
      .where(sql`${compromissos.id} in (${cancelada}::uuid, ${futura}::uuid)`)
    expect(new Map(situacoes.map((c) => [c.id, c.situacao]))).toEqual(new Map([[cancelada, 'cancelada'], [futura, 'prevista']]))
  })

  it('revisão: a seed roda com qualquer relógio, inclusive na semana das aulas passadas da seed', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-18T12:00:00.000Z') })
    const linhas = await banco.db.select({ id: presencas.id }).from(presencas)
    expect(linhas.map((l) => l.id).sort()).toEqual([...DEMO_IDS_PRESENCAS_A, DEMO_IDS.presencaB, DEMO_IDS.presencaVisitanteB].sort())
  })

  it('revisão: a visão presenca_atual usa security_invoker, só app_usuario lê, e cada espaço ativo vê só as suas linhas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const opcoes = await banco.db.execute<{ reloptions: string[] | null }>(
      sql`select c.reloptions from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'presenca_atual'`,
    )
    expect(opcoes.rows[0]?.reloptions).toContain('security_invoker=true')
    const privilegios = await banco.db.execute<{ papel: string; pode: boolean }>(sql`
      select r.papel, pg_catalog.has_table_privilege(r.papel, 'public.presenca_atual', 'SELECT') as pode
      from (values ('app_usuario'), ('app_sistema'), ('app_auth'), ('app_publico')) as r(papel)
      order by r.papel
    `)
    expect(privilegios.rows).toEqual([
      { papel: 'app_auth', pode: false },
      { papel: 'app_publico', pode: false },
      { papel: 'app_sistema', pode: false },
      { papel: 'app_usuario', pode: true },
    ])

    const lerComo = async (contexto: ContextoSessao) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) =>
        (tx as unknown as TransacaoNodePg).execute<{ id: string }>(sql`select id::text as id from public.presenca_atual order by id`),
      )
    const ambosEmA: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
    const ambosEmB: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
    const equipeA: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
    expect((await lerComo(ambosEmA)).rows.map((r) => r.id)).toEqual([...DEMO_IDS_PRESENCAS_A].sort())
    expect((await lerComo(ambosEmB)).rows.map((r) => r.id)).toEqual([DEMO_IDS.presencaB, DEMO_IDS.presencaVisitanteB].sort())
    expect((await lerComo(equipeA)).rows.map((r) => r.id)).toEqual([...PRESENCAS_A_PRE1].sort())

    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
    expect(await listarPresencaAtual(executar, DONO_A, 'nao-e-um-id')).toEqual([])
  })

  it('revisão: o banco recusa id v7 com variante fora do padrão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    let codigo: string | undefined
    try {
      await banco.db.insert(presencas).values({
        id: '019a0000-0000-7000-0000-000000009999',
        espacoId: DEMO_IDS.espacoA,
        compromissoId: DEMO_IDS.aulaPassadaA,
        pessoaId: DEMO_IDS.filhoA1,
        nomeVisitante: null,
        situacao: 'presente',
        marcadoEm: new Date('2026-11-19T20:00:00.000Z'),
      })
    } catch (erro) {
      codigo = (erro as { cause?: { code?: string } }).cause?.code ?? (erro as { code?: string }).code
    }
    expect(codigo).toBe('23514')
  })
})
