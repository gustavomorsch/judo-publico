export const CANAIS_CONTATO_RECEBIDO = ['whatsapp'] as const
export type CanalContatoRecebido = (typeof CANAIS_CONTATO_RECEBIDO)[number]

export const TIPOS_RECONHECIDOS_CONTATO = [
  'cliente',
  'contato_relacionado',
  'ex_cliente',
  'cadastro',
  'desconhecido',
] as const
export type TipoReconhecidoContato = (typeof TIPOS_RECONHECIDOS_CONTATO)[number]

export const SITUACOES_CONTATO_RECEBIDO = ['pendente', 'respondido'] as const
export type SituacaoContatoRecebido = (typeof SITUACOES_CONTATO_RECEBIDO)[number]

export interface ContatoRecebidoDto {
  id: string
  canal: CanalContatoRecebido
  telefone: string
  pessoaId: string | null
  pessoaNome: string | null
  tipoReconhecido: TipoReconhecidoContato
  identificacao: string
  recebidoEm: string
  ultimaMensagemEm: string
  respondidoAutoEm: string | null
  respondidoHumanoEm: string | null
  situacao: SituacaoContatoRecebido
}

export interface RespostaListaContatosRecebidos {
  contatos: ContatoRecebidoDto[]
  pagina: number
  limite: number
  proximaPagina: number | null
}
