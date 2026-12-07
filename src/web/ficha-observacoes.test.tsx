import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { SecaoObservacoes } from './ficha-observacoes'
import type { PaginaObservacoesDto } from '@/lib/observacoes'
import { OBSERVACOES_PIOR_CASO } from '../../tests/fixtures/observacoes.pior-caso'

const espaco = { id: 'espaco-a', nome: 'Demonstração', papel: 'equipe' as const }
const inicial: PaginaObservacoesDto = { observacoes: [], total: 0, restritas: 0, fuso: 'America/Sao_Paulo', proximaPagina: null }
afterEach(() => vi.restoreAllMocks())
function montar(resposta: PaginaObservacoesDto = inicial, opcoes: { erroInicial?: boolean; erroEnvio?: boolean } = {}) {
  const envios: unknown[] = []
  let atual = resposta
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    if (init?.method === 'POST') {
      if (opcoes.erroEnvio) return Response.json({ error: { message: 'Verifique a observação.', details: { texto: ['Texto recusado.'] } } }, { status: 400 })
      const entrada = JSON.parse(String(init.body)) as { texto: string; saude: boolean }
      envios.push(entrada)
      atual = { ...inicial, total: 1, observacoes: [{ id: 'nova', autorNome: 'Rodolfo', criadoEm: '2026-11-29T15:00:00Z', ...entrada }] }
      return Response.json({ id: 'nova' }, { status: 201 })
    }
    if (opcoes.erroInicial) { opcoes.erroInicial = false; return Response.json({}, { status: 500 }) }
    return Response.json(atual)
  })
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cliente}><SecaoObservacoes espaco={espaco} pessoaId="pessoa-a" /></QueryClientProvider>)
  return envios
}
it('escreve na ficha e mostra a nova observação com autor e hora no fuso do espaço', async () => {
  const envios = montar()
  expect(await screen.findByText('Nenhuma observação disponível. Escreva a primeira.')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Observação'), { target: { value: 'Participou com atenção.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))
  const lista = await screen.findByRole('list', { name: 'Observações registradas' })
  expect(within(lista).getByText('Participou com atenção.')).toBeVisible()
  expect(within(lista).getByText(/Rodolfo/)).toHaveTextContent('29/11/2026 12:00')
  expect(envios).toEqual([{ texto: 'Participou com atenção.', saude: false }])
  fireEvent.click(within(lista).getByRole('button', { name: 'Escrever correção' }))
  expect(screen.getByLabelText('Observação')).toHaveFocus()
  fireEvent.change(screen.getByLabelText('Observação'), { target: { value: 'Correção: participou até o final.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))
  await waitFor(() => expect(envios).toHaveLength(2))
  expect(envios[1]).toEqual({ texto: 'Correção: participou até o final.', saude: false })
})
it('equipe vê somente a contagem de saúde restrita, com singular correto', async () => {
  montar({ ...inicial, restritas: 1 })
  expect(await screen.findByText('1 observação de saúde (acesso restrito)')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Escrever correção' })).not.toBeInTheDocument()
})

it('distingue carregando e erro do vazio e permite tentar de novo', async () => {
  montar(inicial, { erroInicial: true })
  expect(screen.getByLabelText('Carregando observações')).toHaveAttribute('aria-busy', 'true')
  expect(await screen.findByText('Não foi possível carregar as observações.')).toBeVisible()
  expect(screen.queryByText('Nenhuma observação disponível. Escreva a primeira.')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByText('Nenhuma observação disponível. Escreva a primeira.')).toBeVisible()
})
it('erro de campo mantém texto e saúde marcados e devolve o foco ao texto', async () => {
  montar(inicial, { erroEnvio: true })
  await screen.findByText('Nenhuma observação disponível. Escreva a primeira.')
  fireEvent.change(screen.getByLabelText('Observação'), { target: { value: 'Relato preservado no erro.' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'É sobre saúde' }))
  fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))
  expect(await screen.findByText('Texto recusado.')).toBeVisible()
  expect(screen.getByLabelText('Observação')).toHaveValue('Relato preservado no erro.')
  expect(screen.getByLabelText('Observação')).toHaveFocus()
  expect(screen.getByRole('checkbox', { name: 'É sobre saúde' })).toBeChecked()
})
it.each(Object.entries(OBSERVACOES_PIOR_CASO))('resiste à fixture %s sem texto inválido ou ações inacessíveis', async (_nome, dados) => {
  montar(dados)
  if (dados.observacoes.length > 0) {
    const lista = await screen.findByRole('list', { name: 'Observações registradas' })
    expect(within(lista).getAllByRole('button', { name: 'Escrever correção' })).toHaveLength(dados.observacoes.length)
    expect(lista.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
    expect(within(lista).getAllByText(/31\/12\/2026 23:30/)).toHaveLength(dados.observacoes.length)
    expect(screen.getByText(`Mostrando ${dados.observacoes.length} de ${dados.total.toLocaleString('pt-BR')} ${dados.total === 1 ? 'observação' : 'observações'}`)).toBeVisible()
  } else expect(await screen.findByText('Nenhuma observação disponível. Escreva a primeira.')).toBeVisible()
  if (dados.proximaPagina !== null) expect(screen.getByRole('button', { name: 'Próximas' })).toBeEnabled()
})

it('PRE.5: mostra a aula de origem quando a observação tem compromisso_id e respeita o dicionário do espaço', async () => {
  const comAula: PaginaObservacoesDto = {
    ...inicial,
    total: 1,
    observacoes: [
      {
        id: 'obs-aula',
        texto: 'Anotação feita durante a chamada.',
        saude: false,
        autorNome: 'Rodolfo',
        criadoEm: '2026-11-19T20:15:00Z',
        compromisso: { id: 'comp-1', dia: '2026-11-19', horaInicio: '17:00' },
      },
    ],
  }
  montar(comAula)
  const lista = await screen.findByRole('list', { name: 'Observações registradas' })
  expect(within(lista).getByText('Na aula de 19/11/2026 17:00')).toBeVisible()

  vi.restoreAllMocks()
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(comAula))
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const espacoTreino = {
    ...espaco,
    dicionario: { compromisso: { singular: 'treino', plural: 'treinos', genero: 'm' as const } },
  }
  const { container } = render(
    <QueryClientProvider client={cliente}>
      <SecaoObservacoes espaco={espacoTreino} pessoaId="pessoa-a" />
    </QueryClientProvider>,
  )
  expect(await within(container).findByText('No treino de 19/11/2026 17:00')).toBeVisible()
})
