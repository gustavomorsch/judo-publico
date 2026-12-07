export const NOME_EXTENSO_PRESENCA = 'Maria Aparecida dos Santos Albuquerque de Oliveira'
export function nomeParticipantePiorCaso(indice: number): string {
  return indice === 0 ? NOME_EXTENSO_PRESENCA : `Participante de teste ${String(indice).padStart(2, '0')}`
}
