import { MOTIVOS_DESCONTO, type MotivoDesconto, type TipoRelacao } from '../pacotes/tipos.ts'

export { MOTIVOS_DESCONTO, type MotivoDesconto }

export const TIPOS_OFERTA = ['recorrente', 'creditos', 'avulsa'] as const
export type TipoOferta = (typeof TIPOS_OFERTA)[number]

export const PERIODICIDADES_OFERTA = ['mensal', 'trimestral', 'semestral', 'anual'] as const
export type PeriodicidadeOferta = (typeof PERIODICIDADES_OFERTA)[number]

export const ROTULOS_TIPO_OFERTA: Readonly<Record<TipoOferta, string>> = {
  recorrente: 'Recorrente',
  creditos: 'Pacote de créditos',
  avulsa: 'Avulsa',
}

export const ROTULOS_PERIODICIDADE_OFERTA: Readonly<Record<PeriodicidadeOferta, string>> = {
  mensal: 'por mês',
  trimestral: 'por trimestre',
  semestral: 'por semestre',
  anual: 'por ano',
}

export const ROTULOS_PERIODICIDADE_SELETOR: Readonly<Record<PeriodicidadeOferta, string>> = {
  mensal: 'Mensal',
  trimestral: 'Trimestral',
  semestral: 'Semestral',
  anual: 'Anual',
}

export const LIMITE_NOME_OFERTA = 120
export const LIMITE_MIN_CREDITOS_OFERTA = 1
export const LIMITE_MAX_CREDITOS_OFERTA = 1000
export const LIMITE_MIN_VALIDADE_DIAS_OFERTA = 1
export const LIMITE_MAX_VALIDADE_DIAS_OFERTA = 3650
export const LIMITE_MIN_IDADE_OFERTA = 0
export const LIMITE_MAX_IDADE_OFERTA = 120
export const LIMITE_MIN_VALOR_CENTAVOS = 0
export const LIMITE_MAX_VALOR_CENTAVOS = 100_000_000

export const TIPOS_DESCONTO = ['percentual', 'valor_fixo'] as const
export type TipoDesconto = (typeof TIPOS_DESCONTO)[number]

export const ROTULOS_TIPO_DESCONTO: Readonly<Record<TipoDesconto, string>> = {
  percentual: 'Percentual',
  valor_fixo: 'Valor fixo',
}

export const ROTULOS_MOTIVO_DESCONTO: Readonly<Record<MotivoDesconto, string>> = {
  irmao: 'Irmão',
  bolsa: 'Bolsa',
  pagamento_antecipado: 'Pagamento antecipado',
  combinado: 'Combinado',
}

export const ROTULOS_RESUMO_MOTIVO_DESCONTO: Readonly<Record<MotivoDesconto, string>> = {
  irmao: 'desconto de irmão',
  bolsa: 'bolsa',
  pagamento_antecipado: 'pagamento antecipado',
  combinado: 'desconto combinado',
}

export const LIMITE_NOME_DESCONTO = 120
export const LIMITE_MIN_PERCENTUAL_CENTESIMOS = 0
export const LIMITE_MAX_PERCENTUAL_CENTESIMOS = 10_000

export const RECEBEDORES_ASSINATURA = ['espaco', 'organizacao'] as const
export type RecebedorAssinatura = (typeof RECEBEDORES_ASSINATURA)[number]

export const ORIGENS_CRIACAO_ASSINATURA = ['nova', 'troca_grupo', 'troca_oferta'] as const
export type OrigemCriacaoAssinatura = (typeof ORIGENS_CRIACAO_ASSINATURA)[number]

export const ROTULOS_RECEBEDOR_ASSINATURA: Readonly<Record<RecebedorAssinatura, string>> = {
  espaco: 'Espaço',
  organizacao: 'Organização parceira',
}

export const LIMITE_MIN_DIA_VENCIMENTO = 1
export const LIMITE_MAX_DIA_VENCIMENTO = 28
export const ANTECEDENCIA_COBRANCA_PADRAO_DIAS = 10
export const LIMITE_MIN_ANTECEDENCIA_COBRANCA_DIAS = 0
export const LIMITE_MAX_ANTECEDENCIA_COBRANCA_DIAS = 28

export const SITUACOES_COBRANCA = ['aberta', 'parcial', 'paga', 'cancelada'] as const
export type SituacaoCobranca = (typeof SITUACOES_COBRANCA)[number]

export const ROTULOS_SITUACAO_COBRANCA: Readonly<Record<SituacaoCobranca, string>> = {
  aberta: 'Aberta',
  parcial: 'Parcial',
  paga: 'Paga',
  cancelada: 'Cancelada',
}

export const ESTADOS_PROVEDOR_COBRANCA = ['criada', 'confirmada', 'recebida'] as const
export type EstadoProvedorCobranca = (typeof ESTADOS_PROVEDOR_COBRANCA)[number]

export const ROTULOS_ESTADO_PROVEDOR_COBRANCA: Readonly<Record<EstadoProvedorCobranca, string>> = {
  criada: 'Criada',
  confirmada: 'Confirmada',
  recebida: 'Recebida',
}

export const PENDENCIAS_PROVEDOR_COBRANCA = ['estorno', 'pagamento_divergente', 'devolucao'] as const
export type PendenciaProvedorCobranca = (typeof PENDENCIAS_PROVEDOR_COBRANCA)[number]

export const ROTULOS_PENDENCIA_PROVEDOR_COBRANCA: Readonly<Record<PendenciaProvedorCobranca, string>> = {
  estorno: 'Estorno do provedor para conferir',
  pagamento_divergente: 'Pagamento divergente para conferir',
  // Não vem do provedor: a inscrição paga foi cancelada e o dono decide se devolve (DIN.18).
  devolucao: 'Taxa paga: decidir devolução',
}

// O que o dono fez com a taxa paga de quem cancelou (EVT.2). Só "devolvida" tira o valor da conta.
export const DESFECHOS_DEVOLUCAO = ['devolvida', 'mantida'] as const
export type DesfechoDevolucao = (typeof DESFECHOS_DEVOLUCAO)[number]

const ORDEM_ESTADO_PROVEDOR: Readonly<Record<EstadoProvedorCobranca, number>> = {
  criada: 1,
  confirmada: 2,
  recebida: 3,
}

export function obterOrdemEstadoProvedor(estado: EstadoProvedorCobranca | null): number {
  return estado === null ? 0 : ORDEM_ESTADO_PROVEDOR[estado]
}

// O estado do provedor só avança (null -> criada -> confirmada -> recebida), nunca recua.
export function avancarEstadoProvedor(
  atual: EstadoProvedorCobranca | null,
  novo: EstadoProvedorCobranca,
): EstadoProvedorCobranca {
  return obterOrdemEstadoProvedor(novo) > obterOrdemEstadoProvedor(atual) ? novo : (atual ?? novo)
}

export function mapearFormaPagamentoProvedor(
  forma: 'pix' | 'boleto' | 'cartao' | 'outro' | undefined,
): FormaRecebimento {
  if (forma === 'pix' || forma === 'boleto' || forma === 'cartao') {
    return forma
  }
  return 'transferencia'
}

