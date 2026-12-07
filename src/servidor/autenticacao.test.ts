import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar'
import { authLimitesLogin, authSessions, authUsers, authVerifications, gerarId } from '../blocos/nucleo'
import { MENSAGEM_ENVIO_CODIGO, MENSAGEM_LIMITE_LOGIN } from '../lib/validacao-auth'
import { criarApp } from './app'
import { comBancoAuthNoBanco, type TransacaoAuth } from './autenticacao'
import type { Bindings } from './bindings'
import type { FetchEmail } from './email'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from './transacao'

const SEGREDO_TESTE = 'segredo-de-teste-com-mais-de-32-caracteres-123456'
const REMETENTE_TESTE = 'Acesso <acesso@envio.mtd.management>'

function extrairCookieHeader(resposta: Response): string {
  const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const cookies = typeof getSetCookie === 'function'
    ? getSetCookie.call(resposta.headers)
    : resposta.headers.get('set-cookie')
      ? [resposta.headers.get('set-cookie') as string]
      : []
  return cookies.map((item) => item.split(';')[0]).join('; ')
}

function extrairCodigoDoCorpoResend(init?: RequestInit): string {
  const corpo = JSON.parse(String(init?.body ?? '{}')) as { text?: string }
  const match = corpo.text?.match(/\b(\d{6})\b/)
  if (!match) {
    throw new Error('Código de 6 dígitos não encontrado no corpo enviado ao Resend.')
  }
  return match[1]
}

function criarAmbienteTeste(sobrescrever: Partial<Bindings> = {}): Bindings {
  return {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_simulado',
    EMAIL_REMETENTE: REMETENTE_TESTE,
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    ...sobrescrever,
  }
}

