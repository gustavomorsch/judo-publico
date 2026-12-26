import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { TIPO_EVENTO_COMPROMISSO_CANCELADO } from '../../lib/agenda.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { cancelarCompromisso, criarCompromissoExtra, remarcarCompromisso } from './acoes-compromisso.ts'
import { apagarCompromissosPrevistosFuturosNoBanco, gerarCompromissosNoBanco, listarSemanaAgenda } from './compromissos.ts'
import { compromissos, excecoesLocal, grupos } from './esquema.ts'

const SEGREDO_TESTE = 'segredo-teste-agd5-cancelar-remarcar-com-mais-de-32-caracteres'
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }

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
    RESEND_API_KEY: 're_teste_agd5',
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
      return new Response(JSON.stringify({ id: 'msg_agd5' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.43' },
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.43' },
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
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

// Dias locais do espaço pelo relógio do banco (o mesmo das ações).
async function diaLocal(banco: BancoTeste, deslocamento = 0): Promise<string> {
  const res = await banco.db.execute<{ dia: string }>(sql`
    select ((now() at time zone e.fuso)::date + ${deslocamento}::int)::text as dia
    from public.espacos e where e.id = ${DEMO_IDS.espacoA}::uuid
  `)
  return res.rows[0]!.dia
}

async function proximoSabado(banco: BancoTeste): Promise<string> {
  const res = await banco.db.execute<{ dia: string }>(sql`
    select (hoje + ((6 - extract(isodow from hoje)::int + 7) % 7 + case when extract(isodow from hoje)::int = 6 then 7 else 0 end))::text as dia
    from (select (now() at time zone e.fuso)::date as hoje from public.espacos e where e.id = ${DEMO_IDS.espacoA}::uuid) x
  `)
  return res.rows[0]!.dia
}

async function criarAulaHoje(banco: BancoTeste, hora = '06:30'): Promise<string> {
  const [aula] = await banco.db
    .insert(compromissos)
    .values({
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: await diaLocal(banco),
      horaInicio: hora,
      duracaoMin: 60,
      tipo: 'grupo',
    })
    .returning({ id: compromissos.id })
  return aula!.id
}

async function lerAula(banco: BancoTeste, id: string) {
  const [aula] = await banco.db.select().from(compromissos).where(eq(compromissos.id, id))
  return aula
}

describe('cancelar, remarcar e aula extra (AGD.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA4: cancelar a aula de hoje por chuva grava o motivo, aparece na semana e registra o evento só com o código', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const aula = await criarAulaHoje(banco)

    const resultado = await cancelarCompromisso(executar, DONO_A, aula, { motivo: 'chuva' })
    expect(resultado).toEqual({ ok: true, dados: { id: aula } })
    expect(await lerAula(banco, aula)).toMatchObject({ situacao: 'cancelada', motivoCancelamento: 'chuva' })

    const semana = await listarSemanaAgenda(executar, DONO_A, { inicio: await diaLocal(banco) })
    expect(semana?.compromissos.find((c) => c.id === aula)).toMatchObject({ situacao: 'cancelada', motivoCancelamento: 'chuva', remarcadaPara: null })

    const eventos = await banco.db.execute<{ pessoa_id: string | null; alvo_tipo: string; dados: Record<string, unknown> }>(sql`
      select pessoa_id::text as pessoa_id, alvo_tipo, dados from public.eventos
      where tipo = ${TIPO_EVENTO_COMPROMISSO_CANCELADO} and alvo_id = ${aula}::uuid
    `)
    expect(eventos.rows).toEqual([{ pessoa_id: null, alvo_tipo: 'compromisso', dados: { motivo: 'chuva' } }])

    // Cancelar de novo: só aula prevista muda.
    expect(await cancelarCompromisso(executar, DONO_A, aula, { motivo: 'feriado' })).toMatchObject({ ok: false, status: 409 })
  })

  it('recusa motivo fora da lista, "remarcada" escolhido à mão, aula realizada e aula de outro espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const aula = await criarAulaHoje(banco)

    expect(await cancelarCompromisso(executar, DONO_A, aula, { motivo: 'remarcada' })).toMatchObject({ ok: false, status: 400 })
    expect(await cancelarCompromisso(executar, DONO_A, aula, { motivo: 'Choveu muito' })).toMatchObject({ ok: false, status: 400 })
    // Aula de A vista do espaço B não existe.
    expect(await cancelarCompromisso(executar, DONO_B, aula, { motivo: 'chuva' })).toMatchObject({ ok: false, status: 404 })

    await banco.db.update(compromissos).set({ situacao: 'realizada' }).where(eq(compromissos.id, aula))
    expect(await cancelarCompromisso(executar, DONO_A, aula, { motivo: 'chuva' })).toMatchObject({ ok: false, status: 409 })
    expect(await remarcarCompromisso(executar, DONO_A, aula, { dia: await diaLocal(banco, 1), horaInicio: '08:00' })).toMatchObject({
      ok: false,
      status: 409,
    })

    // O banco também recusa motivo livre (CHECK de domínio).
    await esperarErroPg(
      () => banco!.db.update(compromissos).set({ situacao: 'cancelada', motivoCancelamento: 'Choveu muito' }).where(eq(compromissos.id, aula)),
      '23514',
    )
  })

  it('CA2: remarcar para sábado cancela a original como "remarcada" e cria a aula extra ligada a ela', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const aula = await criarAulaHoje(banco)
    const sabado = await proximoSabado(banco)

    const resultado = await remarcarCompromisso(executar, RAHZ_A, aula, { dia: sabado, horaInicio: '09:00' })
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return

    expect(await lerAula(banco, aula)).toMatchObject({ situacao: 'cancelada', motivoCancelamento: 'remarcada' })
    expect(await lerAula(banco, resultado.dados.novoId)).toMatchObject({
      situacao: 'prevista',
      tipo: 'extra',
      origemId: aula,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: sabado,
      horaInicio: '09:00:00',
      duracaoMin: 60,
    })

    const semana = await listarSemanaAgenda(executar, DONO_A, { inicio: await diaLocal(banco) })
    expect(semana?.compromissos.find((c) => c.id === aula)?.remarcadaPara).toBe(sabado)

    const eventos = await banco.db.execute<{ dados: Record<string, unknown> }>(sql`
      select dados from public.eventos where tipo = ${TIPO_EVENTO_COMPROMISSO_CANCELADO} and alvo_id = ${aula}::uuid
    `)
    expect(eventos.rows).toEqual([{ dados: { motivo: 'remarcada', novoCompromissoId: resultado.dados.novoId } }])

    // Remarcar de novo a mesma aula: já não está prevista.
    expect(await remarcarCompromisso(executar, DONO_A, aula, { dia: sabado, horaInicio: '10:00' })).toMatchObject({ ok: false, status: 409 })
    // Remarcar para o passado é recusado.
    const outra = await criarAulaHoje(banco, '07:30')
    expect(await remarcarCompromisso(executar, DONO_A, outra, { dia: await diaLocal(banco, -1), horaInicio: '10:00' })).toMatchObject({
      ok: false,
      status: 400,
    })
    // A origem precisa ser do mesmo espaço (chave composta).
    await esperarErroPg(
      () =>
        banco!.db.insert(compromissos).values({
          espacoId: DEMO_IDS.espacoB,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localB,
          dia: sabado,
          horaInicio: '11:00',
          duracaoMin: 60,
          tipo: 'extra',
          origemId: outra,
        }),
      '23503',
    )
  })

  it('a rotina diária e a regeração da turma não recriam nem apagam a aula cancelada nem a extra', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    // Sem o recesso de julho do seed, este grupo tem aulas em qualquer época do ano (AGD.9).
    await banco.db.delete(excecoesLocal)
    await gerarCompromissosNoBanco(banco.db, { espacoId: DEMO_IDS.espacoA })
    const executar = criarExecutor(banco)
    // Uma aula futura prevista da seed (gerada pela rotina para o grupo A).
    const [futura] = await banco.db
      .select({ id: compromissos.id, dia: compromissos.dia, horaInicio: compromissos.horaInicio })
      .from(compromissos)
      .where(and(eq(compromissos.grupoId, DEMO_IDS.grupoA), eq(compromissos.situacao, 'prevista'), sql`${compromissos.dia} > (now() at time zone 'America/Sao_Paulo')::date`))
      .orderBy(compromissos.dia)
      .limit(1)
    expect(futura).toBeDefined()

    expect((await cancelarCompromisso(executar, DONO_A, futura!.id, { motivo: 'feriado' })).ok).toBe(true)
    const extra = await criarCompromissoExtra(executar, DONO_A, { grupoId: DEMO_IDS.grupoA, dia: futura!.dia, horaInicio: '19:00' })
    expect(extra.ok).toBe(true)
    if (!extra.ok) return

    await gerarCompromissosNoBanco(banco.db, { espacoId: DEMO_IDS.espacoA })
    const mesmoHorario = await banco.db
      .select({ id: compromissos.id, situacao: compromissos.situacao })
      .from(compromissos)
      .where(
        and(
          eq(compromissos.espacoId, DEMO_IDS.espacoA),
          eq(compromissos.grupoId, DEMO_IDS.grupoA),
          eq(compromissos.dia, futura!.dia),
          eq(compromissos.horaInicio, futura!.horaInicio),
          eq(compromissos.tipo, 'grupo'),
        ),
      )
    expect(mesmoHorario).toEqual([{ id: futura!.id, situacao: 'cancelada' }])

    await apagarCompromissosPrevistosFuturosNoBanco(banco.db, { espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA })
    expect(await lerAula(banco, futura!.id)).toMatchObject({ situacao: 'cancelada' })
    expect(await lerAula(banco, extra.dados.id)).toMatchObject({ situacao: 'prevista', tipo: 'extra' })
  })

  it('CA3: a aula extra da turma aparece na semana com o grupo, para a lista de presença usar os alunos do grupo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const amanha = await diaLocal(banco, 1)

    const extra = await criarCompromissoExtra(executar, DONO_A, { grupoId: DEMO_IDS.grupoA, dia: amanha, horaInicio: '08:00' })
    expect(extra.ok).toBe(true)
    if (!extra.ok) return
    const semana = await listarSemanaAgenda(executar, DONO_A, { inicio: amanha })
    expect(semana?.compromissos.find((c) => c.id === extra.dados.id)).toMatchObject({
      tipo: 'extra',
      grupoId: DEMO_IDS.grupoA,
      grupoNome: 'Infantil 6 a 9',
      origemId: null,
      situacao: 'prevista',
    })

    expect(await criarCompromissoExtra(executar, DONO_A, { grupoId: DEMO_IDS.grupoA, dia: await diaLocal(banco, -1), horaInicio: '08:00' })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(await criarCompromissoExtra(executar, DONO_A, { grupoId: DEMO_IDS.grupoB, dia: amanha, horaInicio: '08:00' })).toMatchObject({
      ok: false,
      status: 404,
    })
    await banco.db.update(grupos).set({ fimEm: amanha }).where(eq(grupos.id, DEMO_IDS.grupoA))
    expect(await criarCompromissoExtra(executar, DONO_A, { grupoId: DEMO_IDS.grupoA, dia: amanha, horaInicio: '09:00' })).toMatchObject({
      ok: false,
      status: 409,
    })
  })

  it('rotas: equipe recebe 403 nas três ações; o dono cancela, remarca e cria aula extra', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const aula = await criarAulaHoje(banco)
    const outra = await criarAulaHoje(banco, '07:30')
    const amanha = await diaLocal(banco, 1)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const pedir = (cookie: string, caminho: string, corpo: unknown) =>
      app.request(
        `http://localhost${caminho}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(corpo) },
        env,
      )

    expect((await pedir(cookieEquipe, `/api/agenda/compromissos/${aula}/cancelar`, { motivo: 'chuva' })).status).toBe(403)
    expect((await pedir(cookieEquipe, `/api/agenda/compromissos/${aula}/remarcar`, { dia: amanha, horaInicio: '08:00' })).status).toBe(403)
    expect((await pedir(cookieEquipe, '/api/agenda/compromissos', { grupoId: DEMO_IDS.grupoA, dia: amanha, horaInicio: '08:00' })).status).toBe(403)
    expect((await lerAula(banco, aula))?.situacao).toBe('prevista')

    expect((await pedir(cookieDono, `/api/agenda/compromissos/${aula}/cancelar`, { motivo: 'chuva' })).status).toBe(200)
    expect((await pedir(cookieDono, `/api/agenda/compromissos/${outra}/remarcar`, { dia: amanha, horaInicio: '08:00' })).status).toBe(201)
    expect((await pedir(cookieDono, '/api/agenda/compromissos', { grupoId: DEMO_IDS.grupoA, dia: amanha, horaInicio: '10:00' })).status).toBe(201)
    expect((await pedir(cookieDono, `/api/agenda/compromissos/${aula}/cancelar`, { motivo: 'qualquer' })).status).toBe(400)
    expect((await pedir(cookieDono, '/api/agenda/compromissos/nao-e-id/cancelar', { motivo: 'chuva' })).status).toBe(400)
  })
})
