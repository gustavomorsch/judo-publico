// Contratos puros e formatadores compartilhados da tela e da API de Pendentes (ATD.4).

export const LIMITE_PADRAO_PENDENTES = 20
export const LIMITE_MAXIMO_PENDENTES = 50
export const PAGINA_MAXIMA_PENDENTES = 100

export interface ItemPendenteDto {
  id: string
  fonte: string
  titulo: string
  tipo: string
  esperandoDesde: string
  vistoAte: string
  linkConversa: string | null
}

export interface RespostaListaPendentesDto {
  agora: string
  fuso: string
  total: number
  itens: ItemPendenteDto[]
  pagina: number
  limite: number
  proximaPagina: number | null
  fontesComFalha: string[]
  podeResolver: boolean
}

export interface RespostaResolverPendenteDto {
  resolvido: true
  jaResolvido: boolean
  temMaisRecente?: boolean
}

const PADRAO_LINK_CONVERSA_WHATSAPP = /^https:\/\/wa\.me\/[0-9]{8,15}$/

export function montarLinkConversaWhatsapp(telefone: string): string | null {
  const digitos = telefone.replace(/\D/g, '')
  if (digitos.length < 8 || digitos.length > 15) return null
  return `https://wa.me/${digitos}`
}

export function ehLinkConversaWhatsappSeguro(url: string | null | undefined): url is string {
  return typeof url === 'string' && PADRAO_LINK_CONVERSA_WHATSAPP.test(url)
}

export function formatarTelefonePendente(telefone: string): string {
  const partes = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(telefone)
  return partes ? `(${partes[1]}) ${partes[2]}-${partes[3]}` : telefone
}

export function formatarTempoEspera(esperandoDesdeIso: string, agoraIso: string): string {
  const desdeMs = Date.parse(esperandoDesdeIso)
  const agoraMs = Date.parse(agoraIso)
  if (Number.isNaN(desdeMs) || Number.isNaN(agoraMs)) return ''
  const diffMin = Math.max(0, Math.floor((agoraMs - desdeMs) / 60_000))
  if (diffMin < 1) return 'há menos de 1 min'
  if (diffMin < 60) return `há ${diffMin} min`
  const horas = Math.floor(diffMin / 60)
  if (horas < 24) return horas === 1 ? 'há 1 hora' : `há ${horas} horas`
  const dias = Math.floor(horas / 24)
  return dias === 1 ? 'há 1 dia' : `há ${dias} dias`
}

export function rotuloContagemPendentes(total: number): string {
  return total === 1 ? '1 pendente' : `${total} pendentes`
}
