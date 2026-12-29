export const TIPOS_EVENTO_ATENDIMENTO = {
  contatoRecebido: 'atendimento.contato_recebido',
  contatoRespondido: 'atendimento.contato_respondido',
  contatoResolvido: 'atendimento.contato_resolvido',
} as const

export type TipoEventoAtendimento =
  (typeof TIPOS_EVENTO_ATENDIMENTO)[keyof typeof TIPOS_EVENTO_ATENDIMENTO]
