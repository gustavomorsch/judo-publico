import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalDto, OrganizacaoOpcaoLocal } from '@/lib/locais'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const LOCAL_SEDE: LocalDto = {
  id: '019a0000-0000-7000-8000-000000000701',
  espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
  nome: 'Sede Judô Exemplo',
  tipo: 'sede',
  endereco: 'Rua das Flores, 100',
  organizacaoId: null,
  organizacaoNome: null,
  ativo: true,
  gruposAtivos: 0,
  criadoEm: '2026-11-27T10:00:00.000Z',
  atualizadoEm: '2026-11-27T10:00:00.000Z',
}

const ORGANIZACOES_TESTE: OrganizacaoOpcaoLocal[] = [
  { id: '019a0000-0000-7000-8000-000000000103', nome: 'Colégio X' },
]

function montarApp({
  dadosEspaco,
  caminho = '/locais',
  locaisIniciais = [LOCAL_SEDE],
  organizacoes = ORGANIZACOES_TESTE,
  falharLista = false,
}: {
  dadosEspaco: RespostaEspacoAtivo
  caminho?: string
  locaisIniciais?: LocalDto[]
  organizacoes?: OrganizacaoOpcaoLocal[]
  falharLista?: boolean
}) {
  let estadoLocais = locaisIniciais.map((item) => ({ ...item }))
  let deveFalhar = falharLista

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: dadosEspaco.espaco.nome, cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url === '/api/locais/organizacoes' && metodo === 'GET') {
      return new Response(JSON.stringify({ organizacoes }), { status: 200 })
    }
    if (url.startsWith('/api/locais') && metodo === 'GET') {
      if (deveFalhar) {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro simulado ao carregar.' } }), { status: 500 })
      }
      const incluirInativos = url.includes('incluirInativos=true')
      const filtrados = incluirInativos ? estadoLocais : estadoLocais.filter((l) => l.ativo)
      return new Response(JSON.stringify({ locais: filtrados }), { status: 200 })
    }
    if (url === '/api/locais' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        nome: string
        tipo: LocalDto['tipo']
        endereco: string | null
        organizacaoId: string | null
      }
      const org = organizacoes.find((o) => o.id === corpo.organizacaoId) ?? null
      const novo: LocalDto = {
        id: '019a0000-0000-7000-8000-000000000799',
        espacoId: dadosEspaco.espaco.id,
        nome: corpo.nome,
        tipo: corpo.tipo,
        endereco: corpo.endereco,
        organizacaoId: corpo.organizacaoId,
        organizacaoNome: org?.nome ?? null,
        ativo: true,
        gruposAtivos: 0,
        criadoEm: '2026-11-27T11:00:00.000Z',
        atualizadoEm: '2026-11-27T11:00:00.000Z',
      }
      estadoLocais = [...estadoLocais, novo]
      return new Response(JSON.stringify({ local: novo }), { status: 201 })
    }
    if (url.startsWith('/api/locais/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.slice('/api/locais/'.length))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Partial<LocalDto>
      const alvo = estadoLocais.find((l) => l.id === id)
      if (!alvo) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Local não encontrado.' } }), { status: 404 })
      }
      const atualizado: LocalDto = {
        ...alvo,
        ...corpo,
        organizacaoNome:
          corpo.organizacaoId === undefined
            ? alvo.organizacaoNome
            : (organizacoes.find((o) => o.id === corpo.organizacaoId)?.nome ?? null),
      }
      estadoLocais = estadoLocais.map((l) => (l.id === id ? atualizado : l))
      return new Response(JSON.stringify({ local: atualizado }), { status: 200 })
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
    queryClient,
    definirFalha: (valor: boolean) => {
      deveFalhar = valor
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tela /locais e GuardaBloco (AGD.1)', () => {
  it('com demoBlocos falso (produção), /locais aparece no menu e funciona enquanto rotas de demonstração continuam escondidas', async () => {
    const dadosProducao: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'rahz' },
    }

    montarApp({ dadosEspaco: dadosProducao, caminho: '/hoje' })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Locais' })).toHaveAttribute('href', '/locais')
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Demonstração da fila' })).not.toBeInTheDocument()

    // Acesso direto a /locais funciona em produção (demoBlocos: false).
    const { fetchMock } = montarApp({ dadosEspaco: dadosProducao, caminho: '/locais' })
    expect(await screen.findByRole('heading', { name: 'Locais' })).toBeVisible()
    expect(await screen.findByText('Sede Judô Exemplo')).toBeVisible()

    // Acesso direto a /demo/presenca continua dando 404 visual sem consultar presença.
    montarApp({ dadosEspaco: dadosProducao, caminho: '/demo/presenca' })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/fila/'))).toHaveLength(0)
  })

  it('bloco agenda desligado oculta /locais com 404 visual sem consultar /api/locais', async () => {
    const { fetchMock } = montarApp({
      dadosEspaco: { ...CENARIOS_BLOCOS.um, demoBlocos: false },
      caminho: '/locais',
    })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/locais'))).toHaveLength(0)
  })

  it('CA1 e CA2: dono cria local ligado ao Colégio X, desativa e reativa pela tela', async () => {
    const dadosDono: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'dono' },
    }

    montarApp({ dadosEspaco: dadosDono, caminho: '/locais' })
    expect(await screen.findByText('Sede Judô Exemplo')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Novo local' }))
    expect(await screen.findByRole('option', { name: 'Colégio X' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Colégio X, unidade Tijuca' } })
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'colegio_parceiro' } })
    fireEvent.change(screen.getByLabelText('Organização (opcional)'), {
      target: { value: ORGANIZACOES_TESTE[0]!.id },
    })
    fireEvent.change(screen.getByLabelText('Endereço (opcional)'), {
      target: { value: 'Rua Conde de Bonfim, 500' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByText('Colégio X, unidade Tijuca')).toBeVisible()
    expect(screen.getByText('Colégio parceiro · Colégio X')).toBeVisible()

    // Desativar o novo local remove da lista de ativos.
    const botoesDesativar = screen.getAllByRole('button', { name: 'Desativar' })
    fireEvent.click(botoesDesativar[1]!)

    await act(async () => {
      await Promise.resolve()
    })
    expect(await screen.findByText('Local desativado.')).toBeVisible()
    expect(screen.queryByText('Colégio X, unidade Tijuca')).not.toBeInTheDocument()

    // Mostrar inativos traz de volta com selo "Inativo" e botão "Reativar".
    fireEvent.click(screen.getByLabelText('Mostrar inativos'))
    expect(await screen.findByText('Colégio X, unidade Tijuca')).toBeVisible()
    expect(screen.getByText('Inativo')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Reativar' }))
    expect(await screen.findByText('Local reativado.')).toBeVisible()

    fireEvent.click(screen.getByLabelText('Mostrar inativos'))
    expect(await screen.findByText('Colégio X, unidade Tijuca')).toBeVisible()
  })

  it('CA4: equipe vê a lista sem botões de criar, editar, desativar ou reativar e não consulta /api/locais/organizacoes', async () => {
    const dadosEquipe: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe' },
    }

    const { fetchMock } = montarApp({ dadosEspaco: dadosEquipe, caminho: '/locais' })
    expect(await screen.findByText('Sede Judô Exemplo')).toBeVisible()

    expect(screen.queryByRole('button', { name: 'Novo local' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Desativar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reativar' })).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === '/api/locais/organizacoes'),
    ).toHaveLength(0)
  })

  it('trata estado vazio e estado de erro com recuperação via Tentar de novo', async () => {
    const dadosDono: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'dono' },
    }

    const { definirFalha } = montarApp({
      dadosEspaco: dadosDono,
      caminho: '/locais',
      locaisIniciais: [],
      falharLista: true,
    })

    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar os locais' })).toBeVisible()
    definirFalha(false)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum local ativo cadastrado neste espaço.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cadastrar primeiro local' })).toBeVisible()
  })

  it('AGD.2: botão Desativar mostra contagem de grupos ativos no singular e plural usando o dicionário do espaço', async () => {
    const dadosDono: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'dono' },
    }

    montarApp({
      dadosEspaco: dadosDono,
      caminho: '/locais',
      locaisIniciais: [
        { ...LOCAL_SEDE, id: '019a0000-0000-7000-8000-000000000701', nome: 'Sem Vínculo', gruposAtivos: 0 },
        { ...LOCAL_SEDE, id: '019a0000-0000-7000-8000-000000000703', nome: 'Colégio X', gruposAtivos: 1 },
        { ...LOCAL_SEDE, id: '019a0000-0000-7000-8000-000000000704', nome: 'Unidade Centro', gruposAtivos: 3 },
      ],
    })

    expect(await screen.findByText('Colégio X')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar (1 turma ativa)' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar (3 turmas ativas)' })).toBeVisible()
  })

  it('AGD.2: botão Desativar acompanha termo personalizado masculino do dicionário', async () => {
    const dadosPersonalizado: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: {
        ...CENARIOS_BLOCOS.muitos.espaco,
        papel: 'dono',
        dicionario: { grupo: { singular: 'núcleo', plural: 'núcleos', genero: 'm' } },
      },
    }

    montarApp({
      dadosEspaco: dadosPersonalizado,
      caminho: '/locais',
      locaisIniciais: [
        { ...LOCAL_SEDE, id: '019a0000-0000-7000-8000-000000000703', nome: 'Colégio X', gruposAtivos: 1 },
        { ...LOCAL_SEDE, id: '019a0000-0000-7000-8000-000000000704', nome: 'Unidade Centro', gruposAtivos: 2 },
      ],
    })

    expect(await screen.findByText('Colégio X')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar (1 núcleo ativo)' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar (2 núcleos ativos)' })).toBeVisible()
  })
})
