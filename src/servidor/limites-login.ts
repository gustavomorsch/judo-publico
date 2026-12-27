import { sql } from 'drizzle-orm'
import type { ExecutorSql } from './transacao.ts'

export const JANELA_LIMITE_SEGUNDOS = 3600
export const LIMITE_PEDIR_POR_IP = 20
export const LIMITE_PEDIR_POR_EMAIL = 5
export const LIMITE_VERIFICAR_POR_IP = 20
export const LIMITE_VERIFICAR_2FA_POR_IP = 20
export const LIMITE_VERIFICAR_2FA_POR_ESCOPO = 10
export const LIMITE_ENVIO_DEMO_POR_USUARIO = 10

export type ExecutorLimiteSql = ExecutorSql

export interface ResultadoLimiteLogin {
  permitido: boolean
  tentarEmSegundos: number
}

const codificadorTexto = new TextEncoder()

export function ehAmbienteLocalOuTeste(ambiente?: string): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export function resolverIpLogin(headers: Headers, ambiente?: string): string | null {
  const ip = headers.get('cf-connecting-ip')?.trim()
  if (ip && ip.length <= 128) {
    return ip
  }
  if (ehAmbienteLocalOuTeste(ambiente)) {
    return 'local'
  }
  return null
}

export async function gerarHmacHex(segredo: string, entrada: string): Promise<string> {
  const chave = await crypto.subtle.importKey(
    'raw',
    codificadorTexto.encode(segredo),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const assinatura = await crypto.subtle.sign('HMAC', chave, codificadorTexto.encode(entrada))
  return Array.from(new Uint8Array(assinatura), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function consumirLimiteLogin(
  tx: ExecutorLimiteSql,
  opcoes: { chave: string; limite: number; agora?: Date },
): Promise<ResultadoLimiteLogin> {
  const agora = opcoes.agora ?? new Date()
  const agoraIso = agora.toISOString()

  // Remove outras contagens expiradas e aplica o incremento atômico em uma única ida ao banco.
  const resultado = (await tx.execute(sql`
    with limpeza as (
      delete from auth.limites_login
      where janela_inicio <= (${agoraIso}::timestamptz - interval '1 hour')
        and chave <> ${opcoes.chave}
    )
    insert into auth.limites_login (chave, contagem, janela_inicio)
    values (${opcoes.chave}, 1, ${agoraIso}::timestamptz)
    on conflict (chave) do update
    set
      contagem = case
        when auth.limites_login.janela_inicio <= (${agoraIso}::timestamptz - interval '1 hour') then 1
        else auth.limites_login.contagem + 1
      end,
      janela_inicio = case
        when auth.limites_login.janela_inicio <= (${agoraIso}::timestamptz - interval '1 hour') then ${agoraIso}::timestamptz
        else auth.limites_login.janela_inicio
      end
    returning contagem, janela_inicio
  `)) as { rows: Array<{ contagem: number | string; janela_inicio: Date | string }> }

  const linha = resultado.rows[0]
  const contagem = Number(linha?.contagem ?? 1)
  const janelaInicio = linha?.janela_inicio instanceof Date
    ? linha.janela_inicio
    : new Date(String(linha?.janela_inicio ?? agoraIso))

  if (contagem > opcoes.limite) {
    const fimJanelaMs = janelaInicio.getTime() + JANELA_LIMITE_SEGUNDOS * 1000
    const tentarEmSegundos = Math.max(1, Math.ceil((fimJanelaMs - agora.getTime()) / 1000))
    return { permitido: false, tentarEmSegundos }
  }

  return { permitido: true, tentarEmSegundos: 0 }
}

export async function verificarLimitesPedirCodigo(
  tx: ExecutorLimiteSql,
  opcoes: { segredo: string; ip: string; email: string; agora?: Date },
): Promise<ResultadoLimiteLogin> {
  const chaveIp = `ip:pedir:${await gerarHmacHex(opcoes.segredo, opcoes.ip)}`
  const limiteIp = await consumirLimiteLogin(tx, {
    chave: chaveIp,
    limite: LIMITE_PEDIR_POR_IP,
    agora: opcoes.agora,
  })
  if (!limiteIp.permitido) {
    return limiteIp
  }

  const chaveEmail = `email:pedir:${await gerarHmacHex(opcoes.segredo, opcoes.email.trim().toLowerCase())}`
  return consumirLimiteLogin(tx, {
    chave: chaveEmail,
    limite: LIMITE_PEDIR_POR_EMAIL,
    agora: opcoes.agora,
  })
}

// Rota de demonstração do envio pela API (COM.4): manda mensagem de verdade.
export async function verificarLimiteEnvioDemo(
  tx: ExecutorLimiteSql,
  opcoes: { segredo: string; usuarioId: string; agora?: Date },
): Promise<ResultadoLimiteLogin> {
  return consumirLimiteLogin(tx, {
    chave: `usuario:envio_demo:${await gerarHmacHex(opcoes.segredo, opcoes.usuarioId)}`,
    limite: LIMITE_ENVIO_DEMO_POR_USUARIO,
    agora: opcoes.agora,
  })
}

export async function verificarLimiteVerificarCodigo(
  tx: ExecutorLimiteSql,
  opcoes: { segredo: string; ip: string; agora?: Date },
): Promise<ResultadoLimiteLogin> {
  const chaveIp = `ip:verificar:${await gerarHmacHex(opcoes.segredo, opcoes.ip)}`
  return consumirLimiteLogin(tx, {
    chave: chaveIp,
    limite: LIMITE_VERIFICAR_POR_IP,
    agora: opcoes.agora,
  })
}

export async function verificarLimiteSegundoFator(
  tx: ExecutorLimiteSql,
  opcoes: { segredo: string; ip: string; escopo?: string | null; agora?: Date },
): Promise<ResultadoLimiteLogin> {
  const chaveIp = `ip:2fa:${await gerarHmacHex(opcoes.segredo, opcoes.ip)}`
  const limiteIp = await consumirLimiteLogin(tx, {
    chave: chaveIp,
    limite: LIMITE_VERIFICAR_2FA_POR_IP,
    agora: opcoes.agora,
  })
  if (!limiteIp.permitido) {
    return limiteIp
  }

  const escopoLimpo = opcoes.escopo?.trim()
  if (!escopoLimpo) {
    return limiteIp
  }

  const chaveEscopo = `escopo:2fa:${await gerarHmacHex(opcoes.segredo, escopoLimpo)}`
  return consumirLimiteLogin(tx, {
    chave: chaveEscopo,
    limite: LIMITE_VERIFICAR_2FA_POR_ESCOPO,
    agora: opcoes.agora,
  })
}
