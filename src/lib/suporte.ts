export const TIPO_EVENTO_SUPORTE_INICIADO = 'nucleo.suporte_iniciado'
export const MENSAGEM_MOTIVO_OBRIGATORIO = 'Informe o motivo do acesso'
export const TAMANHO_MAXIMO_MOTIVO_SUPORTE = 500

export interface AcessoSuporteAbertoDto {
  id: string
  espacoId: string
  espacoNome: string
  inicioEm: string
  fimEm: string
}

export interface AcessoSuporteListaDto {
  id: string
  operadorNome: string
  motivo: string
  inicioEm: string
  fimEm: string
  vigente: boolean
}

export interface RespostaAcessosSuporte {
  fuso: string
  acessos: AcessoSuporteListaDto[]
}
