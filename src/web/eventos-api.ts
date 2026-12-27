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
