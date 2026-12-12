import { describe, expect, it } from 'vitest'
import {
  indicadorElegivel,
  montarCatalogoIndicadores,
  type Indicador,
} from '../indicadores/index.ts'
import {
  calcularPercentualInteiro,
  ehPeriodoMesValido,
  obterProximoMesIso,
  obterUltimoDiaMesIso,
  resolverPeriodoIndicador,
} from './indicadores.ts'

describe('utilitários de período e precisão de indicadores (GES.1)', () => {
  it('valida formato AAAA-MM e rejeita valores fora do padrão ou faixa', () => {
    expect(ehPeriodoMesValido('2026-01')).toBe(true)
    expect(ehPeriodoMesValido('2026-12')).toBe(true)
    expect(ehPeriodoMesValido('2024-02')).toBe(true)

    for (const invalido of [
      '',
      '2026-00',
      '2026-13',
      '2026-1',
      '26-12',
      '2026-12-01',
      '1969-12',
      '2101-01',
      'dezembro',
    ]) {
      expect(ehPeriodoMesValido(invalido)).toBe(false)
    }
  })

  it('calcula último dia (incluindo ano bissexto) e primeiro dia do mês seguinte', () => {
    expect(obterUltimoDiaMesIso('2024-02')).toBe('2024-02-29')
    expect(obterUltimoDiaMesIso('2026-02')).toBe('2026-02-28')
    expect(obterUltimoDiaMesIso('2026-12')).toBe('2026-12-31')
    expect(obterProximoMesIso('2026-12')).toBe('2027-01-01')
    expect(obterProximoMesIso('2026-02')).toBe('2026-03-01')
  })

  it('resolve período atual, passado e futuro limitando dataReferencia a min(hojeLocal, fim)', () => {
    const atual = resolverPeriodoIndicador(undefined, '2026-12-12')
    expect(atual).toEqual({
      ok: true,
      periodo: {
        mes: '2026-12',
        inicio: '2026-12-01',
        fim: '2026-12-31',
        proximoMes: '2027-01-01',
        dataReferencia: '2026-12-12',
      },
    })

    const passado = resolverPeriodoIndicador('2026-11', '2026-12-12')
    expect(passado).toEqual({
      ok: true,
      periodo: {
        mes: '2026-11',
        inicio: '2026-11-01',
        fim: '2026-11-30',
        proximoMes: '2026-12-01',
        dataReferencia: '2026-11-30',
      },
    })

    const futuro = resolverPeriodoIndicador('2027-01', '2026-12-12')
    expect(futuro).toEqual({
      ok: true,
      periodo: {
        mes: '2027-01',
        inicio: '2027-01-01',
        fim: '2027-01-31',
        proximoMes: '2027-02-01',
        dataReferencia: '2026-12-12',
      },
    })

    const invalido = resolverPeriodoIndicador('2026-99', '2026-12-12')
    expect(invalido.ok).toBe(false)
  })

  it('calcula percentual inteiro arredondado e devolve null com denominador zero', () => {
    expect(calcularPercentualInteiro(0, 0)).toBeNull()
    expect(calcularPercentualInteiro(7, 8)).toBe(88)
    expect(calcularPercentualInteiro(2, 3)).toBe(67)
    expect(calcularPercentualInteiro(0, 5)).toBe(0)
    expect(calcularPercentualInteiro(5, 5)).toBe(100)
  })

  it('filtra elegibilidade por papel e blocos necessários e recusa IDs duplicados no catálogo', () => {
    const indicadorSimples: Indicador = {
      id: 'exemplo.a',
      bloco: 'dinheiro',
      nome: () => 'A',
      unidade: 'centavos',
      sentidoBom: 'subir',
      papelMinimo: 'dono',
      calcular: async () => 100,
    }
    const indicadorComposto: Indicador = {
      id: 'exemplo.b',
      bloco: 'gestao',
      blocosNecessarios: ['pessoas', 'dinheiro'],
      nome: () => 'B',
      unidade: 'numero',
      sentidoBom: 'subir',
      papelMinimo: 'dono',
      calcular: async () => 10,
    }

    expect(indicadorElegivel(indicadorSimples, 'dono', ['nucleo', 'dinheiro'])).toBe(true)
    expect(indicadorElegivel(indicadorSimples, 'rahz', ['nucleo', 'dinheiro'])).toBe(true)
    expect(indicadorElegivel(indicadorSimples, 'equipe', ['nucleo', 'dinheiro'])).toBe(false)
    expect(indicadorElegivel(indicadorSimples, 'dono', ['nucleo', 'pessoas'])).toBe(false)

    expect(indicadorElegivel(indicadorComposto, 'dono', ['nucleo', 'pessoas', 'dinheiro'])).toBe(true)
    expect(indicadorElegivel(indicadorComposto, 'dono', ['nucleo', 'pessoas'])).toBe(false)
    expect(indicadorElegivel(indicadorComposto, 'equipe', ['nucleo', 'pessoas', 'dinheiro'])).toBe(false)

    expect(montarCatalogoIndicadores([[indicadorSimples], [indicadorComposto]])).toHaveLength(2)
    expect(() => montarCatalogoIndicadores([[indicadorSimples], [indicadorSimples]])).toThrow(
      'Indicador duplicado no catálogo: exemplo.a',
    )
  })
})