export const MOTIVOS_CANCELAMENTO_COBRANCA = [
  'erro_lancamento',
  'duplicada',
  'isencao',
  'acordo',
  'encerramento',
  'outro',
] as const
export type MotivoCancelamentoCobranca = (typeof MOTIVOS_CANCELAMENTO_COBRANCA)[number]

export const ROTULOS_MOTIVO_CANCELAMENTO_COBRANCA: Readonly<Record<MotivoCancelamentoCobranca, string>> = {
  erro_lancamento: 'Erro de lançamento',
  duplicada: 'Cobrança duplicada',
  isencao: 'Isenção ou cortesia',
  acordo: 'Substituída por acordo',
  encerramento: 'Encerramento do vínculo',
  outro: 'Outro motivo',
}

export const FORMAS_RECEBIMENTO = ['pix', 'dinheiro', 'cartao', 'transferencia', 'boleto'] as const
export type FormaRecebimento = (typeof FORMAS_RECEBIMENTO)[number]

export const ROTULOS_FORMA_RECEBIMENTO: Readonly<Record<FormaRecebimento, string>> = {
  pix: 'Pix',
  dinheiro: 'Dinheiro',
  cartao: 'Cartão',
  transferencia: 'Transferência',
  boleto: 'Boleto',
}

export const ORIGENS_RECEBIMENTO = ['manual', 'provedor'] as const
export type OrigemRecebimento = (typeof ORIGENS_RECEBIMENTO)[number]

export const ROTULOS_ORIGEM_RECEBIMENTO: Readonly<Record<OrigemRecebimento, string>> = {
  manual: 'Manual',
  provedor: 'Provedor',
}

export const FILTROS_COBRANCA_MES = ['todos', 'em_aberto', 'pagos'] as const
export type FiltroCobrancaMes = (typeof FILTROS_COBRANCA_MES)[number]

export const ROTULOS_FILTRO_COBRANCA_MES: Readonly<Record<FiltroCobrancaMes, string>> = {
  todos: 'Todos',
  em_aberto: 'Em aberto',
  pagos: 'Pagos',
}

export const TIPOS_ITEM_COBRANCA = ['regular', 'ajuste', 'parcela', 'avulsa'] as const
export type TipoItemCobranca = (typeof TIPOS_ITEM_COBRANCA)[number]

export const TIPOS_REFERENCIA_ITEM_COBRANCA = ['inscricao_evento'] as const
export type TipoReferenciaItemCobranca = (typeof TIPOS_REFERENCIA_ITEM_COBRANCA)[number]

export const LIMITE_DESCRICAO_COBRANCA_AVULSA = 120
export const MENSAGEM_VALOR_OBRIGATORIO_AVULSA = 'Informe o valor'

export const MOTIVOS_AJUSTE_ITEM_COBRANCA = ['negociacao', 'cortesia', 'correcao', 'outro'] as const
export type MotivoAjusteItemCobranca = (typeof MOTIVOS_AJUSTE_ITEM_COBRANCA)[number]

export const ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA: Readonly<Record<MotivoAjusteItemCobranca, string>> = {
  negociacao: 'Negociação',
  cortesia: 'Cortesia',
  correcao: 'Correção',
  outro: 'Outro motivo',
}

export const TIPOS_ACORDO = ['nova_data', 'desconto', 'parcelamento'] as const
export type TipoAcordo = (typeof TIPOS_ACORDO)[number]

export const ROTULOS_TIPO_ACORDO: Readonly<Record<TipoAcordo, string>> = {
  nova_data: 'Nova data',
  desconto: 'Desconto',
  parcelamento: 'Parcelamento',
}

export const LIMITE_MIN_PARCELAS_ACORDO = 2
export const LIMITE_MAX_PARCELAS_ACORDO = 12

export const TIPOS_REGRA_PERIODO = ['normal', 'desconto', 'pausar'] as const
export type TipoRegraPeriodo = (typeof TIPOS_REGRA_PERIODO)[number]

export const ROTULOS_TIPO_REGRA_PERIODO: Readonly<Record<TipoRegraPeriodo, string>> = {
  normal: 'Cobrar normal',
  desconto: 'Desconto',
  pausar: 'Pausar',
}

export const LIMITE_NOME_REGRA_PERIODO = 60
export const LIMITE_MIN_PERCENTUAL_REGRA_PERIODO = 1
export const LIMITE_MAX_PERCENTUAL_REGRA_PERIODO = 99

export const MOTIVOS_PAUSA = ['lesao', 'viagem', 'financeiro', 'outro'] as const
export type MotivoPausa = (typeof MOTIVOS_PAUSA)[number]

export const ROTULOS_MOTIVO_PAUSA: Readonly<Record<MotivoPausa, string>> = {
  lesao: 'Lesão',
  viagem: 'Viagem',
  financeiro: 'Financeiro',
  outro: 'Outro',
}

export const LIMITE_DESCRICAO_ITEM_COBRANCA = 200
export const LIMITE_ID_EXTERNO_COBRANCA = 120
export const LIMITE_ID_EXTERNO_RECEBIMENTO = 200
export const LIMITE_LINK_PAGAMENTO_COBRANCA = 500
export const LIMITE_MIN_VALOR_ITEM_CENTAVOS = 1
export const LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS = 1_000_000_000
export const LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS = 1
export const LIMITE_MIN_TAXA_CENTAVOS = 0
export const LIMITE_MAX_ITENS_POR_COBRANCA = 50

const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/
const PADRAO_MES_ISO = /^(\d{4})-(0[1-9]|1[0-2])$/
const MS_POR_DIA_UTC = 24 * 60 * 60 * 1000

const NOMES_MESES_PT_BR = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const

export function ehMesIsoValido(valor: string): boolean {
  return PADRAO_MES_ISO.test(valor)
}

export function obterMesIso(dataIso: string): string {
  if (!ehDataIsoValida(dataIso)) {
    throw new RangeError('Data ISO inválida para extração de mês.')
  }
  return dataIso.slice(0, 7)
}

export function adicionarMesesIso(mesIso: string, meses: number): string {
  if (!ehMesIsoValido(mesIso)) {
    throw new RangeError('Mês ISO inválido (esperado AAAA-MM).')
  }
  if (!Number.isSafeInteger(meses)) {
    throw new RangeError('Quantidade de meses deve ser um número inteiro.')
  }
  const ano = Number(mesIso.slice(0, 4))
  const mesZero = Number(mesIso.slice(5, 7)) - 1
  const totalMeses = ano * 12 + mesZero + meses
  const novoAno = Math.floor(totalMeses / 12)
  const novoMes = ((totalMeses % 12) + 12) % 12
  return `${String(novoAno).padStart(4, '0')}-${String(novoMes + 1).padStart(2, '0')}`
}

export function formatarMesAnoExtenso(mesIso: string): string {
  if (!ehMesIsoValido(mesIso)) return mesIso
  const ano = mesIso.slice(0, 4)
  const indiceMes = Number(mesIso.slice(5, 7)) - 1
  return `${NOMES_MESES_PT_BR[indiceMes]} de ${ano}`
}

