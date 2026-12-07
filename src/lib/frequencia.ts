import type { FuncaoTradutorTermos, GeneroTermo } from './dicionario.ts'
import type { SituacaoPresenca } from './presencas.ts'

// Tipos e funções puras de frequência (PRE.7).

export interface PeriodoFrequencia {
  inicio: string
  fim: string
}

export interface ResumoFrequenciaBase {
  presencas: number
  realizadas: number
  justificadas: number
  faltas: number
  percentual: number | null
}

export interface MediaTresMesesDto extends ResumoFrequenciaBase {
  inicio: string
  fim: string
}

export interface FrequenciaPessoaDto extends ResumoFrequenciaBase {
  pessoaId: string
  periodo: PeriodoFrequencia
  mediaTresMesesAnteriores: MediaTresMesesDto
}

export interface FrequenciaPessoaRespostaDto extends FrequenciaPessoaDto {
  ausenciasSeguidas: number
}

export interface FrequenciaGrupoDto extends ResumoFrequenciaBase {
  grupoId: string
  periodo: PeriodoFrequencia
  compromissosRealizados: number
}

export interface RespostaFrequenciaGruposDto {
  periodo: PeriodoFrequencia
  grupos: FrequenciaGrupoDto[]
}

export interface PeriodoVinculoCalculo {
  grupoId: string
  inicioEm: string
  fimEm: string | null
}

export interface CompromissoRealizadoCalculo {
  id: string
  grupoId: string | null
  dia: string
  horaInicio: string
}

const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export function ehDataCalendarioValida(valor: string): boolean {
  const m = PADRAO_DATA_ISO.exec(valor)
  if (!m) return false
  const ano = Number(m[1])
  const mes = Number(m[2])
  const dia = Number(m[3])
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false
  const dt = new Date(Date.UTC(ano, mes - 1, dia))
  return (
    dt.getUTCFullYear() === ano &&
    dt.getUTCMonth() === mes - 1 &&
    dt.getUTCDate() === dia
  )
}

export function validarPeriodoFrequencia(
  periodo: PeriodoFrequencia,
): { ok: true; periodo: PeriodoFrequencia } | { ok: false; message: string } {
  if (!ehDataCalendarioValida(periodo.inicio) || !ehDataCalendarioValida(periodo.fim)) {
    return { ok: false, message: 'Informe datas válidas no formato AAAA-MM-DD.' }
  }
  if (periodo.inicio > periodo.fim) {
    return { ok: false, message: 'A data inicial deve ser anterior ou igual à data final.' }
  }
  return { ok: true, periodo: { inicio: periodo.inicio, fim: periodo.fim } }
}

