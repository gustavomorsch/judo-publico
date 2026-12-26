// Contratos puros e formatadores do painel de clientes (GES.3).
import type { MotivoSaidaVinculo } from '../pacotes/tipos.ts'
import { calcularPercentualInteiro } from './indicadores.ts'
import type { RealizadoContraMetaDto } from './metas.ts'

export interface GrupoResumoPainelDto {
  id: string
  nome: string
}

interface PessoaPainelDto {
  pessoaId: string
  nome: string
  grupos: GrupoResumoPainelDto[]
}

export interface EntradaPainelDto extends PessoaPainelDto {
  dia: string
  retorno: boolean
}

export interface SaidaPainelDto extends PessoaPainelDto {
  dia: string
  motivo: MotivoSaidaVinculo
}

export interface PessoaEmRiscoPainelDto extends PessoaPainelDto {
  sinais: string[]
}

export interface RiscoPainelDto {
  // null: o cálculo diário ainda não rodou neste espaço, e não há número para mostrar.
  calculadoEm: string | null
  desatualizado: boolean
  pessoas: PessoaEmRiscoPainelDto[]
}

export interface OcupacaoPainelDto {
  ativos: number
  // Vagas dos grupos com capacidade definida, e quantas delas estão ocupadas. null: nenhuma capacidade definida.
  vagas: { ocupadas: number; total: number; percentual: number | null } | null
  gruposSemCapacidade: number
}

export interface LinhaPainelClientesDto extends GrupoResumoPainelDto {
  ocupacao: OcupacaoPainelDto
  // null: nenhum compromisso realizado no mês.
  frequenciaPercentual: number | null
  // null: sem cálculo de risco para mostrar.
  emRisco: number | null
}

export interface LocalPainelClientesDto extends LinhaPainelClientesDto {
  gruposDoLocal: LinhaPainelClientesDto[]
}

export interface RespostaPainelClientesDto {
  mes: string
  hoje: string
  fuso: string
  ativos: number
  variacaoNoMes: number
  entradas: EntradaPainelDto[]
  saidas: SaidaPainelDto[]
  saidasPorMotivo: Array<{ motivo: MotivoSaidaVinculo; total: number }>
  // null: presenças desligadas neste espaço, ou pacote sem sinal de afastamento.
  risco: RiscoPainelDto | null
  frequenciaDisponivel: boolean
  // null: agenda desligada neste espaço.
  locais: LocalPainelClientesDto[] | null
  // Realizado contra a meta dos indicadores com meta ativa que aparecem neste painel (GES.4 CA3).
  metas: RealizadoContraMetaDto[]
}

export function calcularOcupacaoGrupo(ativos: number, capacidade: number | null): OcupacaoPainelDto {
  if (capacidade === null) return { ativos, vagas: null, gruposSemCapacidade: 1 }
  return {
    ativos,
    vagas: { ocupadas: ativos, total: capacidade, percentual: calcularPercentualInteiro(ativos, capacidade) },
    gruposSemCapacidade: 0,
  }
}

// Grupo sem capacidade fica fora do percentual do local, nas ocupadas e nas vagas.
export function somarOcupacoes(ocupacoes: readonly OcupacaoPainelDto[]): OcupacaoPainelDto {
  const comVagas = ocupacoes.flatMap((o) => (o.vagas ? [o.vagas] : []))
  const ocupadas = comVagas.reduce((soma, v) => soma + v.ocupadas, 0)
  const total = comVagas.reduce((soma, v) => soma + v.total, 0)
  return {
    ativos: ocupacoes.reduce((soma, o) => soma + o.ativos, 0),
    vagas:
      comVagas.length > 0 ? { ocupadas, total, percentual: calcularPercentualInteiro(ocupadas, total) } : null,
    gruposSemCapacidade: ocupacoes.reduce((soma, o) => soma + o.gruposSemCapacidade, 0),
  }
}

export const formatarNumero = (valor: number) => valor.toLocaleString('pt-BR')

// "+4", "-2" ou "0".
export function formatarVariacao(valor: number): string {
  return valor > 0 ? `+${formatarNumero(valor)}` : formatarNumero(valor)
}

export function formatarOcupacao({ ativos, vagas }: OcupacaoPainelDto): string {
  if (!vagas) return `${formatarNumero(ativos)} (sem limite de vagas)`
  const percentual = vagas.percentual === null ? '' : ` (${vagas.percentual}%)`
  return `${formatarNumero(vagas.ocupadas)} de ${formatarNumero(vagas.total)}${percentual}`
}
