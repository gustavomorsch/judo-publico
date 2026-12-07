import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { criarRoteador } from './rotas'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal, salvarEspacoAtivoLocal } from './fila/banco'

function montar(dados: RespostaEspacoAtivo, caminho = '/hoje') {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    const corpo = url === '/api/auth/sessao' ? { usuario: { id: 'operador', nome: 'Operador' } }
      : url === '/api/espacos/ativo' ? dados
        : url === '/api/hoje' ? { data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: dados.espaco.nome, cartoes: [] }
          : { marcacoes: [] }
    return new Response(JSON.stringify(corpo), { status: url === '/api/teste/papeis' ? 404 : 200 })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>)
  return { fetchMock, queryClient, router }
}

afterEach(async () => { vi.restoreAllMocks(); await fecharBancoLocal() })

describe('menu e registro de blocos', () => {
  it('revalidação que desliga presença desmonta a tela antes de qualquer nova consulta restrita', async () => {
    const dados = CENARIOS_BLOCOS.muitos
    const { fetchMock, queryClient } = montar(dados, '/demo/presenca')
    expect(await screen.findByRole('button', { name: /Lucas Oliveira\s*Marcar/ })).toBeVisible()
    const leituras = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/')).length
    await act(async () => {
      queryClient.setQueryData(['espaco-ativo', dados.espaco.id], { ...dados, espaco: { ...dados.espaco, blocosLigados: ['nucleo'] } })
    })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Lucas Oliveira\s*Marcar/ })).not.toBeInTheDocument()
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['demo-marcacoes'] }) })
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(leituras)
  })
  it('contexto offline antigo não herda blocos nem disponibilidade de demonstração', async () => {
    await salvarEspacoAtivoLocal({ id: 'operador', nome: 'Operador' }, CENARIOS_BLOCOS.legado.espaco)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { fetchMock } = montar(CENARIOS_BLOCOS.muitos, '/demo/fila')
    fetchMock.mockRejectedValue(new TypeError('Sem rede'))
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(0)
  })
  it.each([false, undefined])('ambiente demoBlocos=%s esconde Chamada e fila mesmo com presença ligada', async (demoBlocos) => {
    montar({ ...CENARIOS_BLOCOS.muitos, demoBlocos })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Demonstração da fila' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Blocos do espaço' })).toBeVisible()
  })

  it.each(['dono', 'equipe'] as const)('papel %s não recebe Chamada nem controle', async (papel) => {
    montar({ ...CENARIOS_BLOCOS.muitos, espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel } })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Blocos do espaço' })).not.toBeInTheDocument()
  })

  it.each(Object.entries(CENARIOS_BLOCOS))('pior caso %s mantém nome longo, opcionais ausentes e ações alcançáveis', async (nome, dados) => {
    montar(dados)
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByTitle(dados.espaco.nome)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
    expect(screen.getByRole('link', { name: 'Trocar espaço' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Blocos do espaço' })).toBeVisible()
    expect(Boolean(screen.queryByRole('link', { name: 'Chamada' }))).toBe(nome === 'muitos')
  })

  it.each([
    ['desligado', CENARIOS_BLOCOS.um],
    ['legado', CENARIOS_BLOCOS.legado],
    ['produção', { ...CENARIOS_BLOCOS.muitos, demoBlocos: false }],
    ['sem ambiente', { ...CENARIOS_BLOCOS.muitos, demoBlocos: undefined }],
  ] as const)('acesso direto à Chamada %s dá 404 visual sem consultar presença', async (_nome, dados) => {
    const { fetchMock } = montar(dados, '/demo/presenca')
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(0)
    expect(screen.queryByText('Demonstração técnica de presença')).not.toBeInTheDocument()
  })

  it('Chamada em ambiente fechado dá 404 antes da guarda de papel e não monta a demonstração', async () => {
    const { fetchMock } = montar({ ...CENARIOS_BLOCOS.muitos, demoBlocos: false, espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe' } }, '/demo/presenca')
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(0)
  })

  it('presença desligada oculta os dois caminhos de demonstração e preserva o controle do núcleo', async () => {
    const { fetchMock } = montar(CENARIOS_BLOCOS.um)
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Demonstração da fila' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Blocos do espaço' })).toHaveAttribute('href', '/nucleo/blocos')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(0)
  })
})
