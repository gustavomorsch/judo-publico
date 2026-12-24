export const LIMITE_NOME_SEGMENTO = 80

// Mesmos nomes dos filtros no endereço da lista de pessoas; filtros de outros blocos (ex.: nivel) entram como texto.
export type FiltrosSegmento = Record<string, string | number>

export type MotivoProblemaSegmento = 'bloco_desligado' | 'valor_indisponivel' | 'filtro_invalido'

export interface ProblemaSegmentoDto {
  filtro: string
  motivo: MotivoProblemaSegmento
}

export interface SegmentoDto {
  id: string
  nome: string
  filtros: FiltrosSegmento
  // Com qualquer problema a lista não pode ser usada: ignorar o filtro aumentaria o público.
  problemas: ProblemaSegmentoDto[]
}