export function obterDiaIsoNoFuso(instante: Date | string, fuso = 'America/Sao_Paulo'): string {
  const data = instante instanceof Date ? instante : new Date(instante)
  if (Number.isNaN(data.getTime())) {
    throw new RangeError('Instante inválido para conversão de fuso.')
  }
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(data)
  const ano = partes.find((p) => p.type === 'year')?.value
  const mes = partes.find((p) => p.type === 'month')?.value
  const dia = partes.find((p) => p.type === 'day')?.value
  if (!ano || !mes || !dia) {
    throw new RangeError('Não foi possível formatar a data no fuso informado.')
  }
  return `${ano}-${mes}-${dia}`
}

export function ehDataIsoValida(valor: string): boolean {
  const partes = PADRAO_DATA_ISO.exec(valor)
  if (!partes) return false
  const ano = Number(partes[1])
  const mes = Number(partes[2])
  const dia = Number(partes[3])
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  )
}

export function ehPrimeiroDiaDoMesIso(valor: string): boolean {
  return ehDataIsoValida(valor) && valor.endsWith('-01')
}

export function calcularDiferencaDiasIso(dataInicialIso: string, dataFinalIso: string): number {
  if (!ehDataIsoValida(dataInicialIso) || !ehDataIsoValida(dataFinalIso)) {
    throw new RangeError('Datas ISO inválidas para cálculo de diferença em dias.')
  }
  const [anoIni, mesIni, diaIni] = dataInicialIso.split('-').map(Number)
  const [anoFim, mesFim, diaFim] = dataFinalIso.split('-').map(Number)
  const msIni = Date.UTC(anoIni!, mesIni! - 1, diaIni!)
  const msFim = Date.UTC(anoFim!, mesFim! - 1, diaFim!)
  return Math.trunc((msFim - msIni) / MS_POR_DIA_UTC)
}

export function calcularSituacaoCobranca(
  valorTotalCentavos: number,
  totalRecebidoCentavos: number,
  cancelada: boolean,
): SituacaoCobranca {
  if (!Number.isSafeInteger(valorTotalCentavos) || valorTotalCentavos < 1) {
    throw new RangeError('valorTotalCentavos deve ser um inteiro positivo.')
  }
  if (!Number.isSafeInteger(totalRecebidoCentavos) || totalRecebidoCentavos < 0) {
    throw new RangeError('totalRecebidoCentavos deve ser um inteiro não negativo.')
  }
  if (cancelada) return 'cancelada'
  if (totalRecebidoCentavos === 0) return 'aberta'
  if (totalRecebidoCentavos < valorTotalCentavos) return 'parcial'
  return 'paga'
}

export function calcularSaldoCobranca(
  valorTotalCentavos: number,
  totalRecebidoCentavos: number,
  situacao: SituacaoCobranca,
): number {
  if (!Number.isSafeInteger(valorTotalCentavos) || valorTotalCentavos < 0) {
    throw new RangeError('valorTotalCentavos deve ser um inteiro não negativo.')
  }
  if (!Number.isSafeInteger(totalRecebidoCentavos) || totalRecebidoCentavos < 0) {
    throw new RangeError('totalRecebidoCentavos deve ser um inteiro não negativo.')
  }
  if (situacao === 'cancelada') return 0
  return Math.max(0, valorTotalCentavos - totalRecebidoCentavos)
}

export function calcularDiasAtrasoCobranca(params: {
  vencimento: string
  hoje: string
  saldoCentavos: number
  situacao: SituacaoCobranca
}): number {
  if (params.situacao === 'cancelada' || params.situacao === 'paga' || params.saldoCentavos <= 0) {
    return 0
  }
  const diferenca = calcularDiferencaDiasIso(params.vencimento, params.hoje)
  return diferenca > 0 ? diferenca : 0
}

const PASSO_MESES_PERIODICIDADE: Readonly<Record<PeriodicidadeOferta, number>> = {
  mensal: 1,
  trimestral: 3,
  semestral: 6,
  anual: 12,
}

export function obterPassoMesesPeriodicidade(periodicidade: PeriodicidadeOferta): number {
  return PASSO_MESES_PERIODICIDADE[periodicidade]
}

export function obterCompetenciaIso(dataIso: string): string {
  if (!ehDataIsoValida(dataIso)) {
    throw new RangeError('Data ISO inválida para competência.')
  }
  return `${dataIso.slice(0, 7)}-01`
}

export function adicionarMesesCompetenciaIso(competenciaIso: string, meses: number): string {
  if (!ehPrimeiroDiaDoMesIso(competenciaIso)) {
    throw new RangeError('Competência ISO inválida (esperado AAAA-MM-01).')
  }
  if (!Number.isSafeInteger(meses)) {
    throw new RangeError('Quantidade de meses deve ser um número inteiro.')
  }
  const ano = Number(competenciaIso.slice(0, 4))
  const mesZero = Number(competenciaIso.slice(5, 7)) - 1
  const totalMeses = ano * 12 + mesZero + meses
  const novoAno = Math.floor(totalMeses / 12)
  const novoMes = ((totalMeses % 12) + 12) % 12
  return `${String(novoAno).padStart(4, '0')}-${String(novoMes + 1).padStart(2, '0')}-01`
}

export function calcularDiferencaMesesCompetenciaIso(inicialIso: string, alvoIso: string): number {
  if (!ehPrimeiroDiaDoMesIso(inicialIso) || !ehPrimeiroDiaDoMesIso(alvoIso)) {
    throw new RangeError('Competências ISO inválidas (esperado AAAA-MM-01).')
  }
  const anoIni = Number(inicialIso.slice(0, 4))
  const mesIni = Number(inicialIso.slice(5, 7))
  const anoAlvo = Number(alvoIso.slice(0, 4))
  const mesAlvo = Number(alvoIso.slice(5, 7))
  return (anoAlvo - anoIni) * 12 + (mesAlvo - mesIni)
}

