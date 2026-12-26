import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { receitasPiorCaso, receitasUm, receitasDemo } from '../../tests/fixtures/receitas.pior-caso.ts'
import { SecaoReceitas } from './configuracoes-automacoes.tsx'

function renderizar(espacoId = 'espaco-a') {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return { cache, ...render(<QueryClientProvider client={cache}><SecaoReceitas key={espacoId} espacoId={espacoId} /></QueryClientProvider>) }
}
const json = (dados: unknown, status = 200) => new Response(JSON.stringify(dados), { status, headers: { 'Content-Type': 'application/json' } })

describe('AUT.3: receitas na tela', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  it('mostra carregamento, erro com retentativa, vazio e sucesso', async () => {
    let resolver!: (valor: Response) => void
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((fim) => { resolver = fim }))
      .mockResolvedValueOnce(json({ receitas: [] }))
    vi.stubGlobal('fetch', fetch)
    const tela = renderizar()
    expect(screen.getByLabelText('Carregando receitas')).toHaveAttribute('aria-busy', 'true')
    resolver(json({}, 500))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar as receitas.')
    expect(screen.queryByText(/Este pacote ainda/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar carregar receitas de novo' }))
    expect(await screen.findByText('Este pacote ainda não tem receitas. Consulte as rotinas abaixo.')).toBeVisible()
    fetch.mockResolvedValue(json({ receitas: receitasDemo }))
    await tela.cache.invalidateQueries()
    expect(await screen.findAllByText('Disponível em breve')).toHaveLength(8)
    expect(screen.getAllByRole('checkbox')).toHaveLength(8)
    for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).toBeDisabled()
    expect(screen.getAllByText('Modo: Pedir aprovação')).toHaveLength(8)
    expect(screen.getAllByText('Desligada')).toHaveLength(8)
  })

  it('valida campo, foca o erro, preserva o valor após erro de servidor e salva sem ligar', async () => {
    let resolver!: (valor: Response) => void
    const fetch = vi.fn(async (_url: string, init?: RequestInit): Promise<Response> => init?.method === 'PATCH'
      ? new Promise<Response>((fim) => { resolver = fim }) : json({ receitas: receitasUm }))
    vi.stubGlobal('fetch', fetch)
    renderizar()
    const campo = await screen.findByLabelText('Faltas seguidas')
    const salvar = screen.getByRole('button', { name: 'Salvar ajustes de Cuidado depois de faltas' })
    fireEvent.change(campo, { target: { value: '11' } }); fireEvent.click(salvar)
    expect(await screen.findByText('Informe um número inteiro de 2 a 10.')).toBeVisible()
    expect(campo).toHaveFocus()
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.change(campo, { target: { value: '3' } }); fireEvent.click(salvar)
    await waitFor(() => expect(salvar).toBeDisabled())
    expect(screen.getByText('Salvando...')).toBeVisible()
    expect(JSON.parse(fetch.mock.calls[1]![1]!.body as string)).toEqual({ ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 3 } })
    resolver(json({ error: { message: 'Não foi possível salvar agora.', campos: { faltasSeguidas: 'Confira o número de faltas.' } } }, 400))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível salvar agora.')
    expect(campo).toHaveValue(3); expect(campo).toHaveFocus()
    fireEvent.click(salvar)
    await waitFor(() => expect(salvar).toBeDisabled())
    resolver(json({ chave: 'retencao.cuidado' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Ajustes salvos.')
  })

  it.each([['um', receitasUm], ['pior', receitasPiorCaso], ['pacote', receitasDemo]] as const)('mantém textos e ações acessíveis com fixture %s', async (_nome, receitas) => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ receitas })))
    renderizar()
    const lista = await screen.findByRole('list', { name: 'Lista de receitas do pacote' })
    expect(within(lista).getAllByRole('listitem')).toHaveLength(receitas.length)
    for (const receita of receitas) expect(within(lista).getByRole('button', { name: `Salvar ajustes de ${receita.nome}` })).toBeVisible()
    expect(lista.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
  })

  it('troca de espaço usa outro cache sem mostrar ajuste do anterior', async () => {
    let resolver!: (valor: Response) => void
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ receitas: receitasUm })).mockImplementationOnce(() => new Promise<Response>((fim) => { resolver = fim })))
    const tela = renderizar()
    expect(await screen.findByLabelText('Faltas seguidas')).toHaveValue(2)
    fireEvent.change(screen.getByLabelText('Faltas seguidas'), { target: { value: '3' } })
    tela.rerender(<QueryClientProvider client={tela.cache}><SecaoReceitas key="espaco-b" espacoId="espaco-b" /></QueryClientProvider>)
    expect(screen.queryByLabelText('Faltas seguidas')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Carregando receitas')).toBeVisible()
    resolver(json({ receitas: receitasUm }))
    expect(await screen.findByLabelText('Faltas seguidas')).toHaveValue(2)
  })
})
