export const TIPOS_EVENTO_PESSOA = {
  criada: 'pessoa.criada',
  atualizada: 'pessoa.atualizada',
} as const

export const TIPOS_EVENTO_ORGANIZACAO = {
  criada: 'organizacao.criada',
  atualizada: 'organizacao.atualizada',
} as const

export const TIPOS_EVENTO_RELACAO = {
  criada: 'pessoas.relacao_criada',
  alterada: 'pessoas.relacao_alterada',
} as const

export const TIPOS_EVENTO_VINCULO = {
  aberto: 'pessoas.vinculo_aberto',
  encerrado: 'pessoas.vinculo_encerrado',
  grupoTrocado: 'pessoas.grupo_trocado',
} as const

export const TIPOS_EVENTO_SEGMENTO = {
  criado: 'pessoas.segmento_criado',
  apagado: 'pessoas.segmento_apagado',
} as const

// Só os nomes dos campos entram no histórico, nunca os seus valores.
export const CAMPOS_EVENTO_PESSOA = [
  'nome',
  'organizacaoId',
  'email',
  'telefone',
  'origem',
  'dataNascimento',
  'veioDe',
  'camposExtras',
] as const

export const CAMPOS_EVENTO_ORGANIZACAO = ['nome', 'tipo', 'observacao'] as const

export type TipoEventoPessoa = (typeof TIPOS_EVENTO_PESSOA)[keyof typeof TIPOS_EVENTO_PESSOA]
export type TipoEventoOrganizacao =
  (typeof TIPOS_EVENTO_ORGANIZACAO)[keyof typeof TIPOS_EVENTO_ORGANIZACAO]
export type TipoEventoRelacao =
  (typeof TIPOS_EVENTO_RELACAO)[keyof typeof TIPOS_EVENTO_RELACAO]
export type TipoEventoVinculo =
  (typeof TIPOS_EVENTO_VINCULO)[keyof typeof TIPOS_EVENTO_VINCULO]
