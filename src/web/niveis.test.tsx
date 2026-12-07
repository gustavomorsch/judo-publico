import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NivelDto } from '@/lib/niveis'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const NIVEIS_TESTE: NivelDto[] = [
  { id: '019a0000-0000-7000-8000-000000110001', escala: 'judo_infantil', nome: 'Branca', ordem: 1, cor: '#f5f5f5', ativo: true },
  { id: '019a0000-0000-7000-8000-000000110002', escala: 'judo_infantil', nome: 'Branca ponta cinza', ordem: 2, cor: '#f5f5f5', ativo: true },
  { id: '019a0000-0000-7000-8000-000000110003', escala: 'judo_infantil', nome: 'Cinza', ordem: 3, cor: '#9e9e9e', ativo: true },
]

function dadosComPapel(papel: 'dono' | 'equipe' | 'rahz', blocos = CENARIOS_BLOCOS.muitos): RespostaEspacoAtivo {
  return { ...blocos, demoBlocos: false, espaco: { ...blocos.espaco, papel } }
}

function montarApp({
  dadosEspaco,
  caminho = '/configuracoes/niveis',
  niveisIniciais = NIVEIS_TESTE,
  falharLista = false,
  falharOrdem = false,
}: {
  dadosEspaco: RespostaEspacoAtivo
  caminho?: string
  niveisIniciais?: NivelDto[]
  falharLista?: boolean
  falharOrdem?: boolean
}) {
  let estado = niveisIniciais.map((item) => ({ ...item }))
  let deveFalharLista = falharLista

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: dadosEspaco.espaco.nome, cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url.startsWith('/api/niveis?') && metodo === 'GET') {
      if (deveFalharLista) {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro simulado ao carregar.' } }), { status: 500 })
      }
      return new Response(JSON.stringify({ niveis: estado }), { status: 200 })
    }
    if (url === '/api/niveis/ordem' && metodo === 'PUT') {
      if (falharOrdem) {
        return new Response(
          JSON.stringify({ error: { code: 'CONFLICT', message: 'A lista mudou enquanto você editava. Recarregue e tente de novo.' } }),
          { status: 409 },
        )
      }
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { escala: string; ids: string[] }
      estado = corpo.ids.map((id, indice) => ({ ...estado.find((n) => n.id === id)!, ordem: indice + 1 }))
      return new Response(JSON.stringify({ niveis: estado }), { status: 200 })
    }
    if (url.startsWith('/api/niveis/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.slice('/api/niveis/'.length))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { ativo: boolean }
      estado = estado.map((n) => (n.id === id ? { ...n, ativo: corpo.ativo } : n))
      return new Response(JSON.stringify({ nivel: estado.find((n) => n.id === id) }), { status: 200 })
    }
    return new Response(JSON.stringify({ marcacoes: [] }), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return {
    fetchMock,
    definirFalhaLista: (valor: boolean) => {
      deveFalharLista = valor
    },
  }
}

function nomesNaOrdem(): string[] {
  const lista = screen.getByRole('list', { name: 'Ordem das faixas' })
  return within(lista)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('span:nth-child(2)')?.textContent ?? '')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tela Configurações > Faixas (NIV.1)', () => {
  it('dono vê o item Faixas no menu e a escala em ordem, com os termos do dicionário', async () => {
    montarApp({ dadosEspaco: dadosComPapel('dono'), caminho: '/hoje' })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Faixas' })).toHaveAttribute('href', '/configuracoes/niveis')

    montarApp({ dadosEspaco: dadosComPapel('dono') })
    expect(await screen.findByRole('heading', { name: 'Faixas' })).toBeVisible()
    expect(await screen.findByText('Branca ponta cinza')).toBeVisible()
    expect(nomesNaOrdem()).toEqual(['Branca', 'Branca ponta cinza', 'Cinza'])
    expect(screen.getByRole('button', { name: 'Subir Branca' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descer Cinza' })).toBeDisabled()
  })

  it('dono desativa uma faixa de ponta, que continua na lista marcada como desativada, e reativa', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono') })
    fireEvent.click(await screen.findByRole('button', { name: 'Desativar Branca ponta cinza' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Branca ponta cinza desativada.')
    expect(screen.getByText('Desativada')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Reativar Branca ponta cinza' })).toBeEnabled()

    const patch = fetchMock.mock.calls.find(([url, init]) => String(url).startsWith('/api/niveis/') && init?.method === 'PATCH')
    expect(patch?.[1]?.body).toBe(JSON.stringify({ ativo: false }))

    fireEvent.click(screen.getByRole('button', { name: 'Reativar Branca ponta cinza' }))
    expect(await screen.findByText('Branca ponta cinza reativada.')).toBeVisible()
    expect(screen.queryByText('Desativada')).not.toBeInTheDocument()
  })

  it('dono reordena com Descer e a tela envia a escala inteira na nova ordem', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono') })
    fireEvent.click(await screen.findByRole('button', { name: 'Descer Branca' }))
    expect(await screen.findByText('Ordem salva.')).toBeVisible()
    expect(nomesNaOrdem()).toEqual(['Branca ponta cinza', 'Branca', 'Cinza'])

    const put = fetchMock.mock.calls.find(([url]) => String(url) === '/api/niveis/ordem')
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      escala: 'judo_infantil',
      ids: [NIVEIS_TESTE[1]!.id, NIVEIS_TESTE[0]!.id, NIVEIS_TESTE[2]!.id],
    })
  })

  it('erro ao reordenar aparece como alerta e a lista volta à ordem do servidor', async () => {
    montarApp({ dadosEspaco: dadosComPapel('dono'), falharOrdem: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Descer Branca' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('A lista mudou enquanto você editava')
    expect(nomesNaOrdem()).toEqual(['Branca', 'Branca ponta cinza', 'Cinza'])
  })

  it('mostra os estados vazio e erro (erro nunca vira lista vazia) e permite tentar de novo', async () => {
    montarApp({ dadosEspaco: dadosComPapel('dono'), niveisIniciais: [] })
    expect(await screen.findByText('Nenhuma faixa cadastrada')).toBeVisible()

    const { definirFalhaLista } = montarApp({ dadosEspaco: dadosComPapel('dono'), falharLista: true })
    expect(await screen.findByText('Erro simulado ao carregar.')).toBeVisible()
    expect(screen.queryAllByText('Nenhuma faixa cadastrada')).toHaveLength(1)
    definirFalhaLista(false)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findAllByText('Branca')).not.toHaveLength(0)
  })

  it('equipe não abre a tela, não vê o item no menu e não consulta /api/niveis', async () => {
    const equipe = montarApp({ dadosEspaco: dadosComPapel('equipe') })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(equipe.fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/niveis'))).toHaveLength(0)
    expect(screen.queryByRole('link', { name: 'Faixas' })).not.toBeInTheDocument()
  })

  it('com o bloco niveis desligado, a rota mostra Página não encontrada sem consultar a API', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono', CENARIOS_BLOCOS.um) })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/niveis'))).toHaveLength(0)
  })
})