export function subtrairDiasIso(dataIso: string, dias: number): string {
  if (!ehDataIsoValida(dataIso)) {
    throw new RangeError('Data ISO inválida para subtração de dias.')
  }
  if (!Number.isSafeInteger(dias)) {
    throw new RangeError('Quantidade de dias deve ser um número inteiro.')
  }
  const [ano, mes, dia] = dataIso.split('-').map(Number)
  const data = new Date(Date.UTC(ano!, mes! - 1, dia! - dias))
  const a = String(data.getUTCFullYear()).padStart(4, '0')
  const m = String(data.getUTCMonth() + 1).padStart(2, '0')
  const d = String(data.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${d}`
}

export function somarDiasIso(dataIso: string, dias: number): string {
  return subtrairDiasIso(dataIso, -dias)
}

export function dividirValorEmParcelas(
  valorTotalCentavos: number,
  quantidadeParcelas: number,
): number[] {
  if (!Number.isSafeInteger(valorTotalCentavos) || valorTotalCentavos < 1) {
    throw new RangeError('valorTotalCentavos deve ser um inteiro positivo.')
  }
  if (
    !Number.isSafeInteger(quantidadeParcelas) ||
    quantidadeParcelas < LIMITE_MIN_PARCELAS_ACORDO ||
    quantidadeParcelas > LIMITE_MAX_PARCELAS_ACORDO
  ) {
    throw new RangeError(
      `quantidadeParcelas deve ficar entre ${LIMITE_MIN_PARCELAS_ACORDO} e ${LIMITE_MAX_PARCELAS_ACORDO}.`,
    )
  }
  const base = Math.floor(valorTotalCentavos / quantidadeParcelas)
  if (base < 1) {
    throw new RangeError('O valor é muito baixo para dividir nesta quantidade de parcelas.')
  }
  const resto = valorTotalCentavos % quantidadeParcelas
  return Array.from({ length: quantidadeParcelas }, (_, indice) =>
    indice === 0 ? base + resto : base,
  )
}

export function formatarCompetenciaMesAno(competenciaIso: string): string {
  if (!ehPrimeiroDiaDoMesIso(competenciaIso)) {
    throw new RangeError('Competência ISO inválida para formatação.')
  }
  return `${competenciaIso.slice(5, 7)}/${competenciaIso.slice(0, 4)}`
}

export function montarDescricaoItemCobranca(nomeOferta: string, competenciaIso: string): string {
  const nomeLimpo = nomeOferta.trim()
  const sufixo = formatarCompetenciaMesAno(competenciaIso)
  const completa = `${nomeLimpo} ${sufixo}`
  if (completa.length <= LIMITE_DESCRICAO_ITEM_COBRANCA) {
    return completa
  }
  const limiteNome = LIMITE_DESCRICAO_ITEM_COBRANCA - sufixo.length - 1
  return `${nomeLimpo.slice(0, limiteNome).trimEnd()} ${sufixo}`
}

export function montarDescricaoItemCobrancaComRegra(
  nomeOferta: string,
  competenciaIso: string,
  nomeRegra: string,
): string {
  const base = montarDescricaoItemCobranca(nomeOferta, competenciaIso)
  const regraLimpa = nomeRegra.trim()
  if (!regraLimpa) return base
  const sufixoRegra = ` (${regraLimpa})`
  const completa = `${base}${sufixoRegra}`
  if (completa.length <= LIMITE_DESCRICAO_ITEM_COBRANCA) {
    return completa
  }
  const limiteBase = Math.max(1, LIMITE_DESCRICAO_ITEM_COBRANCA - sufixoRegra.length)
  return `${base.slice(0, limiteBase).trimEnd()}${sufixoRegra}`
}

export function dataEstaNoPeriodoInclusivo(
  dataIso: string,
  inicioIso: string,
  fimIso: string,
): boolean {
  return inicioIso <= dataIso && dataIso <= fimIso
}

export function periodosSeSobrepoem(
  a: { inicio: string; fim: string },
  b: { inicio: string; fim: string },
): boolean {
  return a.inicio <= b.fim && a.fim >= b.inicio
}

// Aplica desconto inteiro (1 a 99%) de uma regra de período com arredondamento half-up,
// garantindo piso de 1 centavo (cobranca_itens exige valor >= 1).
export function calcularValorComDescontoPeriodo(
  valorCombinadoCentavos: number,
  percentual: number,
): number {
  if (!Number.isSafeInteger(valorCombinadoCentavos) || valorCombinadoCentavos < 1) {
    throw new RangeError('valorCombinadoCentavos deve ser um inteiro positivo.')
  }
  if (
    !Number.isSafeInteger(percentual) ||
    percentual < LIMITE_MIN_PERCENTUAL_REGRA_PERIODO ||
    percentual > LIMITE_MAX_PERCENTUAL_REGRA_PERIODO
  ) {
    throw new RangeError(
      `percentual deve ser um inteiro entre ${LIMITE_MIN_PERCENTUAL_REGRA_PERIODO} e ${LIMITE_MAX_PERCENTUAL_REGRA_PERIODO}.`,
    )
  }
  const produto = BigInt(valorCombinadoCentavos) * BigInt(percentual)
  const abatimento = Number((produto + 50n) / 100n)
  return Math.max(LIMITE_MIN_VALOR_ITEM_CENTAVOS, valorCombinadoCentavos - abatimento)
}

export interface RegraPeriodoAplicavel {
  id: string
  nome: string
  inicio: string
  fim: string
  regra: TipoRegraPeriodo
  percentual: number | null
  localId: string | null
  ativa: boolean
}

export interface PausaAplicavel {
  id: string
  assinaturaId: string | null
  inicio: string
  fim: string
  ativa: boolean
}

export type DecisaoExcecaoCompetencia =
  | { acao: 'pausar'; origem: 'pausa'; pausaId: string }
  | { acao: 'pausar'; origem: 'regra_local' | 'regra_geral'; regraId: string }
  | {
      acao: 'desconto'
      origem: 'regra_local' | 'regra_geral'
      regraId: string
      nomeRegra: string
      percentual: number
    }
  | { acao: 'normal'; origem: 'regra_local' | 'regra_geral'; regraId: string }
  | { acao: 'normal'; origem: 'padrao' }

// Prioridade na geração de cobranças recorrentes (DIN.11):
// 1. Pausa individual ativa da assinatura cobrindo o vencimento;
// 2. Regra ativa do local do vínculo cobrindo o vencimento (mesmo que seja 'normal');
// 3. Regra geral ativa (localId === null) cobrindo o vencimento;
// 4. Cobrança normal padrão.
export function resolverExcecaoCompetencia(params: {
  vencimento: string
  localId: string | null
  pausasAssinatura: readonly PausaAplicavel[]
  regrasEspaco: readonly RegraPeriodoAplicavel[]
}): DecisaoExcecaoCompetencia {
  for (const pausa of params.pausasAssinatura) {
    if (!pausa.ativa) continue
    if (dataEstaNoPeriodoInclusivo(params.vencimento, pausa.inicio, pausa.fim)) {
      return { acao: 'pausar', origem: 'pausa', pausaId: pausa.id }
    }
  }

  let regraLocal: RegraPeriodoAplicavel | null = null
  let regraGeral: RegraPeriodoAplicavel | null = null

  for (const regra of params.regrasEspaco) {
    if (!regra.ativa) continue
    if (!dataEstaNoPeriodoInclusivo(params.vencimento, regra.inicio, regra.fim)) continue
    if (regra.localId !== null) {
      if (params.localId !== null && regra.localId === params.localId && !regraLocal) {
        regraLocal = regra
      }
    } else if (!regraGeral) {
      regraGeral = regra
    }
  }

  const escolhida = regraLocal ?? regraGeral
  if (!escolhida) {
    return { acao: 'normal', origem: 'padrao' }
  }

  const origem = regraLocal ? 'regra_local' : 'regra_geral'
  if (escolhida.regra === 'pausar') {
    return { acao: 'pausar', origem, regraId: escolhida.id }
  }
  if (escolhida.regra === 'desconto' && escolhida.percentual !== null) {
    return {
      acao: 'desconto',
      origem,
      regraId: escolhida.id,
      nomeRegra: escolhida.nome,
      percentual: escolhida.percentual,
    }
  }
  return { acao: 'normal', origem, regraId: escolhida.id }
}

export function calcularVencimentoCompetencia(params: {
  competencia: string
  diaVencimento: number
  inicioEm: string
  cicloInicioEm?: string | null
}): string {
  const inicioCiclo = params.cicloInicioEm ?? params.inicioEm
  if (!ehPrimeiroDiaDoMesIso(params.competencia) || !ehDataIsoValida(inicioCiclo)) {
    throw new RangeError('Datas inválidas para cálculo de vencimento.')
  }
  if (
    !Number.isSafeInteger(params.diaVencimento) ||
    params.diaVencimento < LIMITE_MIN_DIA_VENCIMENTO ||
    params.diaVencimento > LIMITE_MAX_DIA_VENCIMENTO
  ) {
    throw new RangeError('Dia de vencimento inválido (esperado entre 1 e 28).')
  }
  const competenciaInicial = obterCompetenciaIso(inicioCiclo)
  const vencimentoPadrao = `${params.competencia.slice(0, 7)}-${String(params.diaVencimento).padStart(2, '0')}`
  // Primeira cobrança no mês de início do ciclo: se começou após o dia combinado, vence no próprio dia
  // de início para não nascer em atraso.
  if (params.competencia === competenciaInicial && inicioCiclo > vencimentoPadrao) {
    return inicioCiclo
  }
  return vencimentoPadrao
}

export function calcularDiaMaximoVencimentoProximoMes(
  hojeIso: string,
  antecedenciaDias: number,
): number {
  if (!ehDataIsoValida(hojeIso)) {
    throw new RangeError('Data ISO inválida para janela do próximo mês.')
  }
  if (
    !Number.isSafeInteger(antecedenciaDias) ||
    antecedenciaDias < LIMITE_MIN_ANTECEDENCIA_COBRANCA_DIAS ||
    antecedenciaDias > LIMITE_MAX_ANTECEDENCIA_COBRANCA_DIAS
  ) {
    throw new RangeError('Antecedência de cobrança inválida.')
  }
  const mesProximo = adicionarMesesCompetenciaIso(obterCompetenciaIso(hojeIso), 1)
  const prefixo = mesProximo.slice(0, 7)
  let maiorDia = 0
  for (let dia = LIMITE_MIN_DIA_VENCIMENTO; dia <= LIMITE_MAX_DIA_VENCIMENTO; dia += 1) {
    const vencimento = `${prefixo}-${String(dia).padStart(2, '0')}`
    if (subtrairDiasIso(vencimento, antecedenciaDias) <= hojeIso) {
      maiorDia = dia
    } else {
      break
    }
  }
  return maiorDia
}

export interface CompetenciaElegivelCobranca {
  competencia: string
  vencimento: string
}

export function calcularCompetenciasElegiveisNoDia(params: {
  tipoOferta: TipoOferta
  periodicidade: PeriodicidadeOferta | null
  inicioEm: string
  fimEm: string | null
  diaVencimento: number
  hoje: string
  antecedenciaDias: number
  origemCriacao?: OrigemCriacaoAssinatura
  cicloInicioEm?: string | null
}): CompetenciaElegivelCobranca[] {
  const origemCriacao: OrigemCriacaoAssinatura = params.origemCriacao ?? 'nova'
  const inicioCiclo = params.cicloInicioEm ?? params.inicioEm

  if (!ehDataIsoValida(params.inicioEm) || !ehDataIsoValida(inicioCiclo) || !ehDataIsoValida(params.hoje)) {
    throw new RangeError('Datas inválidas para cálculo de competências elegíveis.')
  }
  if (params.fimEm !== null && !ehDataIsoValida(params.fimEm)) {
    throw new RangeError('Data de fim inválida para cálculo de competências elegíveis.')
  }
  if (
    !Number.isSafeInteger(params.antecedenciaDias) ||
    params.antecedenciaDias < LIMITE_MIN_ANTECEDENCIA_COBRANCA_DIAS ||
    params.antecedenciaDias > LIMITE_MAX_ANTECEDENCIA_COBRANCA_DIAS
  ) {
    throw new RangeError('Antecedência de cobrança inválida.')
  }

  if (params.tipoOferta === 'avulsa') {
    return []
  }

  if (params.tipoOferta === 'creditos') {
    // Pacote de créditos transferido em troca de grupo apenas carrega o saldo, sem gerar nova cobrança.
    if (origemCriacao === 'troca_grupo') return []
    if (params.inicioEm > params.hoje) return []
    if (params.fimEm !== null && params.fimEm <= params.inicioEm) return []
    return [
      {
        competencia: obterCompetenciaIso(params.inicioEm),
        vencimento: params.inicioEm,
      },
    ]
  }

  if (!params.periodicidade) {
    return []
  }

  const passoMeses = obterPassoMesesPeriodicidade(params.periodicidade)
  const competenciaInicial = obterCompetenciaIso(inicioCiclo)
  const mesAtual = obterCompetenciaIso(params.hoje)
  const mesProximo = adicionarMesesCompetenciaIso(mesAtual, 1)
  const candidatas = [mesAtual, mesProximo]
  const elegiveis: CompetenciaElegivelCobranca[] = []

  for (const competencia of candidatas) {
    const diffMeses = calcularDiferencaMesesCompetenciaIso(competenciaInicial, competencia)
    if (diffMeses < 0 || diffMeses % passoMeses !== 0) {
      continue
    }
    const vencimento = calcularVencimentoCompetencia({
      competencia,
      diaVencimento: params.diaVencimento,
      inicioEm: params.inicioEm,
      cicloInicioEm: inicioCiclo,
    })
    // Assinatura precisa estar vigente no vencimento (fim_em é exclusivo).
    if (vencimento < inicioCiclo) continue
    if (params.fimEm !== null && params.fimEm <= vencimento) continue

    const dataLiberacao = subtrairDiasIso(vencimento, params.antecedenciaDias)
    if (params.hoje < dataLiberacao) continue

    elegiveis.push({ competencia, vencimento })
  }

  return elegiveis
}

export interface PrecoOfertaDto {
  id: string
  espacoId: string
  ofertaId: string
  valorCentavos: number
  valeDesde: string
  criadoEm: string
  atualizadoEm: string
}

export interface OfertaComPrecoDto {
  id: string
  espacoId: string
  nome: string
  tipo: TipoOferta
  periodicidade: PeriodicidadeOferta | null
  creditos: number | null
  validadeDias: number | null
  localId: string | null
  localNome: string | null
  idadeMin: number | null
  idadeMax: number | null
  ativa: boolean
  criadoEm: string
  atualizadoEm: string
  dataReferencia: string
  precoVigente: PrecoOfertaDto | null
  proximoReajuste: PrecoOfertaDto | null
  assinaturasAtivas: number
}

export interface OfertaDetalhadaDto extends OfertaComPrecoDto {
  precos: PrecoOfertaDto[]
}

export interface PrecoVigenciaBase {
  valeDesde: string
}

export interface DescontoAplicavel {
  tipo: TipoDesconto
  valor: number
}

export interface DescontoDto {
  id: string
  espacoId: string
  nome: string
  tipo: TipoDesconto
  valor: number
  motivo: MotivoDesconto
  ativo: boolean
  criadoEm: string
  atualizadoEm: string
}

export interface AssinaturaDto {
  id: string
  espacoId: string
  vinculoId: string
  ofertaId: string
  descontoId: string | null
  valorCombinadoCentavos: number
  pagadorId: string | null
  recebedor: RecebedorAssinatura
  organizacaoRecebedoraId: string | null
  diaVencimento: number
  creditosSaldo: number | null
  inicioEm: string
  fimEm: string | null
  assinaturaAnteriorId: string | null
  origemCriacao: OrigemCriacaoAssinatura
  cicloInicioEm: string | null
  criadoEm: string
  atualizadoEm: string
}

export interface AssinaturaFichaDto extends AssinaturaDto {
  ofertaNome: string
  ofertaTipo: TipoOferta
  ofertaPeriodicidade: PeriodicidadeOferta | null
  descontoNome: string | null
  descontoMotivo: MotivoDesconto | null
  pagadorNome: string | null
  organizacaoRecebedoraNome: string | null
  pausas?: PausaDto[]
}

export interface RegraPeriodoDto {
  id: string
  espacoId: string
  nome: string
  inicio: string
  fim: string
  regra: TipoRegraPeriodo
  percentual: number | null
  localId: string | null
  localNome: string | null
  ativa: boolean
  criadoEm: string
  atualizadoEm: string
}

export interface PausaDto {
  id: string
  espacoId: string
  assinaturaId: string | null
  inicio: string
  fim: string
  motivo: MotivoPausa | null
  ativa: boolean
  criadoEm: string
  atualizadoEm: string
}

export interface PausaResumoEspacoDto extends PausaDto {
  pessoaId: string | null
  pessoaNome: string | null
  ofertaNome: string | null
  grupoNome: string | null
  localNome: string | null
}

export interface VinculoAssinaturasFichaDto {
  vinculoId: string
  grupoId: string
  grupoNome: string
  localId: string
  localNome: string
  inicioEm: string
  fimEm: string | null
  ativo: boolean
  vigente: AssinaturaFichaDto | null
  historico: AssinaturaFichaDto[]
}

export interface PagadorOpcaoFichaDto {
  id: string
  nome: string
  tipo: TipoRelacao | null
  financeiro: boolean
  ehPropriaPessoa: boolean
}

export interface PlanoEPagamentoPessoaDto {
  pessoaId: string
  pessoaNome: string
  dataReferencia: string
  fuso: string
  responsavelFinanceiroId: string | null
  pagadores: PagadorOpcaoFichaDto[]
  vinculos: VinculoAssinaturasFichaDto[]
  situacaoMes: SituacaoCobrancasMesPessoaDto
}

export interface CobrancaItemDto {
  id: string
  espacoId: string
  cobrancaId: string
  assinaturaId: string | null
  tipo: TipoItemCobranca
  descricao: string
  competencia: string | null
  motivoAjuste: MotivoAjusteItemCobranca | null
  ofertaId: string | null
  referenciaTipo: TipoReferenciaItemCobranca | null
  referenciaId: string | null
  valorCentavos: number
  criadoEm: string
  atualizadoEm: string
}

export function cobrancaEhAvulsa(cobranca: {
  itens: ReadonlyArray<Pick<CobrancaItemDto, 'tipo'>>
}): boolean {
  return cobranca.itens.some((item) => item.tipo === 'avulsa')
}

export interface SugestaoOfertaAvulsa {
  ofertaId: string
  descricao: string
  valorCentavos: number | null
}

export function resolverSugestaoOfertaAvulsa(
  oferta:
    | Pick<OfertaDetalhadaDto, 'id' | 'nome' | 'precos'>
    | Pick<OfertaComPrecoDto, 'id' | 'nome' | 'precoVigente'>,
  dataVencimento: string,
): SugestaoOfertaAvulsa {
  if ('precos' in oferta) {
    const vigente = resolverPrecoVigente(oferta.precos, dataVencimento)
    return {
      ofertaId: oferta.id,
      descricao: oferta.nome,
      valorCentavos: vigente ? vigente.valorCentavos : null,
    }
  }
  return {
    ofertaId: oferta.id,
    descricao: oferta.nome,
    valorCentavos: oferta.precoVigente ? oferta.precoVigente.valorCentavos : null,
  }
}

export interface DetalhesAcordoNovaData {
  vencimentoOriginal: string
  vencimentoNovo: string
}

export interface DetalhesAcordoDesconto {
  itemAjusteId: string
  valorDescontoCentavos: number
  motivo: MotivoAjusteItemCobranca
  valorTotalAnteriorCentavos: number
  valorTotalNovoCentavos: number
}

export interface ParcelaAcordoDetalhe {
  cobrancaId: string
  numero: number
  vencimento: string
  valorCentavos: number
}

export interface DetalhesAcordoParcelamento {
  cobrancaOriginalId: string
  valorOriginalCentavos: number
  quantidadeParcelas: number
  parcelas: ParcelaAcordoDetalhe[]
}

export type DetalhesAcordo =
  | DetalhesAcordoNovaData
  | DetalhesAcordoDesconto
  | DetalhesAcordoParcelamento

export interface AcordoDto {
  id: string
  espacoId: string
  cobrancaId: string
  pagadorId: string | null
  tipo: TipoAcordo
  detalhes: DetalhesAcordo
  criadoPor: string
  criadoEm: string
  atualizadoEm: string
}

export interface CobrancaAtrasoDto extends CobrancaDetalhadaDto {
  acordos: AcordoDto[]
}

export interface ResponsavelAtrasoDto {
  pagadorId: string | null
  pagadorNome: string | null
  totalEmAtrasoCentavos: number
  diasAtrasoMaisAntigo: number
  vencimentoMaisAntigo: string
  quantidadeCobrancas: number
  clientes: ClienteResumoCobrancaDto[]
  cobrancas: CobrancaAtrasoDto[]
}

export interface ResumoAtrasosDto {
  quantidadeResponsaveis: number
  quantidadeCobrancas: number
  totalEmAtrasoCentavos: number
}

export interface AcordoRecenteDto {
  acordo: AcordoDto
  pagadorNome: string | null
  cobranca: CobrancaDetalhadaDto
}

export interface ListaAtrasosDto {
  dataReferencia: string
  fuso: string
  resumo: ResumoAtrasosDto
  responsaveis: ResponsavelAtrasoDto[]
  acordosRecentes: AcordoRecenteDto[]
  limite: number
  truncado: boolean
}

export interface HistoricoAcordosCobrancaDto {
  dataReferencia: string
  fuso: string
  cobranca: CobrancaDetalhadaDto
  pagadorNome: string | null
  acordos: AcordoDto[]
  parcelas: CobrancaDetalhadaDto[]
}

export interface ResultadoRegistrarAcordoDto {
  acordo: AcordoDto
  cobranca: CobrancaDetalhadaDto
  parcelas: CobrancaDetalhadaDto[]
}

export interface RecebimentoDto {
  id: string
  espacoId: string
  cobrancaId: string
  recebidoEm: string
  valorCentavos: number
  taxaCentavos: number
  forma: FormaRecebimento
  origem: OrigemRecebimento
  idExterno?: string | null
  registradoPor: string | null
  desfeitoEm: string | null
  desfeitoPor: string | null
  podeDesfazer: boolean
  criadoEm: string
  atualizadoEm: string
}

export interface CobrancaDto {
  id: string
  espacoId: string
  pagadorId: string | null
  vencimento: string
  valorTotalCentavos: number
  situacao: SituacaoCobranca
  estadoProvedor: EstadoProvedorCobranca | null
  idExterno: string | null
  linkPagamento: string | null
  pendenciaProvedor?: PendenciaProvedorCobranca | null
  pendenciaProvedorEm?: string | null
  motivoCancelamento: MotivoCancelamentoCobranca | null
  valorRecebidoCentavos: number
  saldoCentavos: number
  diasAtraso: number
  emAtraso: boolean
  dataReferencia: string
  criadoEm: string
  atualizadoEm: string
}

export interface CobrancaDetalhadaDto extends CobrancaDto {
  itens: CobrancaItemDto[]
  recebimentos: RecebimentoDto[]
}

export interface ClienteResumoCobrancaDto {
  id: string
  nome: string
}

export interface CobrancaMesDto extends CobrancaDetalhadaDto {
  pagadorNome: string | null
  clientes: ClienteResumoCobrancaDto[]
}

export interface ResumoCobrancasMesDto {
  mes: string
  previstoCentavos: number
  recebidoCentavos: number
  emAbertoCentavos: number
  quantidadeTotal: number
  quantidadeEmAberto: number
  quantidadePagas: number
}

export interface ListaCobrancasMesDto {
  mes: string
  filtro: FiltroCobrancaMes
  dataReferencia: string
  fuso: string
  resumo: ResumoCobrancasMesDto
  cobrancas: CobrancaMesDto[]
  limite: number
  truncado: boolean
}

export type SituacaoMesPessoa = 'sem_cobranca' | 'pago' | 'parcial' | 'em_aberto' | 'em_atraso'

export interface SituacaoCobrancasMesPessoaDto {
  mes: string
  pessoaId: string
  dataReferencia: string
  situacaoMes: SituacaoMesPessoa
  previstoCentavos: number
  recebidoCentavos: number
  emAbertoCentavos: number
  maiorDiasAtraso: number
  cobrancas: CobrancaDetalhadaDto[]
}

export interface ResumoEmAbertoCobrancasDto {
  dataReferencia: string
  pagadorId: string | null
  quantidadeEmAberto: number
  totalEmAbertoCentavos: number
  quantidadeEmAtraso: number
  totalEmAtrasoCentavos: number
}

export interface ResumoGeracaoCobrancasDto {
  dataReferencia: string
  antecedenciaDias: number
  assinaturasAvaliadas: number
  assinaturasValorZeroIgnoradas: number
  cobrancasCriadas: number
  cobrancasAtualizadas: number
  itensCriados: number
  itensJaExistentes: number
  truncado: boolean
}

// Aplica desconto percentual (centésimos de ponto percentual: 10% = 1000) ou valor fixo (centavos)
// usando apenas aritmética inteira. No empate de meio centavo (resto >= 5000 / 10000), arredonda
// o abatimento para cima (half-up). Nunca devolve valor negativo.
export function aplicarDesconto(valorCentavos: number, desconto: DescontoAplicavel): number {
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos < 0) {
    throw new RangeError('valorCentavos deve ser um inteiro não negativo.')
  }
  if (!Number.isSafeInteger(desconto.valor) || desconto.valor < 0) {
    throw new RangeError('valor do desconto deve ser um inteiro não negativo.')
  }

  if (desconto.tipo === 'valor_fixo') {
    return Math.max(0, valorCentavos - desconto.valor)
  }

  if (desconto.tipo === 'percentual') {
    if (desconto.valor > LIMITE_MAX_PERCENTUAL_CENTESIMOS) {
      throw new RangeError('percentual do desconto deve estar entre 0 e 10000.')
    }
    const produto = BigInt(valorCentavos) * BigInt(desconto.valor)
    const abatimento = Number((produto + 5000n) / 10_000n)
    return Math.max(0, valorCentavos - abatimento)
  }

  throw new RangeError('tipo de desconto inválido.')
}

export function formatarMoedaCentavos(centavos: number): string {
  const negativo = centavos < 0
  const absoluto = Math.abs(Math.trunc(centavos))
  const reais = Math.trunc(absoluto / 100)
  const resto = absoluto % 100
  const parteInteira = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const parteCentavos = String(resto).padStart(2, '0')
  return `${negativo ? '-' : ''}R$ ${parteInteira},${parteCentavos}`
}

export function formatarDataIsoBr(dataIso: string): string {
  const partes = PADRAO_DATA_ISO.exec(dataIso)
  if (!partes) return dataIso
  return `${partes[3]}/${partes[2]}/${partes[1]}`
}

export function formatarCentavosParaInputReais(centavos: number): string {
  const absoluto = Math.max(0, Math.trunc(centavos))
  const reais = Math.trunc(absoluto / 100)
  const resto = absoluto % 100
  return `${reais},${String(resto).padStart(2, '0')}`
}

export function formatarResumoTopoMes(
  resumo: Pick<ResumoCobrancasMesDto, 'previstoCentavos' | 'recebidoCentavos' | 'emAbertoCentavos'>,
): string {
  return `Previsto ${formatarMoedaCentavos(resumo.previstoCentavos)} · Recebido ${formatarMoedaCentavos(resumo.recebidoCentavos)} · Em aberto ${formatarMoedaCentavos(resumo.emAbertoCentavos)}`
}

export function formatarSituacaoCobrancaLinha(
  cobranca: Pick<CobrancaDto, 'situacao' | 'saldoCentavos'>,
): string {
  if (cobranca.situacao === 'paga') return 'Pago'
  if (cobranca.situacao === 'parcial') {
    return `Parcial · faltam ${formatarMoedaCentavos(cobranca.saldoCentavos)}`
  }
  if (cobranca.situacao === 'cancelada') return 'Cancelada'
  return 'Em aberto'
}

export function formatarDiasAtrasoTexto(diasAtraso: number): string | null {
  if (!Number.isFinite(diasAtraso) || diasAtraso <= 0) return null
  const dias = Math.trunc(diasAtraso)
  return dias === 1 ? 'Vencida há 1 dia' : `Vencida há ${dias} dias`
}

export function formatarDiasAtrasoResumo(diasAtraso: number): string {
  const dias = Math.max(0, Math.trunc(diasAtraso))
  return dias === 1 ? '1 dia em atraso' : `${dias} dias em atraso`
}

export function formatarPrecoVigenteOferta(
  oferta: Pick<OfertaComPrecoDto, 'tipo' | 'periodicidade' | 'precoVigente'>,
): string {
  if (!oferta.precoVigente) {
    return 'Valor não informado'
  }
  const valor = formatarMoedaCentavos(oferta.precoVigente.valorCentavos)
  if (oferta.tipo === 'recorrente' && oferta.periodicidade) {
    return `${valor} ${ROTULOS_PERIODICIDADE_OFERTA[oferta.periodicidade]}`
  }
  return valor
}

export function formatarProximoReajuste(
  reajuste: Pick<PrecoOfertaDto, 'valorCentavos' | 'valeDesde'>,
): string {
  return `Passa a ${formatarMoedaCentavos(reajuste.valorCentavos)} em ${formatarDataIsoBr(reajuste.valeDesde)}`
}

export function formatarDetalhesCreditosOferta(
  creditos: number | null,
  validadeDias: number | null,
): string | null {
  const partes: string[] = []
  if (creditos !== null) {
    partes.push(creditos === 1 ? '1 crédito' : `${creditos} créditos`)
  }
  if (validadeDias !== null) {
    partes.push(validadeDias === 1 ? 'validade de 1 dia' : `validade de ${validadeDias} dias`)
  }
  return partes.length > 0 ? partes.join(' · ') : null
}

export function formatarPercentualCentesimos(centesimos: number): string {
  const absoluto = Math.max(0, Math.trunc(centesimos))
  const inteiro = Math.trunc(absoluto / 100)
  const fracao = absoluto % 100
  if (fracao === 0) return `${inteiro}%`
  if (fracao % 10 === 0) return `${inteiro},${fracao / 10}%`
  return `${inteiro},${String(fracao).padStart(2, '0')}%`
}

export function formatarValorDesconto(desconto: DescontoAplicavel): string {
  return desconto.tipo === 'percentual'
    ? formatarPercentualCentesimos(desconto.valor)
    : formatarMoedaCentavos(desconto.valor)
}

export function interpretarValorReaisParaCentavos(
  texto: string,
  maximoCentavos = LIMITE_MAX_VALOR_CENTAVOS,
): number | null {
  const limpo = texto.trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '')
  if (!limpo) return null

  const match = /^(\d+(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?$/.exec(limpo)
  if (!match) return null

  const reaisStr = match[1]!.replace(/\./g, '')
  const centavosStr = (match[2] ?? '').padEnd(2, '0')
  const reais = Number(reaisStr)
  const centavos = Number(centavosStr)
  if (!Number.isSafeInteger(reais) || !Number.isSafeInteger(centavos)) return null

  const total = reais * 100 + centavos
  if (!Number.isSafeInteger(total) || total < LIMITE_MIN_VALOR_CENTAVOS || total > maximoCentavos) {
    return null
  }
  return total
}

export function interpretarPercentualParaCentesimos(texto: string): number | null {
  const limpo = texto.trim().replace(/%$/, '').trim()
  if (!limpo) return null

  const match = /^(\d{1,3})(?:[,.](\d{1,2}))?$/.exec(limpo)
  if (!match) return null

  const inteiro = Number(match[1]!)
  const fracaoStr = (match[2] ?? '').padEnd(2, '0')
  const fracao = Number(fracaoStr)
  if (!Number.isSafeInteger(inteiro) || !Number.isSafeInteger(fracao)) return null

  const total = inteiro * 100 + fracao
  if (
    !Number.isSafeInteger(total) ||
    total < LIMITE_MIN_PERCENTUAL_CENTESIMOS ||
    total > LIMITE_MAX_PERCENTUAL_CENTESIMOS
  ) {
    return null
  }
  return total
}

// Preço vigente num dia é o de vale_desde mais recente até aquele dia (inclusive).
export function resolverPrecoVigente<T extends PrecoVigenciaBase>(
  precos: readonly T[],
  dataReferencia: string,
): T | null {
  let vigente: T | null = null
  for (const preco of precos) {
    if (preco.valeDesde <= dataReferencia) {
      if (!vigente || preco.valeDesde > vigente.valeDesde) {
        vigente = preco
      }
    }
  }
  return vigente
}

// Próximo reajuste é o registro com menor vale_desde estritamente posterior à data de referência.
export function resolverProximoReajuste<T extends PrecoVigenciaBase>(
  precos: readonly T[],
  dataReferencia: string,
): T | null {
  let proximo: T | null = null
  for (const preco of precos) {
    if (preco.valeDesde > dataReferencia) {
      if (!proximo || preco.valeDesde < proximo.valeDesde) {
        proximo = preco
      }
    }
  }
  return proximo
}

export function formatarResumoAssinaturaFicha(
  assinatura: Pick<
    AssinaturaFichaDto,
    | 'ofertaNome'
    | 'valorCombinadoCentavos'
    | 'descontoMotivo'
    | 'pagadorNome'
    | 'recebedor'
    | 'organizacaoRecebedoraNome'
    | 'diaVencimento'
  >,
): string {
  if (assinatura.recebedor === 'organizacao') {
    const nomeOrg = assinatura.organizacaoRecebedoraNome ?? 'Organização parceira'
    return `${assinatura.ofertaNome} · recebe ${nomeOrg}`
  }
  const valor = formatarMoedaCentavos(assinatura.valorCombinadoCentavos)
  const sufixoDesconto = assinatura.descontoMotivo
    ? ` (${ROTULOS_RESUMO_MOTIVO_DESCONTO[assinatura.descontoMotivo]})`
    : ''
  const textoPagador = assinatura.pagadorNome ? `paga ${assinatura.pagadorNome}` : 'pagador removido'
  return `${assinatura.ofertaNome} · ${valor}${sufixoDesconto} · ${textoPagador} · vence dia ${assinatura.diaVencimento}`
}

export function formatarSituacaoMesPessoa(
  situacao: Pick<
    SituacaoCobrancasMesPessoaDto,
    'situacaoMes' | 'emAbertoCentavos' | 'recebidoCentavos' | 'maiorDiasAtraso'
  >,
): string | null {
  if (situacao.situacaoMes === 'sem_cobranca') return null
  if (situacao.situacaoMes === 'pago') return 'Pago'
  if (situacao.situacaoMes === 'parcial') {
    return `Parcial · faltam ${formatarMoedaCentavos(situacao.emAbertoCentavos)}`
  }
  if (situacao.situacaoMes === 'em_atraso') {
    const textoAtraso = formatarDiasAtrasoTexto(situacao.maiorDiasAtraso) ?? 'Vencida'
    if (situacao.recebidoCentavos > 0 && situacao.emAbertoCentavos > 0) {
      return `${textoAtraso} · faltam ${formatarMoedaCentavos(situacao.emAbertoCentavos)}`
    }
    return textoAtraso
  }
  return 'Em aberto'
}

export function descreverImpactoTrocaOferta(
  atual: Pick<AssinaturaFichaDto, 'ofertaTipo' | 'ofertaPeriodicidade'>,
  nova: Pick<OfertaComPrecoDto, 'tipo' | 'periodicidade'>,
  recebedorNovo: RecebedorAssinatura,
): string {
  if (recebedorNovo === 'organizacao') {
    return 'Com organização parceira como recebedora, nenhuma cobrança será gerada pelo espaço.'
  }
  if (nova.tipo === 'creditos') {
    return 'Pacote de créditos: a cobrança do pacote será criada hoje.'
  }
  if (nova.tipo === 'avulsa') {
    return 'Oferta avulsa: não gera cobranças recorrentes automáticas.'
  }
  if (
    atual.ofertaTipo === 'recorrente' &&
    nova.tipo === 'recorrente' &&
    atual.ofertaPeriodicidade !== null &&
    atual.ofertaPeriodicidade === nova.periodicidade
  ) {
    return 'Mesma periodicidade: este mês não será cobrado de novo se já foi gerado. O novo valor entra no próximo ciclo.'
  }
  return 'Periodicidade diferente: começa um novo ciclo hoje e a cobrança segue o novo vencimento.'
}

// Lembretes automáticos de pagamento pelo WhatsApp do dono (DIN.15).
export const DIAS_ANTECEDENCIA_LEMBRETE_ANTES = 3
export const DIAS_ATRASO_LEMBRETE_DEPOIS = 1

export interface ResumoLembretesPagamentoDto {
  dataReferencia: string
  dataVencimentoAntes: string
  dataVencimentoDepois: string
  cobrancasAvaliadas: number
  mensagensCriadas: number
  mensagensJaExistentes: number
  lembretesAntesCriados: number
  lembretesDepoisCriados: number
  ignoradasSemTelefone: number
  ignoradasSemTelefoneCobrancasIds: string[]
  truncado: boolean
}
