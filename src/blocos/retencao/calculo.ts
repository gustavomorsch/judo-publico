import {
  calcularAusenciasSeguidas,
  calcularResumoFrequenciaPessoa,
  compromissoContaParaPessoa,
  obterPeriodoMes,
  obterPeriodoTresMesesAnteriores,
  temVinculoAtivoNoDia,
  type CompromissoRealizadoCalculo,
  type PeriodoVinculoCalculo,
} from '../../lib/frequencia.ts'
import { somarDiasIso } from '../../lib/dinheiro.ts'
import type { SituacaoPresenca } from '../../lib/presencas.ts'
import type { ConfiguracaoRetencaoPacote } from '../../pacotes/index.ts'

// Regras puras do sinal de afastamento (RET.2). Pesos e limites vêm do pacote.
// Com menos compromissos realizados que isto, o percentual do período oscila demais para indicar queda.
export const MINIMO_REALIZADOS = 3

export type SinalFrequencia =
  | { tipo: 'queda_frequencia'; pontos: number; mediaPercentual: number; mesPercentual: number }
  | { tipo: 'faltas_seguidas'; pontos: number; quantidade: number }
  // diaSemana: 0 é domingo, como em grupos.dias_semana.
  | { tipo: 'faltas_mesmo_dia'; pontos: number; dias: { diaSemana: number; quantidade: number }[] }
  | { tipo: 'sem_presenca'; pontos: number; dias: number }

export type SinalFinanceiro = { tipo: 'atraso_pagamento'; pontos: number; dias: number }

export interface PausaCalculo {
  inicio: string
  fim: string
}

// Queda em pontos percentuais, limite incluído: de 90% para 70% são 20 pontos. Usa inteiros para o limite ser exato.
export function caiuAlemDoLimite(
  mes: { presencas: number; realizadas: number },
  media: { presencas: number; realizadas: number },
  pontosPercentuais: number,
): boolean {
  return (
    100 * (media.presencas * mes.realizadas - mes.presencas * media.realizadas) >=
    pontosPercentuais * media.realizadas * mes.realizadas
  )
}

// Dias da semana em que a pessoa faltou às últimas vezes seguidas, a partir dos compromissos que contam para ela.
// Só faltas somam: presença, falta justificada ou chamada sem marca interrompem, como em calcularAusenciasSeguidas.
function calcularFaltasMesmoDia(
  contados: readonly { dia: string; situacao: SituacaoPresenca | undefined }[],
  parametros: { minimo: number; desde: string; inicioFaltasSeguidas: string | null },
): { diaSemana: number; quantidade: number }[] {
  // Mais de um compromisso no mesmo dia vale uma vez, e só é falta se a pessoa faltou a todos.
  const faltouNoDia = new Map<string, boolean>()
  for (const { dia, situacao } of contados) {
    faltouNoDia.set(dia, (faltouNoDia.get(dia) ?? true) && situacao === 'falta')
  }
  const porDiaSemana = new Map<number, { dia: string; faltou: boolean }[]>()
  for (const [dia, faltou] of faltouNoDia) {
    const diaSemana = new Date(`${dia}T00:00:00Z`).getUTCDay()
    porDiaSemana.set(diaSemana, [...(porDiaSemana.get(diaSemana) ?? []), { dia, faltou }])
  }
  const encontrados: { diaSemana: number; quantidade: number }[] = []
  for (const [diaSemana, lista] of porDiaSemana) {
    // Dia que a pessoa deixou de ter (mudou de grupo ou de horário) não alerta para sempre.
    if (lista[0]!.dia < parametros.desde) continue
    const fimSequencia = lista.findIndex((d) => !d.faltou)
    const quantidade = fimSequencia === -1 ? lista.length : fimSequencia
    if (quantidade < parametros.minimo) continue
    // Sequência inteira já contada em faltas seguidas é o mesmo fato, e não soma de novo.
    if (parametros.inicioFaltasSeguidas !== null && lista[quantidade - 1]!.dia >= parametros.inicioFaltasSeguidas) continue
    encontrados.push({ diaSemana, quantidade })
  }
  return encontrados.sort((a, b) => a.diaSemana - b.diaSemana)
}

// Recorta do vínculo os dias de pausa (DIN.11, fim inclusivo), para a pausa combinada não virar falta.
export function descontarPausas(
  vinculo: PeriodoVinculoCalculo,
  pausas: readonly PausaCalculo[],
): PeriodoVinculoCalculo[] {
  let periodos: PeriodoVinculoCalculo[] = [vinculo]
  for (const pausa of pausas) {
    const retorno = somarDiasIso(pausa.fim, 1)
    periodos = periodos.flatMap((p) => {
      if (pausa.inicio >= (p.fimEm ?? '9999-12-31') || retorno <= p.inicioEm) return [p]
      const partes: PeriodoVinculoCalculo[] = []
      if (p.inicioEm < pausa.inicio) partes.push({ ...p, fimEm: pausa.inicio })
      if (p.fimEm === null || retorno < p.fimEm) partes.push({ ...p, inicioEm: retorno })
      return partes
    })
  }
  return periodos
}

