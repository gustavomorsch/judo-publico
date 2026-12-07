// Tipos compartilhados entre o servidor e as telas do bloco de níveis (NIV.1).

export const ORIGENS_PROGRESSAO = ['importacao', 'exame', 'manual', 'correcao'] as const
export type OrigemProgressao = (typeof ORIGENS_PROGRESSAO)[number]

export interface NivelDto {
  id: string
  escala: string
  nome: string
  ordem: number
  cor: string | null
  ativo: boolean
}

export interface NivelAtualDto {
  nivel: NivelDto
  concedidaEm: string
  meses: number
}

export interface ProgressaoHistoricoDto {
  id: string
  nivel: NivelDto
  concedidaEm: string
  origem: string
  podeDesfazer: boolean
}
export interface CandidatoGraduacaoDto {
  pessoaId: string
  nome: string
  atual: NivelAtualDto | null
  progressaoAtualId: string | null
  proximoNivelId: string | null
}
export interface PreparacaoGraduacaoDto {
  hoje: string
  grupos: Array<{ id: string; nome: string }>
  niveis: NivelDto[]
  candidatos: CandidatoGraduacaoDto[]
  proximaPagina: number | null
}
export interface HistoricoGraduacaoDto {
  atual: NivelAtualDto | null
  historico: ProgressaoHistoricoDto[]
  proximaPagina: number | null
  hoje: string
}
export interface EntradaLoteGraduacao {
  grupoId?: string
  concedidaEm: string
  itens: Array<{ pessoaId: string; nivelId: string; progressaoAtualId: string | null }>
}
