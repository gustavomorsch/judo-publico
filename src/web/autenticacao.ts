import {
  fecharBancoLocal,
  limparContextoLocal,
  NOME_BANCO_LOCAL,
  salvarSessaoLocal,
} from './fila/banco'

export const CHAVE_SESSAO = ['sessao'] as const

export interface UsuarioSessao {
  id: string
  nome: string
  segundoFatorAtivo?: boolean
  segundoFatorVerificado?: boolean
  exigeSegundoFator?: boolean
}

export type RespostaVerificarCodigoEmail =
  | { segundoFatorPendente: true; usuario?: undefined }
  | { segundoFatorPendente?: false; usuario: UsuarioSessao }

export class ErroSemRede extends Error {
  constructor(message = 'Sem conexão com a internet no momento.') {
    super(message)
    this.name = 'ErroSemRede'
  }
}

interface CorpoErroApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

export class ErroApiAuth extends Error {
  readonly status: number
  readonly code: string
  readonly details?: Record<string, string[]>

  constructor(status: number, code: string, message: string, details?: Record<string, string[]>) {
    super(message)
    this.name = 'ErroApiAuth'
    this.status = status
    this.code = code
    this.details = details
  }
}

async function lerErroResposta(resposta: Response, mensagemPadrao: string): Promise<ErroApiAuth> {
  try {
    const corpo = (await resposta.json()) as CorpoErroApi
    return new ErroApiAuth(
      resposta.status,
      corpo.error?.code ?? 'INTERNAL',
      corpo.error?.message ?? mensagemPadrao,
      corpo.error?.details,
    )
  } catch {
    return new ErroApiAuth(resposta.status, 'INTERNAL', mensagemPadrao)
  }
}

export async function consultarSessao(): Promise<UsuarioSessao | null> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/sessao', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ErroSemRede()
  }

  if (resposta.status === 401) {
    await limparContextoLocal()
    return null
  }
  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível verificar sua sessão.')
  }

  const dados = (await resposta.json()) as { usuario: UsuarioSessao }
  await salvarSessaoLocal(dados.usuario)
  return dados.usuario
}

export async function pedirCodigoEmail(email: string): Promise<{ ok: true; mensagem: string }> {
  const resposta = await fetch('/api/auth/pedir-codigo', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email }),
  })

  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível enviar o código. Tente novamente.')
  }

  return (await resposta.json()) as { ok: true; mensagem: string }
}

export async function verificarCodigoEmail(
  email: string,
  codigo: string,
): Promise<RespostaVerificarCodigoEmail> {
  const resposta = await fetch('/api/auth/verificar-codigo', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, codigo }),
  })

  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível validar o código. Tente novamente.')
  }

  return (await resposta.json()) as RespostaVerificarCodigoEmail
}

export async function verificarSegundoFatorLoginApi(
  tipo: 'totp' | 'recuperacao',
  codigo: string,
): Promise<{ usuario: UsuarioSessao }> {
  const resposta = await fetch('/api/auth/segundo-fator/verificar', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ tipo, codigo }),
  })

  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível validar o código. Tente novamente.')
  }

  return (await resposta.json()) as { usuario: UsuarioSessao }
}

export async function encerrarSessaoApi(): Promise<void> {
  const resposta = await fetch('/api/auth/sair', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })

  if (resposta.status === 401 || resposta.ok) {
    return
  }

  throw await lerErroResposta(resposta, 'Não foi possível encerrar a sessão.')
}

function apagarBancoIndexedDb(nome: string): Promise<void> {
  return new Promise((resolver) => {
    try {
      const requisicao = indexedDB.deleteDatabase(nome)
      const finalizar = () => resolver()
      requisicao.onsuccess = finalizar
      requisicao.onerror = finalizar
      requisicao.onblocked = finalizar
    } catch {
      resolver()
    }
  })
}

let appLocalRemovido = false

/** Depois do Sair, só uma carga completa da página instala o service worker de novo, com o precache inteiro. */
export function precisaRecarregarParaInstalar(): boolean {
  return appLocalRemovido
}

export async function limparDadosLocais(): Promise<void> {
  await fecharBancoLocal()

  if (typeof indexedDB !== 'undefined') {
    const nomes = new Set<string>([NOME_BANCO_LOCAL])
    if (typeof indexedDB.databases === 'function') {
      try {
        const bancos = await indexedDB.databases()
        for (const item of bancos) {
          if (item.name) nomes.add(item.name)
        }
      } catch {
        // Alguns navegadores restritos podem recusar a enumeração.
      }
    }
    await Promise.all([...nomes].map((nome) => apagarBancoIndexedDb(nome)))
  }

  // Um service worker em instalação gravaria o precache de novo depois da limpeza: `unregister` espera a instalação
  // terminar. Sem remover o registro, o precache apagado também nunca seria refeito.
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const registro = await navigator.serviceWorker.getRegistration()
      if (registro) appLocalRemovido = await registro.unregister()
    } catch {
      // Ignora falha de service worker em contextos sem suporte.
    }
  }

  if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
    try {
      const nomesCaches = await caches.keys()
      await Promise.all(nomesCaches.map((nome) => caches.delete(nome)))
    } catch {
      // Ignora falha de Cache Storage em contextos sem suporte.
    }
  }

  try {
    localStorage.clear()
  } catch {
    // Sem acesso a localStorage.
  }

  try {
    sessionStorage.clear()
  } catch {
    // Sem acesso a sessionStorage.
  }
}