describe('autenticação por código no e-mail (FUN.4, PGlite)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  async function montarCenario(opcoes: { agora?: () => Date; registrarOrdem?: string[] } = {}) {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const tarefasSegundoPlano: Promise<unknown>[] = []
    const fetchEmail = vi.fn<FetchEmail>().mockImplementation(async () => {
      opcoes.registrarOrdem?.push('fetch-resend')
      return new Response(JSON.stringify({ id: 'email_teste_1' }), { status: 200 })
    })

    const app = criarApp({
      executarBancoAuth: async (_env, fn) => {
        opcoes.registrarOrdem?.push('inicio-tx')
        const resultado = await comBancoAuthNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoAuth))
        opcoes.registrarOrdem?.push('fim-tx')
        return resultado
      },
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, contexto, fn) =>
        comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
      fetchEmail,
      agora: opcoes.agora,
      agendarSegundoPlano: (promessa) => {
        tarefasSegundoPlano.push(promessa)
      },
    })

    async function aguardarSegundoPlano() {
      await Promise.all(tarefasSegundoPlano.splice(0))
    }

    return { app, fetchEmail, aguardarSegundoPlano, db: banco.db, pglite: banco.pglite }
  }

  it('CA1: membro recebe código de 6 dígitos com hash no banco, entra com cookie seguro de 30 dias e acessa sessão', async () => {
    const ordem: string[] = []
    const { app, fetchEmail, aguardarSegundoPlano, db } = await montarCenario({ registrarOrdem: ordem })
    const env = criarAmbienteTeste()

    const respPedido = await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )

    expect(respPedido.status).toBe(200)
    expect(respPedido.headers.get('cache-control')).toBe('no-store')
    expect(await respPedido.json()).toEqual({ ok: true, mensagem: MENSAGEM_ENVIO_CODIGO })

    await aguardarSegundoPlano()

    // Garante que o fetch ao Resend só rodou depois do fechamento da transação do banco.
    expect(fetchEmail).toHaveBeenCalledTimes(1)
    const indiceFetch = ordem.indexOf('fetch-resend')
    expect(indiceFetch).toBeGreaterThan(0)
    expect(ordem[indiceFetch - 1]).toBe('fim-tx')

    const codigo = extrairCodigoDoCorpoResend(fetchEmail.mock.calls[0]?.[1])
    expect(codigo).toMatch(/^\d{6}$/)

    // Garante que o código nunca fica em texto puro no banco (somente hash).
    const verificacoes = await db.select().from(authVerifications)
    expect(verificacoes).toHaveLength(1)
    expect(verificacoes[0]?.value).not.toContain(codigo)

    // Verifica o código e entra.
    const respEntrada = await app.request(
      'https://app.example/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo }),
      },
      env,
    )

    expect(respEntrada.status).toBe(200)
    expect(respEntrada.headers.get('cache-control')).toBe('no-store')
    expect(await respEntrada.json()).toEqual({
      usuario: {
        id: DEMO_IDS.donoA,
        nome: 'Mestre Exemplo',
        segundoFatorAtivo: false,
        segundoFatorVerificado: false,
        exigeSegundoFator: false,
      },
    })

    const setCookie = respEntrada.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Secure')
    expect(setCookie).toContain('Max-Age=2592000')

    // Sessão gravada em auth.session com UUID válido e expiração de 30 dias.
    const sessoes = await db.select().from(authSessions)
    expect(sessoes).toHaveLength(1)
    expect(sessoes[0]?.userId).toBe(DEMO_IDS.donoA)
    const diferencaDias = (sessoes[0]!.expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
    expect(diferencaDias).toBeGreaterThan(29.9)
    expect(diferencaDias).toBeLessThanOrEqual(30.1)

    const cookie = extrairCookieHeader(respEntrada)
    const respSessao = await app.request(
      'https://app.example/api/auth/sessao',
      { headers: { Cookie: cookie } },
      env,
    )
    expect(respSessao.status).toBe(200)
    expect(await respSessao.json()).toEqual({
      usuario: {
        id: DEMO_IDS.donoA,
        nome: 'Mestre Exemplo',
        segundoFatorAtivo: false,
        segundoFatorVerificado: false,
        exigeSegundoFator: false,
      },
    })

    // Com sessão válida, rota inexistente devolve 404 JSON (não 401 nem HTML).
    const respInexistente = await app.request(
      'https://app.example/api/inexistente',
      { headers: { Cookie: cookie } },
      env,
    )
    expect(respInexistente.status).toBe(404)
  })

  it('omite o atributo Secure no cookie apenas em http://localhost ou http://127.0.0.1 no ambiente local/teste', async () => {
    const { app, fetchEmail, aguardarSegundoPlano } = await montarCenario()
    const env = criarAmbienteTeste({ AMBIENTE: 'desenvolvimento' })

    await app.request(
      'http://127.0.0.1:8787/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    await aguardarSegundoPlano()
    const codigo = extrairCodigoDoCorpoResend(fetchEmail.mock.calls[0]?.[1])

    const respLocal = await app.request(
      'http://127.0.0.1:8787/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo }),
      },
      env,
    )
    expect(respLocal.status).toBe(200)
    const setCookieLocal = respLocal.headers.get('set-cookie') ?? ''
    expect(setCookieLocal).toContain('HttpOnly')
    expect(setCookieLocal).toContain('SameSite=Lax')
    expect(setCookieLocal).not.toContain('Secure')
  })

  it('CA2: não membro (e-mail inexistente ou usuário sem espaço) recebe a mesma resposta 200 e zero e-mails saem', async () => {
    const { app, fetchEmail, aguardarSegundoPlano, db } = await montarCenario()
    const env = criarAmbienteTeste()

    // Usuário existe em auth.user mas não tem vínculo em public.membros.
    await db.insert(authUsers).values({
      id: gerarId(),
      name: 'Sem Espaço',
      email: 'sem-espaco@demo.example',
      emailVerified: true,
    })

    for (const email of ['desconhecido@demo.example', 'sem-espaco@demo.example']) {
      const resp = await app.request(
        'https://app.example/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
          body: JSON.stringify({ email }),
        },
        env,
      )
      expect(resp.status).toBe(200)
      expect(await resp.json()).toEqual({ ok: true, mensagem: MENSAGEM_ENVIO_CODIGO })
    }

    await aguardarSegundoPlano()
    expect(fetchEmail).not.toHaveBeenCalled()
    expect(await db.select().from(authVerifications)).toHaveLength(0)
    // Garante que disableSignUp não criou nenhum usuário novo.
    const usuarios = await db.select().from(authUsers)
    expect(usuarios.some((u) => u.email === 'desconhecido@demo.example')).toBe(false)
  })

  it('invalida o código após 5 tentativas erradas e recusa código expirado (10 minutos)', async () => {
    const { app, fetchEmail, aguardarSegundoPlano, db } = await montarCenario()
    const env = criarAmbienteTeste()

    await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.30' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    await aguardarSegundoPlano()
    const codigoCerto = extrairCodigoDoCorpoResend(fetchEmail.mock.calls[0]?.[1])
    const codigoErrado = codigoCerto === '000000' ? '111111' : '000000'

    // 5 tentativas erradas esgotam o limite do código.
    for (let tentativa = 0; tentativa < 5; tentativa++) {
      const resp = await app.request(
        'https://app.example/api/auth/verificar-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.30' },
          body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo: codigoErrado }),
        },
        env,
      )
      expect(resp.status).toBe(401)
    }

    // Mesmo acertando depois da 5ª falha, o código já foi invalidado.
    const respDepoisDeEsgotar = await app.request(
      'https://app.example/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.30' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo: codigoCerto }),
      },
      env,
    )
    expect(respDepoisDeEsgotar.status).toBe(401)

    // Novo código e expiração forçada de 10 minutos no banco.
    await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    await aguardarSegundoPlano()
    const segundoCodigo = extrairCodigoDoCorpoResend(fetchEmail.mock.calls[1]?.[1])

    const [registro] = await db.select().from(authVerifications)
    const duracaoSegundos = Math.round((registro!.expiresAt.getTime() - registro!.createdAt.getTime()) / 1000)
    expect(duracaoSegundos).toBeGreaterThanOrEqual(595)
    expect(duracaoSegundos).toBeLessThanOrEqual(605)

    await db.execute(sql`update auth.verification set expires_at = now() - interval '1 second'`)

    const respExpirado = await app.request(
      'https://app.example/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo: segundoCodigo }),
      },
      env,
    )
    expect(respExpirado.status).toBe(401)
  })

  it('CA3: aplica 5/e-mail/hora em pedir-codigo, 20/IP/hora separados em pedir e verificar, e limpa registros vencidos', async () => {
    let instante = new Date('2026-11-20T12:00:00.000Z')
    const { app, fetchEmail, aguardarSegundoPlano, db } = await montarCenario({
      agora: () => instante,
    })
    const env = criarAmbienteTeste()

    // 5 pedidos para o mesmo e-mail passam; o 6º é recusado com 429 e mensagem exata.
    for (let i = 1; i <= 5; i++) {
      const resp = await app.request(
        'https://app.example/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${i}` },
          body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
        },
        env,
      )
      expect(resp.status).toBe(200)
    }
    await aguardarSegundoPlano()
    expect(fetchEmail).toHaveBeenCalledTimes(5)

    const sexto = await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    expect(sexto.status).toBe(429)
    expect(sexto.headers.get('cache-control')).toBe('no-store')
    expect(Number(sexto.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await sexto.json()).toEqual({
      error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_LOGIN },
    })
    await aguardarSegundoPlano()
    expect(fetchEmail).toHaveBeenCalledTimes(5)

    // 20 pedidos do mesmo IP (e-mails variados) passam; o 21º dá 429, sem afetar o balde de verificar-codigo.
    const ipRajada = '203.0.113.50'
    for (let i = 1; i <= 20; i++) {
      const resp = await app.request(
        'https://app.example/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': ipRajada,
            'X-Forwarded-For': `10.0.0.${i}`, // deve ser ignorado
          },
          body: JSON.stringify({ email: `pessoa-${i}@demo.example` }),
        },
        env,
      )
      expect(resp.status).toBe(200)
    }
    await aguardarSegundoPlano()

    const vigesimoPrimeiroPedir = await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ipRajada },
        body: JSON.stringify({ email: 'pessoa-21@demo.example' }),
      },
      env,
    )
    expect(vigesimoPrimeiroPedir.status).toBe(429)

    // O mesmo IP ainda tem seus 20 pedidos independentes em verificar-codigo; o 21º dá 429.
    for (let i = 1; i <= 20; i++) {
      const resp = await app.request(
        'https://app.example/api/auth/verificar-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ipRajada },
          body: JSON.stringify({ email: 'pessoa-1@demo.example', codigo: '123456' }),
        },
        env,
      )
      expect(resp.status).toBe(401)
    }
    const vigesimoPrimeiroVerificar = await app.request(
      'https://app.example/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ipRajada },
        body: JSON.stringify({ email: 'pessoa-1@demo.example', codigo: '123456' }),
      },
      env,
    )
    expect(vigesimoPrimeiroVerificar.status).toBe(429)

    // Nenhum IP ou e-mail em texto puro salvo em auth.limites_login.
    const registrosAntes = await db.select().from(authLimitesLogin)
    expect(registrosAntes.length).toBeGreaterThan(20)
    for (const item of registrosAntes) {
      expect(item.chave).not.toContain(ipRajada)
      expect(item.chave).not.toContain(DEMO_EMAILS.donoA)
    }

    // Avança 1 hora + 1 segundo: registros vencidos são apagados e o pedido volta a passar.
    instante = new Date('2026-11-20T13:00:01.000Z')
    const aposUmaHora = await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ipRajada },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    expect(aposUmaHora.status).toBe(200)
    await aguardarSegundoPlano()

    const registrosDepois = await db.select().from(authLimitesLogin)
    // Apenas as 2 chaves novas (ip:pedir + email:pedir) sobram; todas as antigas vencidas foram removidas.
    expect(registrosDepois).toHaveLength(2)
  })

  it('recusa 400 em produção (ou sem AMBIENTE local/teste) quando CF-Connecting-IP falta, sem gravar contagem', async () => {
    const { app, db } = await montarCenario()

    for (const ambiente of ['producao', undefined]) {
      const env = criarAmbienteTeste({ AMBIENTE: ambiente })
      const respPedir = await app.request(
        'https://app.example/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.99' },
          body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
        },
        env,
      )
      expect(respPedir.status).toBe(400)

      const respVerificar = await app.request(
        'https://app.example/api/auth/verificar-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.99' },
          body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo: '123456' }),
        },
        env,
      )
      expect(respVerificar.status).toBe(400)
    }

    expect(await db.select().from(authLimitesLogin)).toHaveLength(0)
  })

  it('CA4: sair apaga a sessão no banco e invalida o cookie em chamadas seguintes', async () => {
    const { app, fetchEmail, aguardarSegundoPlano, db } = await montarCenario()
    const env = criarAmbienteTeste()

    await app.request(
      'https://app.example/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
      },
      env,
    )
    await aguardarSegundoPlano()
    const codigo = extrairCodigoDoCorpoResend(fetchEmail.mock.calls[0]?.[1])

    const respEntrada = await app.request(
      'https://app.example/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
        body: JSON.stringify({ email: DEMO_EMAILS.donoA, codigo }),
      },
      env,
    )
    const cookie = extrairCookieHeader(respEntrada)
    expect(await db.select().from(authSessions)).toHaveLength(1)

    const respSair = await app.request(
      'https://app.example/api/auth/sair',
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    )
    expect(respSair.status).toBe(200)
    expect(respSair.headers.get('cache-control')).toBe('no-store')
    expect(respSair.headers.get('set-cookie') ?? '').toContain('Max-Age=0')

    // Sessão removida do Postgres.
    expect(await db.select().from(authSessions)).toHaveLength(0)

    // Reutilizar o cookie antigo devolve 401.
    const respAposSair = await app.request(
      'https://app.example/api/auth/sessao',
      { headers: { Cookie: cookie } },
      env,
    )
    expect(respAposSair.status).toBe(401)
  })

  it('CA5: devolve 401 sem sessão em toda rota fora da lista pública', async () => {
    const { app } = await montarCenario()
    const env = criarAmbienteTeste()

    const rotasProtegidas: Array<[string, string]> = [
      ['GET', '/api/auth/sessao'],
      ['POST', '/api/auth/sair'],
      ['GET', '/api/inexistente'],
      ['POST', '/api/qualquer-recurso'],
    ]

    for (const [metodo, rota] of rotasProtegidas) {
      const resp = await app.request(`https://app.example${rota}`, { method: metodo }, env)
      expect(resp.status).toBe(401)
      expect(resp.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('registra apenas código interno no log quando EMAIL_REMETENTE falta em segundo plano, sem dado pessoal', async () => {
    const { app, fetchEmail, aguardarSegundoPlano } = await montarCenario()
    const env = criarAmbienteTeste({ EMAIL_REMETENTE: undefined })
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const resp = await app.request(
        'https://app.example/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.60' },
          body: JSON.stringify({ email: DEMO_EMAILS.donoA }),
        },
        env,
      )
      expect(resp.status).toBe(200)
      await aguardarSegundoPlano()

      expect(fetchEmail).not.toHaveBeenCalled()
      expect(erroConsole).toHaveBeenCalledTimes(1)
      const linha = String(erroConsole.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(linha)).toEqual({
        rota: '/api/auth/pedir-codigo',
        codigo: 'EMAIL_REMETENTE_AUSENTE',
      })
      expect(linha).not.toContain(DEMO_EMAILS.donoA)
    } finally {
      erroConsole.mockRestore()
    }
  })
})
