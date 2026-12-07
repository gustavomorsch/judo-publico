import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import {
  ativarSegundoFatorNaSessaoHttp,
  gerarCodigoTotpParaTeste,
} from '../../../tests/banco/segundo-fator-teste.ts'
import { normalizarCaminhoRota, sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { CODIGO_SEGUNDO_FATOR_NECESSARIO } from '../../lib/segundo-fator.ts'
import { criarApp } from '../../servidor/app.ts'
import {
  comBancoAuthNoBanco,
  confirmarSegundoFatorNoBanco,
  criarInstanciaAuth,
  obterSessaoNoBanco,
  type TransacaoAuth,
} from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { LIMITE_VERIFICAR_2FA_POR_ESCOPO } from '../../servidor/limites-login.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { authSessions, authUsers, membros } from './esquema.ts'
import { gerarId } from './id.ts'

function extrairSetCookies(resposta: Response): string[] {
  return typeof resposta.headers.getSetCookie === 'function'
    ? resposta.headers.getSetCookie()
    : resposta.headers.get('set-cookie')
      ? [resposta.headers.get('set-cookie') as string]
      : []
}

function mesclarCookies(atual: string, resposta: Response): string {
  const mapa = new Map<string, string>()
  for (const parte of atual.split(';')) {
    const trimmed = parte.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf('=')
    if (idx > 0) mapa.set(trimmed.slice(0, idx), trimmed.slice(idx + 1))
  }
  for (const header of extrairSetCookies(resposta)) {
    const [par = '', ...atributos] = header.split(';')
    const idx = par.indexOf('=')
    if (idx <= 0) continue
    const nome = par.slice(0, idx).trim()
    const valor = par.slice(idx + 1).trim()
    const removeu = atributos.some((a) => a.trim().toLowerCase() === 'max-age=0') || valor === ''
    if (removeu) {
      mapa.delete(nome)
    } else {
      mapa.set(nome, valor)
    }
  }
  return Array.from(mapa.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_nuc15' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function pedirECapturarCodigo(email: string, ip = '198.51.100.15'): Promise<string> {
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))
    const codigo = codigos.get(email.trim().toLowerCase())
    expect(codigo).toBeDefined()
    return codigo!
  }

  async function verificarCodigoEmailHttp(email: string, ip = '198.51.100.15') {
    const codigo = await pedirECapturarCodigo(email, ip)
    const res = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    return res
  }

  return { app, env, pedirECapturarCodigo, verificarCodigoEmailHttp }
}

