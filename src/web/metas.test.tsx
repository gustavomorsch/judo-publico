// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MetaCalculadaDto, RespostaMetasDto } from '@/lib/metas'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'
import TelaMetas from './metas'
import { criarRoteador } from './rotas'

const ESPACO_ID = '019a0000-0000-7000-8000-000000000001'
const USUARIO_ID = '019a0000-0000-7000-8000-000000000011'

const ESPACO_DONO: EspacoUsuario = {
  id: ESPACO_ID,
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function criarMetaDto(override: Partial<MetaCalculadaDto> = {}): MetaCalculadaDto {
  return {
    id: '019a0000-0000-7000-8000-000000002401',
    espacoId: ESPACO_ID,
    indicadorId: 'pessoas.clientes_ativos',
    indicadorNome: 'Alunos ativos',
    bloco: 'pessoas',
    unidade: 'numero',
    sentidoBom: 'subir',
    tipoRitmo: 'posicao',
    inicio: '2026-12-01',
    fim: '2027-03-31',
    valorInicial: 196,
    valorAtual: 200,
    valorAlvo: 220,
    faltam: 20,
    ritmoNecessario: 6,
    ritmoAtual: 4,
    unidadeRitmo: 'mes',
    periodosRestantes: 4,
    percentualConcluido: 17,
    situacao: 'abaixo_do_ritmo',
    disponibilidade: 'disponivel',
    semHistoricoNoPrazo: false,
    ativa: true,
    criadoPor: USUARIO_ID,
    criadoEm: '2026-12-01T12:00:00.000Z',
    atualizadoEm: '2026-12-01T12:00:00.000Z',
    ...override,
  }
}

function criarRespostaMetas(override: Partial<RespostaMetasDto> = {}): RespostaMetasDto {
  return {
    hoje: '2026-12-15',
    fuso: 'America/Sao_Paulo',
    metas: [
      criarMetaDto(),
      criarMetaDto({
        id: '019a0000-0000-7000-8000-000000002402',
        indicadorId: 'dinheiro.em_atraso',
        indicadorNome: 'Em atraso',
        bloco: 'dinheiro',
        unidade: 'centavos',
        sentidoBom: 'descer',
        tipoRitmo: 'posicao',
        valorInicial: 120_000,
        valorAtual: 95_000,
        valorAlvo: 40_000,
        faltam: 55_000,
        ritmoNecessario: 18_333,
        ritmoAtual: 25_000,
        percentualConcluido: 31,
        situacao: 'no_ritmo',
      }),
    ],
    indicadoresDisponiveis: [
      {
        id: 'pessoas.clientes_ativos',
        bloco: 'pessoas',
        nome: 'Alunos ativos',
        unidade: 'numero',
        sentidoBom: 'subir',
        tipoRitmo: 'posicao',
        valorAtual: 200,
        temMetaAtiva: true,
      },
      {
        id: 'dinheiro.em_atraso',
        bloco: 'dinheiro',
        nome: 'Em atraso',
        unidade: 'centavos',
        sentidoBom: 'descer',
        tipoRitmo: 'posicao',
        valorAtual: 95_000,
        temMetaAtiva: true,
      },
      {
        id: 'presenca.frequencia_media',
        bloco: 'presenca',
        nome: 'Frequência média',
        unidade: 'percentual',
        sentidoBom: 'subir',
        tipoRitmo: 'percentual',
        valorAtual: 76,
        temMetaAtiva: false,
      },
    ],
    ...override,
  }
}

function montarTela(espaco: EspacoUsuario = ESPACO_DONO) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <TelaMetas espaco={espaco} />
    </QueryClientProvider>,
  )
}

