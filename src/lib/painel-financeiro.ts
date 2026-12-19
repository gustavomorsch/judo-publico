// Contratos puros e formatadores do painel financeiro (GES.2, visão caixa PR-07).
import { ehMesIsoValido, formatarMoedaCentavos } from './dinheiro.ts'

export interface PrevistoFimMesPainelDto {
  aReceberCentavos: number
  quantidadeCobrancasAVencer: number
  aPagarCentavos: number
  quantidadeContasAPagar: number
  saldoRestanteCentavos: number
  fechamentoPrevistoCentavos: number
}

export interface EmAbertoPainelDto {
  cobrancasCentavos: number
  quantidadeCobrancas: number
  emAtrasoCentavos: number
  quantidadeEmAtraso: number
}

export interface ResumoMesPainelFinanceiroDto {
  periodo: string
  inicio: string
  fim: string
  entradasCentavos: number
  recebimentosCentavos: number
  lancamentosReceitaCentavos: number
  saidasCentavos: number
  pagamentosContasCentavos: number
  lancamentosDespesaCentavos: number
  resultadoCentavos: number
  previstoFimMes: PrevistoFimMesPainelDto
  emAberto: EmAbertoPainelDto
}

export interface DespesaCategoriaPainelDto {
  categoriaId: string
  categoriaNome: string
  valorCentavos: number
  percentual: number
  valorMesAnteriorCentavos: number
}

export interface RespostaPainelFinanceiroDto {
  periodo: string
  mesAnterior: string
  hoje: string
  fuso: string
  atual: ResumoMesPainelFinanceiroDto
  anterior: ResumoMesPainelFinanceiroDto
  despesasPorCategoria: DespesaCategoriaPainelDto[]
}

export type SituacaoCaixaPainel = 'azul' | 'vermelho' | 'neutro'

const NOMES_MESES_MINUSCULOS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const

export const MENSAGEM_VALOR_NAO_INFORMADO = 'Valor não informado'

export function formatarValorPainelOuNaoInformado(centavos: number | null | undefined): string {
  if (centavos === null || centavos === undefined || !Number.isFinite(centavos)) {
    return MENSAGEM_VALOR_NAO_INFORMADO
  }
  return formatarMoedaCentavos(centavos)
}

export function formatarResumoCaixaPainel(
  resumo: Pick<ResumoMesPainelFinanceiroDto, 'entradasCentavos' | 'saidasCentavos' | 'resultadoCentavos'>,
): string {
  return `Entrou ${formatarValorPainelOuNaoInformado(resumo.entradasCentavos)} · Saiu ${formatarValorPainelOuNaoInformado(resumo.saidasCentavos)} · Resultado ${formatarValorPainelOuNaoInformado(resumo.resultadoCentavos)}`
}

export function formatarNomeMesMinusculo(mesIso: string): string {
  if (!ehMesIsoValido(mesIso)) return mesIso
  const indice = Number(mesIso.slice(5, 7)) - 1
  return NOMES_MESES_MINUSCULOS[indice] ?? mesIso
}

export function formatarRotuloMesAnterior(mesAtual: string, mesAnterior: string): string {
  const nome = formatarNomeMesMinusculo(mesAnterior)
  if (ehMesIsoValido(mesAtual) && ehMesIsoValido(mesAnterior) && mesAtual.slice(0, 4) !== mesAnterior.slice(0, 4)) {
    return `${nome} de ${mesAnterior.slice(0, 4)}`
  }
  return nome
}

export function formatarComparacaoMesAnterior(params: {
  rotulo: string
  valorCentavos: number | null | undefined
  mesAtual: string
  mesAnterior: string
  valorAnteriorCentavos: number | null | undefined
}): string {
  const valorAtual = formatarValorPainelOuNaoInformado(params.valorCentavos)
  const nomeAnterior = formatarRotuloMesAnterior(params.mesAtual, params.mesAnterior)
  const valorAnterior = formatarValorPainelOuNaoInformado(params.valorAnteriorCentavos)
  return `${params.rotulo}: ${valorAtual} (${nomeAnterior}: ${valorAnterior})`
}

export function formatarParentesesMesAnterior(
  mesAtual: string,
  mesAnterior: string,
  valorAnteriorCentavos: number | null | undefined,
): string {
  const nomeAnterior = formatarRotuloMesAnterior(mesAtual, mesAnterior)
  const valorAnterior = formatarValorPainelOuNaoInformado(valorAnteriorCentavos)
  return `(${nomeAnterior}: ${valorAnterior})`
}

export function classificarSituacaoCaixa(resultadoCentavos: number): SituacaoCaixaPainel {
  if (resultadoCentavos > 0) return 'azul'
  if (resultadoCentavos < 0) return 'vermelho'
  return 'neutro'
}

export function rotuloSituacaoCaixa(situacao: SituacaoCaixaPainel): string {
  if (situacao === 'azul') return 'No azul'
  if (situacao === 'vermelho') return 'No vermelho'
  return 'No zero'
}

export function calcularLarguraBarraPercentual(percentual: number): number {
  if (!Number.isFinite(percentual) || percentual <= 0) return 0
  return Math.min(100, Math.max(0, Math.round(percentual)))
}

export function painelFinanceiroEstaVazio(dados: RespostaPainelFinanceiroDto): boolean {
  const { atual } = dados
  return (
    atual.entradasCentavos === 0 &&
    atual.saidasCentavos === 0 &&
    atual.previstoFimMes.aReceberCentavos === 0 &&
    atual.previstoFimMes.aPagarCentavos === 0 &&
    atual.emAberto.cobrancasCentavos === 0 &&
    dados.despesasPorCategoria.length === 0
  )
}
