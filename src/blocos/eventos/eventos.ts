// Tipos gravados no histórico (public.eventos). "Evento" aqui é o evento do espaço: o alvo é eventos_espaco ou inscricoes.
export const TIPOS_EVENTO_EVENTOS = {
  criado: 'eventos.evento_criado',
  convidado: 'eventos.convite_registrado',
  inscrito: 'eventos.inscricao_feita',
  confirmado: 'eventos.inscricao_confirmada',
  confirmacaoDesfeita: 'eventos.confirmacao_desfeita',
  cancelado: 'eventos.inscricao_cancelada',
} as const
