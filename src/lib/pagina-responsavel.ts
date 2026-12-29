import type { TrocasDicionarioEspaco } from '../pacotes/tipos.ts'
import type { MotivoCancelamento } from './agenda.ts'
import type { DiaSemana } from './grupos.ts'
import type { PreferenciaEnvioDto } from './preferencias-envio.ts'
import type { MarcaPublicaAvaliacaoDto } from './reputacao.ts'

export interface CriancaPaginaResponsavelDto {
  id: string
  primeiroNome: string
  grupos?: Array<{
    id: string
    nome: string
    local: string
    horarios: Array<{ diaSemana: DiaSemana; horaInicio: string; duracaoMin: number }>
  }>
  compromissos?: Array<{
    id: string
    dia: string
    grupo: string
    local: string
    horaInicio: string | null
    motivoCancelamento: MotivoCancelamento | null
  }>
  nivel?: { nome: string; concedidaEm: string; meses: number } | null
  frequencia?: { presencas: number; realizadas: number; percentual: number | null }
}

export interface ConteudoPaginaResponsavelDto {
  escola: string
  marca: MarcaPublicaAvaliacaoDto
  whatsapp: string | null
  pacoteId: string
  dicionario: TrocasDicionarioEspaco
  hoje: string
  semanaInicio: string
  semanaFim: string
  proximosFim: string
  criancas: CriancaPaginaResponsavelDto[]
  preferencias?: PreferenciaEnvioDto[]
}

// Só motivos enumerados. Nenhum texto livre de cancelamento chega ao link.
export const FRASES_CANCELAMENTO: Record<MotivoCancelamento, string> = {
  chuva: 'Cancelada: chuva',
  feriado: 'Cancelada: feriado',
  equipe_ausente: 'Cancelada: equipe ausente',
  evento_parceiro: 'Cancelada: evento no local parceiro',
  outro: 'Cancelada: mudança na programação',
  remarcada: 'Cancelada: remarcada para outro dia',
  recesso: 'Cancelada: recesso',
}
