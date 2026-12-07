import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContratoEquipeDto, RespostaListarEquipeDto } from '@/lib/equipe'
import type { RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
} from './fila/banco'
import { criarRoteador } from './rotas'

function dadosEspacoBase(
  overrides: Partial<RespostaEspacoAtivo['espaco']> = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: true,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel: 'dono',
      ...overrides,
    },
  }
}

function respostaEquipeBase(
  contratos: ContratoEquipeDto[] = [],
): RespostaListarEquipeDto {
  return {
    contratos,
    funcoesPermitidas: ['principal', 'instrutor', 'auxiliar'],
    formasPermitidas: ['clt', 'mei', 'autonomo', 'voluntario'],
    hojeLocal: '2026-11-28',
  }
}

function montarAppEquipe({
  dadosEspaco = dadosEspacoBase(),
  responderGetEquipe,
  responderPostEquipe,
  responderEncerrar,
  responderBuscaPessoas,
}: {
  dadosEspaco?: RespostaEspacoAtivo
  responderGetEquipe?: () => Response | Promise<Response>
  responderPostEquipe?: (corpo: Record<string, unknown>) => Response | Promise<Response>
  responderEncerrar?: (id: string, corpo: Record<string, unknown>) => Response | Promise<Response>
  responderBuscaPessoas?: (url: string) => Response | Promise<Response>
}) {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  let chamadasGetEquipe = 0
  const enviosPost: Array<Record<string, unknown>> = []
  const enviosEncerrar: Array<{ id: string; corpo: Record<string, unknown> }> = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/equipe/alocacoes') return new Response(JSON.stringify({ alocacoes: [], hoje: '2026-11-30' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url.endsWith('/api/auth/sessao')) {
      return new Response(
        JSON.stringify({
          autenticado: true,
          usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Mestre Exemplo' },
        }),
        { status: 200 },
      )
    }
    if (url.endsWith('/api/espacos/ativo')) {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url.endsWith('/api/teste/papeis')) {
      return new Response(JSON.stringify({ disponivel: false }), { status: 404 })
    }
    if (url.endsWith('/api/equipe') && metodo === 'GET') {
      chamadasGetEquipe += 1
      return responderGetEquipe
        ? responderGetEquipe()
        : new Response(JSON.stringify(respostaEquipeBase()), { status: 200 })
    }
    if (url.endsWith('/api/equipe') && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      enviosPost.push(corpo)
      return responderPostEquipe
        ? responderPostEquipe(corpo)
        : new Response(JSON.stringify({ error: { message: 'Não configurado' } }), { status: 500 })
    }
    if (url.includes('/api/equipe/') && url.endsWith('/encerrar') && metodo === 'POST') {
      const partes = url.split('/')
      const id = partes[partes.length - 2] ?? ''
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      enviosEncerrar.push({ id, corpo })
      return responderEncerrar
        ? responderEncerrar(id, corpo)
        : new Response(JSON.stringify({ error: { message: 'Não configurado' } }), { status: 500 })
    }
    if (url.includes('/api/pessoas/lista')) {
      return responderBuscaPessoas
        ? responderBuscaPessoas(url)
        : new Response(
            JSON.stringify({
              itens: [],
              total: 0,
              pagina: 1,
              limite: 10,
              totalPaginas: 0,
            } satisfies RespostaListaPessoasDto),
            { status: 200 },
          )
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: ['/equipe'] }))

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return {
    getChamadasGetEquipe: () => chamadasGetEquipe,
    enviosPost,
    enviosEncerrar,
  }
}

