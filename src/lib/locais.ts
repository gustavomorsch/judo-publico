export const TIPOS_LOCAL = ['sede', 'colegio_parceiro', 'outro'] as const

export type TipoLocal = (typeof TIPOS_LOCAL)[number]

export const ROTULOS_TIPO_LOCAL: Record<TipoLocal, string> = {
  sede: 'Sede',
  colegio_parceiro: 'Colégio parceiro',
  outro: 'Outro',
}

export interface LocalDto {
  id: string
  espacoId: string
  nome: string
  tipo: TipoLocal
  endereco: string | null
  organizacaoId: string | null
  organizacaoNome: string | null
  ativo: boolean
  gruposAtivos: number
  criadoEm: string
  atualizadoEm: string
}

export interface OrganizacaoOpcaoLocal {
  id: string
  nome: string
}
