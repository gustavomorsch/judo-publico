import type { FuncaoTradutorTermos } from './dicionario.ts'

export const FUNCOES_CONTRATO_EQUIPE = ['principal', 'instrutor', 'auxiliar'] as const
export type FuncaoContratoEquipe = (typeof FUNCOES_CONTRATO_EQUIPE)[number]

export const FORMAS_CONTRATO_EQUIPE = ['clt', 'mei', 'autonomo', 'voluntario'] as const
export type FormaContratoEquipe = (typeof FORMAS_CONTRATO_EQUIPE)[number]

export const ROTULOS_FORMA_CONTRATO_EQUIPE: Readonly<Record<FormaContratoEquipe, string>> = {
  clt: 'CLT',
  mei: 'MEI',
  autonomo: 'Autônomo',
  voluntario: 'Voluntário',
}

export function obterRotuloFuncaoEquipe(
  funcao: FuncaoContratoEquipe,
  t: FuncaoTradutorTermos,
): string {
  if (funcao === 'principal') {
    return t('pessoa_equipe', { maiuscula: true })
  }
  if (funcao === 'instrutor') {
    return 'Instrutor'
  }
  return 'Auxiliar'
}

export function obterRotuloFormaContratoEquipe(forma: FormaContratoEquipe): string {
  return ROTULOS_FORMA_CONTRATO_EQUIPE[forma]
}

export interface ContratoEquipeDto {
  id: string
  pessoaId: string
  usuarioId: string
  nome: string
  telefone: string | null
  email: string | null
  funcao: FuncaoContratoEquipe
  forma: FormaContratoEquipe
  inicioEm: string
  fimEm: string | null
  ativo: boolean
  papelMembro: 'dono' | 'equipe' | 'rahz'
  acessoEncerradoEm: string | null
}

export interface RespostaListarEquipeDto {
  contratos: ContratoEquipeDto[]
  funcoesPermitidas: FuncaoContratoEquipe[]
  formasPermitidas: FormaContratoEquipe[]
  hojeLocal: string
}

export interface EntradaCadastrarEquipe {
  pessoaId?: string | null
  nome: string
  email: string
  telefone?: string | null
  funcao: FuncaoContratoEquipe
  forma: FormaContratoEquipe
  inicioEm?: string
}

export interface EntradaEncerrarContratoEquipe {
  fimEm?: string
}
