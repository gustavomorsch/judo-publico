import { describe, expect, it } from 'vitest'
import { criarTradutorDoEspaco } from './dicionario.ts'
import {
  descreverRequisitos,
  descreverSemAvaliacao,
  formatarPercentualFrequencia,
  mesesCompletosEntre,
  resumirCriterio,
  somarMesesIso,
  type RequisitosElegibilidadeDto,
} from './elegibilidade.ts'

const t = criarTradutorDoEspaco({ pacoteId: 'artes-marciais' })
const base: RequisitosElegibilidadeDto = {
  tempo: { atende: true, minimoMeses: 6, meses: 7, completaEm: '2026-11-15' },
  frequencia: { atende: true, minimo: 70, inicio: '2026-09-01', fim: '2026-12-01', presencas: 14, realizadas: 20 },
  idade: { atende: true, minima: 10, anos: 11 },
}
const textos = (requisitos: Partial<RequisitosElegibilidadeDto>) =>
  descreverRequisitos({ ...base, ...requisitos }, '2026-12-15', t, 'f').map((m) => m.texto)
const falta = (completaEm: string) => textos({ tempo: { atende: false, minimoMeses: 6, meses: 5, completaEm } })[0]

describe('meses de calendário (NIV.3)', () => {
  it('usa o último dia quando o dia não existe no mês e atravessa o ano', () => {
    expect(somarMesesIso('2026-08-31', 6)).toBe('2027-02-28')
    expect(somarMesesIso('2027-08-31', 6)).toBe('2028-02-29')
    expect(somarMesesIso('2026-05-31', -3)).toBe('2026-02-28')
    expect(somarMesesIso('2026-12-15', 0)).toBe('2026-12-15')
  })
  it('conta só meses completos e nunca fica negativo', () => {
    expect(mesesCompletosEntre('2026-06-15', '2026-12-14')).toBe(5)
    expect(mesesCompletosEntre('2026-06-15', '2026-12-15')).toBe(6)
    expect(mesesCompletosEntre('2026-08-31', '2027-02-28')).toBe(6)
    expect(mesesCompletosEntre('2026-12-20', '2026-12-15')).toBe(0)
  })
})

describe('textos da lista (NIV.3)', () => {
  it('mostra o motivo de quem está apto', () => {
    expect(textos({})).toEqual(['7 meses de faixa (mínimo 6)', 'Frequência de 70% (mínimo 70%), 14 de 20 aulas', '11 anos na data (mínimo 10)'])
  })
  it('CA2: frequência abaixo do mínimo mostra o valor e o mínimo', () => {
    expect(textos({ frequencia: { ...base.frequencia, atende: false, presencas: 11 } })[1]).toBe('Frequência de 55%, mínimo 70% (11 de 20 aulas)')
    expect(textos({ frequencia: { ...base.frequencia, atende: false, presencas: 0, realizadas: 1 } })[1]).toBe('Frequência de 0%, mínimo 70% (0 de 1 aula)')
  })
  it('quem não alcança o mínimo nunca aparece com o percentual do mínimo', () => {
    expect(formatarPercentualFrequencia(16, 23, 70)).toBe('69,5%')
    expect(formatarPercentualFrequencia(7, 10, 70)).toBe('70%')
    expect(formatarPercentualFrequencia(0, 8, 70)).toBe('0%')
  })
  it('diz quanto falta em dias, semanas ou meses, a partir da data da avaliação', () => {
    expect(falta('2026-12-16')).toBe('Falta 1 dia de faixa (completa em 16/12/2026)')
    expect(falta('2026-12-21')).toBe('Faltam 6 dias de faixa (completa em 21/12/2026)')
    expect(falta('2026-12-22')).toBe('Falta 1 semana de faixa (completa em 22/12/2026)')
    expect(falta('2026-12-29')).toBe('Faltam 2 semanas de faixa (completa em 29/12/2026)')
    expect(falta('2027-03-20')).toBe('Faltam 4 meses de faixa (completa em 20/03/2027)')
  })
  it('sem aula no período e sem nascimento não inventam número', () => {
    const [, frequencia, idade] = textos({
      frequencia: { ...base.frequencia, atende: false, presencas: 0, realizadas: 0 },
      idade: { atende: false, minima: 10, anos: null },
    })
    expect(frequencia).toBe('Nenhuma aula com chamada de 01/09/2026 a 01/12/2026')
    expect(idade).toBe('Data de nascimento não informada, mínimo 10 anos')
    expect(textos({ idade: null })).toHaveLength(2)
  })
  it('usa o dicionário do espaço, sem termo fixo do nicho', () => {
    const outro = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: { nivel: { singular: 'grau', plural: 'graus', genero: 'm' } },
    })
    expect(descreverSemAvaliacao('ultimo_nivel', outro, 'm')).toBe('Já está no último grau.')
    expect(descreverSemAvaliacao('sem_nivel', t, 'f')).toContain('Sem faixa registrada.')
    expect(resumirCriterio({ mesesMinimos: 1, frequenciaMinima: 70, periodoFrequenciaMeses: 3, idadeMinima: null }, outro)).toBe(
      '1 mês de grau, frequência de 70% em 3 meses, sem idade mínima',
    )
  })
})
