import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CriterioDoNivelDto } from '@/lib/elegibilidade'
import type { NivelDto } from '@/lib/niveis'
import type { EspacoUsuario } from './espacos-api'
import TelaNiveis from './niveis'

const espaco: EspacoUsuario = { id: 'espaco-sintetico', nome: 'Exemplo', papel: 'dono', pacoteId: 'artes-marciais', blocosLigados: ['niveis'] }
const nivel = (id: string, nome: string, ordem: number, ativo = true): NivelDto => ({ id, nome, ordem, ativo, escala: 'judo_infantil', cor: null })
const NIVEIS = [nivel('n1', 'Amarela', 1), nivel('n2', 'Laranja', 2), nivel('n3', 'Verde', 3, false)]
const CRITERIO = { mesesMinimos: 6, frequenciaMinima: 70, periodoFrequenciaMeses: 3, idadeMinima: 10 }
const criterios = (): CriterioDoNivelDto[] => [
  { nivelId: 'n1', criterio: CRITERIO, inicial: true },
  { nivelId: 'n2', criterio: null, inicial: false },
  { nivelId: 'n3', criterio: null, inicial: false },
]
function montar(responder: (url: string, init?: RequestInit) => Response | null) {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    responder(String(input), init) ?? Response.json({ niveis: NIVEIS }))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TelaNiveis espaco={espaco} />
    </QueryClientProvider>,
  )
  return fetch
}
afterEach(() => vi.restoreAllMocks())

it('CA4: dono confere o critério da faixa, o erro preserva o que digitou e o selo "a conferir" some', async () => {
  let falhar = true
  const fetch = montar((url, init) => {
    if (url === '/api/niveis/criterios') return Response.json({ criterios: criterios() })
    if (init?.method === 'PUT') {
      if (falhar) return Response.json({ error: { message: 'Não foi possível salvar.' } }, { status: 500 })
      return Response.json({ criterio: { nivelId: 'n1', criterio: JSON.parse(String(init.body)), inicial: false } })
    }
    return null
  })
  expect(await screen.findByText(/6 meses de faixa, frequência de 70% em 3 meses/)).toBeVisible()
  expect(screen.getByText('Valor inicial, a conferir')).toBeVisible()
  // Laranja é a última faixa ativa: não há exame seguinte, então não há critério.
  expect(screen.queryByRole('button', { name: /critério de Laranja/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Conferir critério de Amarela' }))
  const formulario = within(screen.getByRole('form', { name: 'Critério de Amarela' }))
  const tempo = formulario.getByLabelText('Tempo mínimo de faixa (meses)')
  expect(tempo).toHaveValue(6)
  fireEvent.change(tempo, { target: { value: '5' } })
  fireEvent.change(formulario.getByLabelText('Idade mínima (anos, opcional)'), { target: { value: '' } })
  fireEvent.click(formulario.getByRole('button', { name: 'Salvar critério' }))
  expect(await formulario.findByRole('alert')).toHaveTextContent('Não foi possível salvar.')
  expect(tempo).toHaveValue(5)
  falhar = false
  fireEvent.click(formulario.getByRole('button', { name: 'Salvar critério' }))
  expect(await screen.findByText('Critério de Amarela salvo.')).toBeVisible()
  expect(screen.getByText(/5 meses de faixa, frequência de 70% em 3 meses, sem idade mínima/)).toBeVisible()
  expect(screen.queryByText('Valor inicial, a conferir')).not.toBeInTheDocument()
  const envio = fetch.mock.calls.findLast(([, init]) => init?.method === 'PUT')!
  expect(String(envio[0])).toBe('/api/niveis/n1/criterio')
  expect(JSON.parse(String(envio[1]?.body))).toEqual({ ...CRITERIO, mesesMinimos: 5, idadeMinima: null })
})

it('falha nos critérios não derruba a lista de faixas e pode ser tentada de novo', async () => {
  let falhar = true
  montar((url) => {
    if (url !== '/api/niveis/criterios') return null
    return falhar ? Response.json({ error: { message: 'Critérios indisponíveis.' } }, { status: 500 }) : Response.json({ criterios: criterios() })
  })
  expect(await screen.findByText('Não foi possível carregar os critérios de exame de faixa.')).toBeVisible()
  expect(screen.getByText('Amarela')).toBeVisible()
  falhar = false
  fireEvent.click(screen.getByRole('button', { name: 'Carregar critérios de novo' }))
  expect(await screen.findByRole('button', { name: 'Conferir critério de Amarela' })).toBeVisible()
})
