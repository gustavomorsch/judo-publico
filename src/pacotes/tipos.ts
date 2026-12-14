import type { DefinicaoModeloMensagemPacote } from '../lib/comunicacao.ts'

export const BLOCOS = ['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro'] as const
export type BlocoId = (typeof BLOCOS)[number]

export const TERMOS_CHAVE = [
  'espaco',
  'cliente',
  'contato_relacionado',
  'organizacao',
  'vinculo',
  'grupo',
  'compromisso',
  'local',
  'presenca',
  'nivel',
  'avaliacao_progressao',
  'evento',
  'documento',
  'oferta',
  'cobranca',
  'oportunidade',
  'experiencia',
  'visitante',
  'pessoa_equipe',
  'renovacao',
] as const

export type TermoChave = (typeof TERMOS_CHAVE)[number]

export const GENEROS_TERMO = ['m', 'f'] as const
export type GeneroTermo = (typeof GENEROS_TERMO)[number]

export interface DefinicaoTermo {
  readonly singular: string
  readonly plural: string
  readonly genero: GeneroTermo
}

export type DicionarioPacote = Readonly<Record<TermoChave, DefinicaoTermo>>
export type TrocasDicionarioEspaco = Partial<Record<TermoChave, DefinicaoTermo>>

export const REGRAS_CONTATO_PESSOA = ['proprio', 'proprio_ou_responsavel'] as const
export type RegraContatoPessoa = (typeof REGRAS_CONTATO_PESSOA)[number]

export const TIPOS_ORGANIZACAO = ['parceira', 'cliente', 'outra'] as const
export type TipoOrganizacao = (typeof TIPOS_ORGANIZACAO)[number]

export const TIPOS_RELACAO = [
  'mae',
  'pai',
  'responsavel_legal',
  'avo_f',
  'avo_m',
  'outro',
] as const
export type TipoRelacao = (typeof TIPOS_RELACAO)[number]

export const MOTIVOS_SAIDA_VINCULO = [
  'mudou_de_cidade',
  'horario',
  'financeiro',
  'perdeu_interesse',
  'outra_academia',
  'troca_de_grupo',
  'outro',
] as const
export type MotivoSaidaVinculo = (typeof MOTIVOS_SAIDA_VINCULO)[number]

export const MOTIVOS_DESCONTO = [
  'irmao',
  'bolsa',
  'pagamento_antecipado',
  'combinado',
] as const
export type MotivoDesconto = (typeof MOTIVOS_DESCONTO)[number]

export const TIPOS_CAMPO_EXTRA = ['texto', 'numero', 'data', 'lista'] as const
export type TipoCampoExtra = (typeof TIPOS_CAMPO_EXTRA)[number]

export interface CampoExtraBase {
  readonly chave: string
  readonly rotulo: string
}

export interface CampoExtraTexto extends CampoExtraBase {
  readonly tipo: 'texto'
  readonly maximo?: number
}

export interface CampoExtraNumero extends CampoExtraBase {
  readonly tipo: 'numero'
  readonly minimo?: number
  readonly maximo?: number
  readonly inteiro?: boolean
}

export interface CampoExtraData extends CampoExtraBase {
  readonly tipo: 'data'
}

export interface CampoExtraLista extends CampoExtraBase {
  readonly tipo: 'lista'
  readonly opcoes: readonly string[]
}

export type CampoExtraDefinicao =
  | CampoExtraTexto
  | CampoExtraNumero
  | CampoExtraData
  | CampoExtraLista

export interface CamposExtrasPacote {
  readonly pessoa?: readonly CampoExtraDefinicao[]
}

export type ValorCampoExtra = string | number
export type ValoresCamposExtras = Record<string, ValorCampoExtra>

export interface ConfiguracaoPessoasPacote {
  readonly contato: RegraContatoPessoa
  readonly tiposOrganizacao?: readonly TipoOrganizacao[]
  readonly tiposRelacao?: readonly TipoRelacao[]
  readonly motivosSaida?: readonly MotivoSaidaVinculo[]
}

export interface ConfiguracaoDinheiroPacote {
  readonly categorias?: readonly { readonly chave: string; readonly nome: string; readonly tipo: 'receita' | 'despesa' }[]
  readonly motivosDesconto?: readonly MotivoDesconto[]
}

export interface ConfiguracaoComunicacaoPacote {
  readonly modelos?: readonly DefinicaoModeloMensagemPacote[]
}

export type ConfiguracaoBlocos = Partial<
  Omit<Record<BlocoId, Readonly<Record<string, unknown>>>, 'pessoas' | 'dinheiro'>
> & {
  readonly pessoas?: ConfiguracaoPessoasPacote
  readonly dinheiro?: ConfiguracaoDinheiroPacote
  readonly comunicacao?: ConfiguracaoComunicacaoPacote
}

export interface Pacote<Configuracao extends ConfiguracaoBlocos = ConfiguracaoBlocos> {
  readonly id: string
  readonly versao: string
  readonly nome: string
  readonly blocos: readonly BlocoId[]
  readonly dicionario: DicionarioPacote
  readonly configuracao: Configuracao
  readonly camposExtras?: CamposExtrasPacote
}
