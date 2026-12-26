export const SITUACOES_COMPROMISSO = ['prevista', 'realizada', 'cancelada'] as const
export type SituacaoCompromisso = (typeof SITUACOES_COMPROMISSO)[number]

export const TIPOS_COMPROMISSO = ['grupo', 'extra'] as const
export type TipoCompromisso = (typeof TIPOS_COMPROMISSO)[number]

export interface CompromissoDto {
  podeGerir?: boolean
  id: string
  grupoId: string | null
  grupoNome: string | null
  localId: string
  localNome: string
  dia: string
  horaInicio: string
  duracaoMin: number
  situacao: SituacaoCompromisso
  tipo: TipoCompromisso
  origemId: string | null
  motivoCancelamento: string | null
  // Descrição do período que cancelou, quando o motivo é "recesso" (AGD.9). Vazia se o período já foi apagado.
  motivoDetalhe?: string | null
  // Dia da aula extra criada pela remarcação desta aula (AGD.5).
  remarcadaPara: string | null
}

export interface SemanaAgendaDto {
  inicio: string
  fim: string
  hoje: string
  fuso: string
}

export interface RespostaSemanaAgenda {
  semana: SemanaAgendaDto
  compromissos: CompromissoDto[]
}

export const ROTULOS_SITUACAO_COMPROMISSO: Readonly<Record<SituacaoCompromisso, string>> = {
  prevista: 'Prevista',
  realizada: 'Realizada',
  cancelada: 'Cancelada',
}

const NOMES_CURTOS_DIA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const

export function deslocarDataIso(dataIso: string, dias: number): string {
  const [anoTexto, mesTexto, diaTexto] = dataIso.split('-')
  const ano = Number(anoTexto)
  const mes = Number(mesTexto)
  const dia = Number(diaTexto)
  const data = new Date(Date.UTC(ano, mes - 1, dia + dias))
  const a = String(data.getUTCFullYear()).padStart(4, '0')
  const m = String(data.getUTCMonth() + 1).padStart(2, '0')
  const d = String(data.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${d}`
}

export function formatarDataCurta(dataIso: string): string {
  const [, mes, dia] = dataIso.split('-')
  if (!mes || !dia) return dataIso
  return `${dia}/${mes}`
}

export function formatarCabecalhoDia(dataIso: string): string {
  const [anoTexto, mesTexto, diaTexto] = dataIso.split('-')
  const ano = Number(anoTexto)
  const mes = Number(mesTexto)
  const dia = Number(diaTexto)
  if (!Number.isInteger(ano) || !Number.isInteger(mes) || !Number.isInteger(dia)) {
    return dataIso
  }
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  const nomeDia = NOMES_CURTOS_DIA[data.getUTCDay()] ?? ''
  return `${nomeDia}, ${diaTexto}/${mesTexto}`
}

// Motivos de cancelamento (AGD.5). O domínio inteiro é conferido no banco; "remarcada" e "recesso" são só do sistema.
export const MOTIVOS_CANCELAMENTO = ['chuva', 'feriado', 'equipe_ausente', 'evento_parceiro', 'outro', 'remarcada', 'recesso'] as const
export type MotivoCancelamento = (typeof MOTIVOS_CANCELAMENTO)[number]
export const MOTIVO_REMARCADA: MotivoCancelamento = 'remarcada'
// Cancelamento por período sem aula do calendário (AGD.9).
export const MOTIVO_RECESSO: MotivoCancelamento = 'recesso'
export const MOTIVOS_CANCELAMENTO_ESCOLHA: readonly MotivoCancelamento[] = [
  'chuva',
  'feriado',
  'equipe_ausente',
  'evento_parceiro',
  'outro',
]
export const TIPO_EVENTO_COMPROMISSO_CANCELADO = 'agenda.compromisso_cancelado'

export function ehMotivoCancelamento(valor: unknown): valor is MotivoCancelamento {
  return typeof valor === 'string' && (MOTIVOS_CANCELAMENTO as readonly string[]).includes(valor)
}

export function ehMotivoCancelamentoEscolhivel(valor: unknown): valor is MotivoCancelamento {
  return ehMotivoCancelamento(valor) && valor !== MOTIVO_REMARCADA && valor !== MOTIVO_RECESSO
}

// Motivos que o dono escolhe ao cancelar: os do pacote (configuracao.agenda.motivosCancelamento), dentro do domínio.
export function obterMotivosCancelamentoPacote(
  pacote?: { configuracao: { agenda?: Readonly<Record<string, unknown>> } },
): readonly MotivoCancelamento[] {
  const bruto = pacote?.configuracao.agenda?.motivosCancelamento
  if (!Array.isArray(bruto)) return MOTIVOS_CANCELAMENTO_ESCOLHA
  const motivos = bruto.filter(ehMotivoCancelamentoEscolhivel)
  return motivos.length > 0 ? motivos : MOTIVOS_CANCELAMENTO_ESCOLHA
}

type TradutorTermosAgenda = (
  chave: 'pessoa_equipe' | 'organizacao',
  opcoes?: { plural?: boolean; maiuscula?: boolean },
) => string

// Rótulo de tela do motivo, com os termos de nicho vindos do dicionário.
export function rotuloMotivoCancelamento(
  motivo: MotivoCancelamento,
  t: TradutorTermosAgenda,
  generoOrganizacao: 'm' | 'f' = 'm',
): string {
  switch (motivo) {
    case 'chuva':
      return 'Chuva'
    case 'feriado':
      return 'Feriado'
    case 'equipe_ausente':
      return `${t('pessoa_equipe', { maiuscula: true })} ausente`
    case 'evento_parceiro':
      return `Evento ${generoOrganizacao === 'f' ? 'da' : 'do'} ${t('organizacao')}`
    case 'outro':
      return 'Outro'
    case 'remarcada':
      return 'Remarcada'
    case 'recesso':
      return 'Recesso'
  }
}
