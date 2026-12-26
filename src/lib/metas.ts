// Contratos puros, cálculo de ritmo e formatadores de metas (GES.4).
import {
  calcularDiferencaDiasIso,
  ehDataIsoValida,
  formatarCentavosParaInputReais,
  formatarDataIsoBr,
  formatarMoedaCentavos,
  interpretarValorReaisParaCentavos,
} from './dinheiro.ts'
import type { SentidoBomIndicador, UnidadeIndicador } from './indicadores.ts'

export const TIPOS_RITMO_INDICADOR = ['posicao', 'fluxo_mensal', 'percentual'] as const
export type TipoRitmoIndicador = (typeof TIPOS_RITMO_INDICADOR)[number]

export const SITUACOES_META = [
  'atingida',
  'no_ritmo',
  'abaixo_do_ritmo',
  'comecou_hoje',
  'prazo_vencido',
  'sem_dados',
  'indisponivel',
] as const
export type SituacaoMeta = (typeof SITUACOES_META)[number]

export const DISPONIBILIDADES_META = [
  'disponivel',
  'bloco_desligado',
  'fora_do_catalogo',
] as const
export type DisponibilidadeMeta = (typeof DISPONIBILIDADES_META)[number]

export const UNIDADES_RITMO_META = ['mes', 'semana'] as const
export type UnidadeRitmoMeta = (typeof UNIDADES_RITMO_META)[number]

export const LIMITE_MIN_VALOR_META = 0
export const LIMITE_MAX_VALOR_META = 1_000_000_000
export const LIMITE_MAX_PERCENTUAL_META = 100
export const DIAS_POR_MES_RITMO = 30
export const DIAS_POR_SEMANA_RITMO = 7

// Indicadores que refletem o estado atual das cobranças e não guardam foto retroativa de datas passadas (GES.1).
export const INDICADORES_SEM_HISTORICO_RETROATIVO = new Set<string>([
  'dinheiro.em_atraso',
  'gestao.clientes_ativos_em_dia',
])

export function indicadorTemHistoricoRetroativo(indicadorId: string): boolean {
  return !INDICADORES_SEM_HISTORICO_RETROATIVO.has(indicadorId)
}

// Indicadores que ficam fora das metas neste card (GES.3/GES.4):
// - pessoas.saidas: é um limite mensal que pede outra conta;
// - retencao.em_risco: não guarda histórico retroativo.
export const INDICADORES_FORA_DE_METAS = new Set<string>([
  'pessoas.saidas',
  'retencao.em_risco',
])

export function indicadorAceitaMeta(indicadorId: string): boolean {
  return !INDICADORES_FORA_DE_METAS.has(indicadorId)
}

export function mensagemIndicadorForaDeMetas(nomeIndicador?: string): string {
  if (nomeIndicador) {
    return `O indicador ${nomeIndicador} não está disponível para metas.`
  }
  return 'Este indicador não está disponível para metas.'
}

export function mensagemPrazoFluxoMensal(nomeIndicador: string): string {
  return `Para o indicador ${nomeIndicador}, o prazo precisa ficar dentro do mesmo mês de início, pois o valor zera a cada mês.`
}

export function formatarAvisoSemHistoricoMeta(fim: string): string {
  const prazoTexto = ehDataIsoValida(fim) ? formatarDataIsoBr(fim) : fim
  return `Este indicador não guarda histórico da data final; o valor reflete a situação atual até ${prazoTexto}.`
}

export const ROTULOS_SITUACAO_META: Readonly<Record<SituacaoMeta, string>> = {
  atingida: 'Meta atingida',
  no_ritmo: 'No ritmo',
  abaixo_do_ritmo: 'Abaixo do ritmo',
  comecou_hoje: 'Começou hoje',
  prazo_vencido: 'Prazo encerrado',
  sem_dados: 'Sem dados',
  indisponivel: 'Indisponível',
}

