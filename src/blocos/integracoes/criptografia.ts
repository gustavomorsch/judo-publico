const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_VERSAO_CHAVE = /^v[1-9][0-9]*$/
const PADRAO_ENVELOPE_CIFRA = /^(v[1-9][0-9]*):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/

export const VERSAO_CHAVE_PADRAO = 'v1'
export const TAMANHO_CHAVE_CIFRA_BYTES = 32
export const TAMANHO_IV_GCM_BYTES = 12
const TAMANHO_TAG_GCM_BYTES = 16
export const LIMITE_BYTES_CREDENCIAL = 4_096

export type CodigoErroCriptografiaConexao =
  | 'CONEXOES_CHAVE_AUSENTE'
  | 'CONEXOES_CHAVE_INVALIDA'
  | 'CONEXOES_CIFRA_INVALIDA'
  | 'CONEXOES_DECIFRAGEM_FALHOU'

export class ErroCriptografiaConexao extends Error {
  readonly code: CodigoErroCriptografiaConexao

  constructor(code: CodigoErroCriptografiaConexao, message: string) {
    super(message)
    this.name = 'ErroCriptografiaConexao'
    this.code = code
  }
}

export interface ContextoCifraConexao {
  espacoId: string
  conexaoId: string
}

interface ConjuntoChavesCifra {
  versaoAtiva: string
  chavesPorVersao: ReadonlyMap<string, Uint8Array>
}

const codificador = new TextEncoder()
const decodificadorEstrito = new TextDecoder('utf-8', { fatal: true })

function copiarParaBuffer(bytes: Uint8Array): ArrayBuffer {
  const copia = new Uint8Array(bytes.byteLength)
  copia.set(bytes)
  return copia.buffer
}

function bytesParaBase64(bytes: Uint8Array): string {
  let binario = ''
  for (const byte of bytes) {
    binario += String.fromCharCode(byte)
  }
  return btoa(binario)
}

function bytesParaBase64Url(bytes: Uint8Array): string {
  return bytesParaBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

function base64OuUrlParaBytes(texto: string): Uint8Array | null {
  const limpo = texto.trim()
  if (!limpo || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(limpo)) {
    return null
  }
  const padrao = limpo.replaceAll('-', '+').replaceAll('_', '/')
  const resto = padrao.length % 4
  if (resto === 1) return null
  const comPadding = resto === 0 ? padrao : padrao + '='.repeat(4 - resto)
  try {
    const binario = atob(comPadding)
    const saida = new Uint8Array(binario.length)
    for (let i = 0; i < binario.length; i += 1) {
      saida[i] = binario.charCodeAt(i)
    }
    return saida
  } catch {
    return null
  }
}

export function gerarChaveCifraConexaoBase64(): string {
  const bytes = new Uint8Array(TAMANHO_CHAVE_CIFRA_BYTES)
  crypto.getRandomValues(bytes)
  return bytesParaBase64(bytes)
}

function montarDadosAdicionaisAutenticados(
  versao: string,
  contexto: ContextoCifraConexao,
): ArrayBuffer {
  const espacoId = contexto.espacoId.trim().toLowerCase()
  const conexaoId = contexto.conexaoId.trim().toLowerCase()
  if (!PADRAO_UUID.test(espacoId) || !PADRAO_UUID.test(conexaoId)) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CIFRA_INVALIDA',
      'Contexto inválido para proteção da credencial.',
    )
  }
  return copiarParaBuffer(codificador.encode(`conexoes:${versao}:${espacoId}:${conexaoId}`))
}

export function interpretarChavesCifraConexao(
  valorEnv: string | undefined,
): ConjuntoChavesCifra {
  const bruto = valorEnv?.trim() ?? ''
  if (!bruto) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CHAVE_AUSENTE',
      'Chave de proteção de conexões indisponível no ambiente.',
    )
  }

  const mapa = new Map<string, Uint8Array>()
  let versaoAtiva: string | undefined

  const temListaVersionada = bruto.includes(':')
  const entradas = temListaVersionada
    ? bruto.split(',').map((parte) => parte.trim()).filter(Boolean)
    : [`${VERSAO_CHAVE_PADRAO}:${bruto}`]

  if (entradas.length === 0) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CHAVE_INVALIDA',
      'Configuração da chave de conexões inválida.',
    )
  }

  for (const entrada of entradas) {
    const separador = entrada.indexOf(':')
    if (separador <= 0) {
      throw new ErroCriptografiaConexao(
        'CONEXOES_CHAVE_INVALIDA',
        'Configuração da chave de conexões inválida.',
      )
    }
    const versao = entrada.slice(0, separador).trim()
    const material = entrada.slice(separador + 1).trim()
    if (!PADRAO_VERSAO_CHAVE.test(versao) || mapa.has(versao)) {
      throw new ErroCriptografiaConexao(
        'CONEXOES_CHAVE_INVALIDA',
        'Configuração da chave de conexões inválida.',
      )
    }
    const bytes = base64OuUrlParaBytes(material)
    if (!bytes || bytes.byteLength !== TAMANHO_CHAVE_CIFRA_BYTES) {
      throw new ErroCriptografiaConexao(
        'CONEXOES_CHAVE_INVALIDA',
        'Configuração da chave de conexões inválida.',
      )
    }
    if (!versaoAtiva) {
      versaoAtiva = versao
    }
    mapa.set(versao, bytes)
  }

  if (!versaoAtiva) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CHAVE_INVALIDA',
      'Configuração da chave de conexões inválida.',
    )
  }

  return { versaoAtiva, chavesPorVersao: mapa }
}

