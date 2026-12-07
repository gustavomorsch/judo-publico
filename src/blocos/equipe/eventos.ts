export const TIPOS_EVENTO_EQUIPE = {
  contratoCriado: 'equipe.contrato_criado',
  contratoEncerrado: 'equipe.contrato_encerrado',
} as const

export type TipoEventoEquipe = (typeof TIPOS_EVENTO_EQUIPE)[keyof typeof TIPOS_EVENTO_EQUIPE]