export const ROTULOS_TIPO_RITMO: Readonly<Record<TipoRitmoIndicador, string>> = {
  posicao: 'Posição no dia (variação líquida por período)',
  fluxo_mensal: 'Acumulado no mês (ritmo semanal a partir do dia 1º)',
  percentual: 'Taxa percentual (pontos percentuais por período)',
}

export interface IndicadorDisponivelMetaDto {
  id: string
  bloco: string
  nome: string
  unidade: UnidadeIndicador
  sentidoBom: SentidoBomIndicador
  tipoRitmo: TipoRitmoIndicador
  valorAtual: number | null
  temMetaAtiva: boolean
}

export interface MetaCalculadaDto {
  id: string
  espacoId: string
  indicadorId: string
  indicadorNome: string
  bloco: string | null
  unidade: UnidadeIndicador | null
  sentidoBom: SentidoBomIndicador | null
  tipoRitmo: TipoRitmoIndicador | null
  inicio: string
  fim: string
  valorInicial: number | null
  valorAtual: number | null
  valorAlvo: number
  faltam: number | null
  ritmoNecessario: number | null
  ritmoAtual: number | null
  unidadeRitmo: UnidadeRitmoMeta | null
  periodosRestantes: number
  percentualConcluido: number | null
  situacao: SituacaoMeta
  disponibilidade: DisponibilidadeMeta
  semHistoricoNoPrazo: boolean
  ativa: boolean
  criadoPor: string
  criadoEm: string
  atualizadoEm: string
}

export interface RealizadoContraMetaDto {
  metaId: string
  indicadorId: string
  indicadorNome: string
  unidade: UnidadeIndicador | null
  sentidoBom: SentidoBomIndicador | null
  tipoRitmo: TipoRitmoIndicador | null
  inicio: string
  fim: string
  valorInicial: number | null
  valorAtual: number | null
  valorAlvo: number
  faltam: number | null
  ritmoNecessario: number | null
  ritmoAtual: number | null
  unidadeRitmo: UnidadeRitmoMeta | null
  percentualConcluido: number | null
  situacao: SituacaoMeta
  disponibilidade: DisponibilidadeMeta
  semHistoricoNoPrazo: boolean
}

export interface RespostaMetasDto {
  hoje: string
  fuso: string
  metas: MetaCalculadaDto[]
  indicadoresDisponiveis: IndicadorDisponivelMetaDto[]
}

export interface EntradaCalculoRitmoMeta {
  indicadorId: string
  unidade: UnidadeIndicador
  sentidoBom: SentidoBomIndicador
  inicio: string
  fim: string
  hoje: string
  valorInicial: number | null
  valorAtual: number | null
  valorAlvo: number
}

export interface ResultadoCalculoRitmoMeta {
  tipoRitmo: TipoRitmoIndicador
  faltam: number | null
  ritmoNecessario: number | null
  ritmoAtual: number | null
  unidadeRitmo: UnidadeRitmoMeta | null
  periodosRestantes: number
  percentualConcluido: number | null
  situacao: SituacaoMeta
  semHistoricoNoPrazo: boolean
}

export function classificarTipoRitmoIndicador(
  indicadorId: string,
  unidade: UnidadeIndicador,
): TipoRitmoIndicador {
  if (unidade === 'percentual') return 'percentual'
  if (indicadorId === 'dinheiro.recebido' || indicadorId === 'pessoas.entradas') {
    return 'fluxo_mensal'
  }
  return 'posicao'
}

export function formatarValorIndicadorMeta(
  valor: number | null | undefined,
  unidade: UnidadeIndicador | null,
): string {
  if (valor === null || valor === undefined || !Number.isFinite(valor)) {
    return 'Sem dados'
  }
  if (unidade === 'centavos') {
    return formatarMoedaCentavos(Math.round(valor))
  }
  if (unidade === 'percentual') {
    return `${Math.round(valor)}%`
  }
  return new Intl.NumberFormat('pt-BR').format(Math.round(valor))
}

