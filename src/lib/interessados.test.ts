import { expect, it } from 'vitest'
import { frasePerguntarComoFoi, mesmoPrimeiroNome } from './interessados.ts'

const base = { aula: 'a aula', responsavel: 'responsável', tipoRelacao: null }

it('monta a pergunta com o artigo certo, e fica neutra na dúvida', () => {
  expect(frasePerguntarComoFoi({ ...base, responsavelNome: 'Marina Souza', tipoRelacao: 'mae', criancaNome: 'Lucas' }))
    .toBe('Perguntar à Marina como foi a aula do Lucas')
  expect(frasePerguntarComoFoi({ ...base, responsavelNome: 'Raquel', tipoRelacao: 'mae', criancaNome: 'Beatriz' }))
    .toBe('Perguntar à Raquel como foi a aula de Beatriz')
  expect(frasePerguntarComoFoi({ ...base, responsavelNome: 'Noah', criancaNome: 'Luca' })).toBe('Perguntar a Noah como foi a aula de Luca')
  expect(frasePerguntarComoFoi({ ...base, responsavelNome: 'João', tipoRelacao: 'pai', criancaNome: 'Ana Clara' }))
    .toBe('Perguntar ao João como foi a aula da Ana')
  expect(frasePerguntarComoFoi({ ...base, responsavelNome: null, criancaNome: null })).toBe('Perguntar a responsável como foi a aula')
})

it('compara o primeiro nome sem acento nem maiúscula', () => {
  expect(mesmoPrimeiroNome('João Pedro', 'joao')).toBe(true)
  expect(mesmoPrimeiroNome('Joana', 'João')).toBe(false)
  expect(mesmoPrimeiroNome('', '')).toBe(false)
})
