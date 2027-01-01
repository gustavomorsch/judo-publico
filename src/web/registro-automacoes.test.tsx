import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegistroAutomacoesDto } from '@/lib/registro-automacoes'
import { criarRoteador } from './rotas'

const dados: RegistroAutomacoesDto = {
  fuso: 'America/Sao_Paulo', periodo: { inicio: '2026-12-14', fim: '2026-12-20' }, pagina: 0, proximaPagina: 1,
  receitas: [{ chave: 'retencao.cuidado', nome: 'Cuidado depois de faltas' }],
  execucoes: [{ id: 'prova', receita: 'Cuidado depois de faltas', destinatario: 'teste-registro-'.padEnd(40, '0'), situacaoDestinatario: 'informado',
    data: '2026-12-20T13:00:00Z', resultado: 'Mensagem enviada, conforme confirmação do dono' }],
}

function montar(opcoes: { papel?: 'dono' | 'equipe'; registro?: (url: URL) => Promise<Response> } = {}) {
  const requisicoes: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (entrada: RequestInfo | URL) => {
    const url = new URL(String(entrada), 'http://localhost')
    if (url.pathname === '/api/auth/sessao') return Response.json({ usuario: { id: 'dono', email: 'teste@example.test' } })
    if (url.pathname === '/api/espacos/ativo') return Response.json({ espaco: { id: 'espaco-a', nome: 'teste-registro', papel: opcoes.papel ?? 'dono', blocosLigados: ['nucleo'] }, membros: [] })
    if (url.pathname === '/api/teste/papeis') return new Response(null, { status: 404 })
    if (url.pathname === '/api/automacoes/registro') {
      requisicoes.push(url.search)
      return opcoes.registro?.(url) ?? Response.json(dados)
    }
    return Response.json({})
  }))
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: ['/configuracoes/automacoes/registro'] }))
  render(<QueryClientProvider client={cache}><RouterProvider router={router} /></QueryClientProvider>)
  return { requisicoes, cache }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('AUT.5: tela do registro', () => {
  it('mostra dados reais, formata data no fuso e transmite receita, período e página', async () => {
    const { requisicoes } = montar()
    expect(await screen.findByText(dados.execucoes[0]!.destinatario!)).toBeVisible()
    expect(screen.getByText('20/12/2026 10:00')).toBeVisible()
    expect(screen.getByText(dados.execucoes[0]!.resultado)).toBeVisible()
    fireEvent.change(screen.getByLabelText('Receita'), { target: { value: 'retencao.cuidado' } })
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar registro' }))
    await waitFor(() => expect(requisicoes.at(-1)).toContain('receita=retencao.cuidado'))
    expect(requisicoes.at(-1)).toContain('inicio=2026-12-14')
    expect(requisicoes.at(-1)).toContain('fim=2026-12-20')
    await screen.findByText(dados.execucoes[0]!.destinatario!)
    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }))
    await waitFor(() => expect(requisicoes.at(-1)).toContain('pagina=1'))
    expect(requisicoes.at(-1)).toContain('receita=retencao.cuidado')
  })

  it('carregando, erro com retentativa, vazio explicativo e destinatário removido', async () => {
    let responder: (resposta: Response) => void = () => undefined
    let chamadas = 0
    montar({ registro: async () => {
      chamadas++
      if (chamadas === 1) return new Promise<Response>((resolve) => { responder = resolve })
      return Response.json({ ...dados, execucoes: [], proximaPagina: null })
    } })
    expect(await screen.findByLabelText('Carregando registro')).toHaveAttribute('aria-busy', 'true')
    await act(async () => { responder(new Response(null, { status: 500 })) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar o registro')
    expect(screen.queryByText('Nenhuma execução neste período')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma execução neste período')).toBeVisible()
    expect(screen.getByText(/Confira nas automações se há receitas disponíveis e ligadas/)).toBeVisible()
    cleanup()
    montar({ registro: async () => Response.json({ ...dados, execucoes: [{ ...dados.execucoes[0], destinatario: null, situacaoDestinatario: 'dados_removidos' }] }) })
    expect(await screen.findByText('Dados removidos')).toBeVisible()
    expect(screen.queryByText(dados.execucoes[0]!.destinatario!)).toBeNull()
  })

  it('distingue destinatário nunca informado de dados removidos na linha certa', async () => {
    montar({ registro: async () => Response.json({ ...dados, execucoes: [
      { ...dados.execucoes[0], id: 'pendente', receita: 'teste-registro-pendente', destinatario: null, situacaoDestinatario: 'nao_informado', resultado: 'Agendada' },
      { ...dados.execucoes[0], id: 'removido', receita: 'teste-registro-removido', destinatario: null, situacaoDestinatario: 'dados_removidos', resultado: 'Realizada' },
    ] }) })
    const pendente = (await screen.findByRole('heading', { name: 'teste-registro-pendente' })).closest('li')!
    expect(within(pendente).getByText('Destinatário não informado', { exact: true })).toBeVisible()
    expect(within(pendente).queryByText('Dados removidos', { exact: true })).toBeNull()
    const removido = screen.getByRole('heading', { name: 'teste-registro-removido' }).closest('li')!
    expect(within(removido).getByText('Dados removidos', { exact: true })).toBeVisible()
    expect(within(removido).queryByText('Destinatário não informado', { exact: true })).toBeNull()
  })

  it('a chave da consulta inclui o espaço e não reutiliza seus dados em outro espaço', async () => {
    const { cache } = montar()
    await screen.findByText(dados.execucoes[0]!.destinatario!)
    const consultas = cache.getQueryCache().findAll({ queryKey: ['automacoes-registro'] })
    expect(consultas.map((item) => item.queryKey)).toEqual([['automacoes-registro', 'espaco-a', {}, 0]])
    expect(cache.getQueryData(['automacoes-registro', 'espaco-b', {}, 0])).toBeUndefined()
  })

  it('equipe não abre nem consulta o registro', async () => {
    const { requisicoes } = montar({ papel: 'equipe' })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(requisicoes).toEqual([])
  })

  it('perda de autorização em atualização oculta os dados anteriores', async () => {
    let permitido = true
    const { cache } = montar({ registro: async () => permitido ? Response.json(dados) : new Response(null, { status: 403 }) })
    await screen.findByText(dados.execucoes[0]!.destinatario!)
    permitido = false
    await act(async () => { await cache.invalidateQueries({ queryKey: ['automacoes-registro'] }) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Você não tem acesso a esta tela.')
    expect(screen.queryByText(dados.execucoes[0]!.destinatario!)).toBeNull()
  })
  it('só a recusa conhecida permite reprocessar e uma versão antiga provoca consulta e aviso com foco', async () => {
    const erroLongo = 'O canal não confirmou o envio. Confira a entrega no aparelho antes de continuar.'
    const execucoes = [
      { ...dados.execucoes[0]!, receita: 'Cuidado depois de faltas', id: 'falha', versaoFalha: '100.1', resultado: 'Falhou. Houve um problema de conexão' },
      { ...dados.execucoes[0]!, receita: 'Aviso', id: 'incerta', resultado: 'Falhou. O canal não confirmou o envio.', impedimento: erroLongo },
    ]
    const { cache } = montar({ registro: async () => Response.json({ ...dados, execucoes }) })
    const botao = await screen.findByRole('button', { name: 'Reprocessar' })
    expect(botao).toBeEnabled()
    expect(screen.getByText(erroLongo)).toBeVisible()
    const resposta = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('registro/reprocessar') ? Response.json({ error: { message: 'Outra pessoa já pediu o reprocessamento.' } }, { status: 409 }) :
        Response.json({ ...dados, execucoes: execucoes.slice(1) }))
    vi.stubGlobal('fetch', resposta)
    fireEvent.click(botao)
    expect(await screen.findByText('Outra pessoa já pediu o reprocessamento.')).toBeVisible()
    expect(screen.getByText('Outra pessoa já pediu o reprocessamento.')).toHaveFocus()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reprocessar' })).not.toBeInTheDocument())
    expect(screen.getByText(erroLongo)).toBeVisible()
    expect(cache.getQueryData(['automacoes-registro', 'espaco-a', {}, 0])).toMatchObject({ execucoes: [{ id: 'incerta' }] })
  })
})
