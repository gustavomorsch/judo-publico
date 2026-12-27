import type { PresencaEventoDto } from './eventos.ts'
import type {
  CompromissoPresencaDto,
  ExperimentalListaPresencaDto,
  NivelPresencaDto,
  SituacaoCicloPresenca,
  SituacaoPresenca,
  SituacaoVisitantePresenca,
} from './presencas.ts'

export interface PessoaDia {
  pessoaId: string
  nome: string
  nivel: NivelPresencaDto | null
  temAlerta: boolean
}
export interface VisitanteDia {
  id: string
  nome: string
  situacao: SituacaoVisitantePresenca
  marcadoEm: string
}
export interface ListaDia {
  compromisso: CompromissoPresencaDto
  padraoSituacao: SituacaoCicloPresenca
  pessoas: PessoaDia[]
  registros: { pessoaId: string; situacao: SituacaoPresenca; marcadoEm: string }[]
  visitantes?: VisitanteDia[]
  experimentais?: ExperimentalListaPresencaDto[]
}
export interface PreparoDia {
  usuarioId: string
  espacoId: string
  dia: string
  fuso: string
  listas: ListaDia[]
  // Eventos de hoje, com quem está confirmado. Só o dono recebe (EVT.4).
  eventos?: PresencaEventoDto[]
}
export const AVISO_BAIXAR_DIA = 'Abra o app com internet uma vez hoje para baixar as chamadas'
export function diaNoFuso(fuso: string, agora = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora)
}