async function importarChaveAesGcm(
  bytes: Uint8Array,
  uso: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    copiarParaBuffer(bytes),
    { name: 'AES-GCM', length: 256 },
    false,
    [uso],
  )
}

export async function cifrarCredencialConexao(
  credencial: string,
  contexto: ContextoCifraConexao,
  chaveEnv: string | undefined,
): Promise<string> {
  const bytesTexto = codificador.encode(credencial)
  if (bytesTexto.byteLength === 0 || bytesTexto.byteLength > LIMITE_BYTES_CREDENCIAL) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CIFRA_INVALIDA',
      'Credencial inválida para proteção.',
    )
  }

  const conjunto = interpretarChavesCifraConexao(chaveEnv)
  const bytesChave = conjunto.chavesPorVersao.get(conjunto.versaoAtiva)
  if (!bytesChave) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CHAVE_INVALIDA',
      'Configuração da chave de conexões inválida.',
    )
  }

  const aad = montarDadosAdicionaisAutenticados(conjunto.versaoAtiva, contexto)
  const iv = new Uint8Array(TAMANHO_IV_GCM_BYTES)
  crypto.getRandomValues(iv)

  const chave = await importarChaveAesGcm(bytesChave, 'encrypt')
  const cifrado = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: copiarParaBuffer(iv),
      additionalData: aad,
      tagLength: TAMANHO_TAG_GCM_BYTES * 8,
    },
    chave,
    copiarParaBuffer(bytesTexto),
  )

  return `${conjunto.versaoAtiva}:${bytesParaBase64Url(iv)}:${bytesParaBase64Url(new Uint8Array(cifrado))}`
}

export async function decifrarCredencialConexao(
  envelope: string,
  contexto: ContextoCifraConexao,
  chaveEnv: string | undefined,
): Promise<string> {
  const captura = PADRAO_ENVELOPE_CIFRA.exec(envelope.trim())
  if (!captura) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CIFRA_INVALIDA',
      'Formato da credencial protegida inválido.',
    )
  }

  const versao = captura[1]!
  const ivTexto = captura[2]!
  const cifradoTexto = captura[3]!
  const iv = base64OuUrlParaBytes(ivTexto)
  const cifrado = base64OuUrlParaBytes(cifradoTexto)

  if (
    !iv ||
    iv.byteLength !== TAMANHO_IV_GCM_BYTES ||
    bytesParaBase64Url(iv) !== ivTexto ||
    !cifrado ||
    cifrado.byteLength <= TAMANHO_TAG_GCM_BYTES ||
    bytesParaBase64Url(cifrado) !== cifradoTexto
  ) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_CIFRA_INVALIDA',
      'Formato da credencial protegida inválido.',
    )
  }

  const conjunto = interpretarChavesCifraConexao(chaveEnv)
  const bytesChave = conjunto.chavesPorVersao.get(versao)
  if (!bytesChave) {
    throw new ErroCriptografiaConexao(
      'CONEXOES_DECIFRAGEM_FALHOU',
      'Não foi possível ler a credencial protegida.',
    )
  }

  const aad = montarDadosAdicionaisAutenticados(versao, contexto)
  const chave = await importarChaveAesGcm(bytesChave, 'decrypt')

  try {
    const aberto = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: copiarParaBuffer(iv),
        additionalData: aad,
        tagLength: TAMANHO_TAG_GCM_BYTES * 8,
      },
      chave,
      copiarParaBuffer(cifrado),
    )
    return decodificadorEstrito.decode(new Uint8Array(aberto))
  } catch {
    throw new ErroCriptografiaConexao(
      'CONEXOES_DECIFRAGEM_FALHOU',
      'Não foi possível ler a credencial protegida.',
    )
  }
}
