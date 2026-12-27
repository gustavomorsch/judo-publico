import type { ValoresCamposExtras } from '../pacotes/tipos.ts'
import { formatarMoedaCentavos } from './dinheiro.ts'

// Eventos do espaço (exame, festa, aula aberta) e suas inscrições (EVT.1). Não confundir com o histórico em public.eventos.
export const SITUACOES_EVENTO_ESPACO = ['aberto', 'encerrado', 'cancelado'] as const
export type SituacaoEventoEspaco = (typeof SITUACOES_EVENTO_ESPACO)[number]

export const SITUACOES_INSCRICAO = ['convidado', 'inscrito', 'confirmado', 'compareceu', 'ausente', 'cancelado'] as const
export type SituacaoInscricao = (typeof SITUACOES_INSCRICAO)[number]

export const TIPOS_PUBLICO_EVENTO = ['segmento', 'grupo', 'lista_avaliacao'] as const
// Quem o evento chama: uma lista salva (PES.10), um grupo ou a lista confirmada da avaliação de uma data (NIV.3).
export type PublicoEvento =
  | { tipo: 'segmento'; segmentoId: string }
  | { tipo: 'grupo'; grupoId: string }
  | { tipo: 'lista_avaliacao'; dataAvaliacao: string }

// O que ainda falta para a inscrição ficar confirmada.
export const PENDENCIAS_INSCRICAO = ['autorizacao', 'pagamento'] as const
export type PendenciaInscricao = (typeof PENDENCIAS_INSCRICAO)[number]

const MENSAGENS_PENDENCIA: Readonly<Record<PendenciaInscricao, string>> = {
  autorizacao: 'a autorização',
  pagamento: 'o pagamento da taxa',
}

export function mensagemPendencias(pendencias: readonly PendenciaInscricao[]): string {
  return `Para confirmar, falta ${pendencias.map((p) => MENSAGENS_PENDENCIA[p]).join(' e ')}.`
}

export function mensagemInscricoesEncerradas(prazoIso: string): string {
  const [, mes, dia] = prazoIso.split('-')
  return `Inscrições encerradas em ${dia}/${mes}`
}

// Só os tipos de evento com resultado no pacote (exame). Os outros têm só presença.
export const RESULTADOS_EVENTO = ['aprovado', 'nao_aprovado'] as const
export type ResultadoEvento = (typeof RESULTADOS_EVENTO)[number]

export const TIPO_FILA_RESULTADO_EVENTO = 'evento-resultado'

export interface InscritoPresencaDto {
  inscricaoId: string
  nome: string
  situacao: 'confirmado' | 'compareceu' | 'ausente'
  resultado: ResultadoEvento | null
  marcadoEm: string | null
  // O que a aprovação faz com o nível. Nulo em evento sem resultado ou com o bloco de níveis desligado.
  nivel: {
    situacao: 'novo' | 'ja_tem' | 'ultimo' | 'indefinido' | 'registrado' | 'sem_registro'
    nome: string | null
  } | null
}

// Lista do dia do evento (EVT.4). Só para o dono.
export interface PresencaEventoDto {
  eventoId: string
  nome: string
  data: string
  hora: string | null
  cancelado: boolean
  chegouODia: boolean
  temResultado: boolean
  // Inscritos ainda sem confirmação: não entram na lista.
  semConfirmacao: number
  inscritos: InscritoPresencaDto[]
}

export interface EventoEspacoDto {
  id: string
  tipo: string
  nome: string
  data: string
  hora: string | null
  localId: string | null
  localTexto: string | null
  publico: PublicoEvento | null
  prazoInscricao: string
  termoExigidoId: string | null
  camposInscricao: string[]
  situacao: SituacaoEventoEspaco
  // Só para quem pode ver dinheiro: a equipe não recebe o campo.
  ofertaTaxaId?: string | null
}

export interface InscricaoDto {
  id: string
  eventoId: string
  pessoaId: string
  situacao: SituacaoInscricao
  resultado: string | null
  camposExtras: ValoresCamposExtras
}