function montarAppComRoteador(opcoes: { caminho: string; papel: 'dono' | 'equipe' }) {
  const chamadasMetas: string[] = []
  const espaco: EspacoUsuario = { ...ESPACO_DONO, papel: opcoes.papel }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url
      if (url === '/api/auth/sessao') {
        return json({ usuario: { id: USUARIO_ID, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return json({ espaco, membros: [], demoBlocos: false })
      }
      if (url === '/api/teste/papeis') {
        return json({ error: { code: 'NOT_FOUND', message: 'Não encontrada.' } }, 404)
      }
      if (url.startsWith('/api/hoje')) {
        return json({ data: '2026-12-15', fuso: 'America/Sao_Paulo', cartoes: [] })
      }
      if (url.startsWith('/api/metas')) {
        chamadasMetas.push(url)
        return json(criarRespostaMetas())
      }
      return json({ error: { code: 'NOT_FOUND', message: 'Não encontrada.' } }, 404)
    }),
  )

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const roteador = criarRoteador(createMemoryHistory({ initialEntries: [opcoes.caminho] }))
  const renderizado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={roteador} />
    </QueryClientProvider>,
  )
  return { ...renderizado, chamadasMetas }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TelaMetas (GES.4)', () => {
  it('renderiza os quatro estados: carregando, erro com Tentar de novo, vazio com formulário e sucesso', async () => {
    let resolver: (resp: Response) => void = () => undefined
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolver = resolve
          }),
      )
      .mockImplementationOnce(async () =>
        json(
          { error: { code: 'INTERNAL', message: 'Falha temporária ao carregar metas.' } },
          500,
        ),
      )
      .mockImplementationOnce(async () =>
        json(
          criarRespostaMetas({
            metas: [],
            indicadoresDisponiveis: criarRespostaMetas().indicadoresDisponiveis.map((i) => ({
              ...i,
              temMetaAtiva: false,
            })),
          }),
        ),
      )

    vi.stubGlobal('fetch', fetchMock)
    montarTela()

    expect(screen.getByLabelText('Carregando metas')).toHaveAttribute('aria-busy', 'true')

    resolver(
      json(
        { error: { code: 'INTERNAL', message: 'Falha temporária ao carregar metas.' } },
        500,
      ),
    )

    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar as metas' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Falha temporária ao carregar metas.')

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Nenhuma meta cadastrada' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Nova meta' })).toBeInTheDocument()
  })

  it('CA1, CA2 e CA4: exibe metas abaixo do ritmo (subir) e no ritmo (em atraso, descer) e permite criar nova meta', async () => {
    const corpoPost: unknown[] = []
    let respostaAtual = criarRespostaMetas()

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
        if (url.startsWith('/api/metas') && (!init?.method || init.method === 'GET')) {
          return json(respostaAtual)
        }
        if (url === '/api/metas' && init?.method === 'POST') {
          const parsed = JSON.parse(String(init.body)) as {
            indicadorId: string
            valorAlvo: number
            fim: string
          }
          corpoPost.push(parsed)
          const nova = criarMetaDto({
            id: '019a0000-0000-7000-8000-000000002499',
            indicadorId: parsed.indicadorId,
            indicadorNome: 'Frequência média',
            unidade: 'percentual',
            sentidoBom: 'subir',
            tipoRitmo: 'percentual',
            valorInicial: 76,
            valorAtual: 76,
            valorAlvo: parsed.valorAlvo,
            faltam: 9,
            ritmoNecessario: 3,
            ritmoAtual: null,
            fim: parsed.fim,
            situacao: 'comecou_hoje',
          })
          respostaAtual = {
            ...respostaAtual,
            metas: [...respostaAtual.metas, nova],
          }
          return json(nova, 201)
        }
        return json({}, 404)
      }),
    )

    montarTela()

    expect(await screen.findByRole('heading', { name: 'Alunos ativos' })).toBeInTheDocument()
    expect(screen.getByText('Abaixo do ritmo')).toBeInTheDocument()
    expect(screen.getByText(/precisa crescer 6 por mês; está em 4 por mês/)).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Em atraso' })).toBeInTheDocument()
    expect(screen.getByText('No ritmo')).toBeInTheDocument()
    expect(screen.getByText(/precisa reduzir R\$ 183,33 por mês; está reduzindo R\$ 250,00 por mês/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Nova meta' }))
    fireEvent.change(screen.getByLabelText('Alvo (%)'), { target: { value: '85' } })
    fireEvent.change(screen.getByLabelText('Prazo'), { target: { value: '2027-03-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar meta' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Meta criada com sucesso.')
    expect(screen.getByText('Começou hoje')).toBeInTheDocument()
    expect(corpoPost).toEqual([
      {
        indicadorId: 'presenca.frequencia_media',
        valorAlvo: 85,
        fim: '2027-03-31',
      },
    ])
  })

  it('mantém valores digitados no erro do formulário e evita envio duplicado', async () => {
    let resolverPost: (r: Response) => void = () => undefined
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolverPost = resolve
        })
      }
      return json(
        criarRespostaMetas({
          metas: [],
          indicadoresDisponiveis: [
            {
              id: 'pessoas.clientes_ativos',
              bloco: 'pessoas',
              nome: 'Alunos ativos',
              unidade: 'numero',
              sentidoBom: 'subir',
              tipoRitmo: 'posicao',
              valorAtual: 200,
              temMetaAtiva: false,
            },
          ],
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    montarTela()
    const campoAlvo = await screen.findByLabelText('Alvo')
    const campoPrazo = screen.getByLabelText('Prazo')
    fireEvent.change(campoAlvo, { target: { value: '220' } })
    fireEvent.change(campoPrazo, { target: { value: '2027-03-31' } })

    const botao = screen.getByRole('button', { name: 'Salvar meta' })
    fireEvent.click(botao)
    fireEvent.click(botao)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Salvando...' })).toBeDisabled()
    })
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)

    resolverPost(
      json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Prazo inválido no servidor.',
            details: { fim: ['Prazo recusado pelo servidor.'] },
          },
        },
        400,
      ),
    )

    expect(await screen.findByText('Prazo recusado pelo servidor.')).toBeInTheDocument()
    expect(campoAlvo).toHaveValue('220')
    expect(campoPrazo).toHaveValue('2027-03-31')
  })

  it('renderiza pior caso (indicador longo, atingida, prazo encerrado, bloco desligado e fora do catálogo) sem quebrar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          criarRespostaMetas({
            metas: [
              criarMetaDto({
                id: '019a0000-0000-7000-8000-000000002410',
                indicadorNome: 'IndicadorSuperLongoSemEspacoParaTestarQuebraEm375pxComValorGrande',
                unidade: 'centavos',
                valorInicial: 10_000_000,
                valorAtual: 99_999_999,
                valorAlvo: 99_999_999,
                situacao: 'atingida',
                percentualConcluido: 100,
              }),
              criarMetaDto({
                id: '019a0000-0000-7000-8000-000000002411',
                indicadorNome: 'Em atraso',
                indicadorId: 'dinheiro.em_atraso',
                unidade: 'centavos',
                sentidoBom: 'descer',
                fim: '2026-11-30',
                situacao: 'prazo_vencido',
                semHistoricoNoPrazo: true,
                ritmoNecessario: null,
                ritmoAtual: null,
                faltam: 50_000,
              }),
              criarMetaDto({
                id: '019a0000-0000-7000-8000-000000002412',
                indicadorNome: 'Em atraso',
                disponibilidade: 'bloco_desligado',
                situacao: 'indisponivel',
                valorAtual: null,
                percentualConcluido: null,
              }),
              criarMetaDto({
                id: '019a0000-0000-7000-8000-000000002413',
                indicadorId: 'legado.removido',
                indicadorNome: 'legado.removido',
                unidade: null,
                sentidoBom: null,
                tipoRitmo: null,
                disponibilidade: 'fora_do_catalogo',
                situacao: 'indisponivel',
                valorAtual: null,
                percentualConcluido: null,
              }),
            ],
          }),
        ),
      ),
    )

    montarTela()
    expect(await screen.findByText('Meta atingida')).toBeInTheDocument()
    expect(screen.getByText('Prazo encerrado')).toBeInTheDocument()
    expect(screen.getByText(/não guarda histórico da data final/)).toBeInTheDocument()
    expect(screen.getByText(/bloco está desativado/)).toBeInTheDocument()
    expect(screen.getByText(/não faz mais parte do catálogo/)).toBeInTheDocument()
  })

  it('dono vê o menu "Metas" apontando para /metas e equipe não vê o menu nem chama /api/metas', async () => {
    const { chamadasMetas: chamadasDono } = montarAppComRoteador({ caminho: '/hoje', papel: 'dono' })
    const navDono = await screen.findByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navDono).getByRole('link', { name: 'Metas' })).toHaveAttribute('href', '/metas')
    expect(chamadasDono).toHaveLength(0)

    cleanup()

    const { chamadasMetas: chamadasEquipe } = montarAppComRoteador({
      caminho: '/metas',
      papel: 'equipe',
    })
    const navEquipe = await screen.findByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navEquipe).queryByRole('link', { name: 'Metas' })).not.toBeInTheDocument()
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeInTheDocument()
    expect(chamadasEquipe).toHaveLength(0)
  })
})
