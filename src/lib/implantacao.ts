import type { FuncaoTradutorTermos, GeneroTermo, TermoChave } from './dicionario.ts'
import type { BlocoId } from '../pacotes/tipos.ts'

export const TIPO_EVENTO_APP_INSTALADO = 'nucleo.app_instalado'
export const TIPO_EVENTO_IMPLANTACAO_CONCLUIDA = 'nucleo.implantacao_concluida'

export const ROTULOS_EVENTO_NUCLEO = {
  [TIPO_EVENTO_APP_INSTALADO]: 'App instalado',
  [TIPO_EVENTO_IMPLANTACAO_CONCLUIDA]: 'Implantação concluída',
} as const

export interface PassoImplantacaoResposta {
  id: string
  bloco: BlocoId
  texto: string
  motivo: string
  concluido: boolean
  link: string | null
  linkDemo?: boolean
  orientacao?: string
}

export interface RespostaImplantacao {
  passos: PassoImplantacaoResposta[]
  concluidos: number
  total: number
  concluida: boolean
  concluidaRegistrada: boolean
  concluidaEm: string | null
  rotuloConclusao: string
}

export interface RespostaConcluirImplantacao {
  concluida: boolean
  registradaAgora: boolean
  jaExistia: boolean
}

export interface RespostaAppInstalado {
  registrado: boolean
}

export function flexaoPorGenero(
  genero: GeneroTermo,
  masculino: string,
  feminino: string,
): string {
  return genero === 'f' ? feminino : masculino
}

export function flexaoGenero(
  t: FuncaoTradutorTermos,
  chave: TermoChave,
  masculino: string,
  feminino: string,
): string {
  return flexaoPorGenero(t(chave, { artigo: true }).startsWith('a ') ? 'f' : 'm', masculino, feminino)
}
