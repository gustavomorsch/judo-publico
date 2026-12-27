import type { PresencaEventoDto } from '@/lib/eventos'
import { AVISO_BAIXAR_DIA } from '@/lib/preparo-dia'
import { ErroSemRede } from './autenticacao'
import { lerDiaLocal, limparContextoLocal } from './fila/banco'

// Erro da API de eventos com as mensagens por campo, para o formulário mostrar cada uma no lugar certo.
export class ErroEventos extends Error {
  readonly campos: Record<string, string[]>
  constructor(mensagem: string, campos: Record<string, string[]> = {}) {
    super(mensagem)
    this.campos = campos
  }
}

export async function requisitarEventos<T>(url: string, opcoes: { corpo?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const resposta = await fetch(url, {
    credentials: 'same-origin',
    signal: opcoes.signal,
    ...(opcoes.corpo === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opcoes.corpo) }),
  })
  if (!resposta.ok) {
    let erro: { message?: string; details?: Record<string, string[]> } | undefined
    try { erro = ((await resposta.json()) as { error?: typeof erro }).error } catch { /* Mensagem padrão. */ }
    throw new ErroEventos(erro?.message ?? 'Não foi possível concluir. Tente de novo.', erro?.details)
  }
  return (await resposta.json()) as T
}

export const chaveEventos = (espacoId: string) => ['eventos', espacoId] as const
export const chaveEvento = (espacoId: string, id: string) => ['eventos', espacoId, id] as const
export const chavePresencaEvento = (espacoId: string, id: string) => ['eventos', espacoId, id, 'presenca'] as const

// Sem rede, vale a lista que o Hoje guardou no celular: só os eventos do dia, e só para o dono (EVT.4).
async function presencaLocal(espacoId: string, id: string): Promise<PresencaEventoDto> {
  const evento = (await lerDiaLocal(espacoId))?.eventos?.find((item) => item.eventoId === id)
  if (!evento) throw new ErroSemRede(AVISO_BAIXAR_DIA)
  return evento
}

export async function buscarPresencaEvento(espacoId: string, id: string, signal?: AbortSignal): Promise<PresencaEventoDto> {
  if (navigator.onLine === false) return presencaLocal(espacoId, id)
  let resposta: Response
  try {
    resposta = await fetch(`/api/eventos/${encodeURIComponent(id)}/presenca`, { credentials: 'same-origin', signal })
  } catch {
    return presencaLocal(espacoId, id)
  }
  if (resposta.status === 401) await limparContextoLocal()
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new ErroEventos(corpo?.error?.message ?? 'Não foi possível carregar a lista.')
  }
  return (await resposta.json()) as PresencaEventoDto
}
