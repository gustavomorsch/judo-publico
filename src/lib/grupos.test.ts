import { describe, expect, it } from 'vitest'
import { formatarDiasResumo, formatarFaixaEtaria, formatarHoraComH, formatarHorarioGrupo } from './grupos'

describe('formatação de turmas (AGD.3)', () => {
  it('monta "Ter e Qui, 17h00" com os dias em ordem', () => {
    expect(formatarHorarioGrupo([4, 2], '17:00:00')).toBe('Ter e Qui, 17h00')
    expect(formatarDiasResumo([1, 3, 5])).toBe('Seg, Qua e Sex')
    expect(formatarDiasResumo([6])).toBe('Sáb')
    expect(formatarHoraComH('07:30')).toBe('07h30')
  })

  it('descreve a faixa etária', () => {
    expect(formatarFaixaEtaria(6, 9)).toBe('6 a 9 anos')
    expect(formatarFaixaEtaria(18, null)).toBe('A partir de 18 anos')
    expect(formatarFaixaEtaria(null, 5)).toBe('Até 5 anos')
    expect(formatarFaixaEtaria(1, 1)).toBe('1 ano')
    expect(formatarFaixaEtaria(null, null)).toBeNull()
  })
})