export function formatarVariacaoRitmo(
  valor: number,
  unidade: UnidadeIndicador,
  modo: 'comum' | 'teto' | 'piso' = 'comum',
): string {
  const absoluto = Math.abs(valor)
  const fator = unidade === 'centavos' ? 1 : 10
  const semRuido = Number((absoluto * fator).toFixed(6))
  const arredondado =
    modo === 'teto'
      ? Math.ceil(semRuido)
      : modo === 'piso'
        ? Math.floor(semRuido)
        : Math.round(semRuido)

  if (unidade === 'centavos') {
    return formatarMoedaCentavos(arredondado)
  }
  const numero = arredondado / fator
  const formatado = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(numero)
  if (unidade === 'percentual') return `${formatado} p.p.`
  return formatado
}

function limitarPercentual(valor: number): number {
  if (!Number.isFinite(valor)) return 0
  return Math.min(100, Math.max(0, Math.round(valor)))
}

function calcularPercentualConcluido(params: {
  tipoRitmo: TipoRitmoIndicador
  sentidoBom: SentidoBomIndicador
  valorInicial: number | null
  valorAtual: number
  valorAlvo: number
  atingida: boolean
}): number | null {
  if (params.atingida) return 100

  if (params.tipoRitmo === 'fluxo_mensal') {
    if (params.valorAlvo <= 0) return 100
    return limitarPercentual((params.valorAtual / params.valorAlvo) * 100)
  }

  if (params.valorInicial === null) {
    if (params.sentidoBom === 'subir' && params.valorAlvo > 0) {
      return limitarPercentual((params.valorAtual / params.valorAlvo) * 100)
    }
    return null
  }

  const distanciaTotal =
    params.sentidoBom === 'subir'
      ? params.valorAlvo - params.valorInicial
      : params.valorInicial - params.valorAlvo
  if (distanciaTotal <= 0) return 0

  const avanco =
    params.sentidoBom === 'subir'
      ? params.valorAtual - params.valorInicial
      : params.valorInicial - params.valorAtual
  return limitarPercentual((avanco / distanciaTotal) * 100)
}

function estaNoRitmoExato(
  avanco: number,
  diasDecorridos: number,
  faltam: number,
  diasRestantes: number,
): boolean {
  if (diasRestantes <= 0) return false
  if (diasDecorridos <= 0) return false
  // Compara avanco / diasDecorridos >= faltam / diasRestantes sem arredondamento prévio.
  if (
    Number.isSafeInteger(avanco) &&
    Number.isSafeInteger(faltam) &&
    Number.isSafeInteger(diasDecorridos) &&
    Number.isSafeInteger(diasRestantes)
  ) {
    return BigInt(avanco) * BigInt(diasRestantes) >= BigInt(faltam) * BigInt(diasDecorridos)
  }
  return avanco * diasRestantes >= faltam * diasDecorridos
}

