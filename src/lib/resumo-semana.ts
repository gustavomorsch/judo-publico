// Semana ISO (segunda a domingo) e contratos puros do resumo da semana (GES.6).
import { calcularDiferencaDiasIso, ehDataIsoValida, somarDiasIso } from './dinheiro.ts'
import type { UnidadeIndicador } from './indicadores.ts'
import type { MetaCalculadaDto } from './metas.ts'

const PADRAO_SEMANA = /^(20\d{2})-S(0[1-9]|[1-4]\d|5[0-3])$/

export interface SemanaIso {
  // AAAA-Snn, no ano ISO: 2026-S53 vai de 28/12/2026 a 03/01/2027.
  codigo: string
  inicio: string
  fim: string
}

// 1 para segunda, 7 para domingo.
function diaDaSemanaIso(dataIso: string): number {
  return new Date(`${dataIso}T00:00:00.000Z`).getUTCDay() || 7
}

function montarSemana(inicio: string): SemanaIso {
  // O ano ISO é o da quinta-feira da semana.
  const quinta = somarDiasIso(inicio, 3)
  const ano = quinta.slice(0, 4)
  const numero = Math.floor(calcularDiferencaDiasIso(`${ano}-01-01`, quinta) / 7) + 1
  return { codigo: `${ano}-S${String(numero).padStart(2, '0')}`, inicio, fim: somarDiasIso(inicio, 6) }
}

export function obterSemanaDaData(dataIso: string): SemanaIso {
  if (!ehDataIsoValida(dataIso)) throw new RangeError('Data ISO inválida para cálculo da semana.')
  return montarSemana(somarDiasIso(dataIso, 1 - diaDaSemanaIso(dataIso)))
}

export function obterSemanaAnterior(dataIso: string): SemanaIso {
  return obterSemanaDaData(somarDiasIso(dataIso, -7))
}

// null quando o formato está errado ou o ano não tem a semana 53.
export function interpretarSemana(codigo: string): SemanaIso | null {
  const partes = PADRAO_SEMANA.exec(codigo)
  if (!partes) return null
  // 4 de janeiro está sempre na semana 1.
  const primeira = obterSemanaDaData(`${partes[1]}-01-04`)
  const semana = montarSemana(somarDiasIso(primeira.inicio, (Number(partes[2]) - 1) * 7))
  return semana.codigo === codigo ? semana : null
}

export const NUMEROS_DA_SEMANA = [
  'pessoas.entradas',
  'pessoas.saidas',
  'presenca.frequencia_media',
  'dinheiro.recebido',
  'dinheiro.em_atraso',
  'atendimento.respostas_em_24h',
  'retencao.em_risco',
] as const

export type EstadoNumeroSemana = 'ok' | 'sem_dados' | 'sem_historico' | 'erro'

export interface NumeroSemanaDto {
  indicadorId: string
  nome: string
  unidade: UnidadeIndicador
  estado: EstadoNumeroSemana
  valor: number | null
  // Só para número que é um retrato, como o risco: o momento a que ele se refere.
  calculadoEm: string | null
}

export type MetaSemanaDto = Pick<
  MetaCalculadaDto,
  | 'indicadorNome'
  | 'unidade'
  | 'sentidoBom'
  | 'tipoRitmo'
  | 'inicio'
  | 'fim'
  | 'valorAtual'
  | 'valorAlvo'
  | 'faltam'
  | 'ritmoNecessario'
  | 'ritmoAtual'
  | 'unidadeRitmo'
  | 'periodosRestantes'
  | 'situacao'
  | 'disponibilidade'
  | 'semHistoricoNoPrazo'
> & {
  metaId: string
  // O indicador não guarda como estava no fim da semana.
  semHistorico: boolean
}

export const TIPOS_ACAO_SISTEMA = [
  'lembretes',
  'cuidado',
  'pesquisa_saida',
  'avaliacao',
  'outras',
] as const
export type TipoAcaoSistema = (typeof TIPOS_ACAO_SISTEMA)[number]

export interface AcaoSistemaDto {
  tipo: TipoAcaoSistema
  total: number
}

const ROTULOS_ACAO_SISTEMA: Readonly<Record<TipoAcaoSistema, readonly [singular: string, plural: string]>> = {
  lembretes: ['lembrete de pagamento', 'lembretes de pagamento'],
  cuidado: ['mensagem de cuidado', 'mensagens de cuidado'],
  pesquisa_saida: ['pesquisa de saída', 'pesquisas de saída'],
  avaliacao: ['pedido de avaliação', 'pedidos de avaliação'],
  outras: ['outra mensagem', 'outras mensagens'],
}

export function formatarAcaoSistema({ tipo, total }: AcaoSistemaDto): string {
  return `${total.toLocaleString('pt-BR')} ${ROTULOS_ACAO_SISTEMA[tipo][total === 1 ? 0 : 1]}`
}

export type SecaoResumoDto<T> = { estado: 'ok'; itens: T[] } | { estado: 'erro' }

export interface RespostaResumoSemanaDto {
  semana: string
  inicio: string
  fim: string
  // Último dia contado: o domingo ou, na semana em andamento, hoje.
  referencia: string
  emAndamento: boolean
  fuso: string
  anterior: string
  // null quando a próxima semana ainda não começou.
  proxima: string | null
  // O espaço entrou no sistema depois dessa semana: zero não quer dizer que nada aconteceu.
  espacoCriadoDepois: boolean
  numeros: NumeroSemanaDto[]
  metas: SecaoResumoDto<MetaSemanaDto>
  sistema: SecaoResumoDto<AcaoSistemaDto>
}

// Caminho da página, usado no link do e-mail. O espaço vai junto porque quem é dono de dois recebe dois avisos.
export function montarCaminhoResumoSemana(semana: string, espacoId: string): string {
  return `/resumo/semana/${semana}?espaco=${espacoId}`
}
