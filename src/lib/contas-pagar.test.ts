import { describe, expect, it } from 'vitest'
import {
  classificarVencimentoConta,
  contaEstaVencida,
  formatarDataPagamentoNoFuso,
  formatarTituloContaAmanha,
  montarPagoEmIso,
  obterRotuloContaPagar,
} from './contas-pagar.ts'

describe('helpers de contas a pagar (DIN.14)', () => {
  it('resolve o rótulo da conta com fallback em cascata', () => {
    expect(obterRotuloContaPagar({ descricao: 'Aluguel da sede', favorecidoNome: 'Locador' })).toBe(
      'Aluguel da sede',
    )
    expect(obterRotuloContaPagar({ descricao: '   ', favorecidoNome: 'Federação de Judô do RJ' })).toBe(
      'Federação de Judô do RJ',
    )
    expect(obterRotuloContaPagar({ descricao: null, favorecidoNome: '', categoriaNome: 'Aluguel' })).toBe(
      'Aluguel',
    )
    expect(obterRotuloContaPagar({})).toBe('Conta a pagar')
  })

  it('formata o título do cartão de véspera no Hoje', () => {
    expect(formatarTituloContaAmanha('Aluguel da sede')).toBe('Conta a pagar amanhã: Aluguel da sede')
  })

  it('classifica vencidas com concordância singular/plural, hoje, amanhã e pagas', () => {
    expect(contaEstaVencida({ situacao: 'aberta', vencimento: '2026-06-04' }, '2026-06-05')).toBe(true)
    expect(contaEstaVencida({ situacao: 'paga', vencimento: '2026-06-04' }, '2026-06-05')).toBe(false)
    expect(contaEstaVencida({ situacao: 'cancelada', vencimento: '2026-06-04' }, '2026-06-05')).toBe(false)

    expect(classificarVencimentoConta({ situacao: 'aberta', vencimento: '2026-06-04' }, '2026-06-05')).toEqual({
      vencida: true,
      diasAtraso: 1,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: 'Vencida há 1 dia',
    })
    expect(classificarVencimentoConta({ situacao: 'aberta', vencimento: '2026-05-30' }, '2026-06-05')).toEqual({
      vencida: true,
      diasAtraso: 6,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: 'Vencida há 6 dias',
    })
    expect(classificarVencimentoConta({ situacao: 'aberta', vencimento: '2026-06-05' }, '2026-06-05')).toMatchObject({
      vencida: false,
      venceHoje: true,
      rotuloPrazo: 'Vence hoje',
    })
    expect(classificarVencimentoConta({ situacao: 'aberta', vencimento: '2026-06-06' }, '2026-06-05')).toMatchObject({
      vencida: false,
      venceAmanha: true,
      rotuloPrazo: 'Vence amanhã',
    })
    expect(classificarVencimentoConta({ situacao: 'aberta', vencimento: '2026-06-20' }, '2026-06-05')).toMatchObject({
      vencida: false,
      rotuloPrazo: 'Vence em 15 dias',
    })
    expect(classificarVencimentoConta({ situacao: 'paga', vencimento: '2026-06-01' }, '2026-06-05')).toMatchObject({
      vencida: false,
      rotuloPrazo: 'Paga',
    })
  })

  it('monta data ISO de pagamento e formata respeitando o fuso do espaço', () => {
    expect(montarPagoEmIso('2026-06-15')).toBe('2026-06-15T12:00:00-03:00')
    expect(montarPagoEmIso('2026-02-30')).toBeNull()
    expect(formatarDataPagamentoNoFuso('2026-06-16T01:30:00.000Z', 'America/Sao_Paulo')).toBe('15/06/2026')
  })
})
