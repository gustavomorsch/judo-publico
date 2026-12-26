import { describe, expect, it } from 'vitest'
import { calcularOcupacaoGrupo, formatarOcupacao, formatarVariacao, somarOcupacoes } from './painel-clientes.ts'

describe('painel de clientes: contas e formatos puros (GES.3)', () => {
  it('ocupação com e sem capacidade definida', () => {
    expect(formatarOcupacao(calcularOcupacaoGrupo(15, 20))).toBe('15 de 20 (75%)')
    expect(formatarOcupacao(calcularOcupacaoGrupo(0, 20))).toBe('0 de 20 (0%)')
    expect(formatarOcupacao(calcularOcupacaoGrupo(24, 20))).toBe('24 de 20 (120%)')
    // Sem capacidade não há percentual, e não pode parecer 0%.
    expect(calcularOcupacaoGrupo(12, null).vagas).toBeNull()
    expect(formatarOcupacao(calcularOcupacaoGrupo(12, null))).toBe('12 (sem limite de vagas)')
  })

  it('soma do local deixa de fora do percentual quem não tem capacidade', () => {
    const soma = somarOcupacoes([calcularOcupacaoGrupo(10, 20), calcularOcupacaoGrupo(5, 10), calcularOcupacaoGrupo(40, null)])
    expect(soma).toEqual({ ativos: 55, vagas: { ocupadas: 15, total: 30, percentual: 50 }, gruposSemCapacidade: 1 })
    expect(somarOcupacoes([calcularOcupacaoGrupo(3, null)])).toEqual({ ativos: 3, vagas: null, gruposSemCapacidade: 1 })
  })

  it('variação com sinal', () => {
    expect([4, 0, -2, 1234].map(formatarVariacao)).toEqual(['+4', '0', '-2', '+1.234'])
  })
})
