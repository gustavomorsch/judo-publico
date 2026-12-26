import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import type { SegmentoDto } from '@/lib/segmentos'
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
  segmentos = [],
  responderSegmentos,
}: {
  dadosEspaco?: RespostaEspacoAtivo
  caminho?: string
  responderLista?: (url: string) => Response | Promise<Response>
  segmentos?: SegmentoDto[]
  responderSegmentos?: (metodo: string) => Response | undefined
} = {}) {
  const chamadasLista: string[] = []
  let salvas = [...segmentos]

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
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
    if (url.startsWith('/api/pessoas/segmentos')) {
      const metodo = init?.method ?? 'GET'
      const propria = responderSegmentos?.(metodo)
      if (propria) return propria
      if (metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body)) as Pick<SegmentoDto, 'nome' | 'filtros'>
        const segmento = { id: 'seg-novo', problemas: [], ...corpo }
        salvas.push(segmento)
        return new Response(JSON.stringify({ segmento }), { status: 201 })
      }
      if (metodo === 'DELETE') {
        salvas = salvas.filter((s) => !url.endsWith(`/${s.id}`))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ segmentos: salvas }), { status: 200 })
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

describe('listas salvas na tela de pessoas (PES.10)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const DONO = dadosEspacoBase({ papel: 'dono' })
  const AMARELAS: SegmentoDto = {
    id: 'seg-amarelas',
    nome: 'Faixas amarelas',
    filtros: { nivel: NIVEL_AMARELA_ID, situacao: 'ativos' },
    problemas: [],
  }

  it('CA1: dono salva os filtros da tela com nome e a lista aparece aberta no menu', async () => {
    const { fetchMock } = montarApp({
      dadosEspaco: DONO,
      caminho: `/clientes?nivel=${NIVEL_AMARELA_ID}&situacao=ativos`,
    })
    expect(await screen.findByText(/Nenhuma lista salva ainda/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Salvar como lista' }))
    fireEvent.change(screen.getByLabelText('Nome da lista'), { target: { value: 'Faixas amarelas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByText('Lista "Faixas amarelas" salva.')).toBeInTheDocument()
    expect((screen.getByLabelText('Listas salvas') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Faixas amarelas')
    expect(screen.queryByRole('button', { name: 'Salvar como lista' })).not.toBeInTheDocument()
    const envio = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(String(envio?.[1]?.body))).toEqual({
      nome: 'Faixas amarelas',
      filtros: { nivel: NIVEL_AMARELA_ID, situacao: 'ativos' },
    })
  })

  it('CA2: abrir a lista troca os filtros da tela, inclusive a busca, e consulta de novo', async () => {
    const { history, chamadasLista } = montarApp({ caminho: '/clientes?busca=joao&idadeMin=6', segmentos: [AMARELAS] })
    fireEvent.change(await screen.findByLabelText('Listas salvas'), { target: { value: AMARELAS.id } })
    await waitFor(() => {
      expect(history.location.search).toContain(`nivel=${NIVEL_AMARELA_ID}`)
      expect(chamadasLista.at(-1)).toContain('situacao=ativos')
    })
    expect(history.location.search).not.toContain('busca')
    expect(history.location.search).not.toContain('idadeMin')
    // Equipe abre, mas não cria nem apaga.
    expect(screen.queryByRole('button', { name: 'Apagar lista' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Situação'), { target: { value: 'inativos' } })
    await waitFor(() => expect((screen.getByLabelText('Listas salvas') as HTMLSelectElement).value).toBe(''))
    expect(screen.queryByRole('button', { name: 'Salvar como lista' })).not.toBeInTheDocument()
  })

  it('CA4: apagar pede confirmação na própria página e só então chama a API', async () => {
    const confirmar = vi.spyOn(window, 'confirm')
    const { fetchMock } = montarApp({
      dadosEspaco: DONO,
      caminho: `/clientes?nivel=${NIVEL_AMARELA_ID}&situacao=ativos`,
      segmentos: [AMARELAS],
    })
    const exclusoes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
    fireEvent.click(await screen.findByRole('button', { name: 'Apagar lista' }))
    expect(screen.getByText(/Nenhum cadastro de aluno muda/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(exclusoes()).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Apagar lista' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }))
    expect(await screen.findByText('Lista "Faixas amarelas" apagada.')).toBeInTheDocument()
    expect(exclusoes().map(([url]) => url)).toEqual(['/api/pessoas/segmentos/seg-amarelas'])
    expect(confirmar).not.toHaveBeenCalled()
  })

  it('lista com filtro que deixou de valer mostra o motivo e não troca os filtros da tela', async () => {
    const { history } = montarApp({
      dadosEspaco: DONO,
      segmentos: [{ ...AMARELAS, problemas: [{ filtro: 'nivel', motivo: 'valor_indisponivel' }] }],
    })
    fireEvent.change(await screen.findByLabelText('Listas salvas'), { target: { value: AMARELAS.id } })
    expect(await screen.findByRole('alert')).toHaveTextContent(/não está disponível: faixa/)
    expect(history.location.search).toBe('')
    expect(screen.getByRole('button', { name: 'Apagar lista' })).toBeInTheDocument()
  })

  it('com busca preenchida, orienta a limpar em vez de salvar um público diferente do que está na tela', async () => {
    montarApp({ dadosEspaco: DONO, caminho: '/clientes?busca=joao&situacao=ativos' })
    expect(await screen.findByText(/limpe a busca/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salvar como lista' })).not.toBeInTheDocument()
  })

  it('erro ao carregar oferece nova tentativa e nunca aparece como lista vazia; erro ao salvar mantém o nome', async () => {
    let falharLeitura = true
    montarApp({
      dadosEspaco: DONO,
      caminho: '/clientes?situacao=ativos',
      responderSegmentos: (metodo) => {
        if (metodo === 'GET' && falharLeitura) return new Response('{}', { status: 500 })
        if (metodo === 'POST') {
          return new Response(JSON.stringify({ error: { message: 'Já existe uma lista com esse nome.' } }), { status: 409 })
        }
        return undefined
      },
    })
    expect(await screen.findByText('Não foi possível carregar as listas salvas.')).toBeInTheDocument()
    expect(screen.queryByText(/Nenhuma lista salva/)).not.toBeInTheDocument()
    falharLeitura = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar como lista' }))
    fireEvent.change(screen.getByLabelText('Nome da lista'), { target: { value: 'Ativos' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Já existe uma lista com esse nome.')).toBeInTheDocument()
    expect(screen.getByLabelText('Nome da lista')).toHaveValue('Ativos')
  })
})
