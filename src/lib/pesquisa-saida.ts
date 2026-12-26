// Tipos, constantes e helpers puros da pesquisa de saída (RET.3), compartilhados entre servidor e telas.

import { obterMotivosSaidaPacote, obterPacote } from '../pacotes/index.ts'
import type { MotivoSaidaVinculo } from '../pacotes/tipos.ts'
import { ROTULOS_MOTIVO_SAIDA } from './vinculos.ts'

export const MOTIVOS_PESQUISA_SAIDA = [
  'mudou_de_cidade',
  'horario',
  'financeiro',
  'perdeu_interesse',
  'outra_academia',
  'outro',
] as const

export type MotivoPesquisaSaida = (typeof MOTIVOS_PESQUISA_SAIDA)[number]

export const LIMITE_COMENTARIO_PESQUISA_SAIDA = 1_000
export const DIAS_ATRASO_PESQUISA_SAIDA = 2
export const JANELA_BUSCA_PESQUISA_SAIDA_DIAS = 30
// Saídas anteriores à ativação do recurso (25/12/2026) não disparam pesquisa ao ligar.
export const DATA_INICIO_PESQUISA_SAIDA = '2026-12-25'

export const MENSAGEM_PESQUISA_JA_RESPONDIDA = 'Obrigado, sua resposta já foi registrada'

export interface OpcaoMotivoPesquisaSaidaDto {
  chave: MotivoPesquisaSaida
  rotulo: string
}

export interface ConteudoPesquisaSaidaLinkDto {
  escola: string
  primeiroNome: string
  jaRespondida: boolean
  motivos: OpcaoMotivoPesquisaSaidaDto[]
}

export interface RespostaEnvioPesquisaSaidaDto {
  ok: true
  respondidoEm: string
}

export interface RespostaSaidaFichaDto {
  id: string
  vinculoId: string
  grupoNome: string
  fimEm: string
  motivoDono: MotivoSaidaVinculo
  observacaoSaidaDono: string | null
  motivoFamilia: MotivoPesquisaSaida
  comentario: string | null
  respondidoEm: string
}

export interface RespostaListaSaidasFichaDto {
  fuso: string
  respostas: RespostaSaidaFichaDto[]
}

export function ehMotivoPesquisaSaidaValido(valor: string): valor is MotivoPesquisaSaida {
  return (MOTIVOS_PESQUISA_SAIDA as readonly string[]).includes(valor)
}

// Motivos do pacote para a família responder: exclui troca_de_grupo.
export function obterMotivosPesquisaSaidaPacote(pacoteId?: string | null): OpcaoMotivoPesquisaSaidaDto[] {
  const motivosPacote = obterMotivosSaidaPacote(obterPacote(pacoteId ?? undefined))
  return motivosPacote
    .filter((motivo): motivo is MotivoPesquisaSaida => motivo !== 'troca_de_grupo' && ehMotivoPesquisaSaidaValido(motivo))
    .map((chave) => ({
      chave,
      rotulo: ROTULOS_MOTIVO_SAIDA[chave],
    }))
}
