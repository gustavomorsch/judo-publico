import type { MotivoSaidaVinculo } from '../pacotes/tipos.ts'

export const ROTULOS_MOTIVO_SAIDA: Readonly<Record<MotivoSaidaVinculo, string>> = {
  mudou_de_cidade: 'Mudou de cidade',
  horario: 'Horário',
  financeiro: 'Financeiro',
  perdeu_interesse: 'Perdeu o interesse',
  outra_academia: 'Foi para outra academia',
  troca_de_grupo: 'Troca de turma',
  outro: 'Outro',
}

export interface AvisoCapacidadeVinculo {
  atingida: boolean
  ativos: number
  capacidade: number | null
}

export interface VinculoDto {
  id: string
  espacoId: string
  pessoaId: string
  grupoId: string
  localId: string
  inicioEm: string
  fimEm: string | null
  motivoSaida: MotivoSaidaVinculo | null
  observacaoSaida: string | null
  criadoEm: Date | string
  atualizadoEm: Date | string
}

export interface VinculoComContextoDto extends VinculoDto {
  grupoNome: string
  localNome: string
  ativo: boolean
}

export interface OndeComecouDto {
  vinculoId: string
  localId: string
  localNome: string
  inicioEm: string
}

export interface PessoaAtivaVinculoDto {
  vinculoId: string
  grupoId: string
  grupoNome: string
  localId: string
  localNome: string
  inicioEm: string
  fimEm: string | null
}

export interface PessoaAtivaDto {
  pessoaId: string
  nome: string
  dataNascimento: string | null
  telefone: string | null
  email: string | null
  vinculos: PessoaAtivaVinculoDto[]
}
