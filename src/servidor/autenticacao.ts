import { betterAuth, type BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { deleteSessionCookie } from 'better-auth/cookies'
import { generateRandomString } from 'better-auth/crypto'
import { emailOTP, twoFactor } from 'better-auth/plugins'
import { eq, sql } from 'drizzle-orm'
import {
  authAccounts,
  authSessions,
  authTwoFactors,
  authUsers,
  authVerifications,
  gerarId,
} from '../blocos/nucleo/index.ts'
import type { EstadoSegundoFatorDto, InicioSegundoFatorDto } from '../lib/segundo-fator.ts'
import { comBanco, type AmbienteBanco, type FabricaClienteBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import {
  ehAmbienteLocalOuTeste,
  gerarHmacHex,
  verificarLimiteSegundoFator,
  verificarLimiteVerificarCodigo,
  type ExecutorLimiteSql,
} from './limites-login.ts'
import type { BancoTransacionavel, TransacaoNodePg } from './transacao.ts'

export const DURACAO_SESSAO_SEGUNDOS = 60 * 60 * 24 * 30 // 30 dias
export const RENOVACAO_SESSAO_SEGUNDOS = 60 * 60 * 24 // 1 dia
export const DURACAO_CODIGO_SEGUNDOS = 60 * 10 // 10 minutos
export const DURACAO_DESAFIO_SEGUNDO_FATOR_SEGUNDOS = 60 * 10 // 10 minutos
export const TENTATIVAS_CODIGO = 5
export const TAMANHO_CODIGO = 6
export const NOME_COOKIE_SEGUNDO_FATOR = 'two_factor'

const ESQUEMA_AUTH_DRIZZLE = {
  user: authUsers,
  session: authSessions,
  account: authAccounts,
  verification: authVerifications,
  twoFactor: authTwoFactors,
} as const

export interface UsuarioSessao {
  id: string
  nome: string
  segundoFatorAtivo?: boolean
  segundoFatorVerificado?: boolean
  exigeSegundoFator?: boolean
}

export interface SessaoAutenticada {
  sessaoId: string
  usuario: UsuarioSessao
  ehOperadorRahz: boolean
  segundoFatorAtivo: boolean
  segundoFatorVerificado: boolean
}

export interface CodigoGerado {
  email: string
  codigo: string
}

export type ResultadoVerificacaoCodigo =
  | { ok: true; segundoFatorPendente: false; usuario: UsuarioSessao; headers: Headers }
  | { ok: true; segundoFatorPendente: true; headers: Headers }
  | { ok: false; tipo: 'RATE_LIMITED'; tentarEmSegundos: number }
  | { ok: false; tipo: 'CODIGO_INVALIDO' }

export type ResultadoInicioSegundoFator =
  | { ok: true; dados: InicioSegundoFatorDto }
  | { ok: false; tipo: 'JA_ATIVO' }

export type ResultadoConfirmarSegundoFator =
  | { ok: true; usuario: UsuarioSessao; headers: Headers }
  | { ok: false; tipo: 'RATE_LIMITED'; tentarEmSegundos: number }
  | { ok: false; tipo: 'NAO_INICIADO' }
  | { ok: false; tipo: 'CODIGO_INVALIDO' }
  | { ok: false; tipo: 'SESSAO_CONCORRENTE' }

export type ResultadoVerificarSegundoFatorLogin =
  | { ok: true; usuario: UsuarioSessao; headers: Headers }
  | { ok: false; tipo: 'RATE_LIMITED'; tentarEmSegundos: number }
  | { ok: false; tipo: 'CONTA_BLOQUEADA' }
  | { ok: false; tipo: 'DESAFIO_EXPIRADO'; headers?: Headers }
  | { ok: false; tipo: 'CODIGO_INVALIDO' }

export type ResultadoRegenerarCodigosRecuperacao =
  | { ok: true; codigosRecuperacao: string[] }
  | { ok: false; tipo: 'RATE_LIMITED'; tentarEmSegundos: number }
  | { ok: false; tipo: 'NAO_ATIVO' }
  | { ok: false; tipo: 'CODIGO_INVALIDO' }

export type ResultadoDesativarSegundoFator =
  | { ok: true; headers: Headers }
  | { ok: false; tipo: 'OPERADOR_OBRIGATORIO' }
  | { ok: false; tipo: 'RATE_LIMITED'; tentarEmSegundos: number }
  | { ok: false; tipo: 'NAO_ATIVO' }
  | { ok: false; tipo: 'CODIGO_INVALIDO' }

export type TransacaoAuth = Pick<TransacaoNodePg, 'select'> & ExecutorLimiteSql

export type ExecutorBancoAuth = <T>(
  env: AmbienteBanco | undefined,
  fn: (tx: TransacaoAuth) => Promise<T>,
) => Promise<T>

export class ErroAutenticacaoConfig extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ErroAutenticacaoConfig'
    this.code = code
  }
}

