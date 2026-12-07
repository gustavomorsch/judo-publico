import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings, RateLimitBinding } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { linksAcesso } from './esquema.ts'
import { calcularHashTokenLink, gerarLink, revogarLink } from './links.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }

const SEGREDO_TESTE = 'segredo-teste-links-pessoais-com-mais-de-32-caracteres-12345'

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarRateLimitFalso(limitePorMinuto = 30): RateLimitBinding {
  const contadores = new Map<string, number>()
  return {
    limit: async ({ key }) => {
      const atual = (contadores.get(key) ?? 0) + 1
      contadores.set(key, atual)
      return { success: atual <= limitePorMinuto }
    },
  }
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

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: {
    ambiente?: string
    limiteLinkPublico?: RateLimitBinding | null
    aoAbrirTransacaoPublica?: () => void
  } = {},
) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_links',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO:
      opcoes.limiteLinkPublico === null
        ? undefined
        : (opcoes.limiteLinkPublico ?? criarRateLimitFalso(30)),
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) => {
      opcoes.aoAbrirTransacaoPublica?.()
      return comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg))
    },
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'msg_links' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.30' },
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
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.30' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = extrairCookies(verificar)

    if (espacoId) {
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
    }

    return cookie
  }

  return { app, env, autenticar }
}

