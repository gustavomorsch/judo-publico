import type { PresencaEventoDto } from '@/lib/eventos'
import { AVISO_BAIXAR_DIA, AVISO_EVENTOS_INDISPONIVEIS } from '@/lib/preparo-dia'
import { ErroSemRede } from './autenticacao'
import { lerDiaLocal, limparContextoLocal, salvarDiaLocal } from './fila/banco'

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
  const dia = await lerDiaLocal(espacoId)
  const evento = dia?.eventos?.find((item) => item.eventoId === id)
  if (!evento) throw new ErroSemRede(dia?.eventosIndisponiveis ? AVISO_EVENTOS_INDISPONIVEIS : AVISO_BAIXAR_DIA)
  return evento
}

// Mantém em dia a lista guardada no celular: depois de enviada, a marcação sai da fila e só a lista a mostra sem rede.
// Só troca um evento que já estava guardado. Falha aqui não atrapalha a tela: a próxima leitura com rede corrige.
export async function atualizarPresencaLocal(
  espacoId: string,
  id: string,
  mudar: (evento: PresencaEventoDto) => PresencaEventoDto,
): Promise<void> {
  try {
    const dia = await lerDiaLocal(espacoId)
    if (!dia?.eventos?.some((item) => item.eventoId === id)) return
    await salvarDiaLocal(espacoId, dia.usuarioId, { ...dia, eventos: dia.eventos.map((item) => (item.eventoId === id ? mudar(item) : item)) })
  } catch { /* Sem armazenamento local, vale a leitura com rede. */ }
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
  const presenca = (await resposta.json()) as PresencaEventoDto
  await atualizarPresencaLocal(espacoId, id, () => presenca)
  return presenca
}
