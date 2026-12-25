import { describe, expect, it } from 'vitest'
import type { SituacaoPresenca } from '../../lib/presencas.ts'
import { PACOTE_ARTES_MARCIAIS, type PesosRetencaoPacote } from '../../pacotes/index.ts'
import { calcularSinaisFrequencia, caiuAlemDoLimite, descontarPausas, somarPontos } from './calculo.ts'

const HOJE = '2026-11-28'
const { pesos: PESOS, limites } = PACOTE_ARTES_MARCIAIS.configuracao.retencao
const VINCULO = { grupoId: 'g1', inicioEm: '2026-02-01', fimEm: null as string | null }

// Marcas em ordem crescente de dia; null = compromisso realizado sem marca da pessoa.
function calcular(
  marcas: Array<[dia: string, situacao: SituacaoPresenca | null]>,
  opcoes: { vinculos?: (typeof VINCULO)[]; pausas?: { inicio: string; fim: string }[]; hoje?: string; pesos?: PesosRetencaoPacote } = {},
) {
  const vinculos = opcoes.vinculos ?? [VINCULO]
  return calcularSinaisFrequencia({
    hoje: opcoes.hoje ?? HOJE,
    configuracao: { pesos: opcoes.pesos ?? PESOS, limites },
    compromissosDesc: marcas.map(([dia]) => ({ id: dia, grupoId: 'g1', dia, horaInicio: '10:00' })).reverse(),
    vinculos,
    vinculosSemPausas: vinculos.flatMap((v) => descontarPausas(v, opcoes.pausas ?? [])),
    situacaoPorCompromisso: new Map(marcas.flatMap(([dia, s]) => (s ? [[dia, s] as const] : []))),
    compromissosSoNaoRegulares: new Set(),
  })
}

const dias = (mes: string, situacoes: SituacaoPresenca[], primeiro = 1) =>
  situacoes.map((s, i) => [`${mes}-${String(primeiro + i).padStart(2, '0')}`, s] as [string, SituacaoPresenca])
const P = 'presente' as const
const F = 'falta' as const
const BASE = [...dias('2026-08', [P, P, P, P]), ...dias('2026-09', [P, P, P]), ...dias('2026-10', [P, P, F])]
const tipos = (sinais: { tipo: string }[]) => sinais.map((s) => s.tipo)

describe('queda de frequência (RET.2)', () => {
  it('conta a partir de 20 pontos percentuais, limite incluído: 90% para 70% conta, para 71% não', () => {
    const media = { presencas: 9, realizadas: 10 }
    expect(caiuAlemDoLimite({ presencas: 70, realizadas: 100 }, media, 20)).toBe(true)
    expect(caiuAlemDoLimite({ presencas: 71, realizadas: 100 }, media, 20)).toBe(false)
    expect(caiuAlemDoLimite({ presencas: 0, realizadas: 5 }, { presencas: 0, realizadas: 5 }, 20)).toBe(false)
  })

  it('de 90% para 70%, sem outro sinal, já chega ao risco alto', () => {
    const sinais = calcular([...BASE, ...dias('2026-11', [P, F, P, P, F, P, P, F, P, P], 10)])
    expect(sinais).toEqual([{ tipo: 'queda_frequencia', pontos: 4, mediaPercentual: 90, mesPercentual: 70 }])
    expect(somarPontos(sinais)).toBeGreaterThanOrEqual(PACOTE_ARTES_MARCIAIS.configuracao.retencao.pontosRiscoAlto)
  })

  it('uma única ausência no mês não alerta, mesmo com o percentual bem menor', () => {
    const base = [...dias('2026-08', [P, P]), ...dias('2026-09', [P, P]), ...dias('2026-10', [P, P])]
    expect(calcular([...base, ['2026-11-10', P], ['2026-11-17', F], ['2026-11-24', P]])).toEqual([])
    expect(tipos(calcular([...base, ['2026-11-10', F], ['2026-11-17', F], ['2026-11-24', P]]))).toEqual(['queda_frequencia'])
  })

  it('guarda os percentuais da média e do mês, com 4 pontos', () => {
    expect(calcular([...BASE, ...dias('2026-11', [F, F, P, F, P], 18)])).toEqual([
      { tipo: 'queda_frequencia', pontos: 4, mediaPercentual: 90, mesPercentual: 40 },
    ])
  })

  it('não compara com menos de 3 compromissos no mês nem sem os 3 meses anteriores completos', () => {
    expect(tipos(calcular([...BASE, ...dias('2026-11', [F, F], 1)], { hoje: '2026-11-03' }))).not.toContain('queda_frequencia')
    const recente = { ...VINCULO, inicioEm: '2026-08-02' }
    expect(calcular([...BASE, ...dias('2026-11', [F, F, P, F, P], 18)], { vinculos: [recente] })).toEqual([])
  })

  it('sem nenhum compromisso no período não divide por zero nem cria sinal', () => {
    expect(calcular([])).toEqual([])
  })
})