function formatarDataUtc(ano: number, mesZero: number, dia: number): string {
  const dt = new Date(Date.UTC(ano, mesZero, dia))
  const a = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${a}-${m}-${d}`
}

// Devolve o primeiro e o último dia do mês da data local informada (YYYY-MM-DD).
export function obterPeriodoMes(diaLocal: string): PeriodoFrequencia {
  const m = PADRAO_DATA_ISO.exec(diaLocal)
  if (!m) {
    throw new Error('Data local inválida para cálculo de mês.')
  }
  const ano = Number(m[1])
  const mesZero = Number(m[2]) - 1
  const inicio = formatarDataUtc(ano, mesZero, 1)
  const fim = formatarDataUtc(ano, mesZero + 1, 0)
  return { inicio, fim }
}

// Devolve o intervalo dos 3 meses de calendário imediatamente anteriores ao mês de inicioPeriodo.
export function obterPeriodoTresMesesAnteriores(inicioPeriodo: string): PeriodoFrequencia {
  const m = PADRAO_DATA_ISO.exec(inicioPeriodo)
  if (!m) {
    throw new Error('Data inicial inválida para cálculo de 3 meses anteriores.')
  }
  const ano = Number(m[1])
  const mesZero = Number(m[2]) - 1
  const inicio = formatarDataUtc(ano, mesZero - 3, 1)
  const fim = formatarDataUtc(ano, mesZero, 0)
  return { inicio, fim }
}

export function calcularPercentualFrequencia(presencas: number, realizadas: number): number | null {
  if (realizadas <= 0) return null
  return Math.round((presencas / realizadas) * 100)
}

export function temVinculoAtivoNoDia(
  vinculos: readonly PeriodoVinculoCalculo[],
  dia: string,
  grupoId: string | null,
): boolean {
  for (const v of vinculos) {
    if (v.inicioEm <= dia && (v.fimEm === null || v.fimEm > dia)) {
      if (grupoId === null || v.grupoId === grupoId) return true
    }
  }
  return false
}

export function ehSituacaoRegular(situacao: SituacaoPresenca | undefined): boolean {
  return situacao === 'presente' || situacao === 'falta' || situacao === 'falta_justificada'
}

// Compromisso elegível para a pessoa:
// - Com grupo: vínculo ativo naquele grupo na data, exceto se a única marcação da pessoa for experimental.
// - Sem grupo: vínculo ativo na data e marcação regular (presente/falta/falta_justificada) registrada para a pessoa.
// - Compromisso em que existem apenas marcações de visitante/experimental (nenhuma regular de ninguém) não entra.
export function compromissoContaParaPessoa(
  compromisso: CompromissoRealizadoCalculo,
  vinculos: readonly PeriodoVinculoCalculo[],
  situacaoPessoa: SituacaoPresenca | undefined,
  temApenasNaoRegulares: boolean,
): boolean {
  if (temApenasNaoRegulares) return false
  if (situacaoPessoa === 'experimental' || situacaoPessoa === 'visitante') return false
  if (!temVinculoAtivoNoDia(vinculos, compromisso.dia, compromisso.grupoId)) return false
  if (compromisso.grupoId === null) {
    return ehSituacaoRegular(situacaoPessoa)
  }
  return true
}

export function calcularResumoFrequenciaPessoa(parametros: {
  compromissos: readonly CompromissoRealizadoCalculo[]
  vinculos: readonly PeriodoVinculoCalculo[]
  situacaoPorCompromisso: ReadonlyMap<string, SituacaoPresenca>
  compromissosSoNaoRegulares: ReadonlySet<string>
  periodo: PeriodoFrequencia
}): ResumoFrequenciaBase {
  let presencas = 0
  let realizadas = 0
  let justificadas = 0
  let faltas = 0

  for (const c of parametros.compromissos) {
    if (c.dia < parametros.periodo.inicio || c.dia > parametros.periodo.fim) continue
    const situacao = parametros.situacaoPorCompromisso.get(c.id)
    if (
      !compromissoContaParaPessoa(
        c,
        parametros.vinculos,
        situacao,
        parametros.compromissosSoNaoRegulares.has(c.id),
      )
    ) {
      continue
    }
    realizadas += 1
    if (situacao === 'presente') presencas += 1
    else if (situacao === 'falta_justificada') justificadas += 1
    else if (situacao === 'falta') faltas += 1
  }

  return {
    presencas,
    realizadas,
    justificadas,
    faltas,
    percentual: calcularPercentualFrequencia(presencas, realizadas),
  }
}

// Compromissos devem chegar ordenados do mais recente ao mais antigo (dia DESC, horaInicio DESC, id DESC).
export function calcularAusenciasSeguidas(parametros: {
  compromissosDesc: readonly CompromissoRealizadoCalculo[]
  vinculos: readonly PeriodoVinculoCalculo[]
  situacaoPorCompromisso: ReadonlyMap<string, SituacaoPresenca>
  compromissosSoNaoRegulares: ReadonlySet<string>
}): number {
  let seguidas = 0
  for (const c of parametros.compromissosDesc) {
    const situacao = parametros.situacaoPorCompromisso.get(c.id)
    if (
      !compromissoContaParaPessoa(
        c,
        parametros.vinculos,
        situacao,
        parametros.compromissosSoNaoRegulares.has(c.id),
      )
    ) {
      continue
    }
    if (situacao === 'falta') {
      seguidas += 1
    } else {
      break
    }
  }
  return seguidas
}

export function formatarFrequenciaNoMes(resumo: Pick<ResumoFrequenciaBase, 'presencas' | 'realizadas' | 'percentual'>): string | null {
  if (resumo.realizadas <= 0 || resumo.percentual === null) return null
  return `Frequência no mês: ${resumo.presencas.toLocaleString('pt-BR')} de ${resumo.realizadas.toLocaleString('pt-BR')} (${resumo.percentual.toLocaleString('pt-BR')}%)`
}

export function formatarFaltasJustificadas(justificadas: number): string | null {
  if (justificadas <= 0) return null
  return justificadas === 1
    ? '1 falta justificada'
    : `${justificadas.toLocaleString('pt-BR')} faltas justificadas`
}

export function formatarAusenciasSeguidas(
  ausenciasSeguidas: number,
  t: FuncaoTradutorTermos,
  generoCompromisso: GeneroTermo,
): string | null {
  if (ausenciasSeguidas < 2) return null
  const artigo = generoCompromisso === 'f' ? 'as' : 'os'
  const ultimas = generoCompromisso === 'f' ? 'últimas' : 'últimos'
  return `Faltou ${artigo} ${ausenciasSeguidas.toLocaleString('pt-BR')} ${ultimas} ${t('compromisso', { plural: true })}`
}

export function formatarVazioFrequenciaMes(
  t: FuncaoTradutorTermos,
  generoCompromisso: GeneroTermo,
): string {
  const nenhuma = generoCompromisso === 'f' ? 'Nenhuma' : 'Nenhum'
  const realizada = generoCompromisso === 'f' ? 'realizada' : 'realizado'
  return `${nenhuma} ${t('compromisso')} ${realizada} neste mês.`
}

export function formatarFrequenciaMediaGrupo(
  percentual: number | null,
  t: FuncaoTradutorTermos,
  generoCompromisso: GeneroTermo,
): string {
  if (percentual !== null) {
    return `Frequência média no mês: ${percentual.toLocaleString('pt-BR')}%`
  }
  const nenhuma = generoCompromisso === 'f' ? 'nenhuma' : 'nenhum'
  const realizada = generoCompromisso === 'f' ? 'realizada' : 'realizado'
  return `Frequência média no mês: ${nenhuma} ${t('compromisso')} ${realizada}`
}
