import { describe, expect, it } from 'vitest'
import { somarDiasIso } from './dinheiro.ts'
import {
  formatarAcaoSistema,
  interpretarSemana,
  montarCaminhoResumoSemana,
  obterSemanaAnterior,
  obterSemanaDaData,
} from './resumo-semana.ts'

describe('semana ISO do resumo (GES.6)', () => {
  it('vai de segunda a domingo', () => {
    const esperada = { codigo: '2026-S47', inicio: '2026-11-16', fim: '2026-11-22' }
    expect(obterSemanaDaData('2026-11-16')).toEqual(esperada)
    expect(obterSemanaDaData('2026-11-22')).toEqual(esperada)
    expect(obterSemanaDaData('2026-11-23').codigo).toBe('2026-S48')
    expect(obterSemanaAnterior('2026-11-23')).toEqual(esperada)
  })

  it('na virada do ano usa o ano ISO, não o civil', () => {
    // 2026 tem 53 semanas: os três primeiros dias de 2027 ainda são da última.
    expect(obterSemanaDaData('2027-01-03')).toEqual({ codigo: '2026-S53', inicio: '2026-12-28', fim: '2027-01-03' })
    expect(obterSemanaDaData('2027-01-04').codigo).toBe('2027-S01')
    // 2024 acaba dentro da semana 1 de 2025.
    expect(obterSemanaDaData('2024-12-30')).toEqual({ codigo: '2025-S01', inicio: '2024-12-30', fim: '2025-01-05' })
    expect(obterSemanaAnterior('2027-01-04').codigo).toBe('2026-S53')
  })

  it('interpreta só semana que existe', () => {
    expect(interpretarSemana('2026-S53')).toEqual({ codigo: '2026-S53', inicio: '2026-12-28', fim: '2027-01-03' })
    expect(interpretarSemana('2026-S01')?.inicio).toBe('2025-12-29')
    for (const invalida of ['2027-S53', '2026-S54', '2026-S00', '2026-53', '2026-s10', '26-S10', '1999-S10', ' 2026-S10', '2026-S1', '']) {
      expect(interpretarSemana(invalida), invalida).toBeNull()
    }
  })

  it('todo dia de 2020 a 2030 volta para a mesma semana pelo código', () => {
    for (let dia = '2020-01-01'; dia < '2031-01-01'; dia = somarDiasIso(dia, 1)) {
      const semana = obterSemanaDaData(dia)
      expect(semana.inicio <= dia && dia <= semana.fim).toBe(true)
      expect(interpretarSemana(semana.codigo)).toEqual(semana)
    }
  })

  it('escreve a contagem no singular e no plural', () => {
    expect(formatarAcaoSistema({ tipo: 'lembretes', total: 12 })).toBe('12 lembretes de pagamento')
    expect(formatarAcaoSistema({ tipo: 'cuidado', total: 1 })).toBe('1 mensagem de cuidado')
  })

  it('leva o espaço no link', () => {
    expect(montarCaminhoResumoSemana('2026-S53', 'abc')).toBe('/resumo/semana/2026-S53?espaco=abc')
  })
})