export function calcularRitmoMeta(entrada: EntradaCalculoRitmoMeta): ResultadoCalculoRitmoMeta {
  if (
    !ehDataIsoValida(entrada.inicio) ||
    !ehDataIsoValida(entrada.fim) ||
    !ehDataIsoValida(entrada.hoje)
  ) {
    throw new RangeError('Datas ISO inválidas para cálculo de ritmo da meta.')
  }
  if (entrada.fim < entrada.inicio) {
    throw new RangeError('A data final da meta não pode ser anterior à data inicial.')
  }

  const tipoRitmo = classificarTipoRitmoIndicador(entrada.indicadorId, entrada.unidade)
  const prazoEncerrado = entrada.hoje > entrada.fim
  const semHistoricoNoPrazo = prazoEncerrado && !indicadorTemHistoricoRetroativo(entrada.indicadorId)

  if (tipoRitmo === 'fluxo_mensal' && entrada.inicio.slice(0, 7) !== entrada.fim.slice(0, 7)) {
    return {
      tipoRitmo,
      faltam: null,
      ritmoNecessario: null,
      ritmoAtual: null,
      unidadeRitmo: null,
      periodosRestantes: 0,
      percentualConcluido: null,
      situacao: 'sem_dados',
      semHistoricoNoPrazo,
    }
  }

  if (entrada.valorAtual === null) {
    return {
      tipoRitmo,
      faltam: null,
      ritmoNecessario: null,
      ritmoAtual: null,
      unidadeRitmo: tipoRitmo === 'fluxo_mensal' ? 'semana' : 'mes',
      periodosRestantes: 0,
      percentualConcluido: null,
      situacao: 'sem_dados',
      semHistoricoNoPrazo,
    }
  }

  const atingida =
    entrada.sentidoBom === 'subir'
      ? entrada.valorAtual >= entrada.valorAlvo
      : entrada.valorAtual <= entrada.valorAlvo

  const faltam = atingida
    ? 0
    : entrada.sentidoBom === 'subir'
      ? Math.max(0, entrada.valorAlvo - entrada.valorAtual)
      : Math.max(0, entrada.valorAtual - entrada.valorAlvo)

  const percentualConcluido = calcularPercentualConcluido({
    tipoRitmo,
    sentidoBom: entrada.sentidoBom,
    valorInicial: entrada.valorInicial,
    valorAtual: entrada.valorAtual,
    valorAlvo: entrada.valorAlvo,
    atingida,
  })

  if (atingida) {
    return {
      tipoRitmo,
      faltam: 0,
      ritmoNecessario: 0,
      ritmoAtual: null,
      unidadeRitmo: tipoRitmo === 'fluxo_mensal' ? 'semana' : 'mes',
      periodosRestantes: 0,
      percentualConcluido: 100,
      situacao: 'atingida',
      semHistoricoNoPrazo,
    }
  }

  // Prazo vencido sem atingir o alvo: nunca divide por zero.
  if (prazoEncerrado) {
    return {
      tipoRitmo,
      faltam,
      ritmoNecessario: null,
      ritmoAtual: null,
      unidadeRitmo: tipoRitmo === 'fluxo_mensal' ? 'semana' : 'mes',
      periodosRestantes: 0,
      percentualConcluido,
      situacao: 'prazo_vencido',
      semHistoricoNoPrazo,
    }
  }

  if (tipoRitmo === 'fluxo_mensal') {
    // dinheiro.recebido zera no dia 1º de cada mês: mede tempo decorrido desde o dia 1º do mês da meta.
    const inicioMes = `${entrada.fim.slice(0, 7)}-01`
    const unidadeRitmo: UnidadeRitmoMeta = 'semana'

    if (entrada.hoje < inicioMes) {
      const diasMes = calcularDiferencaDiasIso(inicioMes, entrada.fim) + 1
      const semanasRestantes = diasMes / DIAS_POR_SEMANA_RITMO
      return {
        tipoRitmo,
        faltam,
        ritmoNecessario: faltam / semanasRestantes,
        ritmoAtual: null,
        unidadeRitmo,
        periodosRestantes: Math.ceil(semanasRestantes),
        percentualConcluido,
        situacao: 'abaixo_do_ritmo',
        semHistoricoNoPrazo: false,
      }
    }

    const diasDecorridos = calcularDiferencaDiasIso(inicioMes, entrada.hoje) + 1
    const diasRestantes = calcularDiferencaDiasIso(entrada.hoje, entrada.fim)
    const semanasDecorridas = diasDecorridos / DIAS_POR_SEMANA_RITMO
    const ritmoAtual = entrada.valorAtual / semanasDecorridas

    // Último dia do prazo com algo faltando: Abaixo do ritmo, sem divisão por zero.
    if (diasRestantes <= 0) {
      return {
        tipoRitmo,
        faltam,
        ritmoNecessario: faltam,
        ritmoAtual,
        unidadeRitmo,
        periodosRestantes: 0,
        percentualConcluido,
        situacao: 'abaixo_do_ritmo',
        semHistoricoNoPrazo: false,
      }
    }

    const semanasRestantes = diasRestantes / DIAS_POR_SEMANA_RITMO
    const ritmoNecessario = faltam / semanasRestantes
    const noRitmo = estaNoRitmoExato(entrada.valorAtual, diasDecorridos, faltam, diasRestantes)

    return {
      tipoRitmo,
      faltam,
      ritmoNecessario,
      ritmoAtual,
      unidadeRitmo,
      periodosRestantes: Math.ceil(semanasRestantes),
      percentualConcluido,
      situacao: noRitmo ? 'no_ritmo' : 'abaixo_do_ritmo',
      semHistoricoNoPrazo: false,
    }
  }

  // Posição no dia ou percentual: sem piso de 1 mês; com menos de 30 dias restantes, exibe em semanas.
  const referencia = entrada.hoje < entrada.inicio ? entrada.inicio : entrada.hoje
  const diasRestantes = calcularDiferencaDiasIso(referencia, entrada.fim)
  const diasDecorridos =
    entrada.hoje <= entrada.inicio ? 0 : calcularDiferencaDiasIso(entrada.inicio, entrada.hoje)

  const emSemanas = diasRestantes < DIAS_POR_MES_RITMO
  const unidadeRitmo: UnidadeRitmoMeta = emSemanas ? 'semana' : 'mes'
  const divisor = emSemanas ? DIAS_POR_SEMANA_RITMO : DIAS_POR_MES_RITMO

  // Último dia do prazo com algo faltando: Abaixo do ritmo, sem divisão por zero.
  if (diasRestantes <= 0) {
    const avanco =
      entrada.valorInicial === null
        ? null
        : entrada.sentidoBom === 'subir'
          ? entrada.valorAtual - entrada.valorInicial
          : entrada.valorInicial - entrada.valorAtual
    const ritmoAtual =
      avanco !== null && diasDecorridos > 0 ? avanco / (diasDecorridos / divisor) : null

    return {
      tipoRitmo,
      faltam,
      ritmoNecessario: faltam,
      ritmoAtual,
      unidadeRitmo,
      periodosRestantes: 0,
      percentualConcluido,
      situacao: 'abaixo_do_ritmo',
      semHistoricoNoPrazo: false,
    }
  }

  const periodosRestantesExatos = diasRestantes / divisor
  const ritmoNecessario = faltam / periodosRestantesExatos

  if (entrada.valorInicial === null) {
    return {
      tipoRitmo,
      faltam,
      ritmoNecessario,
      ritmoAtual: null,
      unidadeRitmo,
      periodosRestantes: Math.ceil(periodosRestantesExatos),
      percentualConcluido,
      situacao: 'sem_dados',
      semHistoricoNoPrazo: false,
    }
  }

  // Dia da criação (ou antes do início): sem tempo decorrido para medir ritmo, selo neutro "Começou hoje".
  if (diasDecorridos <= 0) {
    return {
      tipoRitmo,
      faltam,
      ritmoNecessario,
      ritmoAtual: null,
      unidadeRitmo,
      periodosRestantes: Math.ceil(periodosRestantesExatos),
      percentualConcluido,
      situacao: 'comecou_hoje',
      semHistoricoNoPrazo: false,
    }
  }

  const avancoTotal =
    entrada.sentidoBom === 'subir'
      ? entrada.valorAtual - entrada.valorInicial
      : entrada.valorInicial - entrada.valorAtual
  const ritmoAtual = avancoTotal / (diasDecorridos / divisor)
  const noRitmo = estaNoRitmoExato(avancoTotal, diasDecorridos, faltam, diasRestantes)

  return {
    tipoRitmo,
    faltam,
    ritmoNecessario,
    ritmoAtual,
    unidadeRitmo,
    periodosRestantes: Math.ceil(periodosRestantesExatos),
    percentualConcluido,
    situacao: noRitmo ? 'no_ritmo' : 'abaixo_do_ritmo',
    semHistoricoNoPrazo: false,
  }
}

