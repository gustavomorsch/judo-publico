export const TIPOS_MOVIMENTO = ['receita', 'despesa'] as const
export type TipoMovimento = (typeof TIPOS_MOVIMENTO)[number]
export interface CategoriaDto {
  id: string
  nome: string
  tipo: TipoMovimento
  ativa: boolean
  podeExcluir: boolean
}
export interface MovimentoDto {
  id: string
  origem: 'avulso' | 'recebimento'
  tipo: TipoMovimento
  categoriaId: string | null
  categoriaNome: string
  descricao: string | null
  valorCentavos: number
  data: string
}
export interface ListaMovimentosDto {
  movimentos: MovimentoDto[]
  proximaPagina: number | null
}
