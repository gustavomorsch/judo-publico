export const DIAS_SEMANA = [1, 2, 3, 4, 5, 6, 7] as const

export type DiaSemana = (typeof DIAS_SEMANA)[number]

export const ROTULOS_DIA_SEMANA: Record<DiaSemana, string> = {
  1: 'Segunda',
  2: 'Terça',
  3: 'Quarta',
  4: 'Quinta',
  5: 'Sexta',
  6: 'Sábado',
  7: 'Domingo',
}

export const ROTULOS_CURTOS_DIA_SEMANA: Record<DiaSemana, string> = {
  1: 'Seg',
  2: 'Ter',
  3: 'Qua',
  4: 'Qui',
  5: 'Sex',
  6: 'Sáb',
  7: 'Dom',
}

export interface GrupoDto {
  podeGerir?: boolean
  id: string
  espacoId: string
  localId: string
  localNome: string
  nome: string
  diasSemana: number[]
  horaInicio: string
  duracaoMin: number
  idadeMin: number | null
  idadeMax: number | null
  capacidade: number | null
  inicioEm: string
  fimEm: string | null
  ativa: boolean
  criadoEm: string
  atualizadoEm: string
}

// Item de GET /api/grupos: o grupo com os vínculos ativos hoje (AGD.3).
export interface GrupoListadoDto extends GrupoDto {
  ativos: number
}

export function formatarDiasSemana(dias: readonly number[]): string {
  return [...dias]
    .sort((a, b) => a - b)
    .map((dia) => ROTULOS_CURTOS_DIA_SEMANA[dia as DiaSemana] ?? String(dia))
    .join(', ')
}

export function formatarHoraCurta(hora: string): string {
  return hora.length >= 5 ? hora.slice(0, 5) : hora
}

// "Ter e Qui", "Seg, Qua e Sex" (AGD.3).
export function formatarDiasResumo(dias: readonly number[]): string {
  const rotulos = [...dias]
    .sort((a, b) => a - b)
    .map((dia) => ROTULOS_CURTOS_DIA_SEMANA[dia as DiaSemana] ?? String(dia))
  if (rotulos.length <= 1) return rotulos.join('')
  return `${rotulos.slice(0, -1).join(', ')} e ${rotulos.at(-1)}`
}

// "17:00" vira "17h00".
export function formatarHoraComH(hora: string): string {
  const curta = formatarHoraCurta(hora)
  return /^\d{2}:\d{2}$/.test(curta) ? curta.replace(':', 'h') : curta
}

// "Ter e Qui, 17h00".
export function formatarHorarioGrupo(dias: readonly number[], hora: string): string {
  return `${formatarDiasResumo(dias)}, ${formatarHoraComH(hora)}`
}

function anos(idade: number): string {
  return idade === 1 ? '1 ano' : `${idade} anos`
}

export function formatarFaixaEtaria(idadeMin: number | null, idadeMax: number | null): string | null {
  if (idadeMin !== null && idadeMax !== null) {
    return idadeMin === idadeMax ? anos(idadeMin) : `${idadeMin} a ${anos(idadeMax)}`
  }
  if (idadeMin !== null) return `A partir de ${anos(idadeMin)}`
  if (idadeMax !== null) return `Até ${anos(idadeMax)}`
  return null
}