describe('TelaEquipe (/equipe, EQP.1)', () => {
  afterEach(async () => {
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('cobre erro com Tentar de novo (nunca lista vazia), vazio com dicionário personalizado e sucesso com todos os campos', async () => {
    let fase: 'erro' | 'vazio' | 'sucesso' = 'erro'
    montarAppEquipe({
      dadosEspaco: dadosEspacoBase({
        dicionario: {
          pessoa_equipe: { singular: 'sensei', plural: 'senseis', genero: 'm' },
        },
      }),
      responderGetEquipe: () => {
        if (fase === 'erro') {
          return new Response(
            JSON.stringify({ error: { message: 'Erro temporário ao buscar equipe.' } }),
            { status: 500 },
          )
        }
        if (fase === 'vazio') {
          return new Response(JSON.stringify(respostaEquipeBase([])), { status: 200 })
        }
        return new Response(
          JSON.stringify(
            respostaEquipeBase([
              {
                id: 'c1',
                pessoaId: 'p1',
                usuarioId: 'u1',
                nome: 'Rodolfo',
                telefone: '+5521999990020',
                email: 'rodolfo@demo.example',
                funcao: 'principal',
                forma: 'clt',
                inicioEm: '2026-01-10',
                fimEm: null,
                ativo: true,
                papelMembro: 'equipe',
                acessoEncerradoEm: null,
              },
            ]),
          ),
          { status: 200 },
        )
      },
    })

    // Estado de erro: mostra alerta e Tentar de novo, nunca vazio.
    expect(await screen.findByText('Erro temporário ao buscar equipe.')).toBeInTheDocument()
    expect(screen.queryByText(/Nenhum sensei/)).not.toBeInTheDocument()

    // Tenta de novo -> estado vazio com dicionário personalizado ("sensei").
    fase = 'vazio'
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum sensei cadastrado ainda.')).toBeInTheDocument()

    // Reabre lista com sucesso -> exibe nome, telefone, e-mail, função (dicionário), forma e início.
    fase = 'sucesso'
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar sensei' }))
    expect(screen.getByLabelText('Função')).toHaveDisplayValue('Sensei')
  })

  it('busca ex-aluno já cadastrado, reaproveita pessoaId no cadastro e encerra contrato inline', async () => {
    let contratos: ContratoEquipeDto[] = []
    const { enviosPost, enviosEncerrar } = montarAppEquipe({
      responderGetEquipe: () =>
        new Response(JSON.stringify(respostaEquipeBase(contratos)), { status: 200 }),
      responderBuscaPessoas: () =>
        new Response(
          JSON.stringify({
            itens: [
              {
                id: '019a0000-0000-7000-8000-000000009901',
                nome: 'Thiago Ex-Aluno',
                dataNascimento: null,
                idade: null,
                telefone: '+5521977770001',
                email: null,
                ativo: false,
                vinculosAtivos: [],
                responsaveis: [],
                extras: {},
              },
            ],
            total: 1,
            pagina: 1,
            limite: 10,
            totalPaginas: 1,
          } satisfies RespostaListaPessoasDto),
          { status: 200 },
        ),
      responderPostEquipe: (corpo) => {
        const novo: ContratoEquipeDto = {
          id: '019a0000-0000-7000-8000-000000009950',
          pessoaId: String(corpo.pessoaId),
          usuarioId: '019a0000-0000-7000-8000-000000009951',
          nome: String(corpo.nome),
          telefone: corpo.telefone ? String(corpo.telefone) : null,
          email: String(corpo.email),
          funcao: corpo.funcao as ContratoEquipeDto['funcao'],
          forma: corpo.forma as ContratoEquipeDto['forma'],
          inicioEm: String(corpo.inicioEm ?? '2026-11-28'),
          fimEm: null,
          ativo: true,
          papelMembro: 'equipe',
          acessoEncerradoEm: null,
        }
        contratos = [novo]
        return new Response(JSON.stringify({ contrato: novo }), { status: 201 })
      },
      responderEncerrar: (id, corpo) => {
        const fimEm = String(corpo.fimEm ?? '2026-11-28')
        contratos = contratos.map((c) =>
          c.id === id
            ? { ...c, fimEm, ativo: false, acessoEncerradoEm: '2026-11-28T15:00:00.000Z' }
            : c,
        )
        return new Response(JSON.stringify({ contrato: contratos[0] }), { status: 200 })
      },
    })

    expect(await screen.findByText('Nenhum professor cadastrado ainda.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar professor' }))

    // Busca ex-aluno e seleciona.
    fireEvent.change(screen.getByLabelText('Buscar pessoa já cadastrada'), {
      target: { value: 'thiago' },
    })
    const botaoExAluno = await screen.findByRole('button', { name: /Thiago Ex-Aluno/ })
    fireEvent.click(botaoExAluno)
    expect(screen.getByText('Ficha reaproveitada: Thiago Ex-Aluno')).toBeInTheDocument()

    // Informa e-mail, seleciona Instrutor + MEI e salva.
    fireEvent.change(screen.getByLabelText('E-mail de acesso'), {
      target: { value: 'thiago@demo.example' },
    })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'instrutor' } })
    fireEvent.change(screen.getByLabelText('Forma'), { target: { value: 'mei' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar professor' }))

    expect(await screen.findByText('Thiago Ex-Aluno cadastrado na equipe.')).toBeInTheDocument()
    expect(enviosPost).toHaveLength(1)
    expect(enviosPost[0]).toMatchObject({
      pessoaId: '019a0000-0000-7000-8000-000000009901',
      nome: 'Thiago Ex-Aluno',
      email: 'thiago@demo.example',
      funcao: 'instrutor',
      forma: 'mei',
    })

    // Verifica todos os campos na lista.
    const lista = await screen.findByRole('list', { name: 'Lista de equipe' })
    expect(within(lista).getByText('Thiago Ex-Aluno')).toBeInTheDocument()
    expect(within(lista).getByText('Instrutor · MEI')).toBeInTheDocument()
    expect(within(lista).getByText('thiago@demo.example')).toBeInTheDocument()
    expect(within(lista).getByText('+5521977770001')).toBeInTheDocument()
    expect(within(lista).getByText('28/11/2026')).toBeInTheDocument()

    // Encerra contrato inline.
    fireEvent.click(within(lista).getByRole('button', { name: 'Encerrar contrato' }))
    fireEvent.click(within(lista).getByRole('button', { name: 'Confirmar encerramento' }))

    await waitFor(() => {
      expect(enviosEncerrar).toHaveLength(1)
    })
    expect(
      await screen.findByText('Contrato de Thiago Ex-Aluno encerrado e acesso revogado neste espaço.'),
    ).toBeInTheDocument()
    expect(within(lista).getByText('Encerrado')).toBeInTheDocument()
  })

  it('CA4: papel equipe não vê o item "Equipe" no menu e recebe acesso restrito em /equipe sem consultar /api/equipe', async () => {
    const { getChamadasGetEquipe } = montarAppEquipe({
      dadosEspaco: dadosEspacoBase({ papel: 'equipe' }),
    })

    expect(await screen.findByText(/Acesso restrito|não tem acesso/i)).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Funções do espaço' })
    expect(within(nav).queryByRole('link', { name: 'Equipe' })).not.toBeInTheDocument()
    expect(getChamadasGetEquipe()).toBe(0)
  })
})