describe('faltas seguidas e 14 dias sem presença (RET.2)', () => {
  it('três faltas seguidas contam, duas não, e falta justificada interrompe', () => {
    const presente: [string, SituacaoPresenca] = ['2026-11-16', P]
    expect(calcular([presente, ...dias('2026-11', [F, F, F], 24)])).toEqual([
      { tipo: 'faltas_seguidas', pontos: 4, quantidade: 3 },
    ])
    expect(calcular([presente, ...dias('2026-11', [F, F], 24)])).toEqual([])
    expect(calcular([presente, ...dias('2026-11', [F, 'falta_justificada', F, F], 24)])).toEqual([])
  })

  it('última presença há 14 dias conta; há 13 dias ainda não', () => {
    expect(tipos(calcular([['2026-11-14', P], ['2026-11-24', F]]))).toEqual(['sem_presenca'])
    expect(tipos(calcular([['2026-11-15', P], ['2026-11-24', F]]))).toEqual([])
  })

  it('recesso sem compromisso realizado e vínculo com menos de 14 dias não contam', () => {
    expect(calcular([['2026-11-10', P]])).toEqual([])
    expect(calcular([['2026-11-24', F]], { vinculos: [{ ...VINCULO, inicioEm: '2026-11-20' }] })).toEqual([])
  })

  it('pausa combinada não vira falta: os compromissos dentro dela saem da conta', () => {
    const marcas: [string, SituacaoPresenca][] = [['2026-11-12', P], ...dias('2026-11', [F, F, F], 17)]
    expect(tipos(calcular(marcas))).toEqual(['faltas_seguidas', 'sem_presenca'])
    expect(calcular(marcas, { pausas: [{ inicio: '2026-11-13', fim: '2026-11-19' }] })).toEqual([])
  })
})

