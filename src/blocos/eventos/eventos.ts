// Tipos gravados no histórico (public.eventos). "Evento" aqui é o evento do espaço: o alvo é eventos_espaco ou inscricoes.
export const TIPOS_EVENTO_EVENTOS = {
  criado: 'eventos.evento_criado',
  convidado: 'eventos.convite_registrado',
  inscrito: 'eventos.inscricao_feita',
  confirmado: 'eventos.inscricao_confirmada',
  confirmacaoDesfeita: 'eventos.confirmacao_desfeita',
  cancelado: 'eventos.inscricao_cancelada',
  // Presença e resultado no dia do evento (EVT.4).
  resultado: 'eventos.resultado_registrado',
  // A mesma escolha marcada de novo, mais tarde: guarda só a ordem das marcações e não aparece na linha do tempo.
  resultadoRepetido: 'eventos.resultado_repetido',
} as const
