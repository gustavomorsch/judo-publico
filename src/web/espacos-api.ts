import type { QueryClient } from '@tanstack/react-query'
import type { PapelMembro } from '@/blocos/nucleo'
import type { BlocoId, CampoExtraDefinicao, GeneroTermo, TermoChave, TrocasDicionarioEspaco } from '@/pacotes/tipos'
import { CHAVE_SESSAO, ErroApiAuth, ErroSemRede } from './autenticacao'
import { limparContextoLocal, limparEspacoAtivoLocal } from './fila/banco'

export const CHAVE_ESPACOS = ['espacos'] as const

export function chaveEspacoAtivo(espacoId?: string | null) {
  return ['espaco-ativo', espacoId ?? 'atual'] as const
}

export interface EspacoUsuario {
  id: string
  nome: string
  papel: PapelMembro
  pacoteId?: string
  pacoteVersao?: string
  blocosLigados?: readonly BlocoId[]
  dicionario?: TrocasDicionarioEspaco
  camposExtrasPessoa?: readonly CampoExtraDefinicao[]
  modoSuporte?: boolean
  suporteFimEm?: string | null
}

export interface MembroEspaco {
  nome: string
  papel: PapelMembro
}

export interface RespostaEspacoAtivo {
  espaco: EspacoUsuario
  membros: MembroEspaco[]
  demoBlocos?: boolean
}

interface CorpoErroApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

export async function alterarBlocoApi(bloco: BlocoId, ligado: boolean): Promise<{ blocosLigados: BlocoId[] }> {
  const resposta = await fetch(`/api/nucleo/blocos/${bloco}`, {
    method: 'PATCH', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ligado }),
  })
  if (!resposta.ok) throw await lerErroResposta(resposta, 'Não foi possível alterar o bloco.')
  return await resposta.json() as { blocosLigados: BlocoId[] }
}

export type EntradaAlterarDicionario =
  | { singular: string; plural: string; genero: GeneroTermo }
  | { restaurar: true }

export async function alterarDicionarioApi(
  chave: TermoChave,
  dados: EntradaAlterarDicionario,
): Promise<{ dicionario: TrocasDicionarioEspaco }> {
  const resposta = await fetch(`/api/nucleo/dicionario/${encodeURIComponent(chave)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(dados),
  })
  if (!resposta.ok) throw await lerErroResposta(resposta, 'Não foi possível salvar o termo.')
  return (await resposta.json()) as { dicionario: TrocasDicionarioEspaco }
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

export async function listarEspacosApi(): Promise<EspacoUsuario[]> {
  const resposta = await fetch('/api/espacos', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })

  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível carregar seus espaços.')
  }

  const dados = (await resposta.json()) as { espacos: EspacoUsuario[] }
  return dados.espacos
}

export async function consultarEspacoAtivoApi(): Promise<RespostaEspacoAtivo> {
  let resposta: Response
  try {
    resposta = await fetch('/api/espacos/ativo', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ErroSemRede()
  }

  if (resposta.status === 401) {
    await limparContextoLocal()
    throw await lerErroResposta(resposta, 'Sessão expirada.')
  }
  if (resposta.status === 403 || resposta.status === 409) {
    await limparEspacoAtivoLocal()
    throw await lerErroResposta(resposta, 'Não foi possível carregar o espaço ativo.')
  }
  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível carregar o espaço ativo.')
  }

  return (await resposta.json()) as RespostaEspacoAtivo
}

export async function selecionarEspacoAtivoApi(espacoId: string): Promise<EspacoUsuario> {
  const resposta = await fetch('/api/espacos/ativo', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ espacoId }),
  })

  if (!resposta.ok) {
    throw await lerErroResposta(resposta, 'Não foi possível trocar de espaço.')
  }

  const dados = (await resposta.json()) as { espaco: EspacoUsuario }
  return dados.espaco
}

// Limpa todas as queries ligadas a dados de espaço, preservando apenas a sessão.
export async function limparCacheDeEspacos(queryClient: QueryClient): Promise<void> {
  const ehDadoDeEspaco = (chave: readonly unknown[]) => chave[0] !== CHAVE_SESSAO[0]
  await queryClient.cancelQueries({ predicate: (query) => ehDadoDeEspaco(query.queryKey) })
  queryClient.removeQueries({ predicate: (query) => ehDadoDeEspaco(query.queryKey) })
}
