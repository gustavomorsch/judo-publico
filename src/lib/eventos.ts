import type { ValoresCamposExtras } from '../pacotes/tipos.ts'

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

export interface EventoComInscricoesDto extends EventoEspacoDto {
  inscricoes: (InscricaoDto & { nome: string })[]
}
