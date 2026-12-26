import { describe, expect, it } from 'vitest'
import { somarDiasIso } from './dinheiro.ts'
import {
  calcularRitmoMeta,
  classificarTipoRitmoIndicador,
  converterTextoParaValorAlvoMeta,
  formatarAvisoSemHistoricoMeta,
  formatarRealizadoContraMetaTexto,
  formatarResumoRitmoMeta,
  formatarValorIndicadorMeta,
  formatarValorParaInputMeta,
  formatarVariacaoRitmo,
  indicadorAceitaMeta,
  mensagemPrazoFluxoMensal,
  ROTULOS_SITUACAO_META,
} from './metas.ts'

describe('metas (cálculo puro de ritmo GES.4)', () => {
  it('classifica a natureza de cada indicador do catálogo e exclui saídas e em risco', () => {
    expect(classificarTipoRitmoIndicador('pessoas.clientes_ativos', 'numero')).toBe('posicao')
    expect(classificarTipoRitmoIndicador('gestao.clientes_ativos_em_dia', 'numero')).toBe('posicao')
    expect(classificarTipoRitmoIndicador('dinheiro.em_atraso', 'centavos')).toBe('posicao')
    expect(classificarTipoRitmoIndicador('dinheiro.recebido', 'centavos')).toBe('fluxo_mensal')
    expect(classificarTipoRitmoIndicador('pessoas.entradas', 'numero')).toBe('fluxo_mensal')
    expect(classificarTipoRitmoIndicador('presenca.frequencia_media', 'percentual')).toBe('percentual')
    expect(classificarTipoRitmoIndicador('presenca.compromissos_com_presenca', 'percentual')).toBe('percentual')
    expect(classificarTipoRitmoIndicador('dinheiro.pagos_ate_vencimento', 'percentual')).toBe('percentual')

    expect(indicadorAceitaMeta('pessoas.entradas')).toBe(true)
    expect(indicadorAceitaMeta('dinheiro.recebido')).toBe(true)
    expect(indicadorAceitaMeta('pessoas.saidas')).toBe(false)
    expect(indicadorAceitaMeta('retencao.em_risco')).toBe(false)

    expect(mensagemPrazoFluxoMensal('Entradas de alunos')).toContain('Entradas de alunos')
    expect(mensagemPrazoFluxoMensal('Recebido')).toContain('Recebido')
    expect(formatarAvisoSemHistoricoMeta('2026-12-31')).toContain('31/12/2026')
  })

  it('GES.3 + GES.4: pessoas.entradas usa fluxo_mensal em semanas a partir do dia 1º', () => {
    const res = calcularRitmoMeta({
      indicadorId: 'pessoas.entradas',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2026-12-31',
      hoje: '2026-12-15',
      valorInicial: 0,
      valorAtual: 10,
      valorAlvo: 20,
    })
    expect(res.tipoRitmo).toBe('fluxo_mensal')
    expect(res.unidadeRitmo).toBe('semana')
    expect(res.situacao).toBe('no_ritmo')
    expect(res.percentualConcluido).toBe(50)
  })

  it('CA1 e CA2: calcula ritmo necessário sem piso e marca "abaixo_do_ritmo" com 4 no mês e 6 necessários', () => {
    // 2026-12-01 a 2027-03-31: em 2026-12-31 passaram 30 dias (1 mês) e restam 90 dias (3 meses).
    const resultado = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-31',
      valorInicial: 198,
      valorAtual: 202,
      valorAlvo: 220,
    })

    expect(resultado.tipoRitmo).toBe('posicao')
    expect(resultado.faltam).toBe(18)
    expect(resultado.ritmoNecessario).toBeCloseTo(6, 6)
    expect(resultado.ritmoAtual).toBeCloseTo(4, 6)
    expect(resultado.unidadeRitmo).toBe('mes')
    expect(resultado.situacao).toBe('abaixo_do_ritmo')
    expect(resultado.percentualConcluido).toBe(18)

    const resumo = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2027-03-31',
      valorAtual: 202,
      valorAlvo: 220,
      disponibilidade: 'disponivel',
      ...resultado,
    })
    expect(resumo).toContain('220')
    expect(resumo).toContain('31/03/2027')
    expect(resumo).toContain('precisa crescer 6 por mês')
    expect(resumo).toContain('está em 4 por mês (crescimento líquido)')
  })

  it('marca "no_ritmo" em posição subir quando o crescimento líquido acompanha o necessário', () => {
    const resultado = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-31',
      valorInicial: 196,
      valorAtual: 202,
      valorAlvo: 220,
    })

    expect(resultado.faltam).toBe(18)
    expect(resultado.ritmoNecessario).toBeCloseTo(6, 6)
    expect(resultado.ritmoAtual).toBeCloseTo(6, 6)
    expect(resultado.situacao).toBe('no_ritmo')
    expect(resultado.percentualConcluido).toBe(25)
  })

  it('revisão item 2a: descer de 120000 para 40000 (01/12/2026 a 31/03/2027), em 16/12/2026 com 110000 é "no_ritmo"', () => {
    const resultado = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-16',
      valorInicial: 120_000,
      valorAtual: 110_000,
      valorAlvo: 40_000,
    })

    expect(resultado.situacao).toBe('no_ritmo')
    expect(resultado.faltam).toBe(70_000)
    expect(resultado.ritmoAtual).toBeCloseTo(20_000, 6)
    expect(resultado.ritmoNecessario).toBeCloseTo(20_000, 6)
    expect(resultado.unidadeRitmo).toBe('mes')
  })

  it('revisão item 2b: subir de 196 para 220 (01/12/2026 a 31/03/2027), no último dia 31/03/2027 com 215 é "abaixo_do_ritmo" sem divisão por zero', () => {
    const resultado = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-03-31',
      valorInicial: 196,
      valorAtual: 215,
      valorAlvo: 220,
    })

    expect(resultado.situacao).toBe('abaixo_do_ritmo')
    expect(resultado.faltam).toBe(5)
    expect(resultado.periodosRestantes).toBe(0)
    expect(Number.isFinite(resultado.ritmoNecessario)).toBe(true)
    expect(resultado.unidadeRitmo).toBe('semana')

    const resumo = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2027-03-31',
      valorAtual: 215,
      valorAlvo: 220,
      disponibilidade: 'disponivel',
      ...resultado,
    })
    expect(resumo).toContain('Último dia do prazo')
    expect(resumo).toContain('5')
  })

  it('revisão item 2c: subir de 190 para 220 (01/12/2026 a 31/03/2027), em 26/03/2027 com 214 é "abaixo_do_ritmo" e exibe em semanas', () => {
    const resultado = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-03-26',
      valorInicial: 190,
      valorAtual: 214,
      valorAlvo: 220,
    })

    expect(resultado.situacao).toBe('abaixo_do_ritmo')
    expect(resultado.unidadeRitmo).toBe('semana')
    expect(resultado.faltam).toBe(6)
    expect(resultado.ritmoNecessario).toBeCloseTo(8.4, 4)

    const resumo = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2027-03-31',
      valorAtual: 214,
      valorAlvo: 220,
      disponibilidade: 'disponivel',
      ...resultado,
    })
    expect(resumo).toContain('precisa crescer 8,4 por semana')
  })

  it('revisão item 2d: subir de 100 para 156 (01/12/2026 a 28/08/2027), em 30/01/2027 com 111 é "abaixo_do_ritmo" (sem arredondar antes da comparação e teto no texto)', () => {
    const resultado = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-08-28',
      hoje: '2027-01-30',
      valorInicial: 100,
      valorAtual: 111,
      valorAlvo: 156,
    })

    expect(resultado.situacao).toBe('abaixo_do_ritmo')
    expect(resultado.ritmoAtual).toBeCloseTo(5.5, 6)
    expect(resultado.ritmoNecessario).toBeCloseTo(45 / 7, 6)
    expect(resultado.unidadeRitmo).toBe('mes')

    const resumo = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2027-08-28',
      valorAtual: 111,
      valorAlvo: 156,
      disponibilidade: 'disponivel',
      ...resultado,
    })
    expect(resumo).toContain('precisa crescer 6,5 por mês')
    expect(resumo).toContain('está em 5,5 por mês')
  })

  it('rodada 2 item 3: no dia da criação, posição e percentual mostram selo neutro "Começou hoje"; alvo já atingido vale "Meta atingida"; prazo no mesmo dia com falta vale "Abaixo do ritmo"', () => {
    // Caso 1: dia da criação com prazo futuro e ainda faltando algo -> comecou_hoje (posição e percentual).
    const diaZeroPosicao = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-01',
      valorInicial: 196,
      valorAtual: 196,
      valorAlvo: 220,
    })

    expect(diaZeroPosicao.situacao).toBe('comecou_hoje')
    expect(ROTULOS_SITUACAO_META[diaZeroPosicao.situacao]).toBe('Começou hoje')
    expect(diaZeroPosicao.ritmoAtual).toBeNull()
    expect(diaZeroPosicao.ritmoNecessario).toBeCloseTo(6, 6)
    expect(Number.isFinite(diaZeroPosicao.ritmoNecessario)).toBe(true)

    const resumoPosicao = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2027-03-31',
      valorAtual: 196,
      valorAlvo: 220,
      disponibilidade: 'disponivel',
      ...diaZeroPosicao,
    })
    expect(resumoPosicao).toContain('precisa crescer 6 por mês')
    expect(resumoPosicao).toContain('acompanhamento iniciado hoje')

    const diaZeroPercentual = calcularRitmoMeta({
      indicadorId: 'presenca.frequencia_media',
      unidade: 'percentual',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-01',
      valorInicial: 72,
      valorAtual: 72,
      valorAlvo: 88,
    })
    expect(diaZeroPercentual.situacao).toBe('comecou_hoje')
    expect(diaZeroPercentual.ritmoAtual).toBeNull()

    // Caso 2: dia da criação com alvo já atingido -> atingida ("Meta atingida").
    const diaZeroAtingida = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-01',
      valorInicial: 220,
      valorAtual: 220,
      valorAlvo: 220,
    })
    expect(diaZeroAtingida.situacao).toBe('atingida')
    expect(ROTULOS_SITUACAO_META[diaZeroAtingida.situacao]).toBe('Meta atingida')

    const diaZeroDescerAtingida = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2026-12-01',
      hoje: '2026-12-01',
      valorInicial: 30_000,
      valorAtual: 30_000,
      valorAlvo: 40_000,
    })
    expect(diaZeroDescerAtingida.situacao).toBe('atingida')

    // Caso 3: dia da criação cujo prazo termina no mesmo dia e ainda falta algo -> abaixo_do_ritmo ("Abaixo do ritmo").
    const mesmoDiaFaltando = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2026-12-01',
      hoje: '2026-12-01',
      valorInicial: 196,
      valorAtual: 196,
      valorAlvo: 220,
    })
    expect(mesmoDiaFaltando.situacao).toBe('abaixo_do_ritmo')
    expect(ROTULOS_SITUACAO_META[mesmoDiaFaltando.situacao]).toBe('Abaixo do ritmo')
    expect(mesmoDiaFaltando.faltam).toBe(24)
    expect(mesmoDiaFaltando.periodosRestantes).toBe(0)
  })

  it('rodada 2 item 2: elimina ruído de ponto flutuante (17 em 17 dias mostra 7), evita empate enganoso em abaixo_do_ritmo e garante coerência na varredura', () => {
    // 17 faltando em 17 dias: 17 / (17 / 7) = 7.000000000000001 -> deve mostrar 7, não 8 nem 7,1.
    const r17 = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2026-12-31',
      hoje: '2026-12-14',
      valorInicial: 100,
      valorAtual: 103,
      valorAlvo: 120,
    })
    expect(r17.situacao).toBe('abaixo_do_ritmo')
    expect(r17.unidadeRitmo).toBe('semana')
    expect(formatarVariacaoRitmo(r17.ritmoNecessario!, 'numero', 'teto')).toBe('7')
    const texto17 = formatarResumoRitmoMeta({
      indicadorNome: 'Alunos ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      fim: '2026-12-31',
      valorAtual: 103,
      valorAlvo: 120,
      disponibilidade: 'disponivel',
      ...r17,
    })
    expect(texto17).toContain('precisa crescer 7 por semana')

    // Recebido de 58064 para 120000 centavos em 2026-12-15, prazo 2026-12-31: abaixo_do_ritmo sem valores iguais.
    const recLimitrofe = calcularRitmoMeta({
      indicadorId: 'dinheiro.recebido',
      unidade: 'centavos',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2026-12-31',
      hoje: '2026-12-15',
      valorInicial: 0,
      valorAtual: 58_064,
      valorAlvo: 120_000,
    })
    expect(recLimitrofe.situacao).toBe('abaixo_do_ritmo')
    const textoRec = formatarResumoRitmoMeta({
      indicadorNome: 'Recebido',
      unidade: 'centavos',
      sentidoBom: 'subir',
      fim: '2026-12-31',
      valorAtual: 58_064,
      valorAlvo: 120_000,
      disponibilidade: 'disponivel',
      ...recLimitrofe,
    })
    expect(textoRec).toContain('precisa de R$ 270,97 por semana')
    expect(textoRec).toContain('está em R$ 270,96 por semana')

    // Varredura de dias e avanços em alunos (numero), percentual e reais (centavos):
    // no_ritmo nunca mostra atual menor que necessário; abaixo_do_ritmo sempre mostra atual menor.
    function extrairNumeroPtBr(texto: string): number {
      const limpo = texto
        .replace(/R\$\s*/g, '')
        .replace(/\s*p\.p\./g, '')
        .replace(/\./g, '')
        .replace(',', '.')
        .trim()
      return Number(limpo)
    }

    function extrairParTexto(resumo: string): { necessario: number; atual: number } {
      const match =
        /precisa (?:crescer|reduzir|subir|de) ([^;]+?) por (?:mês|semana); está (?:em|reduzindo|subindo|caindo) ([^;(]+?) por (?:mês|semana)/.exec(
          resumo,
        )
      if (!match) {
        throw new Error(`Resumo fora do formato esperado: ${resumo}`)
      }
      const necessario = extrairNumeroPtBr(match[1]!)
      const sinalNegativo =
        resumo.includes('está caindo ') || resumo.includes('(na direção contrária)')
      const atualAbs = extrairNumeroPtBr(match[2]!)
      return { necessario, atual: sinalNegativo ? -atualAbs : atualAbs }
    }

    const cenariosVarredura = [
      {
        indicadorId: 'pessoas.clientes_ativos',
        nome: 'Alunos ativos',
        unidade: 'numero' as const,
        sentidoBom: 'subir' as const,
        inicio: '2026-12-01',
        fim: '2027-03-31',
        valorInicial: 100,
        valorAlvo: 160,
        avancos: [-3, 0, 1, 5, 11, 15, 29, 44, 59],
        diasPassados: [1, 7, 15, 30, 60, 95, 110, 118],
      },
      {
        indicadorId: 'presenca.frequencia_media',
        nome: 'Frequência média',
        unidade: 'percentual' as const,
        sentidoBom: 'subir' as const,
        inicio: '2026-12-01',
        fim: '2027-02-28',
        valorInicial: 50,
        valorAlvo: 90,
        avancos: [-2, 0, 1, 7, 13, 20, 27, 39],
        diasPassados: [1, 10, 25, 45, 65, 80, 88],
      },
      {
        indicadorId: 'dinheiro.em_atraso',
        nome: 'Em atraso',
        unidade: 'centavos' as const,
        sentidoBom: 'descer' as const,
        inicio: '2026-12-01',
        fim: '2027-03-31',
        valorInicial: 120_000,
        valorAlvo: 40_000,
        avancos: [-1_000, 0, 5_000, 10_000, 19_999, 20_000, 20_001, 45_000, 79_999],
        diasPassados: [1, 15, 30, 59, 60, 91, 115],
      },
      {
        indicadorId: 'dinheiro.recebido',
        nome: 'Recebido',
        unidade: 'centavos' as const,
        sentidoBom: 'subir' as const,
        inicio: '2026-12-01',
        fim: '2026-12-31',
        valorInicial: 0,
        valorAlvo: 120_000,
        avancos: [0, 3_870, 3_871, 58_064, 58_065, 60_000, 95_999, 116_129],
        diasPassados: [0, 5, 14, 15, 22, 29],
      },
    ]

    let verificadosNoRitmo = 0
    let verificadosAbaixo = 0

    for (const cenario of cenariosVarredura) {
      for (const dias of cenario.diasPassados) {
        const hoje = somarDiasIso(cenario.inicio, dias)
        for (const avanco of cenario.avancos) {
          const valorAtual =
            cenario.sentidoBom === 'subir'
              ? cenario.valorInicial + avanco
              : cenario.valorInicial - avanco
          const res = calcularRitmoMeta({
            indicadorId: cenario.indicadorId,
            unidade: cenario.unidade,
            sentidoBom: cenario.sentidoBom,
            inicio: cenario.inicio,
            fim: cenario.fim,
            hoje,
            valorInicial: cenario.valorInicial,
            valorAtual,
            valorAlvo: cenario.valorAlvo,
          })

          if (res.situacao !== 'no_ritmo' && res.situacao !== 'abaixo_do_ritmo') continue
          if (res.ritmoAtual === null || res.periodosRestantes === 0) continue

          const resumo = formatarResumoRitmoMeta({
            indicadorNome: cenario.nome,
            unidade: cenario.unidade,
            sentidoBom: cenario.sentidoBom,
            fim: cenario.fim,
            valorAtual,
            valorAlvo: cenario.valorAlvo,
            disponibilidade: 'disponivel',
            ...res,
          })
          const { necessario, atual } = extrairParTexto(resumo)
          if (res.situacao === 'no_ritmo') {
            expect(atual).toBeGreaterThanOrEqual(necessario)
            verificadosNoRitmo += 1
          } else {
            expect(atual).toBeLessThan(necessario)
            verificadosAbaixo += 1
          }
        }
      }
    }

    expect(verificadosNoRitmo).toBeGreaterThan(20)
    expect(verificadosAbaixo).toBeGreaterThan(20)
  })

  it('CA4: indicador sentido descer ("em atraso") mostra "no_ritmo" quando cai na velocidade necessária e "abaixo_do_ritmo" quando cai pouco ou sobe', () => {
    const noRitmo = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-31',
      valorInicial: 120_000,
      valorAtual: 95_000,
      valorAlvo: 40_000,
    })

    expect(noRitmo.situacao).toBe('no_ritmo')
    expect(noRitmo.faltam).toBe(55_000)
    expect(noRitmo.ritmoAtual).toBeCloseTo(25_000, 4)
    expect(noRitmo.ritmoNecessario).toBeCloseTo(55_000 / 3, 4)
    expect(noRitmo.percentualConcluido).toBe(31)

    const textoNoRitmo = formatarResumoRitmoMeta({
      indicadorNome: 'Em atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      fim: '2027-03-31',
      valorAtual: 95_000,
      valorAlvo: 40_000,
      disponibilidade: 'disponivel',
      ...noRitmo,
    })
    // Em no_ritmo, usa arredondamento comum: 18333,33 centavos = R$ 183,33.
    expect(textoNoRitmo).toContain('precisa reduzir R$ 183,33 por mês')
    expect(textoNoRitmo).toContain('está reduzindo R$ 250,00 por mês')

    const piorou = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2026-12-31',
      valorInicial: 120_000,
      valorAtual: 130_000,
      valorAlvo: 40_000,
    })

    expect(piorou.situacao).toBe('abaixo_do_ritmo')
    expect(piorou.ritmoAtual).toBeCloseTo(-10_000, 4)
    expect(piorou.percentualConcluido).toBe(0)
    const textoPiorou = formatarResumoRitmoMeta({
      indicadorNome: 'Em atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      fim: '2027-03-31',
      valorAtual: 130_000,
      valorAlvo: 40_000,
      disponibilidade: 'disponivel',
      ...piorou,
    })
    expect(textoPiorou).toContain('na direção contrária')
  })

  it('trata meta já atingida e valor atual exatamente igual ao alvo nos dois sentidos', () => {
    const igualSubir = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-01-15',
      valorInicial: 196,
      valorAtual: 220,
      valorAlvo: 220,
    })
    expect(igualSubir.situacao).toBe('atingida')
    expect(igualSubir.faltam).toBe(0)
    expect(igualSubir.ritmoNecessario).toBe(0)
    expect(igualSubir.percentualConcluido).toBe(100)

    const superouSubir = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-01-15',
      valorInicial: 196,
      valorAtual: 235,
      valorAlvo: 220,
    })
    expect(superouSubir.situacao).toBe('atingida')
    expect(superouSubir.percentualConcluido).toBe(100)

    const igualDescer = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-01-15',
      valorInicial: 120_000,
      valorAtual: 30_000,
      valorAlvo: 30_000,
    })
    expect(igualDescer.situacao).toBe('atingida')
    expect(igualDescer.faltam).toBe(0)
    expect(igualDescer.percentualConcluido).toBe(100)
  })

  it('trata prazo vencido sem divisão por zero e avisa quando o indicador não tem histórico retroativo', () => {
    const vencidaSemAtingir = calcularRitmoMeta({
      indicadorId: 'pessoas.clientes_ativos',
      unidade: 'numero',
      sentidoBom: 'subir',
      inicio: '2026-12-01',
      fim: '2027-03-31',
      hoje: '2027-04-01',
      valorInicial: 196,
      valorAtual: 208,
      valorAlvo: 220,
    })

    expect(vencidaSemAtingir.situacao).toBe('prazo_vencido')
    expect(vencidaSemAtingir.faltam).toBe(12)
    expect(vencidaSemAtingir.ritmoNecessario).toBeNull()
    expect(vencidaSemAtingir.periodosRestantes).toBe(0)
    expect(vencidaSemAtingir.semHistoricoNoPrazo).toBe(false)

    const atrasoAposPrazo = calcularRitmoMeta({
      indicadorId: 'dinheiro.em_atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      inicio: '2026-12-01',
      fim: '2026-12-31',
      hoje: '2027-01-05',
      valorInicial: 120_000,
      valorAtual: 50_000,
      valorAlvo: 30_000,
    })
    expect(atrasoAposPrazo.situacao).toBe('prazo_vencido')
    expect(atrasoAposPrazo.semHistoricoNoPrazo).toBe(true)

    const textoAtrasoAposPrazo = formatarResumoRitmoMeta({
      indicadorNome: 'Em atraso',
      unidade: 'centavos',
      sentidoBom: 'descer',
      fim: '2026-12-31',
      valorAtual: 50_000,
      valorAlvo: 30_000,
      disponibilidade: 'disponivel',
      ...atrasoAposPrazo,
    })
    expect(textoAtrasoAposPrazo).toContain('não guarda histórico da data final')
  })

  it('revisão item 3: dinheiro.recebido conta semanas desde o dia 1º mesmo quando a meta é criada no dia 20 com valor já recebido', () => {
    // Criada em 20/06 até 30/06 com R$ 8.000,00 já recebidos para alvo de R$ 12.000,00:
    // 20 dias decorridos desde 01/06 e 10 dias restantes -> 8000 / 20 = 400/dia = 4000 / 10 -> No ritmo!
    const dia20NoRitmo = calcularRitmoMeta({
      indicadorId: 'dinheiro.recebido',
      unidade: 'centavos',
      sentidoBom: 'subir',
      inicio: '2026-06-20',
      fim: '2026-06-30',
      hoje: '2026-06-20',
      valorInicial: 800_000,
      valorAtual: 800_000,
      valorAlvo: 1_200_000,
    })

    expect(dia20NoRitmo.tipoRitmo).toBe('fluxo_mensal')
    expect(dia20NoRitmo.unidadeRitmo).toBe('semana')
    expect(dia20NoRitmo.ritmoAtual).toBeCloseTo(280_000, 4)
    expect(dia20NoRitmo.ritmoNecessario).toBeCloseTo(280_000, 4)
    expect(dia20NoRitmo.situacao).toBe('no_ritmo')
    expect(dia20NoRitmo.percentualConcluido).toBe(67)

    // Com apenas R$ 6.000,00 no dia 20 para alvo de R$ 12.000,00: 6000/20 < 6000/10 -> Abaixo do ritmo.
    const dia20Abaixo = calcularRitmoMeta({
      indicadorId: 'dinheiro.recebido',
      unidade: 'centavos',
      sentidoBom: 'subir',
      inicio: '2026-06-20',
      fim: '2026-06-30',
      hoje: '2026-06-20',
      valorInicial: 600_000,
      valorAtual: 600_000,
      valorAlvo: 1_200_000,
    })
    expect(dia20Abaixo.situacao).toBe('abaixo_do_ritmo')
    expect(dia20Abaixo.ritmoAtual).toBeCloseTo(210_000, 4)
    expect(dia20Abaixo.ritmoNecessario).toBeCloseTo(420_000, 4)
  })

  it('calcula ritmo em pontos percentuais por mês para indicadores percentuais e trata valorAtual nulo', () => {
    const freqNoRitmo = calcularRitmoMeta({
      indicadorId: 'presenca.frequencia_media',
      unidade: 'percentual',
      sentidoBom: 'subir',
      inicio: '2026-06-01',
      fim: '2026-08-31',
      hoje: '2026-07-01',
      valorInicial: 70,
      valorAtual: 76,
      valorAlvo: 85,
    })

    expect(freqNoRitmo.tipoRitmo).toBe('percentual')
    expect(freqNoRitmo.ritmoAtual).toBeCloseTo(6, 4)
    expect(freqNoRitmo.ritmoNecessario).toBeCloseTo(9 / (61 / 30), 4)
    expect(freqNoRitmo.situacao).toBe('no_ritmo')

    const resumoFreq = formatarResumoRitmoMeta({
      indicadorNome: 'Frequência média',
      unidade: 'percentual',
      sentidoBom: 'subir',
      fim: '2026-08-31',
      valorAtual: 76,
      valorAlvo: 85,
      disponibilidade: 'disponivel',
      ...freqNoRitmo,
    })
    expect(resumoFreq).toContain('85%')
    // Em no_ritmo, arredondamento comum com até 1 casa decimal: 4,426... = 4,4 p.p. por mês.
    expect(resumoFreq).toContain('4,4 p.p. por mês')
    expect(resumoFreq).toContain('6 p.p. por mês')

    const semDados = calcularRitmoMeta({
      indicadorId: 'presenca.frequencia_media',
      unidade: 'percentual',
      sentidoBom: 'subir',
      inicio: '2026-06-01',
      fim: '2026-08-31',
      hoje: '2026-07-01',
      valorInicial: null,
      valorAtual: null,
      valorAlvo: 85,
    })
    expect(semDados.situacao).toBe('sem_dados')
    expect(semDados.faltam).toBeNull()
  })

  it('formata valores e textos para bloco desligado, indicador fora do catálogo e realizado contra a meta', () => {
    expect(formatarValorIndicadorMeta(220, 'numero')).toBe('220')
    expect(formatarValorIndicadorMeta(450_000, 'centavos')).toBe('R$ 4.500,00')
    expect(formatarValorIndicadorMeta(85, 'percentual')).toBe('85%')
    expect(formatarValorIndicadorMeta(null, 'numero')).toBe('Sem dados')

    expect(
      formatarResumoRitmoMeta({
        indicadorNome: 'Em atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        tipoRitmo: 'posicao',
        fim: '2027-03-31',
        valorAtual: null,
        valorAlvo: 30_000,
        faltam: null,
        ritmoNecessario: null,
        ritmoAtual: null,
        unidadeRitmo: null,
        periodosRestantes: 0,
        situacao: 'indisponivel',
        disponibilidade: 'bloco_desligado',
        semHistoricoNoPrazo: false,
      }),
    ).toContain('bloco está desativado')

    expect(
      formatarResumoRitmoMeta({
        indicadorNome: 'legado.antigo',
        unidade: null,
        sentidoBom: null,
        tipoRitmo: null,
        fim: '2027-03-31',
        valorAtual: null,
        valorAlvo: 100,
        faltam: null,
        ritmoNecessario: null,
        ritmoAtual: null,
        unidadeRitmo: null,
        periodosRestantes: 0,
        situacao: 'indisponivel',
        disponibilidade: 'fora_do_catalogo',
        semHistoricoNoPrazo: false,
      }),
    ).toContain('não faz mais parte do catálogo')

    expect(
      formatarRealizadoContraMetaTexto({
        valorAtual: 200,
        valorAlvo: 220,
        unidade: 'numero',
        situacao: 'abaixo_do_ritmo',
      }),
    ).toBe('200 · meta 220 · Abaixo do ritmo')
  })

  it('revisão item 1: converte valores em reais usando helpers de dinheiro.ts ("4.500", "10.000", "4.500,00")', () => {
    expect(converterTextoParaValorAlvoMeta('220', 'numero')).toEqual({ ok: true, valor: 220 })
    expect(converterTextoParaValorAlvoMeta('4.500', 'centavos')).toEqual({ ok: true, valor: 450_000 })
    expect(converterTextoParaValorAlvoMeta('10.000', 'centavos')).toEqual({ ok: true, valor: 1_000_000 })
    expect(converterTextoParaValorAlvoMeta('4.500,00', 'centavos')).toEqual({ ok: true, valor: 450_000 })
    expect(converterTextoParaValorAlvoMeta('R$ 300,50', 'centavos')).toEqual({ ok: true, valor: 30_050 })
    expect(converterTextoParaValorAlvoMeta('85%', 'percentual')).toEqual({ ok: true, valor: 85 })
    expect(converterTextoParaValorAlvoMeta('120', 'percentual').ok).toBe(false)
    expect(converterTextoParaValorAlvoMeta('-5', 'numero').ok).toBe(false)
    expect(converterTextoParaValorAlvoMeta('', 'numero').ok).toBe(false)

    expect(formatarValorParaInputMeta(450_000, 'centavos')).toBe('4500,00')
    expect(formatarValorParaInputMeta(220, 'numero')).toBe('220')
    expect(formatarValorParaInputMeta(85, 'percentual')).toBe('85')
  })
})
