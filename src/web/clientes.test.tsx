import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const GRUPO_INFANTIL_ID = '019b0000-0000-7000-8000-000000000301'
const LOCAL_SEDE_ID = '019b0000-0000-7000-8000-000000000201'
const NIVEL_AMARELA_ID = '019b0000-0000-7000-8000-000000010007'

const LISTA_COMPLETA: RespostaListaPessoasDto = {
  total: 2,
  pagina: 1,
  limite: 50,
  totalPaginas: 1,
  itens: [
    {
      id: '019b0000-0000-7000-8000-000000100003',
      nome: 'Helena Costa',
      dataNascimento: '2019-03-15',
      idade: 7,
      telefone: null,
      email: null,
      ativo: true,
      vinculosAtivos: [
        {
          id: 'v-helena',
          grupoId: GRUPO_INFANTIL_ID,
          grupoNome: 'Infantil 6 a 9',
          localId: LOCAL_SEDE_ID,
          localNome: 'Sede Volume',
        },
      ],
      responsaveis: [
        {
          id: '019b0000-0000-7000-8000-000000100002',
          nome: 'João Carlos',
          tipo: 'pai',
          contatoPrincipal: true,
        },
      ],
      extras: {
        nivel: { id: 'n-branca', nome: 'Branca', cor: '#f5f5f5' },
      },
    },
    {
      id: '019b0000-0000-7000-8000-000000100001',
      nome: 'João Pedro',
      dataNascimento: '2018-05-10',
      idade: 8,
      telefone: '+5521998000001',
      email: null,
      ativo: true,
      vinculosAtivos: [
        {
          id: 'v-joao',
          grupoId: GRUPO_INFANTIL_ID,
          grupoNome: 'Infantil 6 a 9',
          localId: LOCAL_SEDE_ID,
          localNome: 'Sede Volume',
        },
      ],
      responsaveis: [],
      extras: {
        nivel: { id: NIVEL_AMARELA_ID, nome: 'Amarela', cor: '#facc15' },
      },
    },
  ],
}

function dadosEspacoBase(
  overrides: Partial<RespostaEspacoAtivo['espaco']> = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel: 'equipe',
      ...overrides,
    },
  }
}

function montarApp({
  dadosEspaco = dadosEspacoBase(),
  caminho = '/clientes',
  responderLista,
}: {
  dadosEspaco?: RespostaEspacoAtivo
  caminho?: string
  responderLista?: (url: string) => Response | Promise<Response>
} = {}) {
  const chamadasLista: string[] = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Professor Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url === '/api/grupos') {
      return new Response(
        JSON.stringify({
          grupos: [{ id: GRUPO_INFANTIL_ID, nome: 'Infantil 6 a 9', localId: LOCAL_SEDE_ID, localNome: 'Sede Volume' }],
        }),
        { status: 200 },
      )
    }
    if (url === '/api/locais') {
      return new Response(
        JSON.stringify({
          locais: [{ id: LOCAL_SEDE_ID, nome: 'Sede Volume', tipo: 'sede', ativo: true }],
        }),
        { status: 200 },
      )
    }
    if (url === '/api/niveis') {
      return new Response(
        JSON.stringify({
          niveis: [{ id: NIVEL_AMARELA_ID, escala: 'judo', nome: 'Amarela', ordem: 7, cor: '#facc15', ativo: true }],
        }),
        { status: 200 },
      )
    }
    if (url.startsWith('/api/pessoas/lista')) {
      chamadasLista.push(url)
      if (responderLista) return responderLista(url)
      return new Response(JSON.stringify(LISTA_COMPLETA), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const history = createMemoryHistory({ initialEntries: [caminho] })
  const router = criarRoteador(history)

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { fetchMock, history, chamadasLista }
}

describe('TelaClientes (/clientes, PES.5)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exibe a lista com contagem no topo, filtros sincronizados na URL e termo do dicionário no menu', async () => {
    const { history, chamadasLista } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Alunos' })).toBeInTheDocument()
    const navBlocos = screen.getByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navBlocos).getByRole('link', { name: 'Alunos' })).toBeInTheDocument()

    expect(await screen.findByText('2 alunos')).toBeInTheDocument()
    expect(screen.getByText('Helena Costa')).toBeInTheDocument()
    expect(screen.getByText(/Responsável: João Carlos/)).toBeInTheDocument()
    expect(screen.getByText('João Pedro')).toBeInTheDocument()
    expect(screen.getAllByText('Infantil 6 a 9 (Sede Volume)').length).toBeGreaterThan(0)

    // Seleciona turma e situação e confirma URL atualizada e nova consulta à API.
    fireEvent.change(screen.getByLabelText('Situação'), { target: { value: 'ativos' } })
    await waitFor(() => {
      expect(history.location.search).toContain('situacao=ativos')
    })

    await screen.findByRole('option', { name: 'Infantil 6 a 9' })
    fireEvent.change(screen.getByLabelText('Turma'), { target: { value: GRUPO_INFANTIL_ID } })
    await waitFor(() => {
      expect(history.location.search).toContain(`grupo=${GRUPO_INFANTIL_ID}`)
      expect(chamadasLista.some((u) => u.includes(`grupo=${GRUPO_INFANTIL_ID}`) && u.includes('situacao=ativos'))).toBe(
        true,
      )
    })

    // Limpar filtros volta para situação "todos" e limpa a query string.
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => {
      expect(history.location.search).toBe('')
    })
    expect((screen.getByLabelText('Situação') as HTMLSelectElement).value).toBe('todos')
  })

  it('restaura filtros da URL, mostra vazio com botão Limpar filtros e respeita o gênero do dicionário', async () => {
    const { history } = montarApp({
      caminho: '/clientes?busca=inexistente&situacao=ativos',
      responderLista: () =>
        new Response(JSON.stringify({ itens: [], total: 0, pagina: 1, limite: 50, totalPaginas: 0 }), {
          status: 200,
        }),
    })

    expect(await screen.findByText('Nenhum aluno encontrado com esses filtros')).toBeInTheDocument()
    expect((screen.getByLabelText('Buscar por nome ou responsável') as HTMLInputElement).value).toBe('inexistente')
    expect((screen.getByLabelText('Situação') as HTMLSelectElement).value).toBe('ativos')

    const botoesLimpar = screen.getAllByRole('button', { name: 'Limpar filtros' })
    fireEvent.click(botoesLimpar[botoesLimpar.length - 1]!)
    await waitFor(() => {
      expect(history.location.search).toBe('')
    })
  })

  it('troca rótulos pelo dicionário do espaço (incluindo flexão feminina) e recupera de erro com Tentar de novo', async () => {
    let falhar = true
    montarApp({
      dadosEspaco: dadosEspacoBase({
        dicionario: {
          cliente: { singular: 'aluna', plural: 'alunas', genero: 'f' },
        },
      }),
      caminho: '/clientes?busca=ninguem',
      responderLista: () => {
        if (falhar) {
          return new Response(
            JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha temporária na lista.' } }),
            { status: 500 },
          )
        }
        return new Response(JSON.stringify({ itens: [], total: 0, pagina: 1, limite: 50, totalPaginas: 0 }), {
          status: 200,
        })
      },
    })

    expect(await screen.findByRole('heading', { name: 'Alunas' })).toBeInTheDocument()
    expect(await screen.findByText('Falha temporária na lista.')).toBeInTheDocument()

    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma aluna encontrada com esses filtros')).toBeInTheDocument()
  })
})
