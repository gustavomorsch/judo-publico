import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GrupoDto } from '@/lib/grupos'
import type { LocalDto } from '@/lib/locais'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const LOCAL_COLEGIO: LocalDto = {
  id: '019a0000-0000-7000-8000-000000000703',
  espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
  nome: 'Colégio X',
  tipo: 'colegio_parceiro',
  endereco: 'Av. das Américas, 300',
  organizacaoId: '019a0000-0000-7000-8000-000000000103',
  organizacaoNome: 'Colégio X',
  ativo: true,
  gruposAtivos: 1,
  criadoEm: '2026-11-28T10:00:00.000Z',
  atualizadoEm: '2026-11-28T10:00:00.000Z',
}

const GRUPO_INICIAL: GrupoDto = {
  id: '019a0000-0000-7000-8000-000000000901',
  espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
  localId: LOCAL_COLEGIO.id,
  localNome: LOCAL_COLEGIO.nome,
  nome: 'Infantil 6 a 9',
  diasSemana: [2, 4],
  horaInicio: '17:00',
  duracaoMin: 60,
  idadeMin: 6,
  idadeMax: 9,
  capacidade: 20,
  inicioEm: '2026-01-01',
  fimEm: null,
  ativa: true,
  criadoEm: '2026-11-28T10:00:00.000Z',
  atualizadoEm: '2026-11-28T10:00:00.000Z',
}

function montarDemoGrupos({
  dadosEspaco,
  caminho = '/demo/grupos',
  gruposIniciais = [GRUPO_INICIAL],
}: {
  dadosEspaco: RespostaEspacoAtivo
  caminho?: string
  gruposIniciais?: GrupoDto[]
}) {
  let lista = gruposIniciais.map((item) => ({ ...item }))

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({}), { status: 404 })
    }
    if (url === '/api/locais' && metodo === 'GET') {
      return new Response(JSON.stringify({ locais: [LOCAL_COLEGIO] }), { status: 200 })
    }
    if (url.startsWith('/api/grupos') && metodo === 'GET') {
      const incluirEncerrados = url.includes('incluirEncerrados=true')
      const filtrados = incluirEncerrados ? lista : lista.filter((g) => g.ativa)
      return new Response(JSON.stringify({ grupos: filtrados }), { status: 200 })
    }
    if (url === '/api/grupos' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Omit<
        GrupoDto,
        'id' | 'espacoId' | 'localNome' | 'inicioEm' | 'fimEm' | 'ativa' | 'criadoEm' | 'atualizadoEm'
      >
      const novo: GrupoDto = {
        ...corpo,
        id: '019a0000-0000-7000-8000-000000000999',
        espacoId: dadosEspaco.espaco.id,
        localNome: LOCAL_COLEGIO.nome,
        inicioEm: '2026-11-28',
        fimEm: null,
        ativa: true,
        criadoEm: '2026-11-28T12:00:00.000Z',
        atualizadoEm: '2026-11-28T12:00:00.000Z',
      }
      lista = [...lista, novo]
      return new Response(JSON.stringify({ grupo: novo }), { status: 201 })
    }
    if (url.startsWith('/api/grupos/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.slice('/api/grupos/'.length))
      lista = lista.map((g) => (g.id === id ? { ...g, fimEm: '2026-11-28', ativa: false } : g))
      const atualizado = lista.find((g) => g.id === id)
      return new Response(JSON.stringify({ grupo: atualizado }), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 404 })
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { fetchMock }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tela /demo/grupos (AGD.2)', () => {
  it('fica escondida com 404 visual quando demoBlocos é falso (produção) sem consultar /api/grupos', async () => {
    const { fetchMock } = montarDemoGrupos({
      dadosEspaco: {
        ...CENARIOS_BLOCOS.muitos,
        demoBlocos: false,
        espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'dono' },
      },
    })

    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/grupos'))).toHaveLength(0)
  })

  it('bloqueia equipe em /demo/grupos sem consultar /api/grupos', async () => {
    const { fetchMock } = montarDemoGrupos({
      dadosEspaco: {
        ...CENARIOS_BLOCOS.muitos,
        demoBlocos: true,
        espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe' },
      },
    })

    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/grupos'))).toHaveLength(0)
  })

  it('permite ao dono criar e encerrar turma pela tela de demonstração e valida dias vazios', async () => {
    montarDemoGrupos({
      dadosEspaco: {
        ...CENARIOS_BLOCOS.muitos,
        demoBlocos: true,
        espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'dono' },
      },
    })

    expect(await screen.findByRole('heading', { name: 'Turmas (demonstração)' })).toBeVisible()
    expect(await screen.findByText('Infantil 6 a 9')).toBeVisible()

    // Desmarca Ter e Qui (padrão) e tenta enviar sem dias.
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Juvenil 10 a 14' } })
    fireEvent.click(screen.getByLabelText('Ter'))
    fireEvent.click(screen.getByLabelText('Qui'))
    fireEvent.click(screen.getByRole('button', { name: 'Criar turma' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Escolha pelo menos um dia')

    // Marca Seg e Qua e cria.
    fireEvent.click(screen.getByLabelText('Seg'))
    fireEvent.click(screen.getByLabelText('Qua'))
    fireEvent.click(screen.getByRole('button', { name: 'Criar turma' }))
    expect(await screen.findByText('Juvenil 10 a 14')).toBeVisible()

    // Encerra a nova turma e verifica que ela sai da lista de ativas.
    fireEvent.click(screen.getByRole('button', { name: 'Encerrar Juvenil 10 a 14' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Turma encerrada.')
    expect(screen.queryByText('Juvenil 10 a 14')).not.toBeInTheDocument()
  })
})