export function formatarResumoRitmoMeta(meta: Pick<
  MetaCalculadaDto,
  | 'indicadorNome'
  | 'unidade'
  | 'sentidoBom'
  | 'tipoRitmo'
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
>): string {
  if (meta.disponibilidade === 'bloco_desligado') {
    return 'Indicador indisponível porque o bloco está desativado neste espaço.'
  }
  if (meta.disponibilidade === 'fora_do_catalogo') {
    return 'Indicador não faz mais parte do catálogo.'
  }

  const unidade = meta.unidade
  const alvoTexto = formatarValorIndicadorMeta(meta.valorAlvo, unidade)
  const atualTexto = formatarValorIndicadorMeta(meta.valorAtual, unidade)
  const prazoTexto = ehDataIsoValida(meta.fim) ? formatarDataIsoBr(meta.fim) : meta.fim
  const avisoSemHistorico = meta.semHistoricoNoPrazo
    ? ` ${formatarAvisoSemHistoricoMeta(meta.fim)}`
    : ''

  if (meta.situacao === 'atingida') {
    return `Meta atingida: atual ${atualTexto} (alvo ${alvoTexto}).${avisoSemHistorico}`
  }

  if (meta.situacao === 'prazo_vencido') {
    const faltaTexto =
      meta.faltam !== null && unidade
        ? `, faltaram ${formatarVariacaoRitmo(meta.faltam, unidade, 'teto')}`
        : ''
    return `Prazo encerrado em ${prazoTexto}: atual ${atualTexto} (alvo ${alvoTexto}${faltaTexto}).${avisoSemHistorico}`
  }

  if (meta.situacao === 'sem_dados' || !unidade || !meta.sentidoBom) {
    if (meta.ritmoNecessario !== null && unidade && meta.unidadeRitmo) {
      const porPeriodo = meta.unidadeRitmo === 'semana' ? 'por semana' : 'por mês'
      return `Sem base inicial para medir o ritmo; precisa de ${formatarVariacaoRitmo(meta.ritmoNecessario, unidade, 'teto')} ${porPeriodo} até ${prazoTexto}.`
    }
    return 'Sem dados no período atual para calcular o ritmo.'
  }

  const porPeriodo = meta.unidadeRitmo === 'semana' ? 'por semana' : 'por mês'
  const modoNecessario = meta.situacao === 'no_ritmo' ? 'comum' : 'teto'
  const necessarioTexto = formatarVariacaoRitmo(meta.ritmoNecessario ?? 0, unidade, modoNecessario)
  const nomeMinusculo = meta.indicadorNome.toLowerCase()

  // Último dia do prazo ainda sem atingir o alvo.
  if (meta.periodosRestantes === 0 && meta.faltam !== null && meta.faltam > 0) {
    const faltaHoje = formatarVariacaoRitmo(meta.faltam, unidade, 'teto')
    const verbo = meta.sentidoBom === 'descer' ? 'reduzir' : 'alcançar'
    return `Último dia do prazo (${prazoTexto}): falta ${verbo} ${faltaHoje} para chegar a ${alvoTexto} em ${nomeMinusculo}.`
  }

  // Dia da criação (sem tempo decorrido para calcular velocidade atual).
  if (meta.ritmoAtual === null) {
    if (meta.sentidoBom === 'descer') {
      return `Para baixar ${nomeMinusculo} para ${alvoTexto} até ${prazoTexto}, precisa reduzir ${necessarioTexto} ${porPeriodo} (acompanhamento iniciado hoje).`
    }
    if (meta.tipoRitmo === 'fluxo_mensal') {
      return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa de ${necessarioTexto} ${porPeriodo} (acompanhamento iniciado hoje).`
    }
    if (meta.tipoRitmo === 'percentual') {
      return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa subir ${necessarioTexto} ${porPeriodo} (acompanhamento iniciado hoje).`
    }
    return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa crescer ${necessarioTexto} ${porPeriodo} (acompanhamento iniciado hoje).`
  }

  const ritmoAtualNumero = meta.ritmoAtual
  const modoAtual =
    meta.situacao === 'no_ritmo'
      ? 'comum'
      : ritmoAtualNumero < 0
        ? 'teto'
        : 'piso'
  const atualRitmoTexto = formatarVariacaoRitmo(ritmoAtualNumero, unidade, modoAtual)

  if (meta.sentidoBom === 'descer') {
    const trechoAtual =
      ritmoAtualNumero < 0
        ? `está subindo ${atualRitmoTexto} ${porPeriodo} (na direção contrária)`
        : `está reduzindo ${atualRitmoTexto} ${porPeriodo}`
    return `Para baixar ${nomeMinusculo} para ${alvoTexto} até ${prazoTexto}, precisa reduzir ${necessarioTexto} ${porPeriodo}; ${trechoAtual}.`
  }

  if (meta.tipoRitmo === 'fluxo_mensal') {
    return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa de ${necessarioTexto} ${porPeriodo}; está em ${atualRitmoTexto} ${porPeriodo}.`
  }

  if (meta.tipoRitmo === 'percentual') {
    const trechoAtual =
      ritmoAtualNumero < 0
        ? `está caindo ${atualRitmoTexto} ${porPeriodo}`
        : `está subindo ${atualRitmoTexto} ${porPeriodo}`
    return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa subir ${necessarioTexto} ${porPeriodo}; ${trechoAtual}.`
  }

  const trechoAtual =
    ritmoAtualNumero < 0
      ? `está caindo ${atualRitmoTexto} ${porPeriodo}`
      : `está em ${atualRitmoTexto} ${porPeriodo} (crescimento líquido)`
  return `Para chegar a ${alvoTexto} em ${nomeMinusculo} até ${prazoTexto}, precisa crescer ${necessarioTexto} ${porPeriodo}; ${trechoAtual}.`
}

export function formatarRealizadoContraMetaTexto(
  item: Pick<RealizadoContraMetaDto, 'valorAtual' | 'valorAlvo' | 'unidade' | 'situacao'>,
): string {
  const atual = formatarValorIndicadorMeta(item.valorAtual, item.unidade)
  const alvo = formatarValorIndicadorMeta(item.valorAlvo, item.unidade)
  return `${atual} · meta ${alvo} · ${ROTULOS_SITUACAO_META[item.situacao]}`
}

export function formatarValorParaInputMeta(
  valor: number,
  unidade: UnidadeIndicador,
): string {
  if (unidade === 'centavos') {
    return formatarCentavosParaInputReais(valor)
  }
  return String(Math.round(valor))
}

export function converterTextoParaValorAlvoMeta(
  textoBruto: string,
  unidade: UnidadeIndicador,
): { ok: true; valor: number } | { ok: false; message: string } {
  const limpo = textoBruto.trim()
  if (!limpo) {
    return { ok: false, message: 'Informe o valor alvo.' }
  }

  if (unidade === 'centavos') {
    const centavos = interpretarValorReaisParaCentavos(limpo, LIMITE_MAX_VALOR_META)
    if (centavos === null) {
      return { ok: false, message: 'Informe um valor em reais válido (por exemplo: 4.500,00).' }
    }
    return { ok: true, valor: centavos }
  }

  const semPorcento = unidade === 'percentual' ? limpo.replace(/%$/, '').trim() : limpo
  if (!/^\d+$/.test(semPorcento)) {
    return {
      ok: false,
      message:
        unidade === 'percentual'
          ? 'Informe um percentual inteiro entre 0 e 100.'
          : 'Informe um número inteiro não negativo.',
    }
  }

  const inteiro = Number(semPorcento)
  if (!Number.isSafeInteger(inteiro) || inteiro < LIMITE_MIN_VALOR_META) {
    return { ok: false, message: 'O valor alvo não pode ser negativo.' }
  }
  if (unidade === 'percentual' && inteiro > LIMITE_MAX_PERCENTUAL_META) {
    return { ok: false, message: 'Para indicadores percentuais, o alvo precisa ficar entre 0% e 100%.' }
  }
  if (inteiro > LIMITE_MAX_VALOR_META) {
    return { ok: false, message: 'O valor alvo ultrapassa o limite permitido.' }
  }
  return { ok: true, valor: inteiro }
}
