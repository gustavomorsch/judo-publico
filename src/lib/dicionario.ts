import { obterPacote, PACOTE_ARTES_MARCIAIS } from '../pacotes/index.ts'
import {
  GENEROS_TERMO,
  TERMOS_CHAVE,
  type BlocoId,
  type DefinicaoTermo,
  type DicionarioPacote,
  type GeneroTermo,
  type TermoChave,
  type TrocasDicionarioEspaco,
} from '../pacotes/tipos.ts'

export {
  GENEROS_TERMO,
  TERMOS_CHAVE,
  type DefinicaoTermo,
  type DicionarioPacote,
  type GeneroTermo,
  type TermoChave,
  type TrocasDicionarioEspaco,
}

export const LIMITE_TAMANHO_TERMO = 40

export const ROTULOS_GENERICOS_TERMO: Readonly<Record<TermoChave, string>> = {
  espaco: 'Espaço',
  cliente: 'Cliente',
  contato_relacionado: 'Contato relacionado',
  organizacao: 'Organização',
  vinculo: 'Vínculo',
  grupo: 'Grupo',
  compromisso: 'Compromisso',
  local: 'Local',
  presenca: 'Presença',
  nivel: 'Nível',
  avaliacao_progressao: 'Avaliação de progressão',
  evento: 'Evento',
  documento: 'Documento',
  oferta: 'Oferta',
  cobranca: 'Cobrança',
  oportunidade: 'Oportunidade',
  experiencia: 'Experiência',
  visitante: 'Visitante',
  pessoa_equipe: 'Pessoa da equipe',
  renovacao: 'Renovação',
}

export interface OpcoesTraducaoTermo {
  plural?: boolean
  maiuscula?: boolean
  artigo?: boolean
}

export type FuncaoTradutorTermos = (chave: TermoChave, opcoes?: OpcoesTraducaoTermo) => string

export function ehTermoChave(valor: unknown): valor is TermoChave {
  return typeof valor === 'string' && (TERMOS_CHAVE as readonly string[]).includes(valor)
}

export function ehDefinicaoTermoValida(valor: unknown): valor is DefinicaoTermo {
  if (!valor || typeof valor !== 'object') return false
  const reg = valor as Record<string, unknown>
  const { singular, plural, genero } = reg
  if (typeof singular !== 'string' || typeof plural !== 'string' || typeof genero !== 'string') return false
  if (singular.trim() !== singular || plural.trim() !== plural) return false
  if (singular.length < 1 || singular.length > LIMITE_TAMANHO_TERMO) return false
  if (plural.length < 1 || plural.length > LIMITE_TAMANHO_TERMO) return false
  return (GENEROS_TERMO as readonly string[]).includes(genero)
}

export function sanitizarTrocasDicionario(bruto: unknown): TrocasDicionarioEspaco {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return {}
  const limpo: TrocasDicionarioEspaco = {}
  for (const [chave, valor] of Object.entries(bruto as Record<string, unknown>)) {
    if (ehTermoChave(chave) && ehDefinicaoTermoValida(valor)) {
      limpo[chave] = { singular: valor.singular, plural: valor.plural, genero: valor.genero }
    }
  }
  return limpo
}

export function obterDicionarioPacote(pacoteId?: string): DicionarioPacote {
  return (obterPacote(pacoteId) ?? PACOTE_ARTES_MARCIAIS).dicionario
}

export function resolverDicionario(
  pacoteId?: string,
  trocas?: TrocasDicionarioEspaco | null,
): DicionarioPacote {
  const base = obterDicionarioPacote(pacoteId)
  const validas = sanitizarTrocasDicionario(trocas)
  if (Object.keys(validas).length === 0) return base
  return { ...base, ...validas }
}

function capitalizarPrimeira(texto: string): string {
  if (!texto) return texto
  return texto.charAt(0).toLocaleUpperCase('pt-BR') + texto.slice(1)
}

export function formatarTermo(definicao: DefinicaoTermo, opcoes: OpcoesTraducaoTermo = {}): string {
  const plural = opcoes.plural === true
  const base = plural ? definicao.plural : definicao.singular
  const comArtigo = opcoes.artigo
    ? `${definicao.genero === 'f' ? (plural ? 'as' : 'a') : (plural ? 'os' : 'o')} ${base}`
    : base
  return opcoes.maiuscula ? capitalizarPrimeira(comArtigo) : comArtigo
}

export function criarTradutor(dicionario: DicionarioPacote): FuncaoTradutorTermos {
  return (chave, opcoes) => formatarTermo(dicionario[chave], opcoes)
}

export function criarTradutorDoEspaco(espaco?: {
  pacoteId?: string
  dicionario?: TrocasDicionarioEspaco | null
} | null): FuncaoTradutorTermos {
  return criarTradutor(resolverDicionario(espaco?.pacoteId, espaco?.dicionario))
}

const TERMO_POR_BLOCO: Partial<Record<BlocoId, { chave: TermoChave; plural?: boolean }>> = {
  pessoas: { chave: 'cliente', plural: true },
  presenca: { chave: 'presenca', plural: false },
  niveis: { chave: 'nivel', plural: true },
  documentos: { chave: 'documento', plural: true },
  equipe: { chave: 'pessoa_equipe', plural: true },
}

const ROTULO_FIXO_BLOCO: Partial<Record<BlocoId, string>> = {
  nucleo: 'Núcleo',
  agenda: 'Agenda',
  dinheiro: 'Dinheiro',
}

export function obterRotuloBloco(bloco: BlocoId, t: FuncaoTradutorTermos): string {
  const mapeado = TERMO_POR_BLOCO[bloco]
  if (mapeado) {
    return t(mapeado.chave, { plural: mapeado.plural, maiuscula: true })
  }
  return ROTULO_FIXO_BLOCO[bloco] ?? bloco
}