describe('segundo fator para a Rahz (NUC.15)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('prova da 1.7.26: sem nosso gancho, signInEmailOTP ignora twoFactorEnabled; com nosso gancho, o fluxo inteiro (e-mail -> TOTP -> sessão e e-mail -> recuperação -> sessão) exige 2º fator', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, pedirECapturarCodigo, verificarCodigoEmailHttp } = await prepararAppHttp(banco)

    // Ativa o segundo fator do operador pelo fluxo oficial.
    const resLoginInicial = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos)
    expect(resLoginInicial.status).toBe(200)
    const cookieInicial = mesclarCookies('', resLoginInicial)
    const { chaveManual, codigosRecuperacao } = await ativarSegundoFatorNaSessaoHttp({
      app,
      env,
      banco,
      cookieSessao: cookieInicial,
    })
    expect(codigosRecuperacao).toHaveLength(10)

    // 1) PROVA DA LACUNA DA 1.7.26: instanciando Better Auth apenas com emailOTP + twoFactor
    // (incluirInterceptadorEmailOtp: false), signInEmailOTP NÃO intercepta /sign-in/email-otp
    // e cria sessão direta mesmo com user.twoFactorEnabled = true.
    const codigoProva = await pedirECapturarCodigo(DEMO_EMAILS.membroAmbos, '198.51.100.21')
    const resultadoSemGancho = await comBancoAuthNoBanco(banco.db, async (tx) => {
      const authSemGancho = criarInstanciaAuth({
        tx: tx as unknown as TransacaoAuth,
        segredo: env.BETTER_AUTH_SECRET!,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        incluirInterceptadorEmailOtp: false,
      })
      return authSemGancho.api.signInEmailOTP({
        body: { email: DEMO_EMAILS.membroAmbos, otp: codigoProva },
        headers: new Headers(),
        returnHeaders: true,
      })
    })
    const respostaSemGancho = resultadoSemGancho.response as {
      twoFactorRedirect?: boolean
      token?: string
    }
    expect(respostaSemGancho.twoFactorRedirect).toBeUndefined()
    expect(respostaSemGancho.token).toBeTruthy()
    expect(
      extrairSetCookies(new Response(null, { headers: resultadoSemGancho.headers })).some((c) =>
        c.includes('two_factor='),
      ),
    ).toBe(false)

    // Limpa sessões antes de provar os dois fluxos completos com o nosso gancho.
    await banco.db.delete(authSessions).where(eq(authSessions.userId, DEMO_IDS.membroAmbos))

    // 2) FLUXO COMPLETO A: código do e-mail -> cookie two_factor (0 sessões, /api/auth/sessao dá 401)
    // -> código TOTP -> sessão válida com segundo_fator_verificado_em preenchido -> /api/rahz/espacos 200.
    const resPassoEmail1 = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.22')
    expect(resPassoEmail1.status).toBe(200)
    expect(await resPassoEmail1.json()).toEqual({ segundoFatorPendente: true })
    const cookieDesafio1 = mesclarCookies('', resPassoEmail1)
    expect(cookieDesafio1).toContain('better-auth.two_factor=')
    expect(cookieDesafio1).not.toContain('session_token=')

    const sessoesDuranteDesafio = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesDuranteDesafio).toHaveLength(0)

    const resSessaoPendente = await app.fetch(
      new Request('http://localhost/api/auth/sessao', { headers: { Cookie: cookieDesafio1 } }),
      env,
    )
    expect(resSessaoPendente.status).toBe(401)

    const codigoTotp = await gerarCodigoTotpParaTeste(banco, env.BETTER_AUTH_SECRET!, chaveManual)
    const resConfirmarTotp = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/verificar', {
        method: 'POST',
        headers: {
          Cookie: cookieDesafio1,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.22',
        },
        body: JSON.stringify({ tipo: 'totp', codigo: codigoTotp }),
      }),
      env,
    )
    expect(resConfirmarTotp.status).toBe(200)
    expect(
      extrairSetCookies(resConfirmarTotp).some((c) => c.toLowerCase().includes('trust_device')),
    ).toBe(false)
    const cookieSessaoTotp = mesclarCookies(cookieDesafio1, resConfirmarTotp)

    const sessoesAposTotp = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesAposTotp).toHaveLength(1)
    expect(sessoesAposTotp[0]?.segundoFatorVerificadoEm).not.toBeNull()

    const resRahzAposTotp = await app.fetch(
      new Request('http://localhost/api/rahz/espacos', { headers: { Cookie: cookieSessaoTotp } }),
      env,
    )
    expect(resRahzAposTotp.status).toBe(200)

    // 3) FLUXO COMPLETO B + CA3: código do e-mail -> código de recuperação -> sessão válida;
    // reutilizar o mesmo código de recuperação na 2ª vez é recusado com 401.
    const codigoRecuperacaoUsado = codigosRecuperacao[0]!
    const resPassoEmail2 = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.23')
    expect(resPassoEmail2.status).toBe(200)
    expect(await resPassoEmail2.json()).toEqual({ segundoFatorPendente: true })
    const cookieDesafio2 = mesclarCookies('', resPassoEmail2)

    const resRecuperacao1 = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/verificar', {
        method: 'POST',
        headers: {
          Cookie: cookieDesafio2,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.23',
        },
        body: JSON.stringify({ tipo: 'recuperacao', codigo: codigoRecuperacaoUsado }),
      }),
      env,
    )
    expect(resRecuperacao1.status).toBe(200)
    const cookieSessaoRec = mesclarCookies(cookieDesafio2, resRecuperacao1)
    const resRahzAposRec = await app.fetch(
      new Request('http://localhost/api/rahz/espacos', { headers: { Cookie: cookieSessaoRec } }),
      env,
    )
    expect(resRahzAposRec.status).toBe(200)

    // Segunda tentativa com o MESMO código de recuperação deve falhar com 401.
    const resPassoEmail3 = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.24')
    expect(resPassoEmail3.status).toBe(200)
    const cookieDesafio3 = mesclarCookies('', resPassoEmail3)

    const resRecuperacaoReuso = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/verificar', {
        method: 'POST',
        headers: {
          Cookie: cookieDesafio3,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.24',
        },
        body: JSON.stringify({ tipo: 'recuperacao', codigo: codigoRecuperacaoUsado }),
      }),
      env,
    )
    expect(resRecuperacaoReuso.status).toBe(401)
  })

  it('CA1 e Ajuste 2: operador sem 2FA fica com segundo_fator_verificado_em nulo, recebe SEGUNDO_FATOR_NECESSARIO em /api/rahz/* e espaços, e nenhuma rota aceita o campo vindo do cliente', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, pedirECapturarCodigo, verificarCodigoEmailHttp } = await prepararAppHttp(banco)

    // Login do operador sem 2FA.
    const resLogin = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.31')
    expect(resLogin.status).toBe(200)
    const cookieOperador = mesclarCookies('', resLogin)

    // Ajuste 2: sessão gravada no banco fica com segundo_fator_verificado_em = NULL.
    const sessoesOp = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesOp).toHaveLength(1)
    expect(sessoesOp[0]?.segundoFatorVerificadoEm).toBeNull()

    // Rotas liberadas: sessão e estado do segundo fator.
    const resSessao = await app.fetch(
      new Request('http://localhost/api/auth/sessao', { headers: { Cookie: cookieOperador } }),
      env,
    )
    expect(resSessao.status).toBe(200)
    expect(await resSessao.json()).toEqual({
      usuario: {
        id: DEMO_IDS.membroAmbos,
        nome: 'Operador Rahz',
        segundoFatorAtivo: false,
        segundoFatorVerificado: false,
        exigeSegundoFator: true,
      },
    })

    const resEstado = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/estado', {
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resEstado.status).toBe(200)
    expect(await resEstado.json()).toEqual({
      ativo: false,
      verificadoNestaSessao: false,
      obrigatorio: true,
      codigosRecuperacaoRestantes: 0,
    })

    // Rotas bloqueadas: /api/rahz/*, /api/espacos, /api/espacos/ativo e rotas de espaço devolvem 403 SEGUNDO_FATOR_NECESSARIO.
    const bloqueadas: Array<[string, string, Record<string, unknown>?]> = [
      ['GET', '/api/rahz/acesso'],
      ['GET', '/api/rahz/espacos'],
      [
        'POST',
        '/api/rahz/espacos',
        { nome: 'Bloqueada', pacoteId: 'artes-marciais', donoEmail: 'dono@demo.example' },
      ],
      ['POST', `/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, { motivo: 'Teste bloqueado' }],
      ['GET', '/api/espacos'],
      ['POST', '/api/espacos/ativo', { espacoId: DEMO_IDS.espacoA }],
      ['GET', '/api/espacos/ativo'],
      ['GET', '/api/hoje'],
      ['GET', '/api/locais'],
    ]
    for (const [metodo, caminho, corpo] of bloqueadas) {
      const res = await app.fetch(
        new Request(`http://localhost${caminho}`, {
          method: metodo,
          headers: {
            Cookie: `${cookieOperador}; espaco_ativo=${DEMO_IDS.espacoA}`,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(corpo ? { body: JSON.stringify(corpo) } : {}),
        }),
        env,
      )
      expect(res.status, `${metodo} ${caminho}`).toBe(403)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code, `${metodo} ${caminho}`).toBe(CODIGO_SEGUNDO_FATOR_NECESSARIO)
    }

    // Membro rahz local (fora de privado.operadores_rahz) também recebe 403 SEGUNDO_FATOR_NECESSARIO na rota de espaço.
    const rahzLocalId = gerarId()
    await banco.db.insert(authUsers).values({
      id: rahzLocalId,
      name: 'Rahz Local',
      email: 'rahz-local-2fa@demo.example',
      emailVerified: true,
    })
    await banco.db.insert(membros).values({
      espacoId: DEMO_IDS.espacoA,
      usuarioId: rahzLocalId,
      nome: 'Rahz Local',
      papel: 'rahz',
    })
    const resLoginLocal = await verificarCodigoEmailHttp('rahz-local-2fa@demo.example', '198.51.100.32')
    expect(resLoginLocal.status).toBe(200)
    const cookieLocal = mesclarCookies('', resLoginLocal)
    const resHojeLocal = await app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: `${cookieLocal}; espaco_ativo=${DEMO_IDS.espacoA}` },
      }),
      env,
    )
    expect(resHojeLocal.status).toBe(403)
    expect((await resHojeLocal.json() as { error: { code: string } }).error.code).toBe(
      CODIGO_SEGUNDO_FATOR_NECESSARIO,
    )

    // Ajuste 2: nenhuma rota aceita segundo_fator_verificado_em nem trustDevice nem method:'otp' vindo do cliente.
    const resIniciarExtra = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/iniciar', {
        method: 'POST',
        headers: { Cookie: cookieOperador, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segundo_fator_verificado_em: '2026-11-28T12:00:00.000Z',
          method: 'otp',
        }),
      }),
      env,
    )
    expect(resIniciarExtra.status).toBe(400)

    const resConfirmarExtra = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/confirmar', {
        method: 'POST',
        headers: {
          Cookie: cookieOperador,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.33',
        },
        body: JSON.stringify({
          codigo: '123456',
          segundo_fator_verificado_em: '2026-11-28T12:00:00.000Z',
          trustDevice: true,
        }),
      }),
      env,
    )
    expect(resConfirmarExtra.status).toBe(400)

    const codigoExtra = await pedirECapturarCodigo(DEMO_EMAILS.membroAmbos, '198.51.100.34')
    const resVerificarExtra = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.34' },
        body: JSON.stringify({
          email: DEMO_EMAILS.membroAmbos,
          codigo: codigoExtra,
          segundoFatorVerificadoEm: '2026-11-28T12:00:00.000Z',
        }),
      }),
      env,
    )
    expect(resVerificarExtra.status).toBe(400)

    const resLogin2faExtra = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/verificar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.34' },
        body: JSON.stringify({
          tipo: 'totp',
          codigo: '123456',
          trustDevice: true,
          segundo_fator_verificado_em: '2026-11-28T12:00:00.000Z',
        }),
      }),
      env,
    )
    expect(resLogin2faExtra.status).toBe(400)

    // Campo continua estritamente nulo no banco após todas as tentativas.
    const sessoesDepois = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesDepois.every((s) => s.segundoFatorVerificadoEm === null)).toBe(true)

    // Operador abre uma 2ª sessão antiga antes de ativar; ao confirmar o 2FA na 1ª, a 2ª é revogada.
    const resLoginSegundoAparelho = await verificarCodigoEmailHttp(
      DEMO_EMAILS.membroAmbos,
      '198.51.100.35',
    )
    const cookieOutroAparelho = mesclarCookies('', resLoginSegundoAparelho)
    const { cookie: cookieVerificado, chaveManual } = await ativarSegundoFatorNaSessaoHttp({
      app,
      env,
      banco,
      cookieSessao: cookieOperador,
      ip: '198.51.100.35',
    })

    const resOutroAparelho = await app.fetch(
      new Request('http://localhost/api/auth/sessao', { headers: { Cookie: cookieOutroAparelho } }),
      env,
    )
    expect(resOutroAparelho.status).toBe(401)

    // Operador NÃO pode desativar o segundo fator (403).
    const codigoAtualOp = await gerarCodigoTotpParaTeste(banco, env.BETTER_AUTH_SECRET!, chaveManual)
    const resDesativarOp = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/desativar', {
        method: 'POST',
        headers: {
          Cookie: cookieVerificado,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.35',
        },
        body: JSON.stringify({ codigo: codigoAtualOp }),
      }),
      env,
    )
    expect(resDesativarOp.status).toBe(403)
  })

  it('CA4, rate limit em auth.limites_login e sanitização do Sentry: dono liga, regenera e desliga 2FA; limite devolve 429; segredos são removidos do Sentry', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, verificarCodigoEmailHttp } = await prepararAppHttp(banco)

    // Dono sem 2FA acessa normalmente o espaço A.
    const resDonoInicial = await verificarCodigoEmailHttp(DEMO_EMAILS.donoA, '198.51.100.41')
    expect(resDonoInicial.status).toBe(200)
    const cookieDono = mesclarCookies('', resDonoInicial)

    const resHojeSem2fa = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDono } }),
      env,
    )
    expect(resHojeSem2fa.status).toBe(200)

    // Dono liga o segundo fator.
    const { cookie: cookieDonoCom2fa, chaveManual } = await ativarSegundoFatorNaSessaoHttp({
      app,
      env,
      banco,
      cookieSessao: cookieDono,
      ip: '198.51.100.41',
    })

    // Próximo login do dono pede o segundo fator.
    const resDonoPassoEmail = await verificarCodigoEmailHttp(DEMO_EMAILS.donoA, '198.51.100.42')
    expect(resDonoPassoEmail.status).toBe(200)
    expect(await resDonoPassoEmail.json()).toEqual({ segundoFatorPendente: true })

    // Dono regenera códigos de recuperação com código TOTP válido.
    const totpDono = await gerarCodigoTotpParaTeste(banco, env.BETTER_AUTH_SECRET!, chaveManual)
    const resRegenerar = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/codigos-recuperacao', {
        method: 'POST',
        headers: {
          Cookie: cookieDonoCom2fa,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.43',
        },
        body: JSON.stringify({ codigo: totpDono }),
      }),
      env,
    )
    expect(resRegenerar.status).toBe(200)
    const novosCodigos = (await resRegenerar.json()) as { codigosRecuperacao: string[] }
    expect(novosCodigos.codigosRecuperacao).toHaveLength(10)

    // Dono desativa o segundo fator e volta a entrar só com código por e-mail.
    const resDesativar = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/desativar', {
        method: 'POST',
        headers: {
          Cookie: cookieDonoCom2fa,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.44',
        },
        body: JSON.stringify({ codigo: totpDono }),
      }),
      env,
    )
    expect(resDesativar.status).toBe(200)

    const resDonoSem2faDeNovo = await verificarCodigoEmailHttp(DEMO_EMAILS.donoA, '198.51.100.45')
    expect(resDonoSem2faDeNovo.status).toBe(200)
    const corpoSem2fa = (await resDonoSem2faDeNovo.json()) as { usuario?: { id: string } }
    expect(corpoSem2fa.usuario?.id).toBe(DEMO_IDS.donoA)

    // Rate limit em auth.limites_login: estourando LIMITE_VERIFICAR_2FA_POR_ESCOPO devolve 429 + Retry-After.
    const resLoginOp = await verificarCodigoEmailHttp(DEMO_EMAILS.operadorSuporte, '198.51.100.51')
    const cookieOp = mesclarCookies('', resLoginOp)
    await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/iniciar', {
        method: 'POST',
        headers: { Cookie: cookieOp, 'CF-Connecting-IP': '198.51.100.51' },
      }),
      env,
    )
    let status429: Response | undefined
    for (let i = 0; i <= LIMITE_VERIFICAR_2FA_POR_ESCOPO; i += 1) {
      const res = await app.fetch(
        new Request('http://localhost/api/auth/segundo-fator/confirmar', {
          method: 'POST',
          headers: {
            Cookie: cookieOp,
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.51',
          },
          body: JSON.stringify({ codigo: '000000' }),
        }),
        env,
      )
      if (res.status === 429) {
        status429 = res
        break
      }
    }
    expect(status429?.status).toBe(429)
    expect(Number(status429?.headers.get('retry-after'))).toBeGreaterThan(0)

    // Confirma que auth.limites_login registrou as chaves com HMAC (nunca o IP ou usuarioId em claro).
    const limites = await banco.db.execute<{ chave: string }>(
      sql`select chave from auth.limites_login`,
    )
    expect(limites.rows.some((r) => r.chave.startsWith('ip:2fa:'))).toBe(true)
    expect(limites.rows.some((r) => r.chave.includes('198.51.100.51'))).toBe(false)
    expect(limites.rows.some((r) => r.chave.includes(DEMO_IDS.operadorSuporte))).toBe(false)

    // Sanitizador do Sentry descarta segredo, totpURI, backupCodes e normaliza as novas rotas.
    const segredoFicticio = 'SECRET' + 'A'.repeat(26)
    const codigoFicticio = 'AAAAA-BBBBB'
    const eventoSanitizado = sanitizarEventoSentry({
      level: 'error',
      message: `otpauth://totp/Rahz?secret=${segredoFicticio}`,
      tags: {
        rota: '/api/auth/segundo-fator/verificar?secret=' + segredoFicticio,
        codigo: CODIGO_SEGUNDO_FATOR_NECESSARIO,
      },
      request: {
        method: 'POST',
        url: `https://app.example/seguranca/segundo-fator?secret=${segredoFicticio}`,
        data: { secret: segredoFicticio, backupCodes: [codigoFicticio], code: '123456' },
      },
      extra: { totpURI: `otpauth://totp/Rahz?secret=${segredoFicticio}`, backupCodes: [codigoFicticio] },
      breadcrumbs: [{ message: codigoFicticio }],
      exception: { values: [{ type: 'Error', value: `secret=${segredoFicticio}` }] },
    })
    const serializado = JSON.stringify(eventoSanitizado)
    expect(serializado).not.toContain(segredoFicticio)
    expect(serializado).not.toContain(codigoFicticio)
    expect(serializado).not.toContain('otpauth://')
    expect(normalizarCaminhoRota('/seguranca/segundo-fator')).toBe('/seguranca/segundo-fator')
    expect(normalizarCaminhoRota('/configuracoes/seguranca')).toBe('/configuracoes/seguranca')
    expect(normalizarCaminhoRota('/api/auth/segundo-fator/verificar')).toBe(
      '/api/auth/segundo-fator/verificar',
    )
  })

  it('recusa confirmação sem carimbar nem apagar sessões quando surge segunda sessão do mesmo usuário entre o antes e o depois, e permite confirmar de novo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, verificarCodigoEmailHttp } = await prepararAppHttp(banco)

    // Operador cria sessão principal (S1) e uma segunda sessão anterior (S_antiga).
    const resLogin1 = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.61')
    expect(resLogin1.status).toBe(200)
    const cookiePrincipal = mesclarCookies('', resLogin1)

    const resLoginAntiga = await verificarCodigoEmailHttp(DEMO_EMAILS.membroAmbos, '198.51.100.62')
    expect(resLoginAntiga.status).toBe(200)

    // Inicia configuração do 2FA na sessão principal.
    const resIniciar = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/iniciar', {
        method: 'POST',
        headers: { Cookie: cookiePrincipal, 'CF-Connecting-IP': '198.51.100.61' },
      }),
      env,
    )
    expect(resIniciar.status).toBe(200)
    const inicio = (await resIniciar.json()) as { chaveManual: string }
    const codigoTotp = await gerarCodigoTotpParaTeste(
      banco,
      env.BETTER_AUTH_SECRET!,
      inicio.chaveManual,
    )

    const headersReq = new Headers({ Cookie: cookiePrincipal })
    const sessaoPrincipal = await comBancoAuthNoBanco(banco.db, (tx) =>
      obterSessaoNoBanco(tx as unknown as TransacaoAuth, {
        segredo: env.BETTER_AUTH_SECRET!,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: headersReq,
      }),
    )
    expect(sessaoPrincipal).not.toBeNull()

    // Simula criação concorrente de uma segunda sessão do mesmo usuário entre sessoesAntes e sessoesDepois.
    const idSessaoConcorrente = gerarId()
    let injetouSessaoConcorrente = false
    const resultadoConcorrente = await comBancoAuthNoBanco(banco.db, (tx) => {
      const txOriginal = tx as unknown as TransacaoAuth
      const txProxy = new Proxy(txOriginal, {
        get(target, prop, receiver) {
          if (prop === 'execute') {
            return async (query: Parameters<TransacaoAuth['execute']>[0]) => {
              if (
                !injetouSessaoConcorrente &&
                JSON.stringify(query).includes('savepoint confirmar_segundo_fator')
              ) {
                injetouSessaoConcorrente = true
                await target.execute(sql`
                  insert into auth.session (id, token, user_id, expires_at, created_at, updated_at)
                  values (
                    ${idSessaoConcorrente}::uuid,
                    ${'tok-concorrente-' + idSessaoConcorrente},
                    ${DEMO_IDS.membroAmbos}::uuid,
                    pg_catalog.now() + interval '1 day',
                    pg_catalog.now(),
                    pg_catalog.now()
                  )
                `)
              }
              return target.execute(query)
            }
          }
          const valor = Reflect.get(target, prop, receiver)
          return typeof valor === 'function' ? valor.bind(target) : valor
        },
      })

      return confirmarSegundoFatorNoBanco(txProxy, {
        segredo: env.BETTER_AUTH_SECRET!,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: headersReq,
        ip: '198.51.100.61',
        sessao: sessaoPrincipal!,
        codigo: codigoTotp,
      })
    })

    expect(injetouSessaoConcorrente).toBe(true)
    expect(resultadoConcorrente).toEqual({ ok: false, tipo: 'SESSAO_CONCORRENTE' })

    // Nenhuma sessão recebe segundo_fator_verificado_em e nenhuma sessão existente é apagada.
    const sessoesAposConflito = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesAposConflito).toHaveLength(3)
    expect(sessoesAposConflito.every((s) => s.segundoFatorVerificadoEm === null)).toBe(true)
    expect(sessoesAposConflito.some((s) => s.id === sessaoPrincipal!.sessaoId)).toBe(true)
    expect(sessoesAposConflito.some((s) => s.id === idSessaoConcorrente)).toBe(true)

    const [usuarioAposConflito] = await banco.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.id, DEMO_IDS.membroAmbos))
    expect(usuarioAposConflito?.twoFactorEnabled).toBe(false)

    // O operador consegue confirmar de novo normalmente na mesma sessão original.
    const codigoNovo = await gerarCodigoTotpParaTeste(
      banco,
      env.BETTER_AUTH_SECRET!,
      inicio.chaveManual,
    )
    const resConfirmarRetry = await app.fetch(
      new Request('http://localhost/api/auth/segundo-fator/confirmar', {
        method: 'POST',
        headers: {
          Cookie: cookiePrincipal,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.61',
        },
        body: JSON.stringify({ codigo: codigoNovo }),
      }),
      env,
    )
    expect(resConfirmarRetry.status).toBe(200)

    const sessoesFinais = await banco.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, DEMO_IDS.membroAmbos))
    expect(sessoesFinais).toHaveLength(1)
    expect(sessoesFinais[0]?.segundoFatorVerificadoEm).not.toBeNull()
    expect(sessoesFinais[0]?.id).not.toBe(idSessaoConcorrente)
  })
})
