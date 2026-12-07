// Helper exclusivo de testes para gerar/confirmar TOTP em tempo de teste (NUC.15).
// Nunca deve ser importado por código de produção em src/ nem incluído no build.
import type { Page } from '@playwright/test'
import {
  comBancoAuthNoBanco,
  criarInstanciaAuth,
  type TransacaoAuth,
} from '../../src/servidor/autenticacao.ts'
import type { Bindings } from '../../src/servidor/bindings.ts'
import type { BancoTeste } from './preparar.ts'

function mesclarSetCookiesNoHeader(cookieAtual: string, resposta: Response): string {
  const mapa = new Map<string, string>()
  for (const parte of cookieAtual.split(';')) {
    const trimmed = parte.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf('=')
    if (idx > 0) mapa.set(trimmed.slice(0, idx), trimmed.slice(idx + 1))
  }
  const setCookies =
    typeof resposta.headers.getSetCookie === 'function'
      ? resposta.headers.getSetCookie()
      : resposta.headers.get('set-cookie')
        ? [resposta.headers.get('set-cookie') as string]
        : []
  for (const header of setCookies) {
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

const ALFABETO_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

// Simula o comportamento de um aplicativo autenticador (RFC 4648): decodifica a chave Base32
// exibida na tela/QR (parâmetro `secret` da URI otpauth://) de volta aos bytes originais.
function decodificarBase32ParaUtf8(entradaBase32: string): string {
  const limpa = entradaBase32.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '')
  let bufferBits = 0
  let bitsNoBuffer = 0
  const bytes: number[] = []
  for (const ch of limpa) {
    const valor = ALFABETO_BASE32.indexOf(ch)
    if (valor < 0) {
      throw new Error('Caractere inválido na chave Base32.')
    }
    bufferBits = (bufferBits << 5) | valor
    bitsNoBuffer += 5
    if (bitsNoBuffer >= 8) {
      bitsNoBuffer -= 8
      bytes.push((bufferBits >>> bitsNoBuffer) & 0xff)
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

export async function gerarCodigoTotpParaTeste(
  banco: BancoTeste,
  segredoAuth: string,
  chaveBase32: string,
): Promise<string> {
  const segredoBruto = decodificarBase32ParaUtf8(chaveBase32)
  return comBancoAuthNoBanco(banco.db, async (tx) => {
    const auth = criarInstanciaAuth({
      tx: tx as unknown as TransacaoAuth,
      segredo: segredoAuth,
      baseURL: 'http://localhost',
      cookieSeguro: false,
    })
    const { code } = await auth.api.generateTOTP({
      body: { secret: segredoBruto },
    })
    return code
  })
}

const chavesPorBanco = new WeakMap<BancoTeste, Map<string, string>>()

function obterMapaChaves(banco: BancoTeste): Map<string, string> {
  let mapa = chavesPorBanco.get(banco)
  if (!mapa) {
    mapa = new Map<string, string>()
    chavesPorBanco.set(banco, mapa)
  }
  return mapa
}

export function registrarChaveSegundoFatorTeste(
  banco: BancoTeste,
  email: string,
  chaveManual: string,
): void {
  obterMapaChaves(banco).set(email.trim().toLowerCase(), chaveManual)
}

export function obterChaveSegundoFatorTeste(banco: BancoTeste, email: string): string | undefined {
  return obterMapaChaves(banco).get(email.trim().toLowerCase())
}

export async function ativarSegundoFatorNaSessaoHttp(opcoes: {
  app: { fetch: (req: Request, env?: Bindings) => Response | Promise<Response> }
  env: Bindings
  banco: BancoTeste
  cookieSessao: string
  origem?: string
  ip?: string
}): Promise<{ cookie: string; chaveManual: string; codigosRecuperacao: string[] }> {
  const origem = opcoes.origem ?? 'http://localhost'
  const ip = opcoes.ip ?? '198.51.100.55'
  const segredo = opcoes.env.BETTER_AUTH_SECRET ?? 'x'.repeat(40)

  const resIniciar = await opcoes.app.fetch(
    new Request(`${origem}/api/auth/segundo-fator/iniciar`, {
      method: 'POST',
      headers: { Cookie: opcoes.cookieSessao, 'CF-Connecting-IP': ip },
    }),
    opcoes.env,
  )
  if (resIniciar.status !== 200) {
    throw new Error(`Falha ao iniciar segundo fator no teste: HTTP ${resIniciar.status}`)
  }
  const inicio = (await resIniciar.json()) as {
    chaveManual: string
    codigosRecuperacao: string[]
  }
  const codigoTotp = await gerarCodigoTotpParaTeste(opcoes.banco, segredo, inicio.chaveManual)

  const resConfirmar = await opcoes.app.fetch(
    new Request(`${origem}/api/auth/segundo-fator/confirmar`, {
      method: 'POST',
      headers: {
        Cookie: opcoes.cookieSessao,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': ip,
      },
      body: JSON.stringify({ codigo: codigoTotp }),
    }),
    opcoes.env,
  )
  if (resConfirmar.status !== 200) {
    throw new Error(`Falha ao confirmar segundo fator no teste: HTTP ${resConfirmar.status}`)
  }

  return {
    cookie: mesclarSetCookiesNoHeader(opcoes.cookieSessao, resConfirmar),
    chaveManual: inicio.chaveManual,
    codigosRecuperacao: inicio.codigosRecuperacao,
  }
}

export async function concluirSegundoFatorNoResultadoHttp(opcoes: {
  app: { fetch: (req: Request, env?: Bindings) => Response | Promise<Response> }
  env: Bindings
  banco: BancoTeste
  email: string
  cookieInicial: string
  segundoFatorPendente?: boolean
  exigeSegundoFator?: boolean
  segundoFatorVerificado?: boolean
  origem?: string
  ip?: string
}): Promise<string> {
  const origem = opcoes.origem ?? 'http://localhost'
  const ip = opcoes.ip ?? '198.51.100.55'
  const segredo = opcoes.env.BETTER_AUTH_SECRET ?? 'x'.repeat(40)
  const emailNorm = opcoes.email.trim().toLowerCase()

  if (opcoes.segundoFatorPendente) {
    const chaveManual = obterChaveSegundoFatorTeste(opcoes.banco, emailNorm)
    if (!chaveManual) {
      throw new Error(`Chave TOTP ausente no cache de teste para ${emailNorm}`)
    }
    const codigoTotp = await gerarCodigoTotpParaTeste(opcoes.banco, segredo, chaveManual)
    const resVerificar2fa = await opcoes.app.fetch(
      new Request(`${origem}/api/auth/segundo-fator/verificar`, {
        method: 'POST',
        headers: {
          Cookie: opcoes.cookieInicial,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify({ tipo: 'totp', codigo: codigoTotp }),
      }),
      opcoes.env,
    )
    if (resVerificar2fa.status !== 200) {
      throw new Error(`Falha ao verificar segundo fator no teste: HTTP ${resVerificar2fa.status}`)
    }
    return mesclarSetCookiesNoHeader(opcoes.cookieInicial, resVerificar2fa)
  }

  if (opcoes.exigeSegundoFator && !opcoes.segundoFatorVerificado) {
    const ativado = await ativarSegundoFatorNaSessaoHttp({
      app: opcoes.app,
      env: opcoes.env,
      banco: opcoes.banco,
      cookieSessao: opcoes.cookieInicial,
      origem,
      ip,
    })
    registrarChaveSegundoFatorTeste(opcoes.banco, emailNorm, ativado.chaveManual)
    return ativado.cookie
  }

  return opcoes.cookieInicial
}

export async function concluirSegundoFatorSeNecessarioHttp(opcoes: {
  app: { fetch: (req: Request, env?: Bindings) => Response | Promise<Response> }
  env: Bindings
  banco: BancoTeste
  email: string
  respostaVerificarCodigo: Response
  origem?: string
  ip?: string
}): Promise<string> {
  const cookieInicial = mesclarSetCookiesNoHeader('', opcoes.respostaVerificarCodigo)
  const corpo = (await opcoes.respostaVerificarCodigo.clone().json()) as {
    segundoFatorPendente?: boolean
    usuario?: {
      exigeSegundoFator?: boolean
      segundoFatorVerificado?: boolean
    }
  }
  return concluirSegundoFatorNoResultadoHttp({
    app: opcoes.app,
    env: opcoes.env,
    banco: opcoes.banco,
    email: opcoes.email,
    cookieInicial,
    segundoFatorPendente: corpo.segundoFatorPendente,
    exigeSegundoFator: corpo.usuario?.exigeSegundoFator,
    segundoFatorVerificado: corpo.usuario?.segundoFatorVerificado,
    origem: opcoes.origem,
    ip: opcoes.ip,
  })
}

export async function ativarSegundoFatorNaSessaoNavegador(
  page: Page,
  banco: BancoTeste,
  segredoAuth: string,
): Promise<{ chaveManual: string; codigosRecuperacao: string[] }> {
  const inicio = await page.evaluate(async () => {
    const res = await fetch('/api/auth/segundo-fator/iniciar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status} ao iniciar 2FA`)
    return (await res.json()) as { chaveManual: string; codigosRecuperacao: string[] }
  })

  const codigoTotp = await gerarCodigoTotpParaTeste(banco, segredoAuth, inicio.chaveManual)

  await page.evaluate(async (codigo) => {
    const res = await fetch('/api/auth/segundo-fator/confirmar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ codigo }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status} ao confirmar 2FA`)
  }, codigoTotp)

  return inicio
}

export async function clicarEntrarEConcluirSegundoFatorNavegador(opcoes: {
  page: Page
  banco: BancoTeste
  segredoAuth: string
  email: string
  destinoAposAtivar?: string
}): Promise<void> {
  const esperaVerificar = opcoes.page.waitForResponse(
    (res) =>
      res.url().includes('/api/auth/verificar-codigo') && res.request().method() === 'POST',
  )
  await opcoes.page.getByRole('button', { name: 'Entrar' }).click()
  const respostaVerificar = await esperaVerificar
  if (!respostaVerificar.ok()) return

  const corpo = (await respostaVerificar.json()) as {
    segundoFatorPendente?: boolean
    usuario?: { exigeSegundoFator?: boolean; segundoFatorVerificado?: boolean }
  }

  if (corpo.segundoFatorPendente) {
    const chaveManual = obterChaveSegundoFatorTeste(opcoes.banco, opcoes.email)
    if (!chaveManual) {
      throw new Error(`Chave TOTP ausente no cache de teste para ${opcoes.email}`)
    }
    const codigoTotp = await gerarCodigoTotpParaTeste(opcoes.banco, opcoes.segredoAuth, chaveManual)
    await opcoes.page.getByLabel('Código do aplicativo').fill(codigoTotp)
    await opcoes.page.getByRole('button', { name: 'Confirmar código' }).click()
    return
  }

  if (corpo.usuario?.exigeSegundoFator && !corpo.usuario?.segundoFatorVerificado) {
    await opcoes.page.waitForURL(/\/seguranca\/segundo-fator$/)
    const ativado = await ativarSegundoFatorNaSessaoNavegador(
      opcoes.page,
      opcoes.banco,
      opcoes.segredoAuth,
    )
    registrarChaveSegundoFatorTeste(opcoes.banco, opcoes.email, ativado.chaveManual)
    const destino = new URL(opcoes.destinoAposAtivar ?? '/hoje', opcoes.page.url()).toString()
    await opcoes.page.goto(destino)
  }
}
