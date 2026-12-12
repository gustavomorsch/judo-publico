// Contratos puros e utilitários de período/precisão para o catálogo de indicadores (GES.1).

export const UNIDADES_INDICADOR = ['numero', 'percentual', 'centavos'] as const
export type UnidadeIndicador = (typeof UNIDADES_INDICADOR)[number]

export const SENTIDOS_BONS_INDICADOR = ['subir', 'descer'] as const
export type SentidoBomIndicador = (typeof SENTIDOS_BONS_INDICADOR)[number]

export interface PeriodoIndicador {
  mes: string
  inicio: string
  fim: string
  proximoMes: string
  dataReferencia: string
}

export interface IndicadorCalculadoDto {
  id: string
  bloco: string
  nome: string
  valor: number | null
  unidade: UnidadeIndicador
  sentidoBom: SentidoBomIndicador
}

export interface RespostaIndicadoresDto {
  periodo: string
  inicio: string
  fim: string
  dataReferencia: string
  fuso: string
  indicadores: IndicadorCalculadoDto[]
}

const PADRAO_PERIODO_MES = /^(\d{4})-(0[1-9]|1[0-2])$/
const PADRAO_DATA_ISO = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

export const ANO_MINIMO_PERIODO_INDICADOR = 1970
export const ANO_MAXIMO_PERIODO_INDICADOR = 2100

export function ehPeriodoMesValido(valor: string): boolean {
  const m = PADRAO_PERIODO_MES.exec(valor)
  if (!m) return false
  const ano = Number(m[1])
  return ano >= ANO_MINIMO_PERIODO_INDICADOR && ano <= ANO_MAXIMO_PERIODO_INDICADOR
}

function formatarDataUtc(ano: number, mesZero: number, dia: number): string {
  const dt = new Date(Date.UTC(ano, mesZero, dia))
  const a = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${d}`
}

export function obterUltimoDiaMesIso(mes: string): string {
  const m = PADRAO_PERIODO_MES.exec(mes)
  if (!m) {
    throw new Error('Período inválido para cálculo de fim do mês.')
  }
  const ano = Number(m[1])
  const mesUm = Number(m[2])
  return formatarDataUtc(ano, mesUm, 0)
}

export function obterProximoMesIso(mes: string): string {
  const m = PADRAO_PERIODO_MES.exec(mes)
  if (!m) {
    throw new Error('Período inválido para cálculo do mês seguinte.')
  }
  const ano = Number(m[1])
  const mesUm = Number(m[2])
  return formatarDataUtc(ano, mesUm, 1)
}

export function resolverPeriodoIndicador(
  mesInformado: string | undefined,
  hojeLocal: string,
): { ok: true; periodo: PeriodoIndicador } | { ok: false; message: string } {
  if (!PADRAO_DATA_ISO.test(hojeLocal)) {
    throw new Error('Data local inválida para resolução de período.')
  }
  const mes = mesInformado ?? hojeLocal.slice(0, 7)
  if (!ehPeriodoMesValido(mes)) {
    return {
      ok: false,
      message: 'Informe um período válido no formato AAAA-MM.',
    }
  }
  const inicio = `${mes}-01`
  const fim = obterUltimoDiaMesIso(mes)
  const proximoMes = obterProximoMesIso(mes)
  const dataReferencia = hojeLocal < fim ? hojeLocal : fim

  return {
    ok: true,
    periodo: {
      mes,
      inicio,
      fim,
      proximoMes,
      dataReferencia,
    },
  }
}

export function calcularPercentualInteiro(numerador: number, denominador: number): number | null {
  if (denominador <= 0) return null
  return Math.round((numerador / denominador) * 100)
}
