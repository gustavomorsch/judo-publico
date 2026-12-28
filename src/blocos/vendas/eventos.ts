// Tipos gravados no histórico (public.eventos). Alvo: a oportunidade. Só identificadores e a etapa, nunca nome ou telefone.
// A presença da experimental é registrada pelo bloco presenca (presenca.experimental_registrada).
export const TIPOS_EVENTO_VENDAS = {
  criado: 'vendas.interessado_criado',
  experimentalMarcada: 'vendas.experimental_marcada',
  naoCompareceu: 'vendas.nao_compareceu',
  matriculado: 'vendas.matriculado',
  perdido: 'vendas.perdido',
  naoInteressado: 'vendas.nao_interessado',
  naoInteressadoDesfeito: 'vendas.nao_interessado_desfeito',
  apagado: 'vendas.interessado_apagado',
} as const
