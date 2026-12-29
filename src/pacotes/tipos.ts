import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import type { ReceitaPacote } from '../lib/receitas.ts'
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
  // Campos que um evento pode pedir na inscrição (EVT.1). Cada evento escolhe quais usa.
  readonly inscricao?: readonly CampoExtraDefinicao[]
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

// Pontos de cada sinal de afastamento e a soma que caracteriza risco alto (RET.2). Zero desliga o sinal.
export interface PesosRetencaoPacote {
  readonly quedaFrequencia: number
  readonly faltasSeguidas: number
  readonly faltasMesmoDia: number
  readonly semPresenca: number
  readonly atrasoPagamento: number
}

// A partir de quanto cada sinal conta. Os limites são incluídos, salvo o de atraso.
export interface LimitesRetencaoPacote {
  // Pontos percentuais abaixo da média dos três meses anteriores.
  readonly quedaPontosPercentuais: number
  // Ausências no mês para a queda contar: uma só não basta para quem tem poucos compromissos.
  readonly quedaAusenciasMinimas: number
  readonly faltasSeguidas: number
  // Faltas seguidas no mesmo dia da semana.
  readonly faltasMesmoDia: number
  readonly diasSemPresenca: number
  // Dias completos de atraso que ainda não contam: 15 alerta a partir do 16º.
  readonly diasAtrasoPagamento: number
}

export interface ConfiguracaoRetencaoPacote {
  readonly limites: LimitesRetencaoPacote
  readonly pesos: PesosRetencaoPacote
  readonly pontosRiscoAlto: number
}

// Tipos de evento que o espaço pode criar (EVT.1). A chave é gravada em eventos_espaco.tipo.
export interface TipoEventoPacote {
  readonly chave: string
  readonly rotulo: string
  // Avaliação: além da presença, cada um sai aprovado ou não aprovado (EVT.4).
  readonly comResultado?: boolean
}

export interface ConfiguracaoEventosPacote {
  readonly tipos: readonly TipoEventoPacote[]
}

export type ConfiguracaoBlocos = Partial<
  Omit<Record<BlocoId, Readonly<Record<string, unknown>>>, 'pessoas' | 'dinheiro'>
> & {
  readonly pessoas?: ConfiguracaoPessoasPacote
  readonly dinheiro?: ConfiguracaoDinheiroPacote
  readonly comunicacao?: ConfiguracaoComunicacaoPacote
  readonly retencao?: ConfiguracaoRetencaoPacote
  readonly eventos?: ConfiguracaoEventosPacote
}

export const DESTINOS_ACAO_INDICADOR = [
  '/cobrancas',
  '/cobrancas/atrasos',
  '/grupos',
  '/pendentes',
] as const
export type DestinoAcaoIndicador = (typeof DESTINOS_ACAO_INDICADOR)[number]

export const PAINEIS_CARTOES_INDICADOR = ['financeiro', 'clientes'] as const
export type PainelCartoesIndicador = (typeof PAINEIS_CARTOES_INDICADOR)[number]

export interface ProximaAcaoCartaoIndicador {
  readonly rotulo: (t: FuncaoTradutorTermos) => string
  readonly destino: DestinoAcaoIndicador
}

export interface CartaoIndicadorPacote {
  readonly indicadorId: string
  readonly painel: PainelCartoesIndicador
  readonly titulo?: (t: FuncaoTradutorTermos) => string
  readonly oQueE: (t: FuncaoTradutorTermos) => string
  readonly alavancas: readonly ((t: FuncaoTradutorTermos) => string)[]
  readonly proximaAcao: ProximaAcaoCartaoIndicador
}

export interface Pacote<Configuracao extends ConfiguracaoBlocos = ConfiguracaoBlocos> {
  readonly id: string
  readonly versao: string
  readonly nome: string
  readonly blocos: readonly BlocoId[]
  readonly dicionario: DicionarioPacote
  readonly configuracao: Configuracao
  readonly receitas?: readonly ReceitaPacote[]
  readonly cartoesIndicador?: readonly CartaoIndicadorPacote[]
  readonly camposExtras?: CamposExtrasPacote
}
