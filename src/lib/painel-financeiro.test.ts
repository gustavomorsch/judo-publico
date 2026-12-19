import { describe, expect, it } from 'vitest'
import {
  calcularLarguraBarraPercentual,
  classificarSituacaoCaixa,
  formatarComparacaoMesAnterior,
  formatarNomeMesMinusculo,
  formatarParentesesMesAnterior,
  formatarResumoCaixaPainel,
  formatarRotuloMesAnterior,
  formatarValorPainelOuNaoInformado,
  MENSAGEM_VALOR_NAO_INFORMADO,
  painelFinanceiroEstaVazio,
  rotuloSituacaoCaixa,
  type RespostaPainelFinanceiroDto,
} from './painel-financeiro.ts'

describe('painel-financeiro (utilitários puros GES.2)', () => {
  it('CA1: formata a linha resumo exatamente como Entrou · Saiu · Resultado', () => {
    expect(
      formatarResumoCaixaPainel({
        entradasCentavos: 612000,
        saidasCentavos: 320000,
        resultadoCentavos: 292000,
      }),
    ).toBe('Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00')
  })

  it('CA4: formata comparação com o mês anterior em português e trata virada de ano', () => {
    expect(
      formatarComparacaoMesAnterior({
        rotulo: 'Resultado',
        valorCentavos: 292000,
        mesAtual: '2026-11',
        mesAnterior: '2026-10',
        valorAnteriorCentavos: 240000,
      }),
    ).toBe('Resultado: R$ 2.920,00 (outubro: R$ 2.400,00)')

    expect(formatarNomeMesMinusculo('2025-12')).toBe('dezembro')
    expect(formatarRotuloMesAnterior('2026-01', '2025-12')).toBe('dezembro de 2025')
    expect(formatarRotuloMesAnterior('2026-11', '2026-10')).toBe('outubro')
    expect(
      formatarComparacaoMesAnterior({
        rotulo: 'Resultado',
        valorCentavos: -15000,
        mesAtual: '2026-01',
        mesAnterior: '2025-12',
        valorAnteriorCentavos: 120000,
      }),
    ).toBe('Resultado: -R$ 150,00 (dezembro de 2025: R$ 1.200,00)')
    expect(formatarParentesesMesAnterior('2026-11', '2026-10', 150000)).toBe('(outubro: R$ 1.500,00)')
  })

  it('trata valor ausente como Valor não informado e classifica situação de caixa', () => {
    expect(formatarValorPainelOuNaoInformado(null)).toBe(MENSAGEM_VALOR_NAO_INFORMADO)
    expect(formatarValorPainelOuNaoInformado(undefined)).toBe(MENSAGEM_VALOR_NAO_INFORMADO)
    expect(formatarValorPainelOuNaoInformado(Number.NaN)).toBe(MENSAGEM_VALOR_NAO_INFORMADO)
    expect(formatarValorPainelOuNaoInformado(0)).toBe('R$ 0,00')

    expect(classificarSituacaoCaixa(100)).toBe('azul')
    expect(rotuloSituacaoCaixa('azul')).toBe('No azul')
    expect(classificarSituacaoCaixa(-100)).toBe('vermelho')
    expect(rotuloSituacaoCaixa('vermelho')).toBe('No vermelho')
    expect(classificarSituacaoCaixa(0)).toBe('neutro')
    expect(rotuloSituacaoCaixa('neutro')).toBe('No zero')
  })

  it('limita largura da barra CSS entre 0 e 100 e identifica estado vazio', () => {
    expect(calcularLarguraBarraPercentual(-5)).toBe(0)
    expect(calcularLarguraBarraPercentual(0)).toBe(0)
    expect(calcularLarguraBarraPercentual(68.6)).toBe(69)
    expect(calcularLarguraBarraPercentual(140)).toBe(100)

    const baseMes = {
      periodo: '2026-06',
      inicio: '2026-06-01',
      fim: '2026-06-30',
      entradasCentavos: 0,
      recebimentosCentavos: 0,
      lancamentosReceitaCentavos: 0,
      saidasCentavos: 0,
      pagamentosContasCentavos: 0,
      lancamentosDespesaCentavos: 0,
      resultadoCentavos: 0,
      previstoFimMes: {
        aReceberCentavos: 0,
        quantidadeCobrancasAVencer: 0,
        aPagarCentavos: 0,
        quantidadeContasAPagar: 0,
        saldoRestanteCentavos: 0,
        fechamentoPrevistoCentavos: 0,
      },
      emAberto: {
        cobrancasCentavos: 0,
        quantidadeCobrancas: 0,
        emAtrasoCentavos: 0,
        quantidadeEmAtraso: 0,
      },
    }

    const dtoVazio: RespostaPainelFinanceiroDto = {
      periodo: '2026-06',
      mesAnterior: '2026-05',
      hoje: '2026-06-15',
      fuso: 'America/Sao_Paulo',
      atual: baseMes,
      anterior: { ...baseMes, periodo: '2026-05', inicio: '2026-05-01', fim: '2026-05-31' },
      despesasPorCategoria: [],
    }
    expect(painelFinanceiroEstaVazio(dtoVazio)).toBe(true)
    expect(
      painelFinanceiroEstaVazio({
        ...dtoVazio,
        atual: { ...baseMes, entradasCentavos: 1000, resultadoCentavos: 1000 },
      }),
    ).toBe(false)
  })
})
