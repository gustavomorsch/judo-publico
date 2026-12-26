// Separado de webhooks.ts para as origens dos blocos usarem sem ciclo de import.
const PADRAO_ASSINATURA_HEX = /^(?:sha256=)?([0-9a-f]{64})$/i

export function bytesParaHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hexParaBytes(hex: string): Uint8Array {
  const saida = new Uint8Array(hex.length / 2)
  for (let i = 0; i < saida.length; i += 1) {
    saida[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return saida
}

async function importarChaveHmac(
  segredo: string,
  usos: ReadonlyArray<'sign' | 'verify'>,
): Promise<CryptoKey> {
  const bytesSegredo = new TextEncoder().encode(segredo)
  return crypto.subtle.importKey(
    'raw',
    bytesSegredo,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [...usos],
  )
}

function copiarBytesParaBuffer(bytes: Uint8Array): ArrayBuffer {
  const copia = new Uint8Array(bytes.byteLength)
  copia.set(bytes)
  return copia.buffer
}

export async function assinarCorpoHmacSha256(
  segredo: string,
  corpoBruto: Uint8Array,
): Promise<string> {
  const chave = await importarChaveHmac(segredo, ['sign'])
  const assinatura = await crypto.subtle.sign('HMAC', chave, copiarBytesParaBuffer(corpoBruto))
  return `sha256=${bytesParaHex(new Uint8Array(assinatura))}`
}

export async function conferirAssinaturaHmacSha256(
  segredo: string,
  corpoBruto: Uint8Array,
  cabecalhoAssinatura: string | null | undefined,
): Promise<boolean> {
  if (!segredo || !cabecalhoAssinatura) return false
  const captura = PADRAO_ASSINATURA_HEX.exec(cabecalhoAssinatura.trim())
  if (!captura?.[1]) return false
  const assinaturaBytes = hexParaBytes(captura[1])
  const chave = await importarChaveHmac(segredo, ['verify'])
  return crypto.subtle.verify(
    'HMAC',
    chave,
    copiarBytesParaBuffer(assinaturaBytes),
    copiarBytesParaBuffer(corpoBruto),
  )
}
