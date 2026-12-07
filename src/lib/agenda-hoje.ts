export interface CompromissoHojeDto {
  id: string
  grupoId: string | null
  grupoNome: string | null
  localId: string
  localNome: string
  dia: string
  horaInicio: string
  duracaoMin: number
  situacao: 'prevista' | 'realizada' | 'cancelada'
  terminou?: boolean
  totalClientes: number
}

export function caminhoPresencaCompromisso(id: string): string {
  return `/compromissos/${id}/chamada`
}
