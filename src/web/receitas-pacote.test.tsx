import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { receitasPiorCaso, receitasUm, receitasDemo, receitasParaRevisao } from '../../tests/fixtures/receitas.pior-caso.ts'
import TelaConfiguracoesAutomacoes, { SecaoReceitas } from './configuracoes-automacoes.tsx'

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
    expect(await screen.findAllByText('Disponível em breve')).toHaveLength(7)
    expect(screen.getAllByRole('checkbox')).toHaveLength(8)
    expect(screen.getByRole('checkbox', { name: 'Ligar Cuidado depois de faltas' })).toBeEnabled()
    const desabilitadas = screen.getAllByRole('checkbox').filter((el) => (el as HTMLInputElement).disabled)
    expect(desabilitadas).toHaveLength(7)
    expect(screen.getAllByRole('combobox')).toHaveLength(8)
    for (const campo of screen.getAllByRole('combobox')) expect(campo).toHaveValue('aprovacao')
    expect(screen.getAllByText('Desligada')).toHaveLength(8)
    expect(screen.getAllByText(/A rotina atual continua preparando lembretes/)).toHaveLength(2)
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

  it.each([['um', receitasUm], ['pior', receitasPiorCaso], ['pacote', receitasDemo], ['revisao', receitasParaRevisao]] as const)('mantém textos e ações acessíveis com fixture %s', async (_nome, receitas) => {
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
  it('falha de atualização mantém os formulários e o rascunho, com retentativa', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ receitas: receitasUm }))
      .mockResolvedValueOnce(json({}, 500)).mockResolvedValue(json({ receitas: receitasUm }))
    vi.stubGlobal('fetch', fetch)
    const tela = renderizar()
    const campo = await screen.findByLabelText('Faltas seguidas')
    fireEvent.change(campo, { target: { value: '3' } })
    await tela.cache.invalidateQueries()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível atualizar as receitas.')
    expect(screen.getByLabelText('Faltas seguidas')).toBe(campo)
    expect(campo).toHaveValue(3)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar carregar receitas de novo' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(campo).toHaveValue(3)
  })

  it('valor fora do limite novo pede revisão somente na receita afetada e pode ser corrigido', async () => {
    const cuidado = { ...receitasUm[0]!, parametros: { faltasSeguidas: 3 }, campos: receitasUm[0]!.campos.map((c) => ({ ...c, maximo: 2 })), revisaoParametros: { faltasSeguidas: 'Informe um número inteiro de 2 a 2.' } }
    let salvo = false
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') { salvo = true; return json({ chave: cuidado.chave }) }
      return json({ receitas: receitasDemo.map((r) => r.chave === cuidado.chave ? { ...cuidado, ...(salvo ? { parametros: { faltasSeguidas: 2 }, revisaoParametros: undefined } : {}) } : r) })
    })
    vi.stubGlobal('fetch', fetch)
    renderizar()
    const campo = await screen.findByLabelText('Faltas seguidas')
    expect(campo).toHaveValue(3)
    expect(campo).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Revise os parâmetros desta receita')
    expect(screen.getAllByRole('form')).toHaveLength(8)
    fireEvent.change(campo, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar ajustes de Cuidado depois de faltas' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Ajustes salvos.')
    await waitFor(() => expect(screen.queryByText(/Revise os parâmetros desta receita/)).not.toBeInTheDocument())
    expect(campo).toHaveValue(2)
    const chamada = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH')!
    expect(JSON.parse(chamada[1]!.body as string)).toMatchObject({ parametros: { faltasSeguidas: 2 } })
  })

  it('permite desligar receita ligada que ficou indisponível, sem permitir religar', async () => {
    let ligada = true
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') { ligada = false; return json({ chave: receitasUm[0]!.chave }) }
      return json({ receitas: [{ ...receitasUm[0]!, disponivel: false, ligada }] })
    })
    vi.stubGlobal('fetch', fetch)
    renderizar()
    const controle = await screen.findByRole('checkbox', { name: 'Ligar Cuidado depois de faltas' })
    expect(controle).toBeChecked(); expect(controle).toBeEnabled()
    fireEvent.click(controle)
    expect(controle).not.toBeChecked(); expect(controle).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar ajustes de Cuidado depois de faltas' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Ajustes salvos.')
    const chamada = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH')!
    expect(JSON.parse(chamada[1]!.body as string)).toMatchObject({ ligada: false, modo: 'aprovacao' })
  })

  it('campo novo recebido na atualização mostra o padrão do pacote sem gravar', async () => {
    const nova = { ...receitasUm[0]!, campos: [...receitasUm[0]!.campos, { chave: 'hora', rotulo: 'Horário novo', minimo: 0, maximo: 23, padrao: 9 }], parametros: { faltasSeguidas: 2, hora: 9 } }
    const fetch = vi.fn().mockResolvedValueOnce(json({ receitas: receitasUm })).mockResolvedValue(json({ receitas: [nova] }))
    vi.stubGlobal('fetch', fetch)
    const tela = renderizar()
    await screen.findByLabelText('Faltas seguidas')
    await tela.cache.invalidateQueries()
    expect(await screen.findByLabelText('Horário novo')).toHaveValue(9)
    expect(fetch.mock.calls.every(([, init]) => !init || init.method === 'GET')).toBe(true)
  })

  it('perda de autorização oculta dados anteriores em vez de manter formulários', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ receitas: receitasUm })).mockResolvedValue(json({}, 403))
    vi.stubGlobal('fetch', fetch)
    const tela = renderizar()
    await screen.findByLabelText('Faltas seguidas')
    await tela.cache.invalidateQueries()
    expect(await screen.findByText('Você não tem acesso a esta tela.')).toBeVisible()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })

  it('atualização das rotinas também preserva o formulário de receitas já aberto', async () => {
    let chamadasRotinas = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/rotinas')) {
        chamadasRotinas++
        return chamadasRotinas === 1 ? json({ rotinas: [], fuso: 'America/Sao_Paulo', referenciaEm: '2026-03-02T15:00:00Z' }) : json({}, 500)
      }
      return json({ receitas: receitasUm })
    }))
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={cache}><TelaConfiguracoesAutomacoes espaco={{ id: 'espaco-a', nome: 'Espaço de teste', papel: 'dono' }} /></QueryClientProvider>)
    const campo = await screen.findByLabelText('Faltas seguidas')
    fireEvent.change(campo, { target: { value: '3' } })
    await cache.invalidateQueries({ queryKey: ['automacoes-rotinas', 'espaco-a'] })
    expect(await screen.findByText('Não foi possível atualizar as rotinas. Os últimos dados continuam disponíveis.')).toBeVisible()
    expect(screen.getByLabelText('Faltas seguidas')).toBe(campo)
    expect(campo).toHaveValue(3)
  })

})
