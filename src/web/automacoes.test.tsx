import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { criarRoteador } from './rotas'

function jsonResposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderizarEm(rotaInicial: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const history = createMemoryHistory({ initialEntries: [rotaInicial] })
  const router = criarRoteador(history)
  const resultado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...resultado, router }
}

const ESPACO_DONO_DEMO = {
  id: DEMO_IDS.espacoA,
  nome: 'Judô Exemplo',
  papel: 'dono' as const,
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: ['nucleo', 'pessoas', 'agenda', 'dinheiro'],
  dicionario: {},
}

const ESPACO_EQUIPE_DEMO = {
  ...ESPACO_DONO_DEMO,
  papel: 'equipe' as const,
}

describe('telas /rahz/rotinas e /configuracoes/automacoes (AUT.1)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('bloqueia não operador em /rahz/rotinas sem consultar /api/rahz/rotinas', async () => {
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ error: { code: 'FORBIDDEN', message: 'Acesso restrito.' } }, 403)
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/rotinas')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/rahz/rotinas'))).toBe(false)
  })

  it('cobre estados de erro, vazio, sucesso e "Tentar de novo" + envio manual de resumo em /rahz/rotinas (CA1 e CA3)', async () => {
    let tentativasLista = 0
    let tarefaReenfileirada = false
    let urlRetryChamada = ''

    const fetchMock = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ operador: true })
      }
      if (url === '/api/rahz/rotinas' && (!init?.method || init.method === 'GET')) {
        tentativasLista += 1
        if (tentativasLista === 1) {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Falha' } }, 500)
        }
        if (tentativasLista === 2) {
          return jsonResposta({ referenciaEm: '2026-12-18T14:00:00.000Z', espacos: [] })
        }
        return jsonResposta({
          referenciaEm: '2026-12-18T14:00:00.000Z',
          espacos: [
            {
              id: DEMO_IDS.espacoA,
              nome: 'Academia de Judô Infantil Metropolitana Conceição de Albuquerque e Silva',
              fuso: 'America/Sao_Paulo',
              pacoteId: 'artes-marciais',
              rotinas: [
                {
                  tipo: 'dinheiro.gerar_contas_pagar',
                  nome: 'Gerar contas a pagar',
                  frequencia: 'diaria',
                  ultimaExecucaoEm: '2026-12-18T09:00:00.000Z',
                  ultimaSituacao: tarefaReenfileirada ? 'pendente' : 'desistiu',
                  falhasSemana: tarefaReenfileirada ? 0 : 1,
                  tarefasParaTentarNovamente: tarefaReenfileirada
                    ? []
                    : [
                        {
                          id: DEMO_IDS.tarefaDesistiuA,
                          situacao: 'desistiu',
                          tentativas: 4,
                          ultimoErro: 'CONEXAO_BANCO_ERRO',
                          chaveIdempotencia: 'dinheiro.gerar_contas_pagar:2026-12-18',
                          atualizadoEm: '2026-12-18T12:00:00.000Z',
                          concluidaEm: '2026-12-18T12:00:00.000Z',
                        },
                      ],
                },
                {
                  tipo: 'dinheiro.gerar_cobrancas',
                  nome: 'Gerar mensalidades',
                  frequencia: 'diaria',
                  ultimaExecucaoEm: '2026-12-18T09:00:00.000Z',
                  ultimaSituacao: 'feita',
                  falhasSemana: 0,
                  tarefasParaTentarNovamente: [],
                },
              ],
            },
          ],
        })
      }
      if (url.includes('/tentar-novamente') && init?.method === 'POST') {
        urlRetryChamada = url
        tarefaReenfileirada = true
        return jsonResposta({
          tarefa: {
            id: DEMO_IDS.tarefaDesistiuA,
            espacoId: DEMO_IDS.espacoA,
            tipo: 'dinheiro.gerar_contas_pagar',
            chaveIdempotencia: 'dinheiro.gerar_contas_pagar:2026-12-18',
            situacao: 'pendente',
            tentativas: 0,
            proximaTentativaEm: '2026-12-18T14:00:00.000Z',
          },
        })
      }
      if (url === '/api/rahz/rotinas/resumo-diario' && init?.method === 'POST') {
        return jsonResposta({
          resumo: {
            diaReferencia: '2026-12-18',
            tarefasDesistidas: 1,
            alertaCriado: true,
            alertaEnviado: true,
            alertaFalhou: false,
            alertaDesistiu: false,
          },
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/rotinas')

    // Estado de erro -> Tentar de novo -> Estado vazio
    expect(await screen.findByText('Não foi possível carregar as rotinas')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum espaço criado ainda.')).toBeVisible()

    // Nova renderização para o estado de sucesso
    cleanup()
    renderizarEm('/rahz/rotinas')

    expect(
      await screen.findByText(
        'Academia de Judô Infantil Metropolitana Conceição de Albuquerque e Silva',
      ),
    ).toBeVisible()
    expect(screen.getByText('1 falha em aberto na semana')).toBeVisible()
    expect(screen.getByText('Nenhuma falha em aberto na semana')).toBeVisible()
    expect(screen.getByText('Erro: CONEXAO_BANCO_ERRO')).toBeVisible()

    // Tocar em "Tentar de novo" na tarefa desistiu
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => {
      expect(urlRetryChamada).toBe(
        `/api/rahz/rotinas/tarefas/${DEMO_IDS.tarefaDesistiuA}/tentar-novamente`,
      )
    })
    expect(await screen.findByText('Tarefa reenfileirada como pendente.')).toBeVisible()
    expect(await screen.findByText('Última execução: rodou hoje às 06:00 (Pendente)')).toBeVisible()

    // Disparo manual do resumo diário
    fireEvent.click(screen.getByRole('button', { name: 'Enviar resumo diário' }))
    expect(await screen.findByText('Resumo diário enviado (1 tarefa desistiu).')).toBeVisible()
  })

  it('CA4: dono vê em /configuracoes/automacoes "Gerar mensalidades: rodou hoje às 06:00", sem botões de edição, cobrindo erro e vazio', async () => {
    let tentativas = 0
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: ESPACO_DONO_DEMO, membros: [], demoBlocos: false })
      }
      if (url === '/api/teste/papeis') {
        return jsonResposta({ disponivel: false }, 404)
      }
      if (url === '/api/automacoes/rotinas') {
        tentativas += 1
        if (tentativas === 1) {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Falha' } }, 500)
        }
        if (tentativas === 2) {
          return jsonResposta({
            fuso: 'America/Sao_Paulo',
            referenciaEm: '2026-12-18T14:00:00.000Z',
            rotinas: [],
          })
        }
        return jsonResposta({
          fuso: 'America/Sao_Paulo',
          referenciaEm: '2026-12-18T14:00:00.000Z',
          rotinas: [
            {
              tipo: 'dinheiro.gerar_cobrancas',
              nome: 'Gerar mensalidades',
              frequencia: 'diaria',
              ultimaExecucaoEm: '2026-12-18T09:00:00.000Z',
            },
            {
              tipo: 'agenda.gerar_compromissos',
              nome: 'Gerar aulas',
              frequencia: 'diaria',
              ultimaExecucaoEm: null,
            },
          ],
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/configuracoes/automacoes')

    expect(await screen.findByText('Não foi possível carregar as automações')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma rotina automática ativa neste espaço.')).toBeVisible()

    cleanup()
    renderizarEm('/configuracoes/automacoes')

    expect(await screen.findByText('Gerar mensalidades: rodou hoje às 06:00')).toBeVisible()
    expect(screen.getByText('Gerar aulas: ainda não rodou')).toBeVisible()
    // Somente leitura: nenhum botão dentro da lista de automações.
    const lista = screen.getByRole('list', { name: 'Lista de automações do espaço' })
    expect(lista.querySelectorAll('button, input, select')).toHaveLength(0)
  })

  it('bloqueia equipe em /configuracoes/automacoes sem consultar /api/automacoes/rotinas', async () => {
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.equipeA, nome: 'Rodolfo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: ESPACO_EQUIPE_DEMO, membros: [], demoBlocos: false })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/configuracoes/automacoes')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/automacoes/rotinas'))).toBe(
      false,
    )
  })
})
