import { describe, expect, it } from 'vitest'
import {
  aplicarDesconto,
  formatarDataIsoBr,
  formatarDetalhesCreditosOferta,
  formatarMoedaCentavos,
  formatarPercentualCentesimos,
  formatarPrecoVigenteOferta,
  formatarProximoReajuste,
  formatarValorDesconto,
  interpretarPercentualParaCentesimos,
  interpretarValorReaisParaCentavos,
} from './dinheiro.ts'

describe('aplicarDesconto (DIN.2)', () => {
  it('CA1: um desconto de 10% de irmão sobre R$ 180,00 calcula R$ 162,00', () => {
    const resultado = aplicarDesconto(18_000, { tipo: 'percentual', valor: 1000 })
    expect(resultado).toBe(16_200)
    expect(Number.isInteger(resultado)).toBe(true)
  })

  it('CA2: um desconto de R$ 50,00 sobre R$ 40,00 calcula R$ 0,00 e nunca valor negativo', () => {
    const resultado = aplicarDesconto(4_000, { tipo: 'valor_fixo', valor: 5_000 })
    expect(resultado).toBe(0)
    expect(Number.isInteger(resultado)).toBe(true)
  })

  it('arredonda para o centavo mais próximo sem ponto flutuante (regra half-up no meio centavo)', () => {
    // 33,33% sobre R$ 0,10 (10 centavos) -> abatimento exato 3,333 -> arredonda para 3 -> 7 centavos.
    expect(aplicarDesconto(10, { tipo: 'percentual', valor: 3333 })).toBe(7)
    // 66,67% sobre R$ 0,10 (10 centavos) -> abatimento exato 6,667 -> arredonda para 7 -> 3 centavos.
    expect(aplicarDesconto(10, { tipo: 'percentual', valor: 6667 })).toBe(3)
    // Meio centavo exato: 50% sobre R$ 0,01 (1 centavo) -> abatimento 0,5 -> arredonda para 1 -> 0 centavos.
    expect(aplicarDesconto(1, { tipo: 'percentual', valor: 5000 })).toBe(0)
    // Meio centavo exato: 50% sobre R$ 0,03 (3 centavos) -> abatimento 1,5 -> arredonda para 2 -> 1 centavo.
    expect(aplicarDesconto(3, { tipo: 'percentual', valor: 5000 })).toBe(1)
    // Logo abaixo de meio centavo: 49,99% sobre R$ 0,01 -> abatimento 0,4999 -> arredonda para 0 -> 1 centavo.
    expect(aplicarDesconto(1, { tipo: 'percentual', valor: 4999 })).toBe(1)
    // 10% sobre R$ 199,99 (19999 centavos) -> abatimento 1999,9 -> arredonda para 2000 -> 17999 centavos.
    expect(aplicarDesconto(19_999, { tipo: 'percentual', valor: 1000 })).toBe(17_999)
  })

  it('trata bordas de 0%, 100%, valor zero e valores grandes apenas com inteiros', () => {
    expect(aplicarDesconto(18_000, { tipo: 'percentual', valor: 0 })).toBe(18_000)
    expect(aplicarDesconto(18_000, { tipo: 'percentual', valor: 10_000 })).toBe(0)
    expect(aplicarDesconto(0, { tipo: 'percentual', valor: 5000 })).toBe(0)
    expect(aplicarDesconto(0, { tipo: 'valor_fixo', valor: 5000 })).toBe(0)
    expect(aplicarDesconto(18_000, { tipo: 'valor_fixo', valor: 0 })).toBe(18_000)
    expect(aplicarDesconto(100_000_000, { tipo: 'percentual', valor: 1250 })).toBe(87_500_000)
  })

  it('rejeita entradas fora dos limites inteiros válidos', () => {
    expect(() => aplicarDesconto(-1, { tipo: 'percentual', valor: 1000 })).toThrow(RangeError)
    expect(() => aplicarDesconto(10.5, { tipo: 'percentual', valor: 1000 })).toThrow(RangeError)
    expect(() => aplicarDesconto(1000, { tipo: 'percentual', valor: -1 })).toThrow(RangeError)
    expect(() => aplicarDesconto(1000, { tipo: 'percentual', valor: 10_001 })).toThrow(RangeError)
    expect(() => aplicarDesconto(1000, { tipo: 'valor_fixo', valor: -10 })).toThrow(RangeError)
  })
})