describe('links pessoais sem senha (NUC.10)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA5: gerarLink devolve token base64url de 32 bytes uma única vez, grava só o SHA-256 e cada uso atualiza ultimo_uso_em', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
    const executar = criarExecutor(banco)

    const gerado = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.pessoaA1,
      finalidade: 'teste',
    })
    expect(gerado.ok).toBe(true)
    if (!gerado.ok) return

    // 32 bytes em base64url sem padding = 43 caracteres seguros para URL.
    expect(gerado.dados.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(gerado.dados.url).toBe(`/l/${gerado.dados.token}`)

    const hashEsperado = await calcularHashTokenLink(gerado.dados.token)
    const noBanco = (await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, gerado.dados.id)))[0]!
    expect(noBanco.tokenHash).toBe(hashEsperado)
    expect(JSON.stringify(noBanco)).not.toContain(gerado.dados.token)
    expect(noBanco.criadoPor).toBe(DONO_A.usuarioId)
    expect(noBanco.ultimoUsoEm).toBeNull()
    expect(noBanco.revogadoEm).toBeNull()

    const { app, env } = await prepararAppHttp(banco)

    // 1º uso válido: devolve somente { valido: true, finalidade }, nunca IDs internos nem hash.
    const uso1 = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
        body: JSON.stringify({ token: gerado.dados.token }),
      },
      env,
    )
    expect(uso1.status).toBe(200)
    expect(uso1.headers.get('referrer-policy')).toBe('no-referrer')
    expect(uso1.headers.get('cache-control')).toBe('no-store')
    const corpo1 = (await uso1.json()) as Record<string, unknown>
    expect(corpo1).toEqual({ valido: true, finalidade: 'teste' })
    expect(Object.keys(corpo1).sort()).toEqual(['finalidade', 'valido'])

    const aposUso1 = (await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, gerado.dados.id)))[0]!
    expect(aposUso1.ultimoUsoEm).toBeInstanceOf(Date)

    await new Promise((r) => setTimeout(r, 15))

    // 2º uso válido atualiza ultimo_uso_em para instante posterior.
    const uso2 = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
        body: JSON.stringify({ token: gerado.dados.token }),
      },
      env,
    )
    expect(uso2.status).toBe(200)
    const aposUso2 = (await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, gerado.dados.id)))[0]!
    expect(aposUso2.ultimoUsoEm!.getTime()).toBeGreaterThan(aposUso1.ultimoUsoEm!.getTime())
  })

  it('CA2: token inventado, revogado, expirado e finalidade teste em produção devolvem resposta 404 idêntica', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
    const executar = criarExecutor(banco)

    const linkParaRevogar = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.pessoaA1,
      finalidade: 'documento',
    })
    expect(linkParaRevogar.ok).toBe(true)
    if (!linkParaRevogar.ok) return

    const revogado = await revogarLink(executar, DONO_A, linkParaRevogar.dados.id)
    expect(revogado.ok).toBe(true)

    const linkExpirado = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.pessoaA1,
      finalidade: 'documento',
    })
    expect(linkExpirado.ok).toBe(true)
    if (!linkExpirado.ok) return
    // Simula passagem do tempo recuando criado_em e expira_em via superusuário de teste (desabilitando gatilho momentaneamente).
    await banco.db.execute(sql`alter table public.links_acesso disable trigger links_acesso_proteger_campos`)
    await banco.db.execute(sql`
      update public.links_acesso
      set criado_em = now() - interval '10 days',
          expira_em = now() - interval '1 minute'
      where id = ${linkExpirado.dados.id}::uuid
    `)
    await banco.db.execute(sql`alter table public.links_acesso enable trigger links_acesso_proteger_campos`)

    const linkTeste = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.pessoaA1,
      finalidade: 'teste',
    })
    expect(linkTeste.ok).toBe(true)
    if (!linkTeste.ok) return

    const { app, env } = await prepararAppHttp(banco, { ambiente: 'teste' })
    const { app: appProd, env: envProd } = await prepararAppHttp(banco, { ambiente: 'producao' })

    const rInventado = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.11' },
        body: JSON.stringify({ token: 'tk' + 'z'.repeat(41) }),
      },
      env,
    )
    const rRevogado = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.12' },
        body: JSON.stringify({ token: linkParaRevogar.dados.token }),
      },
      env,
    )
    const rExpirado = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.13' },
        body: JSON.stringify({ token: linkExpirado.dados.token }),
      },
      env,
    )
    const rTesteEmProducao = await appProd.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.14' },
        body: JSON.stringify({ token: linkTeste.dados.token }),
      },
      envProd,
    )

    expect(rInventado.status).toBe(404)
    expect(rRevogado.status).toBe(404)
    expect(rExpirado.status).toBe(404)
    expect(rTesteEmProducao.status).toBe(404)

    const [cInventado, cRevogado, cExpirado, cTesteProd] = await Promise.all([
      rInventado.text(),
      rRevogado.text(),
      rExpirado.text(),
      rTesteEmProducao.text(),
    ])
    expect(cRevogado).toBe(cInventado)
    expect(cExpirado).toBe(cInventado)
    expect(cTesteProd).toBe(cInventado)
    expect(JSON.parse(cInventado)).toEqual({
      error: { code: 'LINK_INVALIDO', message: 'Link inválido ou expirado.' },
    })

    // Link revogado não atualiza ultimo_uso_em.
    const linhaRevogada = (await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, linkParaRevogar.dados.id)))[0]!
    expect(linhaRevogada.ultimoUsoEm).toBeNull()
  })

  it('CA3: a 31ª tentativa no mesmo minuto do mesmo IP recebe 429 sem abrir transação no banco; sem binding falha fechado com 503', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })

    let transacoesAbertas = 0
    const { app, env } = await prepararAppHttp(banco, {
      limiteLinkPublico: criarRateLimitFalso(30),
      aoAbrirTransacaoPublica: () => {
        transacoesAbertas += 1
      },
    })

    for (let i = 1; i <= 30; i += 1) {
      const resp = await app.request(
        'http://localhost/api/publico/link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.50' },
          body: JSON.stringify({ token: `token-invalido-${i}` }),
        },
        env,
      )
      expect(resp.status).toBe(404)
    }
    expect(transacoesAbertas).toBe(30)

    // 31ª chamada do mesmo IP recebe 429 e NÃO abre transação.
    const trigesimaPrimeira = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.50' },
        body: JSON.stringify({ token: 'token-invalido-31' }),
      },
      env,
    )
    expect(trigesimaPrimeira.status).toBe(429)
    expect(trigesimaPrimeira.headers.get('retry-after')).toBe('60')
    expect(transacoesAbertas).toBe(30)

    // Outro IP continua sendo atendido.
    const outroIp = await app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.51' },
        body: JSON.stringify({ token: 'token-outro-ip' }),
      },
      env,
    )
    expect(outroIp.status).toBe(404)
    expect(transacoesAbertas).toBe(31)

    // Sem binding de rate limit: falha fechada (503) sem tocar no banco.
    let transacoesSemBinding = 0
    const semBinding = await prepararAppHttp(banco, {
      limiteLinkPublico: null,
      aoAbrirTransacaoPublica: () => {
        transacoesSemBinding += 1
      },
    })
    const respSemBinding = await semBinding.app.request(
      'http://localhost/api/publico/link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.52' },
        body: JSON.stringify({ token: 'qualquer' }),
      },
      semBinding.env,
    )
    expect(respSemBinding.status).toBe(503)
    expect(transacoesSemBinding).toBe(0)
  })

  it('banco fixa criado_em (ignora valor futuro e impede burlar limite de 90 dias), fixa criado_por e protege integridade e RLS por papel', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
    const executar = criarExecutor(banco)

    const antes = Date.now()
    const futuroCriado = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
    const expiraValido = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

    // INSERT passando criado_em futuro e criado_por forjado grava now() e o usuário da sessão.
    const inseridoDireto = await comTransacaoNoBanco(banco.db, DONO_A, async (tx) => {
      const linhas = await tx
        .insert(linksAcesso)
        .values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA1,
          finalidade: 'documento',
          tokenHash: 'c'.repeat(64),
          criadoPor: DEMO_IDS.donoB,
          criadoEm: futuroCriado,
          expiraEm: expiraValido,
        })
        .returning()
      return linhas[0]!
    })
    const depois = Date.now()
    expect(inseridoDireto.criadoPor).toBe(DONO_A.usuarioId)
    expect(inseridoDireto.criadoEm.getTime()).toBeGreaterThanOrEqual(antes - 2_000)
    expect(inseridoDireto.criadoEm.getTime()).toBeLessThanOrEqual(depois + 2_000)

    // Tentar usar criado_em futuro para esticar expira_em além de 90 dias falha no CHECK (23514).
    const expiraAlem90Dias = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000)
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.insert(linksAcesso).values({
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.pessoaA1,
            finalidade: 'documento',
            tokenHash: 'd'.repeat(64),
            criadoEm: futuroCriado,
            expiraEm: expiraAlem90Dias,
          }),
        ),
      '23514',
    )

    // FK composta recusa pessoa de outro espaço (23503).
    const pessoaDeOutroEspaco = await gerarLink(executar, DONO_A, {
      pessoaId: DEMO_IDS.pessoaB1,
      finalidade: 'documento',
    })
    expect(pessoaDeOutroEspaco).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    })

    // Equipe não gera nem revoga no banco mesmo forjando SET LOCAL app.papel = 'dono'.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, async (tx) => {
          await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
          await tx.insert(linksAcesso).values({
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.pessoaA1,
            finalidade: 'documento',
            tokenHash: 'e'.repeat(64),
            expiraEm: expiraValido,
          })
        }),
      '42501',
    )
    const revogadoPorEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, async (tx) => {
      await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
      return tx
        .update(linksAcesso)
        .set({ revogadoEm: sql`pg_catalog.clock_timestamp()` })
        .where(eq(linksAcesso.id, inseridoDireto.id))
        .returning({ id: linksAcesso.id })
    })
    expect(revogadoPorEquipe).toEqual([])

    // Dono de B não revoga link de A mesmo sabendo o id.
    const revogadoPorDonoB = await revogarLink(executar, DONO_B, inseridoDireto.id)
    expect(revogadoPorDonoB.ok).toBe(false)

    // app_usuario não pode alterar ultimo_uso_em diretamente nem desrevogar.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx
            .update(linksAcesso)
            .set({ ultimoUsoEm: new Date() })
            .where(eq(linksAcesso.id, inseridoDireto.id)),
        ),
      '42501',
    )

    // Rahz gera e revoga normalmente; desrevogar depois dá 42501.
    const geradoRahz = await gerarLink(executar, RAHZ_A, {
      pessoaId: DEMO_IDS.pessoaA1,
      finalidade: 'confirmacao',
    })
    expect(geradoRahz.ok).toBe(true)
    if (!geradoRahz.ok) return
    const revogadoRahz = await revogarLink(executar, RAHZ_A, geradoRahz.dados.id)
    expect(revogadoRahz.ok).toBe(true)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, RAHZ_A, (tx) =>
          tx
            .update(linksAcesso)
            .set({ revogadoEm: null })
            .where(eq(linksAcesso.id, geradoRahz.dados.id)),
        ),
      '42501',
    )
  })

  it('rotas de demonstração exigem papel dono, nunca devolvem token_hash e respondem 404 em produção', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
    const { app, env, autenticar } = await prepararAppHttp(banco, { ambiente: 'teste' })

    const cookieDono = await autenticar(DEMO_EMAILS.donoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA)

    // Equipe recebe 403 nas rotas de demonstração.
    expect(
      (await app.request('http://localhost/api/demo/links', { headers: { Cookie: cookieEquipe } }, env)).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          'http://localhost/api/demo/links',
          { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe }, body: '{}' },
          env,
        )
      ).status,
    ).toBe(403)

    // Dono gera, lista (sem token nem token_hash) e revoga.
    const respGerar = await app.request(
      'http://localhost/api/demo/links',
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieDono }, body: '{}' },
      env,
    )
    expect(respGerar.status).toBe(201)
    const corpoGerar = (await respGerar.json()) as { id: string; url: string; finalidade: string }
    expect(corpoGerar.url).toMatch(/^\/l\/[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(corpoGerar)).not.toContain('tokenHash')
    expect(JSON.stringify(corpoGerar)).not.toContain('token_hash')

    const tokenGerado = corpoGerar.url.slice(3)
    const hashGerado = await calcularHashTokenLink(tokenGerado)

    const respListar = await app.request('http://localhost/api/demo/links', { headers: { Cookie: cookieDono } }, env)
    expect(respListar.status).toBe(200)
    const textoListar = await respListar.text()
    expect(textoListar).not.toContain(tokenGerado)
    expect(textoListar).not.toContain(hashGerado)
    expect(textoListar).not.toContain('tokenHash')
    expect(textoListar).not.toContain('token_hash')

    const respRevogar = await app.request(
      `http://localhost/api/demo/links/${corpoGerar.id}/revogar`,
      { method: 'POST', headers: { Cookie: cookieDono } },
      env,
    )
    expect(respRevogar.status).toBe(200)
    const textoRevogar = await respRevogar.text()
    expect(textoRevogar).not.toContain('tokenHash')
    expect(textoRevogar).not.toContain('token_hash')

    // Em produção, rotas de demonstração dão 404.
    const prod = await prepararAppHttp(banco, { ambiente: 'producao' })
    const cookieProd = await prod.autenticar(DEMO_EMAILS.donoA)
    expect(
      (await prod.app.request('http://localhost/api/demo/links', { headers: { Cookie: cookieProd } }, prod.env)).status,
    ).toBe(404)
    expect(
      (
        await prod.app.request(
          'http://localhost/api/demo/links',
          { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieProd }, body: '{}' },
          prod.env,
        )
      ).status,
    ).toBe(404)
  })

  it('configuração: /l/* fora de run_worker_first, _headers com Referrer-Policy e X-Robots-Tag, LIMITE_LINK_PUBLICO por ambiente e app_publico em preparar-producao.mjs', () => {
    const wrangler = readFileSync('wrangler.toml', 'utf8')
    const linhasRunWorkerFirst = wrangler.match(/run_worker_first\s*=\s*\[[^\]]*\]/g) ?? []
    expect(linhasRunWorkerFirst).toHaveLength(3)
    for (const linha of linhasRunWorkerFirst) {
      expect(linha).not.toContain('/l/')
      expect(linha).not.toContain('/l*')
    }

    const blocosLimite = wrangler.match(/name\s*=\s*"LIMITE_LINK_PUBLICO"[\s\S]*?simple\s*=\s*\{\s*limit\s*=\s*30,\s*period\s*=\s*60\s*\}/g) ?? []
    expect(blocosLimite).toHaveLength(3)
    const namespaces = blocosLimite.map((bloco) => bloco.match(/namespace_id\s*=\s*"([^"]+)"/)?.[1])
    expect(new Set(namespaces).size).toBe(3)

    const headersAsset = readFileSync('public/_headers', 'utf8')
    expect(headersAsset).toContain('/l/*')
    expect(headersAsset).toContain('Referrer-Policy: no-referrer')
    expect(headersAsset).toContain('X-Robots-Tag: noindex, nofollow')

    const prepararProducao = readFileSync('scripts/preparar-producao.mjs', 'utf8')
    expect(prepararProducao).toContain("const PAPEIS_ESPERADOS = ['app_auth', 'app_publico', 'app_sistema', 'app_usuario']")
    expect(prepararProducao).toContain('grant app_usuario, app_auth, app_sistema, app_publico to ${LOGIN_WORKER} with inherit false, set true')
  })
})
