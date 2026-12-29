import type { ConteudoPaginaResponsavelDto } from './pagina-responsavel.ts'
import type { ConteudoAceiteLinkDto } from './documentos.ts'
import type { ConteudoPesquisaSaidaLinkDto } from './pesquisa-saida.ts'
import type { ConteudoAvaliacaoPublicaDto } from './reputacao.ts'

export const FINALIDADES_LINK = ['teste', 'documento', 'confirmacao', 'reposicao', 'aceite', 'pesquisa_saida', 'avaliacao', 'pagina_responsavel'] as const

export type FinalidadeLink = (typeof FINALIDADES_LINK)[number]

export const PRAZO_PADRAO_LINK_DIAS = 7
export const PRAZO_MAXIMO_LINK_DIAS = 90
// Link de aceite de termos (DOC.2): um por responsável, válido por 30 dias.
export const PRAZO_LINK_ACEITE_DIAS = 30
// Link de pesquisa de saída (RET.3): válido por 30 dias.
export const PRAZO_LINK_PESQUISA_SAIDA_DIAS = 30
// Link de avaliação (REP.1): válido por 30 dias.
export const PRAZO_LINK_AVALIACAO_DIAS = 30

export const MENSAGEM_LINK_INVALIDO = 'Link inválido ou expirado.'

export interface ResumoLinkDemo {
  id: string
  finalidade: FinalidadeLink
  expiraEm: string | null
  revogadoEm: string | null
  ultimoUsoEm: string | null
  criadoEm: string
}

export interface RespostaResolucaoLink {
  valido: true
  paginaResponsavel?: ConteudoPaginaResponsavelDto
  finalidade: FinalidadeLink
  // Só na finalidade aceite: a escola, as crianças e os termos pendentes de cada uma.
  aceite?: ConteudoAceiteLinkDto
  // Só na finalidade pesquisa_saida: a escola, o primeiro nome da pessoa que saiu e os motivos do pacote.
  pesquisaSaida?: ConteudoPesquisaSaidaLinkDto
  // Só na finalidade avaliacao (REP.1): marca do espaço e se já foi respondida.
  avaliacao?: ConteudoAvaliacaoPublicaDto
}