describe('formatação e interpretação de dinheiro e percentuais (DIN.2)', () => {
  it('formata valores em reais no padrão R$ 4.500,00 e percentuais como 10%', () => {
    expect(formatarMoedaCentavos(450_000)).toBe('R$ 4.500,00')
    expect(formatarMoedaCentavos(18_000)).toBe('R$ 180,00')
    expect(formatarMoedaCentavos(0)).toBe('R$ 0,00')
    expect(formatarMoedaCentavos(5)).toBe('R$ 0,05')

    expect(formatarPercentualCentesimos(1000)).toBe('10%')
    expect(formatarPercentualCentesimos(5000)).toBe('50%')
    expect(formatarPercentualCentesimos(1250)).toBe('12,5%')
    expect(formatarPercentualCentesimos(3333)).toBe('33,33%')
    expect(formatarPercentualCentesimos(0)).toBe('0%')
    expect(formatarPercentualCentesimos(10_000)).toBe('100%')

    expect(formatarValorDesconto({ tipo: 'percentual', valor: 1000 })).toBe('10%')
    expect(formatarValorDesconto({ tipo: 'valor_fixo', valor: 450_000 })).toBe('R$ 4.500,00')
  })

  it('interpreta entradas de reais e percentuais sem erro de ponto flutuante', () => {
    expect(interpretarValorReaisParaCentavos('180')).toBe(18_000)
    expect(interpretarValorReaisParaCentavos('180,50')).toBe(18_050)
    expect(interpretarValorReaisParaCentavos('50')).toBe(5000)
    expect(interpretarValorReaisParaCentavos('50,00')).toBe(5000)
    expect(interpretarValorReaisParaCentavos('180,5')).toBe(18_050)
    expect(interpretarValorReaisParaCentavos('4.500,00')).toBe(450_000)
    expect(interpretarValorReaisParaCentavos('R$ 19,99')).toBe(1999)
    expect(interpretarValorReaisParaCentavos('')).toBeNull()
    expect(interpretarValorReaisParaCentavos('-10')).toBeNull()
    expect(interpretarValorReaisParaCentavos('10,123')).toBeNull()

    expect(interpretarPercentualParaCentesimos('10')).toBe(1000)
    expect(interpretarPercentualParaCentesimos('50%')).toBe(5000)
    expect(interpretarPercentualParaCentesimos('12,5')).toBe(1250)
    expect(interpretarPercentualParaCentesimos('33,33')).toBe(3333)
    expect(interpretarPercentualParaCentesimos('100')).toBe(10_000)
    expect(interpretarPercentualParaCentesimos('100,01')).toBeNull()
    expect(interpretarPercentualParaCentesimos('-5')).toBeNull()
    expect(interpretarPercentualParaCentesimos('')).toBeNull()
  })
})

describe('formatação de planos e reajustes (DIN.3)', () => {
  it('formata preço vigente por tipo e periodicidade e trata valor não informado', () => {
    expect(
      formatarPrecoVigenteOferta({
        tipo: 'recorrente',
        periodicidade: 'mensal',
        precoVigente: {
          id: 'p1',
          espacoId: 'e1',
          ofertaId: 'o1',
          valorCentavos: 18_000,
          valeDesde: '2026-11-01',
          criadoEm: '2026-11-01T12:00:00.000Z',
          atualizadoEm: '2026-11-01T12:00:00.000Z',
        },
      }),
    ).toBe('R$ 180,00 por mês')

    expect(
      formatarPrecoVigenteOferta({
        tipo: 'recorrente',
        periodicidade: 'anual',
        precoVigente: {
          id: 'p2',
          espacoId: 'e1',
          ofertaId: 'o2',
          valorCentavos: 180_000,
          valeDesde: '2026-11-01',
          criadoEm: '2026-11-01T12:00:00.000Z',
          atualizadoEm: '2026-11-01T12:00:00.000Z',
        },
      }),
    ).toBe('R$ 1.800,00 por ano')

    expect(
      formatarPrecoVigenteOferta({
        tipo: 'creditos',
        periodicidade: null,
        precoVigente: {
          id: 'p3',
          espacoId: 'e1',
          ofertaId: 'o3',
          valorCentavos: 32_000,
          valeDesde: '2026-11-01',
          criadoEm: '2026-11-01T12:00:00.000Z',
          atualizadoEm: '2026-11-01T12:00:00.000Z',
        },
      }),
    ).toBe('R$ 320,00')

    expect(
      formatarPrecoVigenteOferta({
        tipo: 'avulsa',
        periodicidade: null,
        precoVigente: null,
      }),
    ).toBe('Valor não informado')
  })

  it('formata data ISO em DD/MM/AAAA, próximo reajuste e detalhes de créditos com pluralização', () => {
    expect(formatarDataIsoBr('2027-01-01')).toBe('01/01/2027')
    expect(formatarDataIsoBr('2026-11-14')).toBe('14/11/2026')
    expect(formatarProximoReajuste({ valorCentavos: 20_000, valeDesde: '2027-01-01' })).toBe(
      'Passa a R$ 200,00 em 01/01/2027',
    )
    expect(formatarDetalhesCreditosOferta(10, 90)).toBe('10 créditos · validade de 90 dias')
    expect(formatarDetalhesCreditosOferta(1, 1)).toBe('1 crédito · validade de 1 dia')
    expect(formatarDetalhesCreditosOferta(null, null)).toBeNull()
  })
})