// Recorte lido pela rotina: os três meses de base e o mês atual até hoje.
export function obterPeriodoLeitura(hoje: string): { inicio: string; fim: string } {
  return { inicio: obterPeriodoTresMesesAnteriores(obterPeriodoMes(hoje).inicio).inicio, fim: hoje }
}

export function calcularSinaisFrequencia(parametros: {
  hoje: string
  configuracao: Pick<ConfiguracaoRetencaoPacote, 'pesos' | 'limites'>
  // Do mais recente ao mais antigo, como a agenda devolve.
  compromissosDesc: readonly CompromissoRealizadoCalculo[]
  vinculos: readonly PeriodoVinculoCalculo[]
  vinculosSemPausas: readonly PeriodoVinculoCalculo[]
  situacaoPorCompromisso: ReadonlyMap<string, SituacaoPresenca>
  compromissosSoNaoRegulares: ReadonlySet<string>
}): SinalFrequencia[] {
  const { hoje } = parametros
  const { pesos, limites } = parametros.configuracao
  // Só os grupos da pessoa: evita percorrer o histórico do espaço inteiro quatro vezes por pessoa.
  const grupos = new Set(parametros.vinculos.map((v) => v.grupoId))
  const compromissosDesc = parametros.compromissosDesc.filter((c) => c.grupoId === null || grupos.has(c.grupoId))
  const base = {
    compromissos: compromissosDesc,
    vinculos: parametros.vinculosSemPausas,
    situacaoPorCompromisso: parametros.situacaoPorCompromisso,
    compromissosSoNaoRegulares: parametros.compromissosSoNaoRegulares,
  }
  const sinais: SinalFrequencia[] = []

  const inicioMes = obterPeriodoMes(hoje).inicio
  const periodoMedia = obterPeriodoTresMesesAnteriores(inicioMes)
  // Quem entrou há menos de três meses completos ainda não tem média para comparar.
  if (temVinculoAtivoNoDia(parametros.vinculos, periodoMedia.inicio, null)) {
    const mes = calcularResumoFrequenciaPessoa({ ...base, periodo: { inicio: inicioMes, fim: hoje } })
    const media = calcularResumoFrequenciaPessoa({ ...base, periodo: periodoMedia })
    if (
      mes.realizadas >= MINIMO_REALIZADOS &&
      media.realizadas >= MINIMO_REALIZADOS &&
      mes.realizadas - mes.presencas >= limites.quedaAusenciasMinimas &&
      caiuAlemDoLimite(mes, media, limites.quedaPontosPercentuais)
    ) {
      sinais.push({
        tipo: 'queda_frequencia',
        pontos: pesos.quedaFrequencia,
        mediaPercentual: media.percentual!,
        mesPercentual: mes.percentual!,
      })
    }
  }

  const quantidade = calcularAusenciasSeguidas({ ...base, compromissosDesc })
  const temFaltasSeguidas = pesos.faltasSeguidas > 0 && quantidade >= limites.faltasSeguidas
  if (temFaltasSeguidas) {
    sinais.push({ tipo: 'faltas_seguidas', pontos: pesos.faltasSeguidas, quantidade })
  }

  const contados = compromissosDesc
    .map((c) => ({ compromisso: c, dia: c.dia, situacao: base.situacaoPorCompromisso.get(c.id) }))
    .filter(({ compromisso, situacao }) =>
      compromissoContaParaPessoa(compromisso, base.vinculos, situacao, base.compromissosSoNaoRegulares.has(compromisso.id)),
    )
  const dias = calcularFaltasMesmoDia(contados, {
    minimo: limites.faltasMesmoDia,
    desde: somarDiasIso(hoje, -limites.diasSemPresenca),
    inicioFaltasSeguidas: temFaltasSeguidas ? contados[quantidade - 1]!.dia : null,
  })
  if (dias.length > 0) sinais.push({ tipo: 'faltas_mesmo_dia', pontos: pesos.faltasMesmoDia, dias })

  // Sem compromisso realizado no intervalo (recesso) ou sem vínculo desde o começo dele, não há de que se afastar.
  if (temVinculoAtivoNoDia(parametros.vinculosSemPausas, somarDiasIso(hoje, -limites.diasSemPresenca), null)) {
    const recente = calcularResumoFrequenciaPessoa({
      ...base,
      periodo: { inicio: somarDiasIso(hoje, 1 - limites.diasSemPresenca), fim: hoje },
    })
    if (recente.realizadas > 0 && recente.presencas === 0) {
      sinais.push({ tipo: 'sem_presenca', pontos: pesos.semPresenca, dias: limites.diasSemPresenca })
    }
  }

  // Peso zero no pacote desliga o sinal.
  return sinais.filter((sinal) => sinal.pontos > 0)
}

export function somarPontos(sinais: readonly { pontos: number }[]): number {
  return sinais.reduce((total, sinal) => total + sinal.pontos, 0)
}
