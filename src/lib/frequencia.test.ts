import { describe, expect, it } from 'vitest'
import { criarTradutor, resolverDicionario } from './dicionario.ts'
import {
  calcularAusenciasSeguidas,
  calcularPercentualFrequencia,
  calcularResumoFrequenciaPessoa,
  ehDataCalendarioValida,
  formatarAusenciasSeguidas,
  formatarFaltasJustificadas,
  formatarFrequenciaMediaGrupo,
  formatarFrequenciaNoMes,
  formatarVazioFrequenciaMes,
  obterPeriodoMes,
  obterPeriodoTresMesesAnteriores,
  validarPeriodoFrequencia,
} from './frequencia.ts'
import { normalizarCaminhoRota } from './sanitizar-sentry.ts'

describe('funções puras de frequência (PRE.7)', () => {
  it('calcula percentual arredondado sem nunca produzir NaN (CA1)', () => {
    expect(calcularPercentualFrequencia(7, 8)).toBe(88)
    expect(calcularPercentualFrequencia(0, 0)).toBeNull()
    expect(calcularPercentualFrequencia(0, 5)).toBe(0)
    expect(calcularPercentualFrequencia(8, 8)).toBe(100)
    expect(calcularPercentualFrequencia(1, 3)).toBe(33)
    expect(calcularPercentualFrequencia(2, 3)).toBe(67)
    expect(calcularPercentualFrequencia(1, -1)).toBeNull()
  })

  it('resolve períodos de mês e dos 3 meses anteriores, inclusive em virada de ano e ano bissexto', () => {
    expect(obterPeriodoMes('2026-11-28')).toEqual({ inicio: '2026-11-01', fim: '2026-11-30' })
    expect(obterPeriodoMes('2026-02-10')).toEqual({ inicio: '2026-02-01', fim: '2026-02-28' })
    expect(obterPeriodoMes('2024-02-10')).toEqual({ inicio: '2024-02-01', fim: '2024-02-29' })

    expect(obterPeriodoTresMesesAnteriores('2026-11-01')).toEqual({
      inicio: '2026-08-01',
      fim: '2026-10-31',
    })
    expect(obterPeriodoTresMesesAnteriores('2026-01-15')).toEqual({
      inicio: '2025-10-01',
      fim: '2025-12-31',
    })
    expect(obterPeriodoTresMesesAnteriores('2026-03-01')).toEqual({
      inicio: '2025-12-01',
      fim: '2026-02-28',
    })
  })

  it('valida datas de calendário e ordem do período', () => {
    expect(ehDataCalendarioValida('2026-11-30')).toBe(true)
    expect(ehDataCalendarioValida('2026-02-29')).toBe(false)
    expect(ehDataCalendarioValida('2024-02-29')).toBe(true)
    expect(ehDataCalendarioValida('2026-13-01')).toBe(false)
    expect(validarPeriodoFrequencia({ inicio: '2026-11-01', fim: '2026-11-30' })).toEqual({
      ok: true,
      periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
    })
    expect(validarPeriodoFrequencia({ inicio: '2026-12-01', fim: '2026-11-30' }).ok).toBe(false)
  })

  it('formata textos de tela no singular, plural e gêneros do dicionário', () => {
    const dicJudo = resolverDicionario('artes-marciais')
    const tJudo = criarTradutor(dicJudo)
    const dicMasc = resolverDicionario('artes-marciais', {
      compromisso: { singular: 'compromisso', plural: 'compromissos', genero: 'm' },
    })
    const tMasc = criarTradutor(dicMasc)

    expect(formatarFrequenciaNoMes({ presencas: 7, realizadas: 8, percentual: 88 })).toBe(
      'Frequência no mês: 7 de 8 (88%)',
    )
    expect(formatarFrequenciaNoMes({ presencas: 1284, realizadas: 1500, percentual: 86 })).toBe(
      'Frequência no mês: 1.284 de 1.500 (86%)',
    )
    expect(formatarFrequenciaNoMes({ presencas: 0, realizadas: 0, percentual: null })).toBeNull()

    expect(formatarFaltasJustificadas(0)).toBeNull()
    expect(formatarFaltasJustificadas(1)).toBe('1 falta justificada')
    expect(formatarFaltasJustificadas(3)).toBe('3 faltas justificadas')
    expect(formatarFaltasJustificadas(1000)).toBe('1.000 faltas justificadas')

    expect(formatarAusenciasSeguidas(0, tJudo, dicJudo.compromisso.genero)).toBeNull()
    expect(formatarAusenciasSeguidas(1, tJudo, dicJudo.compromisso.genero)).toBeNull()
    expect(formatarAusenciasSeguidas(2, tJudo, dicJudo.compromisso.genero)).toBe(
      'Faltou as 2 últimas aulas',
    )
    expect(formatarAusenciasSeguidas(2, tMasc, dicMasc.compromisso.genero)).toBe(
      'Faltou os 2 últimos compromissos',
    )

    expect(formatarVazioFrequenciaMes(tJudo, dicJudo.compromisso.genero)).toBe(
      'Nenhuma aula realizada neste mês.',
    )
    expect(formatarVazioFrequenciaMes(tMasc, dicMasc.compromisso.genero)).toBe(
      'Nenhum compromisso realizado neste mês.',
    )

    expect(formatarFrequenciaMediaGrupo(88, tJudo, dicJudo.compromisso.genero)).toBe(
      'Frequência média no mês: 88%',
    )
    expect(formatarFrequenciaMediaGrupo(null, tJudo, dicJudo.compromisso.genero)).toBe(
      'Frequência média no mês: nenhuma aula realizada',
    )
    expect(formatarFrequenciaMediaGrupo(null, tMasc, dicMasc.compromisso.genero)).toBe(
      'Frequência média no mês: nenhum compromisso realizado',
    )
  })

  it('calcula resumo e ausências seguidas ignorando aulas fora do vínculo, experimentais e justificadas na sequência', () => {
    const vinculos = [{ grupoId: 'g1', inicioEm: '2026-11-10', fimEm: null }]
    const compromissosDesc = [
      { id: 'c4', grupoId: 'g1', dia: '2026-11-24', horaInicio: '17:00' },
      { id: 'c3', grupoId: 'g1', dia: '2026-11-20', horaInicio: '17:00' },
      { id: 'c2', grupoId: 'g1', dia: '2026-11-12', horaInicio: '17:00' },
      { id: 'c1', grupoId: 'g1', dia: '2026-11-05', horaInicio: '17:00' }, // anterior ao vínculo (experimental)
      { id: 'c0', grupoId: 'g1', dia: '2026-11-03', horaInicio: '17:00' }, // anterior ao vínculo e sem marcação da pessoa
    ]
    const situacoes = new Map([
      ['c4', 'falta' as const],
      ['c3', 'falta' as const],
      ['c2', 'falta_justificada' as const],
      ['c1', 'experimental' as const],
    ])
    const resumo = calcularResumoFrequenciaPessoa({
      compromissos: compromissosDesc,
      vinculos,
      situacaoPorCompromisso: situacoes,
      compromissosSoNaoRegulares: new Set(),
      periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
    })
    expect(resumo).toEqual({
      presencas: 0,
      realizadas: 3,
      justificadas: 1,
      faltas: 2,
      percentual: 0,
    })

    expect(
      calcularAusenciasSeguidas({
        compromissosDesc,
        vinculos,
        situacaoPorCompromisso: situacoes,
        compromissosSoNaoRegulares: new Set(),
      }),
    ).toBe(2)

    // Falta justificada na mais recente zera a sequência de faltas sem justificativa.
    const comJustificadaRecente = new Map(situacoes)
    comJustificadaRecente.set('c4', 'falta_justificada')
    expect(
      calcularAusenciasSeguidas({
        compromissosDesc,
        vinculos,
        situacaoPorCompromisso: comJustificadaRecente,
        compromissosSoNaoRegulares: new Set(),
      }),
    ).toBe(0)
  })

  it('normaliza as rotas de frequência no Sentry sem vazar IDs nem nomes', () => {
    expect(
      normalizarCaminhoRota('/api/presencas/pessoas/019a0000-0000-7000-8000-000000000205/frequencia'),
    ).toBe('/api/presencas/pessoas/:param/frequencia')
    expect(normalizarCaminhoRota('/api/presencas/grupos/frequencia')).toBe(
      '/api/presencas/grupos/frequencia',
    )
    expect(
      normalizarCaminhoRota('/api/presencas/grupos/019a0000-0000-7000-8000-000000000901/frequencia'),
    ).toBe('/api/presencas/grupos/:param/frequencia')
  })
})