export function exigirSegredoAuth(env?: Pick<Bindings, 'BETTER_AUTH_SECRET'>): string {
  const segredo = env?.BETTER_AUTH_SECRET?.trim()
  if (!segredo || segredo.length < 32) {
    throw new ErroAutenticacaoConfig('AUTH_SEGREDO_AUSENTE', 'Segredo de autenticação não configurado.')
  }
  return segredo
}

export function ehCookieSeguro(urlTexto: string, ambiente?: string): boolean {
  try {
    const url = new URL(urlTexto)
    const hostLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (url.protocol === 'http:' && hostLocal && ehAmbienteLocalOuTeste(ambiente)) {
      return false
    }
  } catch {
    return true
  }
  return true
}

export async function comBancoAuthNoBanco<Tx extends ExecutorLimiteSql, T>(
  db: BancoTransacionavel<Tx>,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_auth`)
    return fn(tx)
  })
}

export async function comBancoAuth<T>(
  env: AmbienteBanco | undefined,
  fn: (tx: TransacaoAuth) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  return comBanco(
    env,
    (db) => comBancoAuthNoBanco(db, (tx) => fn(tx as unknown as TransacaoAuth)),
    criarCliente,
  )
}

function extrairCodigoErroBetterAuth(erro: unknown): string {
  if (!erro || typeof erro !== 'object') return ''
  const corpo = 'body' in erro && erro.body && typeof erro.body === 'object'
    ? (erro.body as { code?: unknown })
    : undefined
  if (typeof corpo?.code === 'string') return corpo.code
  if ('code' in erro && typeof (erro as { code?: unknown }).code === 'string') {
    return (erro as { code: string }).code
  }
  return ''
}

function extrairChaveManualTotp(totpURI: string): string {
  try {
    return new URL(totpURI).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}

function extrairSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  if (typeof getSetCookie === 'function') {
    return getSetCookie.call(headers)
  }
  const unico = headers.get('set-cookie')
  return unico ? [unico] : []
}

function limparCookiesSessaoPendente(headers: Headers): Headers {
  const limpos = new Headers()
  for (const cookie of extrairSetCookies(headers)) {
    const [par = '', ...atributos] = cookie.split(';')
    const [nomeBruto = '', valorBruto = ''] = par.split('=')
    const nome = nomeBruto.trim().toLowerCase()
    const valor = valorBruto.trim()
    const ehExpiracao = atributos.some((a) => a.trim().toLowerCase() === 'max-age=0') || valor === ''
    if (nome.includes('session_token') && !ehExpiracao) {
      continue
    }
    limpos.append('Set-Cookie', cookie)
  }
  return limpos
}

function extrairCookieSessaoDeSetCookies(headers: Headers): string | null {
  for (const cookie of extrairSetCookies(headers)) {
    const [par = '', ...atributos] = cookie.split(';')
    const idx = par.indexOf('=')
    if (idx <= 0) continue
    const nome = par.slice(0, idx).trim()
    const valor = par.slice(idx + 1).trim()
    const ehExpiracao =
      atributos.some((a) => a.trim().toLowerCase() === 'max-age=0') || valor === ''
    if (ehExpiracao) continue
    if (
      nome === 'better-auth.session_token' ||
      nome === '__Secure-better-auth.session_token'
    ) {
      return `${nome}=${valor}`
    }
  }
  return null
}

export function extrairEscopoCookieDesafioSegundoFator(headers: Headers): string | null {
  const bruto = headers.get('cookie')
  if (!bruto) return null
  for (const parte of bruto.split(';')) {
    const idx = parte.indexOf('=')
    if (idx <= 0) continue
    const nome = parte.slice(0, idx).trim()
    if (
      nome === `better-auth.${NOME_COOKIE_SEGUNDO_FATOR}` ||
      nome === `__Secure-better-auth.${NOME_COOKIE_SEGUNDO_FATOR}`
    ) {
      const valor = parte.slice(idx + 1).trim()
      return valor || null
    }
  }
  return null
}

// Contorno local para Better Auth 1.7.26: o hook nativo do plugin twoFactor só intercepta
// signInPaths (/sign-in/email, /sign-in/username e /sign-in/phone-number em
// node_modules/better-auth/dist/plugins/two-factor/index.mjs), ignorando /sign-in/email-otp.
// Usa exclusivamente utilitários públicos do better-auth (createAuthMiddleware,
// deleteSessionCookie, generateRandomString, createAuthCookie, setSignedCookie e internalAdapter),
// sem copiar criptografia. Se uma atualização futura passar a interceptar /sign-in/email-otp,
// ctx.context.newSession já chegará nulo e este gancho não duplicará o desafio.
function interceptarEmailOtpComSegundoFator(): BetterAuthPlugin {
  return {
    id: 'interceptar-email-otp-segundo-fator',
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === '/sign-in/email-otp',
          handler: createAuthMiddleware(async (ctx) => {
            const novaSessao = ctx.context.newSession
            if (!novaSessao) {
              return
            }
            const usuario = novaSessao.user as typeof novaSessao.user & { twoFactorEnabled?: boolean }
            if (usuario.twoFactorEnabled !== true) {
              return
            }

            const registro = (await ctx.context.adapter.findOne({
              model: 'twoFactor',
              where: [{ field: 'userId', value: usuario.id }],
            })) as { verified?: boolean } | null

            if (!registro || registro.verified === false) {
              return
            }

            deleteSessionCookie(ctx, true)
            await ctx.context.internalAdapter.deleteSession(novaSessao.session.token)
            ctx.context.setNewSession(null)

            const cookie = ctx.context.createAuthCookie(NOME_COOKIE_SEGUNDO_FATOR, {
              maxAge: DURACAO_DESAFIO_SEGUNDO_FATOR_SEGUNDOS,
            })
            const identificador = `2fa-${generateRandomString(20)}`
            const expiraEm = new Date(Date.now() + DURACAO_DESAFIO_SEGUNDO_FATOR_SEGUNDOS * 1000)

            await ctx.context.internalAdapter.createVerificationValue({
              value: usuario.id,
              identifier: identificador,
              expiresAt: expiraEm,
            })
            await ctx.context.internalAdapter.createVerificationValue({
              value: '0',
              identifier: `2fa-attempts-${identificador}`,
              expiresAt: expiraEm,
            })
            await ctx.setSignedCookie(cookie.name, identificador, ctx.context.secret, cookie.attributes)

            return ctx.json({
              twoFactorRedirect: true,
              twoFactorMethods: ['totp'],
            })
          }),
        },
      ],
    },
  }
}

export function criarInstanciaAuth(opcoes: {
  tx: TransacaoAuth
  segredo: string
  baseURL: string
  cookieSeguro: boolean
  aoGerarCodigo?: (dados: CodigoGerado) => void
  incluirInterceptadorEmailOtp?: boolean
}) {
  const plugins = [
    emailOTP({
      otpLength: TAMANHO_CODIGO,
      expiresIn: DURACAO_CODIGO_SEGUNDOS,
      allowedAttempts: TENTATIVAS_CODIGO,
      disableSignUp: true,
      storeOTP: {
        hash: (otp) => gerarHmacHex(opcoes.segredo, `otp:${otp}`),
      },
      sendVerificationOTP: async ({ email, otp, type }) => {
        if (type === 'sign-in') {
          opcoes.aoGerarCodigo?.({ email, codigo: otp })
        }
      },
    }),
    twoFactor({
      issuer: 'Rahz Escola',
      allowPasswordless: true,
      skipVerificationOnEnable: false,
      totpOptions: {
        digits: TAMANHO_CODIGO,
        period: 30,
      },
      backupCodeOptions: {
        amount: 10,
        length: 10,
        storeBackupCodes: 'encrypted',
      },
      twoFactorCookieMaxAge: DURACAO_DESAFIO_SEGUNDO_FATOR_SEGUNDOS,
      accountLockout: {
        enabled: true,
        maxFailedAttempts: 10,
        durationSeconds: 900,
      },
    }),
    ...(opcoes.incluirInterceptadorEmailOtp === false ? [] : [interceptarEmailOtpComSegundoFator()]),
  ]

  return betterAuth({
    appName: 'Rahz Escola',
    baseURL: opcoes.baseURL,
    basePath: '/api/auth',
    secret: opcoes.segredo,
    trustedOrigins: [opcoes.baseURL],
    database: drizzleAdapter(opcoes.tx as unknown as Record<string, unknown>, {
      provider: 'pg',
      schema: ESQUEMA_AUTH_DRIZZLE,
      transaction: false,
    }),
    emailAndPassword: {
      enabled: false,
    },
    rateLimit: {
      enabled: false,
    },
    session: {
      expiresIn: DURACAO_SESSAO_SEGUNDOS,
      updateAge: RENOVACAO_SESSAO_SEGUNDOS,
    },
    advanced: {
      database: {
        generateId: () => gerarId(),
      },
      useSecureCookies: opcoes.cookieSeguro,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: opcoes.cookieSeguro,
      },
      ipAddress: {
        ipAddressHeaders: ['cf-connecting-ip'],
      },
    },
    plugins,
  })
}

export async function usuarioTemVinculoMembro(
  tx: ExecutorLimiteSql,
  usuarioId: string,
): Promise<boolean> {
  const resultado = (await tx.execute(
    sql`select privado.usuario_e_membro(${usuarioId}::uuid) as ok`,
  )) as { rows: Array<{ ok: boolean }> }
  return resultado.rows[0]?.ok === true
}

export async function usuarioEhOperadorRahzAuth(
  tx: ExecutorLimiteSql,
  usuarioId: string,
): Promise<boolean> {
  const resultado = (await tx.execute(
    sql`select privado.usuario_e_operador_rahz(${usuarioId}::uuid) as ok`,
  )) as { rows: Array<{ ok: boolean }> }
  return resultado.rows[0]?.ok === true
}

export async function buscarUsuarioMembroPorEmail(
  tx: TransacaoAuth,
  email: string,
): Promise<{ id: string; nome: string; email: string } | null> {
  const emailNormalizado = email.trim().toLowerCase()
  const encontrados = await tx
    .select({
      id: authUsers.id,
      nome: authUsers.name,
      email: authUsers.email,
      ehMembro: sql<boolean>`privado.usuario_e_membro(${authUsers.id})`,
    })
    .from(authUsers)
    .where(eq(authUsers.email, emailNormalizado))
    .limit(1)

  const usuario = encontrados[0]
  if (!usuario || usuario.ehMembro !== true) {
    return null
  }

  return {
    id: usuario.id,
    nome: usuario.nome,
    email: usuario.email,
  }
}

export async function prepararCodigoParaMembro(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    email: string
  },
): Promise<CodigoGerado | null> {
  const usuario = await buscarUsuarioMembroPorEmail(tx, opcoes.email)
  if (!usuario) {
    return null
  }

  let codigoCapturado: CodigoGerado | null = null
  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
    aoGerarCodigo: (dados) => {
      codigoCapturado = dados
    },
  })

  await auth.api.sendVerificationOTP({
    body: { email: usuario.email, type: 'sign-in' },
    headers: opcoes.headers,
  })

  return codigoCapturado
}

export async function verificarCodigoNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    ip: string
    email: string
    codigo: string
    agora?: Date
  },
): Promise<ResultadoVerificacaoCodigo> {
  const limite = await verificarLimiteVerificarCodigo(tx, {
    segredo: opcoes.segredo,
    ip: opcoes.ip,
    agora: opcoes.agora,
  })
  if (!limite.permitido) {
    return { ok: false, tipo: 'RATE_LIMITED', tentarEmSegundos: limite.tentarEmSegundos }
  }

  const usuario = await buscarUsuarioMembroPorEmail(tx, opcoes.email)
  if (!usuario) {
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }

  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  try {
    const resultado = await auth.api.signInEmailOTP({
      body: { email: usuario.email, otp: opcoes.codigo },
      headers: opcoes.headers,
      returnHeaders: true,
    })

    const respostaBruta = resultado.response as {
      twoFactorRedirect?: boolean
      user?: { id: string; name: string }
    }
    if (respostaBruta.twoFactorRedirect === true || !respostaBruta.user?.id) {
      return {
        ok: true,
        segundoFatorPendente: true,
        headers: limparCookiesSessaoPendente(resultado.headers),
      }
    }

    const ehOperador = await usuarioEhOperadorRahzAuth(tx, respostaBruta.user.id)

    return {
      ok: true,
      segundoFatorPendente: false,
      usuario: {
        id: respostaBruta.user.id,
        nome: respostaBruta.user.name,
        segundoFatorAtivo: false,
        segundoFatorVerificado: false,
        exigeSegundoFator: ehOperador,
      },
      headers: resultado.headers,
    }
  } catch {
    // Mantém a transação comitada para preservar a contagem de tentativas do código e do IP.
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }
}

export async function obterSessaoNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
  },
): Promise<SessaoAutenticada | null> {
  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  const sessao = await auth.api.getSession({ headers: opcoes.headers })
  if (!sessao?.user?.id || !sessao?.session?.id) {
    return null
  }

  const consulta = (await tx.execute(sql`
    select
      privado.usuario_e_membro(u.id) as eh_membro,
      privado.usuario_e_operador_rahz(u.id) as eh_operador,
      u.two_factor_enabled as segundo_fator_ativo,
      (s.segundo_fator_verificado_em is not null) as segundo_fator_verificado
    from auth."user" u
    join auth.session s on s.user_id = u.id
    where s.id = ${sessao.session.id}::uuid
      and u.id = ${sessao.user.id}::uuid
    limit 1
  `)) as {
    rows: Array<{
      eh_membro: boolean
      eh_operador: boolean
      segundo_fator_ativo: boolean
      segundo_fator_verificado: boolean
    }>
  }

  const linha = consulta.rows[0]
  if (!linha || linha.eh_membro !== true) {
    return null
  }

  const ehOperadorRahz = linha.eh_operador === true
  const segundoFatorAtivo = linha.segundo_fator_ativo === true
  const segundoFatorVerificado = linha.segundo_fator_verificado === true

  return {
    sessaoId: sessao.session.id,
    ehOperadorRahz,
    segundoFatorAtivo,
    segundoFatorVerificado,
    usuario: {
      id: sessao.user.id,
      nome: sessao.user.name,
      segundoFatorAtivo,
      segundoFatorVerificado,
      exigeSegundoFator: ehOperadorRahz,
    },
  }
}

export async function encerrarSessaoNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
  },
): Promise<{ headers: Headers }> {
  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  const resultado = await auth.api.signOut({
    headers: opcoes.headers,
    returnHeaders: true,
  })

  return { headers: resultado.headers }
}

export async function obterEstadoSegundoFatorNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    sessao: SessaoAutenticada
  },
): Promise<EstadoSegundoFatorDto> {
  let codigosRecuperacaoRestantes = 0
  if (opcoes.sessao.segundoFatorAtivo) {
    const auth = criarInstanciaAuth({
      tx,
      segredo: opcoes.segredo,
      baseURL: opcoes.baseURL,
      cookieSeguro: opcoes.cookieSeguro,
    })
    try {
      const visao = await auth.api.viewBackupCodes({
        body: { userId: opcoes.sessao.usuario.id },
      })
      codigosRecuperacaoRestantes = Array.isArray(visao?.backupCodes) ? visao.backupCodes.length : 0
    } catch {
      codigosRecuperacaoRestantes = 0
    }
  }

  return {
    ativo: opcoes.sessao.segundoFatorAtivo,
    verificadoNestaSessao: opcoes.sessao.segundoFatorVerificado,
    obrigatorio: opcoes.sessao.ehOperadorRahz,
    codigosRecuperacaoRestantes,
  }
}

export async function iniciarSegundoFatorNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
  },
): Promise<ResultadoInicioSegundoFator> {
  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  try {
    const resposta = await auth.api.enableTwoFactor({
      body: { method: 'totp' },
      headers: opcoes.headers,
    })
    const dadosTotp = resposta as { totpURI?: string; backupCodes?: string[] }
    const totpURI = String(dadosTotp.totpURI ?? '')
    const codigosRecuperacao = Array.isArray(dadosTotp.backupCodes) ? dadosTotp.backupCodes : []
    return {
      ok: true,
      dados: {
        totpURI,
        chaveManual: extrairChaveManualTotp(totpURI),
        codigosRecuperacao,
      },
    }
  } catch (erro) {
    if (extrairCodigoErroBetterAuth(erro) === 'TOTP_ALREADY_ENABLED') {
      return { ok: false, tipo: 'JA_ATIVO' }
    }
    throw erro
  }
}

export async function confirmarSegundoFatorNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    ip: string
    sessao: SessaoAutenticada
    codigo: string
    agora?: Date
  },
): Promise<ResultadoConfirmarSegundoFator> {
  const limite = await verificarLimiteSegundoFator(tx, {
    segredo: opcoes.segredo,
    ip: opcoes.ip,
    escopo: opcoes.sessao.usuario.id,
    agora: opcoes.agora,
  })
  if (!limite.permitido) {
    return { ok: false, tipo: 'RATE_LIMITED', tentarEmSegundos: limite.tentarEmSegundos }
  }

  const sessoesAntes = (await tx.execute(sql`
    select id::text as id
    from auth.session
    where user_id = ${opcoes.sessao.usuario.id}::uuid
  `)) as { rows: Array<{ id: string }> }
  const idsAntes = new Set(sessoesAntes.rows.map((r) => r.id))

  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  await tx.execute(sql`savepoint confirmar_segundo_fator`)

  try {
    const resultado = await auth.api.verifyTOTP({
      body: { code: opcoes.codigo, trustDevice: false },
      headers: opcoes.headers,
      returnHeaders: true,
    })

    // Better Auth 1.7.26 rotaciona a sessão na 1ª confirmação e devolve o token antigo em response.token.
    // Validamos tanto a diferença entre sessoesAntes e sessoesDepois quanto o token do Set-Cookie
    // devolvido em resultado.headers (via auth.api.getSession). Se aparecer mais de uma sessão nova,
    // revertemos o savepoint sem carimbar nem apagar outras sessões para o operador confirmar de novo.
    const sessoesDepois = (await tx.execute(sql`
      select id::text as id
      from auth.session
      where user_id = ${opcoes.sessao.usuario.id}::uuid
    `)) as { rows: Array<{ id: string }> }

    const novasSessoes = sessoesDepois.rows.filter((r) => !idsAntes.has(r.id))
    if (novasSessoes.length > 1) {
      await tx.execute(sql`rollback to savepoint confirmar_segundo_fator`)
      await tx.execute(sql`release savepoint confirmar_segundo_fator`)
      return { ok: false, tipo: 'SESSAO_CONCORRENTE' }
    }

    let sessaoDoCookieId: string | null = null
    const cookieSessaoNovo = extrairCookieSessaoDeSetCookies(resultado.headers)
    if (cookieSessaoNovo) {
      const headersNovaSessao = new Headers()
      headersNovaSessao.set('cookie', cookieSessaoNovo)
      const sessaoNova = await auth.api.getSession({ headers: headersNovaSessao })
      if (sessaoNova?.user?.id === opcoes.sessao.usuario.id && sessaoNova?.session?.id) {
        sessaoDoCookieId = sessaoNova.session.id
      }
    }

    let sessaoAlvoId: string | null = null
    if (novasSessoes.length === 1) {
      const unicaNovaId = novasSessoes[0]!.id
      if (sessaoDoCookieId && sessaoDoCookieId !== unicaNovaId) {
        await tx.execute(sql`rollback to savepoint confirmar_segundo_fator`)
        await tx.execute(sql`release savepoint confirmar_segundo_fator`)
        return { ok: false, tipo: 'SESSAO_CONCORRENTE' }
      }
      sessaoAlvoId = sessaoDoCookieId ?? unicaNovaId
    } else {
      const atualPresente = sessoesDepois.rows.some((r) => r.id === opcoes.sessao.sessaoId)
      if (!atualPresente || (sessaoDoCookieId && sessaoDoCookieId !== opcoes.sessao.sessaoId)) {
        await tx.execute(sql`rollback to savepoint confirmar_segundo_fator`)
        await tx.execute(sql`release savepoint confirmar_segundo_fator`)
        return { ok: false, tipo: 'SESSAO_CONCORRENTE' }
      }
      sessaoAlvoId = opcoes.sessao.sessaoId
    }

    await tx.execute(sql`
      update auth.session
      set segundo_fator_verificado_em = pg_catalog.now()
      where id = ${sessaoAlvoId}::uuid
        and user_id = ${opcoes.sessao.usuario.id}::uuid
    `)

    // Revoga sessões antigas do mesmo usuário que não passaram pelo segundo fator.
    await tx.execute(sql`
      delete from auth.session
      where user_id = ${opcoes.sessao.usuario.id}::uuid
        and id <> ${sessaoAlvoId}::uuid
    `)

    await tx.execute(sql`release savepoint confirmar_segundo_fator`)

    return {
      ok: true,
      usuario: {
        id: opcoes.sessao.usuario.id,
        nome: opcoes.sessao.usuario.nome,
        segundoFatorAtivo: true,
        segundoFatorVerificado: true,
        exigeSegundoFator: opcoes.sessao.ehOperadorRahz,
      },
      headers: resultado.headers,
    }
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint confirmar_segundo_fator`)
    await tx.execute(sql`release savepoint confirmar_segundo_fator`)
    const codigoErro = extrairCodigoErroBetterAuth(erro)
    if (codigoErro === 'TOTP_NOT_ENABLED' || codigoErro === 'TWO_FACTOR_NOT_ENABLED') {
      return { ok: false, tipo: 'NAO_INICIADO' }
    }
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }
}

export async function verificarSegundoFatorLoginNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    ip: string
    tipo: 'totp' | 'recuperacao'
    codigo: string
    agora?: Date
  },
): Promise<ResultadoVerificarSegundoFatorLogin> {
  const escopoCookie = extrairEscopoCookieDesafioSegundoFator(opcoes.headers)
  const limite = await verificarLimiteSegundoFator(tx, {
    segredo: opcoes.segredo,
    ip: opcoes.ip,
    escopo: escopoCookie,
    agora: opcoes.agora,
  })
  if (!limite.permitido) {
    return { ok: false, tipo: 'RATE_LIMITED', tentarEmSegundos: limite.tentarEmSegundos }
  }

  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  try {
    const resultado =
      opcoes.tipo === 'totp'
        ? await auth.api.verifyTOTP({
            body: { code: opcoes.codigo, trustDevice: false },
            headers: opcoes.headers,
            returnHeaders: true,
          })
        : await auth.api.verifyBackupCode({
            body: { code: opcoes.codigo, trustDevice: false },
            headers: opcoes.headers,
            returnHeaders: true,
          })

    const respostaBruta = resultado.response as {
      token?: string
      user?: { id?: string; name?: string }
    }
    const tokenSessao = respostaBruta.token
    const usuarioId = respostaBruta.user?.id
    const usuarioNome = respostaBruta.user?.name ?? ''

    if (!tokenSessao || !usuarioId) {
      return { ok: false, tipo: 'DESAFIO_EXPIRADO' }
    }

    await tx.execute(sql`
      update auth.session
      set segundo_fator_verificado_em = pg_catalog.now()
      where token = ${tokenSessao}
        and user_id = ${usuarioId}::uuid
    `)

    const ehOperador = await usuarioEhOperadorRahzAuth(tx, usuarioId)

    return {
      ok: true,
      usuario: {
        id: usuarioId,
        nome: usuarioNome,
        segundoFatorAtivo: true,
        segundoFatorVerificado: true,
        exigeSegundoFator: ehOperador,
      },
      headers: resultado.headers,
    }
  } catch (erro) {
    const codigoErro = extrairCodigoErroBetterAuth(erro)
    if (codigoErro === 'ACCOUNT_TEMPORARILY_LOCKED') {
      return { ok: false, tipo: 'CONTA_BLOQUEADA' }
    }
    if (
      codigoErro === 'INVALID_TWO_FACTOR_COOKIE' ||
      codigoErro === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE'
    ) {
      return { ok: false, tipo: 'DESAFIO_EXPIRADO' }
    }
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }
}

export async function regenerarCodigosRecuperacaoNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    ip: string
    sessao: SessaoAutenticada
    codigo: string
    agora?: Date
  },
): Promise<ResultadoRegenerarCodigosRecuperacao> {
  if (!opcoes.sessao.segundoFatorAtivo) {
    return { ok: false, tipo: 'NAO_ATIVO' }
  }

  const limite = await verificarLimiteSegundoFator(tx, {
    segredo: opcoes.segredo,
    ip: opcoes.ip,
    escopo: opcoes.sessao.usuario.id,
    agora: opcoes.agora,
  })
  if (!limite.permitido) {
    return { ok: false, tipo: 'RATE_LIMITED', tentarEmSegundos: limite.tentarEmSegundos }
  }

  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  try {
    await auth.api.verifyTOTP({
      body: { code: opcoes.codigo, trustDevice: false },
      headers: opcoes.headers,
    })
  } catch {
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }

  const gerados = await auth.api.generateBackupCodes({
    body: {},
    headers: opcoes.headers,
  })
  return {
    ok: true,
    codigosRecuperacao: Array.isArray(gerados?.backupCodes) ? gerados.backupCodes : [],
  }
}

export async function desativarSegundoFatorNoBanco(
  tx: TransacaoAuth,
  opcoes: {
    segredo: string
    baseURL: string
    cookieSeguro: boolean
    headers: Headers
    ip: string
    sessao: SessaoAutenticada
    codigo: string
    agora?: Date
  },
): Promise<ResultadoDesativarSegundoFator> {
  if (opcoes.sessao.ehOperadorRahz) {
    return { ok: false, tipo: 'OPERADOR_OBRIGATORIO' }
  }
  if (!opcoes.sessao.segundoFatorAtivo) {
    return { ok: false, tipo: 'NAO_ATIVO' }
  }

  const limite = await verificarLimiteSegundoFator(tx, {
    segredo: opcoes.segredo,
    ip: opcoes.ip,
    escopo: opcoes.sessao.usuario.id,
    agora: opcoes.agora,
  })
  if (!limite.permitido) {
    return { ok: false, tipo: 'RATE_LIMITED', tentarEmSegundos: limite.tentarEmSegundos }
  }

  const auth = criarInstanciaAuth({
    tx,
    segredo: opcoes.segredo,
    baseURL: opcoes.baseURL,
    cookieSeguro: opcoes.cookieSeguro,
  })

  try {
    await auth.api.verifyTOTP({
      body: { code: opcoes.codigo, trustDevice: false },
      headers: opcoes.headers,
    })
  } catch {
    return { ok: false, tipo: 'CODIGO_INVALIDO' }
  }

  const resultado = await auth.api.disableTwoFactor({
    body: {},
    headers: opcoes.headers,
    returnHeaders: true,
  })

  return { ok: true, headers: resultado.headers }
}