describe('faltas no mesmo dia da semana (RET.2)', () => {
  // Terças 3, 10, 17 e 24 e quintas 12, 19 e 26 de novembro de 2026.
  const quintas: [string, SituacaoPresenca][] = [['2026-11-12', P], ['2026-11-19', P], ['2026-11-26', P]]
  const juntar = (...listas: [string, SituacaoPresenca | null][][]) => listas.flat().sort(([a], [b]) => a.localeCompare(b))
  const tercas = (situacoes: (SituacaoPresenca | null)[], diasTerca = ['2026-11-10', '2026-11-17', '2026-11-24']) =>
    situacoes.map((s, i) => [diasTerca[i]!, s] as [string, SituacaoPresenca | null])

  it('três terças seguidas com presença às quintas alertam sozinhas; duas não', () => {
    const sinais = calcular(juntar(quintas, tercas([F, F, F])))
    expect(sinais).toEqual([{ tipo: 'faltas_mesmo_dia', pontos: 4, dias: [{ diaSemana: 2, quantidade: 3 }] }])
    expect(calcular(juntar(quintas, tercas([P, F, F])))).toEqual([])
  })

  it('voltar na terça tira o sinal, e justificada ou chamada sem marca interrompem', () => {
    const faltas = juntar(quintas, tercas([F, F, F]))
    expect(calcular(juntar(faltas, [['2026-12-01', P]]), { hoje: '2026-12-01' })).toEqual([])
    expect(calcular(juntar(quintas, tercas([F, 'falta_justificada', F])))).toEqual([])
    expect(calcular(juntar(quintas, tercas([F, F, null])))).toEqual([])
  })

  it('terça sem aula realizada (feriado ou cancelada) não quebra nem soma', () => {
    expect(tipos(calcular(juntar(quintas, tercas([F, F, F], ['2026-11-03', '2026-11-10', '2026-11-24']))))).toEqual(['faltas_mesmo_dia'])
    expect(calcular(juntar(quintas, tercas([F, F], ['2026-11-10', '2026-11-24'])))).toEqual([])
  })

  it('quem só tem um dia por semana, ou faltou a todos os dias, não conta em dobro com faltas seguidas', () => {
    const presente: [string, SituacaoPresenca] = ['2026-11-03', P]
    const semanal = calcular([presente, ...tercas([F, F, F])], { pesos: { ...PESOS, semPresenca: 0 } })
    expect(semanal).toEqual([{ tipo: 'faltas_seguidas', pontos: 4, quantidade: 3 }])
    const todos = juntar([presente], tercas([F, F, F]), quintas.map(([dia]) => [dia, F]))
    expect(tipos(calcular(todos, { pesos: { ...PESOS, semPresenca: 0 } }))).toEqual(['faltas_seguidas'])
    // Com faltas seguidas desligado no pacote, o fato continua aparecendo por este sinal.
    expect(tipos(calcular([presente, ...tercas([F, F, F])], { pesos: { ...PESOS, faltasSeguidas: 0, semPresenca: 0 } }))).toEqual(['faltas_mesmo_dia'])
  })

  it('dia que a pessoa deixou de ter não alerta depois de 14 dias', () => {
    const antigas = tercas([F, F, F], ['2026-10-27', '2026-11-03', '2026-11-10'])
    expect(calcular(juntar(quintas, antigas))).toEqual([])
    expect(tipos(calcular(juntar(quintas.slice(0, 2), antigas), { hoje: '2026-11-24' }))).toEqual(['faltas_mesmo_dia'])
  })
})

describe('pesos e pausas (RET.2)', () => {
  it('soma os pontos com os pesos do pacote e peso zero desliga o sinal', () => {
    const marcas: [string, SituacaoPresenca][] = [['2026-11-12', P], ...dias('2026-11', [F, F, F], 24)]
    expect(somarPontos(calcular(marcas))).toBe(7)
    expect(somarPontos(calcular(marcas, { pesos: { ...PESOS, semPresenca: 1 } }))).toBe(5)
    expect(tipos(calcular(marcas, { pesos: { ...PESOS, semPresenca: 0 } }))).toEqual(['faltas_seguidas'])
  })

  it('recorta a pausa no meio, no começo, no fim e fora do vínculo', () => {
    const v = { grupoId: 'g1', inicioEm: '2026-11-01', fimEm: '2026-12-01' }
    expect(descontarPausas(v, [{ inicio: '2026-11-10', fim: '2026-11-12' }])).toEqual([
      { ...v, fimEm: '2026-11-10' },
      { ...v, inicioEm: '2026-11-13' },
    ])
    expect(descontarPausas(v, [{ inicio: '2026-10-20', fim: '2026-11-05' }])).toEqual([{ ...v, inicioEm: '2026-11-06' }])
    expect(descontarPausas(v, [{ inicio: '2026-11-20', fim: '2027-01-05' }])).toEqual([{ ...v, fimEm: '2026-11-20' }])
    expect(descontarPausas(v, [{ inicio: '2026-12-01', fim: '2026-12-05' }])).toEqual([v])
    expect(descontarPausas(v, [{ inicio: '2026-10-01', fim: '2027-01-01' }])).toEqual([])
  })
})
