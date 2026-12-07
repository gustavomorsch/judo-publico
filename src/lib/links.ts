import type { ConteudoAceiteLinkDto } from './documentos.ts'

export const FINALIDADES_LINK = ['teste', 'documento', 'confirmacao', 'reposicao', 'aceite'] as const

export type FinalidadeLink = (typeof FINALIDADES_LINK)[number]

export const PRAZO_PADRAO_LINK_DIAS = 7
export const PRAZO_MAXIMO_LINK_DIAS = 90
// Link de aceite de termos (DOC.2): um por responsável, válido por 30 dias.
export const PRAZO_LINK_ACEITE_DIAS = 30

export const MENSAGEM_LINK_INVALIDO = 'Link inválido ou expirado.'

export interface ResumoLinkDemo {
  id: string
  finalidade: FinalidadeLink
  expiraEm: string
  revogadoEm: string | null
  ultimoUsoEm: string | null
  criadoEm: string
}

export interface RespostaResolucaoLink {
  valido: true
  finalidade: FinalidadeLink
  // Só na finalidade aceite: a escola, as crianças e os termos pendentes de cada uma.
  aceite?: ConteudoAceiteLinkDto
}
