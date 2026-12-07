import type { TipoRelacao } from '../pacotes/tipos.ts'

export const ROTULOS_TIPO_RELACAO: Readonly<Record<TipoRelacao, string>> = {
  mae: 'Mãe',
  pai: 'Pai',
  responsavel_legal: 'Responsável legal',
  avo_f: 'Avó',
  avo_m: 'Avô',
  outro: 'Outro',
}

export interface RelacaoDto {
  id: string
  espacoId: string
  pessoaId: string
  relacionadaId: string
  tipo: TipoRelacao
  financeiro: boolean
  contatoPrincipal: boolean
  podeBuscar: boolean
  criadoEm: Date | string
  atualizadoEm: Date | string
}

export interface ResponsavelFamiliaDto {
  relacaoId: string
  pessoaId: string
  nome: string
  telefone: string | null
  email: string | null
  tipo: TipoRelacao
  financeiro: boolean
  contatoPrincipal: boolean
  podeBuscar: boolean
}

export interface IrmaoFamiliaDto {
  pessoaId: string
  nome: string
  dataNascimento: string | null
}

export interface FamiliaDto {
  pessoaId: string
  responsaveis: ResponsavelFamiliaDto[]
  irmaos: IrmaoFamiliaDto[]
}