// Só o dono cancela, e só ele recebe o aviso da taxa.
export interface InscricaoCanceladaDto extends InscricaoDto {
  avisoTaxa: string | null
}

// Contagens em funil: quem confirmou também conta como inscrito e como convidado. Cancelados ficam fora.
export interface PainelEventoDto {
  convidados: number
  inscritos: number
  confirmados: number
  // Inscritos ainda não confirmados, por falta. Nulo quando o evento não exige autorização.
  semAutorizacao: number | null
  // Só para quem pode ver dinheiro, e só em evento com taxa.
  semPagamento?: number
  recebidoCentavos?: number
}

export interface InscricaoComNomeDto extends InscricaoDto {
  nome: string
  // O que falta para confirmar. A equipe não recebe a falta de pagamento.
  pendencias: PendenciaInscricao[]
  // Taxa paga de quem cancelou, ainda sem decisão. Só para quem pode ver dinheiro.
  devolucao?: { cobrancaId: string; recebidoCentavos: number }
  // Há taxa em aberto, sem nada pago. Também só para quem pode ver dinheiro.
  podeIsentar?: boolean
}

export interface EventoComInscricoesDto extends EventoEspacoDto {
  localNome: string | null
  inscricoesAbertas: boolean
  // Chegou o dia e o evento não foi cancelado. Só para quem marca presença e resultado: o dono.
  podeMarcarPresenca?: boolean
  painel: PainelEventoDto
  inscricoes: InscricaoComNomeDto[]
}

export interface ConvidadosDto {
  // Convites novos registrados agora. Quem já estava no evento não conta.
  convidados: number
  // Marcados na lista da avaliação que não estão mais em nenhum grupo hoje: não foram convidados.
  inativos: number
}

export interface EventoCriadoDto extends EventoEspacoDto {
  // Nulo quando nada foi registrado: evento sem público ou com o prazo já encerrado.
  convidados: number | null
  inativos: number
}

export interface EventoResumoDto extends EventoEspacoDto {
  painel: Pick<PainelEventoDto, 'convidados' | 'inscritos' | 'confirmados'>
  // Taxas pagas à espera de decisão. Só para quem pode ver dinheiro.
  devolucoes?: number
}

export interface ListaEventosDto {
  proximos: EventoResumoDto[]
  passados: EventoResumoDto[]
  // Só os passados mais recentes aparecem.
  haMaisPassados: boolean
}

export interface OpcoesEventoDto {
  hoje: string
  tipos: { chave: string; rotulo: string }[]
  locais: { id: string; nome: string }[]
  grupos: { id: string; nome: string }[]
  segmentos: { id: string; nome: string }[]
  listasAvaliacao: { dataAvaliacao: string; incluidos: number }[]
  taxas: { id: string; nome: string; precoCentavos: number | null }[]
  termos: { id: string; titulo: string }[]
}

const contar = (total: number, singular: string, plural: string) => `${total.toLocaleString('pt-BR')} ${total === 1 ? singular : plural}`

// "22 convidados · 15 inscritos · 12 confirmados · 3 sem autorização · R$ 1.800,00 recebidos". Falta zerada não aparece.
export function resumirPainelEvento(painel: Pick<PainelEventoDto, 'convidados' | 'inscritos' | 'confirmados'> & Partial<PainelEventoDto>): string {
  return [
    contar(painel.convidados, 'convidado', 'convidados'),
    contar(painel.inscritos, 'inscrito', 'inscritos'),
    contar(painel.confirmados, 'confirmado', 'confirmados'),
    painel.semAutorizacao ? `${painel.semAutorizacao.toLocaleString('pt-BR')} sem autorização` : null,
    painel.semPagamento ? `${painel.semPagamento.toLocaleString('pt-BR')} sem pagamento` : null,
    painel.recebidoCentavos === undefined ? null : `${formatarMoedaCentavos(painel.recebidoCentavos)} recebidos`,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function mensagemInativos(total: number): string {
  if (total === 0) return ''
  return total === 1
    ? '1 pessoa da lista ficou de fora porque não está mais ativa.'
    : `${total.toLocaleString('pt-BR')} pessoas da lista ficaram de fora porque não estão mais ativas.`
}
