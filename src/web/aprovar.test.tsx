import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AprovacoesDto } from '@/lib/aprovacoes'
import TelaAprovar, { chaveAprovacoes } from './aprovar'
import { SecaoReceitas } from './configuracoes-automacoes'

const id = '019a0000-0000-7000-8000-000000000001'
const dados: AprovacoesDto = { grupos: [{ chave: 'retencao.cuidado', nome: 'Cuidado depois de faltas', execucoes: [
  { id, previa: { destinatario: 'Contato de teste', texto: 'Mensagem de cuidado de teste' }, revisao: 'a'.repeat(64), expiraEm: '2026-12-28T12:00:00Z' },
] }], haMais: false }
const espaco = { id: 'espaco-a', nome: 'Exemplo', papel: 'dono' as const }
function montar() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return { cache, ...render(<QueryClientProvider client={cache}><TelaAprovar espaco={espaco} /></QueryClientProvider>) }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('AUT.4: tela de aprovação', () => {
  it('carregando, erro com retentativa, vazio e sucesso com prévia e agrupamento', async () => {
    let liberar!: (resposta: Response) => void
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { liberar = resolve }))
      .mockResolvedValueOnce(Response.json({ grupos: [], haMais: false })).mockResolvedValue(Response.json(dados))
    vi.stubGlobal('fetch', fetch)
    const tela = montar()
    expect(screen.getByLabelText('Carregando aprovações')).toHaveAttribute('aria-busy', 'true')
    await act(async () => liberar(Response.json({}, { status: 500 })))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível consultar')
    expect(screen.queryByText(/Nenhuma mensagem/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText(/Nenhuma mensagem para aprovar/)).toBeVisible()
    await act(() => tela.cache.invalidateQueries())
    expect(await screen.findByRole('region', { name: 'Cuidado depois de faltas' })).toBeVisible()
    expect(screen.getByText('Contato de teste')).toBeVisible()
    expect(screen.getByText('Mensagem de cuidado de teste')).toBeVisible()
  })

  it('Aprovar todas transmite só os vistos, bloqueia clique duplo e mostra decisões e resultado da fila sem afirmar envio', async () => {
    let liberar!: (resposta: Response) => void
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/resultado')) return Response.json({ preparadas: 1, falhas: 1, ignoradas: 0, canceladas: 0, pendentes: 0, aguardandoAprovacao: 0 })
      if (init?.method === 'POST') return new Promise<Response>((resolve) => { liberar = resolve })
      return Response.json(dados)
    })
    vi.stubGlobal('fetch', fetch)
    montar()
    const botao = await screen.findByRole('button', { name: 'Aprovar todas' })
    fireEvent.click(botao); fireEvent.click(botao)
    await waitFor(() => expect(botao).toBeDisabled())
    const chamadas = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(chamadas).toHaveLength(1)
    expect(JSON.parse(chamadas[0]![1]!.body as string)).toEqual({ decisao: 'aprovar', itens: [{ id, revisao: 'a'.repeat(64) }] })
    liberar(Response.json({ aceitas: 1, falhas: 1, itens: [{ id, resultado: 'APROVADA' }] }))
    expect(await screen.findByText('Decisões registradas: 1. Não concluídas: 1.')).toBeVisible()
    expect(await screen.findByText(/Mensagens preparadas: 1. Falhas: 1./)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Consultar resultado de novo' })).not.toBeInTheDocument()
    expect(screen.queryByText(/mensage.*enviada/i)).not.toBeInTheDocument()
  })

  it('permite descartar sem prévia e oculta dados ao perder autorização', async () => {
    const semPrevia: AprovacoesDto = { ...dados, grupos: [{ ...dados.grupos[0]!, execucoes: [{ ...dados.grupos[0]!.execucoes[0]!, previa: null, revisao: null }] }] }
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
      ? Response.json({}, { status: 403 }) : Response.json(semPrevia))
    vi.stubGlobal('fetch', fetch)
    montar()
    expect(await screen.findByText(/Prévia indisponível/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Aprovar' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(await screen.findByText('Você não tem acesso a esta tela.')).toBeVisible()
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
    expect(JSON.parse(fetch.mock.calls[1]![1]!.body as string)).toEqual({ decisao: 'descartar', itens: [{ id }] })
  })

  it('cache contém espaço e troca para B sem exibir a prévia de A', async () => {
    expect(chaveAprovacoes('espaco-a')).not.toEqual(chaveAprovacoes('espaco-b'))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(dados)).mockResolvedValue(Response.json({ grupos: [], haMais: false })))
    const tela = montar()
    expect(await screen.findByText('Contato de teste')).toBeVisible()
    tela.rerender(<QueryClientProvider client={tela.cache}><TelaAprovar key="espaco-b" espaco={{ ...espaco, id: 'espaco-b' }} /></QueryClientProvider>)
    expect(screen.queryByText('Contato de teste')).not.toBeInTheDocument()
    expect(await screen.findByText(/Nenhuma mensagem/)).toBeVisible()
  })

  it.each(['dinheiro', 'massa'])('modo automático pede confirmação na página para %s e preserva as pendentes', async (risco) => {
    const receita = { chave: 'prova.receita', nome: `Receita de ${risco}`, descricao: 'Teste', disponivel: true,
      ligada: true, modo: 'aprovacao', parametros: {}, campos: [], exigeConfirmacaoAutomatico: true }
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH'
      ? Response.json({ chave: receita.chave }) : Response.json({ receitas: [receita] }))
    vi.stubGlobal('fetch', fetch)
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={cache}><SecaoReceitas espacoId="espaco-a" /></QueryClientProvider>)
    const modo = await screen.findByRole('combobox')
    fireEvent.change(modo, { target: { value: 'automatico' } })
    const formulario = screen.getByRole('form')
    expect(within(formulario).getByText(/As que já esperam continuam pendentes/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: `Salvar ajustes de ${receita.nome}` }))
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(0)
    expect(screen.getByRole('alert')).toHaveTextContent('Confirme a mudança para automático antes de salvar.')
    expect(screen.getByRole('alert')).not.toHaveClass('text-success')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmo a mudança para automático' }))
    fireEvent.click(screen.getByRole('button', { name: `Salvar ajustes de ${receita.nome}` }))
    await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1))
    const chamada = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH')!
    expect(JSON.parse(chamada[1]!.body as string)).toEqual({ ligada: true, modo: 'automatico', parametros: {}, confirmarAutomatico: true })
  })
})
