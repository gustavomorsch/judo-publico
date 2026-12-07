import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { MENSAGEM_MOTIVO_OBRIGATORIO } from '../lib/suporte.ts'
import { BLOCOS } from '../pacotes/tipos.ts'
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

function espacoExemplo(sobrescrever: Record<string, unknown> = {}) {
  return {
    id: DEMO_IDS.espacoA,
    nome: 'Judô Exemplo',
    papel: 'dono',
    fuso: 'America/Sao_Paulo',
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario: {},
    marca: { corPrincipal: '#1D4ED8' },
    ...sobrescrever,
  }
}

describe('telas de acesso de suporte e histórico da Rahz (NUC.9)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('/rahz/espacos mostra "Abrir espaço" para espaço já acessível e "Entrar em suporte" para espaço sem acesso', async () => {
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.operadorSuporte, nome: 'Suporte Rahz' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ operador: true })
      }
      if (url === '/api/rahz/espacos') {
        return jsonResposta({
          espacos: [
            {
              id: DEMO_IDS.espacoA,
              nome: 'Judô Exemplo',
              pacoteId: 'artes-marciais',
              pacoteVersao: '1.0.0',
              fuso: 'America/Sao_Paulo',
              criadoEm: '2026-11-20T12:00:00.000Z',
            },
            {
              id: DEMO_IDS.espacoB,
              nome: 'Karatê Isolamento',
              pacoteId: 'artes-marciais',
              pacoteVersao: '1.0.0',
              fuso: 'America/Sao_Paulo',
              criadoEm: '2026-11-20T12:00:00.000Z',
            },
          ],
        })
      }
      if (url === '/api/espacos') {
        return jsonResposta({
          espacos: [espacoExemplo({ id: DEMO_IDS.espacoA, papel: 'rahz' })],
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/espacos')

    expect(await screen.findByText('Judô Exemplo')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Abrir espaço' })).toBeVisible()
    const linkSuporte = screen.getByRole('link', { name: 'Entrar em suporte' })
    expect(linkSuporte).toBeVisible()
    expect(linkSuporte).toHaveAttribute('href', `/rahz/espacos/${DEMO_IDS.espacoB}/suporte`)
  })

  it('CA1 e CA4: formulário /rahz/espacos/$id/suporte recusa motivo vazio, abre suporte e exibe faixa fixa "Modo suporte" vinda do servidor', async () => {
    let motivoEnviado: string | null = null
    let suporteAtivo = false

    const fetchMock = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.operadorSuporte, nome: 'Suporte Rahz' } })
      }
      if (url === '/api/rahz/acesso') {
        return jsonResposta({ operador: true })
      }
      if (url === '/api/rahz/espacos') {
        return jsonResposta({
          espacos: [
            {
              id: DEMO_IDS.espacoA,
              nome: 'Judô Exemplo',
              pacoteId: 'artes-marciais',
              pacoteVersao: '1.0.0',
              fuso: 'America/Sao_Paulo',
              criadoEm: '2026-11-20T12:00:00.000Z',
            },
          ],
        })
      }
      if (url === `/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte` && init?.method === 'POST') {
        const corpo = JSON.parse(String(init.body ?? '{}')) as { motivo?: string }
        motivoEnviado = corpo.motivo ?? null
        suporteAtivo = true
        return jsonResposta(
          {
            acesso: {
              id: '019a0000-0000-7000-8000-000000009901',
              espacoId: DEMO_IDS.espacoA,
              espacoNome: 'Judô Exemplo',
              inicioEm: '2026-11-28T10:00:00.000Z',
              fimEm: '2026-11-28T12:00:00.000Z',
            },
          },
          201,
        )
      }
      if (url === '/api/espacos/ativo') {
        if (!suporteAtivo) {
          return jsonResposta({ error: { code: 'ESPACO_NAO_SELECIONADO', message: 'Selecione um espaço' } }, 400)
        }
        return jsonResposta({
          espaco: espacoExemplo({
            papel: 'rahz',
            modoSuporte: true,
            suporteFimEm: '2026-11-28T12:00:00.000Z',
          }),
          membros: [],
        })
      }
      if (url === '/api/espacos') {
        return jsonResposta({
          espacos: suporteAtivo
            ? [espacoExemplo({ papel: 'rahz', modoSuporte: true, suporteFimEm: '2026-11-28T12:00:00.000Z' })]
            : [],
        })
      }
      if (url === '/api/hoje') {
        return jsonResposta({
          espacoNome: 'Judô Exemplo',
          fuso: 'America/Sao_Paulo',
          dataLocal: '2026-11-28',
          cartoes: [],
        })
      }
      if (url === '/api/locais') {
        return jsonResposta({ locais: [] })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { router } = renderizarEm(`/rahz/espacos/${DEMO_IDS.espacoA}/suporte`)

    expect(await screen.findByRole('heading', { name: 'Acesso de suporte' })).toBeVisible()

    // CA4: motivo vazio ou só espaços não chama a API e exibe a mensagem exata.
    fireEvent.click(screen.getByRole('button', { name: 'Entrar em modo suporte' }))
    expect(await screen.findByText(MENSAGEM_MOTIVO_OBRIGATORIO)).toBeVisible()
    expect(motivoEnviado).toBeNull()

    fireEvent.change(screen.getByLabelText('Motivo do acesso'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar em modo suporte' }))
    expect(await screen.findByText(MENSAGEM_MOTIVO_OBRIGATORIO)).toBeVisible()
    expect(motivoEnviado).toBeNull()

    // Preenche motivo válido e entra em modo suporte.
    fireEvent.change(screen.getByLabelText('Motivo do acesso'), {
      target: { value: 'Ajudar na conferência das turmas' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar em modo suporte' }))

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Modo suporte: Judô Exemplo')
    })
    expect(motivoEnviado).toBe('Ajudar na conferência das turmas')

    // Navega para /locais e confirma que a faixa fixa continua no topo.
    await router.navigate({ to: '/locais' })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Modo suporte: Judô Exemplo')
    })
  })

  it('CA2: /configuracoes/acessos-rahz cobre erro com retentativa, lista vazia, lista preenchida e bloqueio de equipe', async () => {
    let etapa: 'erro' | 'vazio' | 'cheio' = 'erro'
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: espacoExemplo({ papel: 'dono' }), membros: [] })
      }
      if (url === '/api/espacos') {
        return jsonResposta({ espacos: [espacoExemplo({ papel: 'dono' })] })
      }
      if (url === '/api/nucleo/acessos-suporte') {
        if (etapa === 'erro') {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Falha' } }, 500)
        }
        if (etapa === 'vazio') {
          return jsonResposta({ fuso: 'America/Sao_Paulo', acessos: [] })
        }
        return jsonResposta({
          fuso: 'America/Sao_Paulo',
          acessos: [
            {
              id: '019a0000-0000-7000-8000-000000009911',
              operadorNome: 'Suporte Rahz',
              motivo: 'Ajudar no cadastro dos locais',
              inicioEm: '2026-11-28T13:30:00.000Z',
              fimEm: '2026-11-28T15:30:00.000Z',
              vigente: true,
            },
          ],
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/configuracoes/acessos-rahz')

    // Erro com botão Tentar de novo
    expect(await screen.findByText('Não foi possível carregar os acessos da Rahz')).toBeVisible()
    expect(screen.queryByText(/Modo suporte:/)).toBeNull()

    // Retentativa -> estado vazio
    etapa = 'vazio'
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum acesso de suporte registrado neste espaço.')).toBeVisible()

    // Nova renderização com dados -> mostra operador, data, motivo e badge Em andamento
    cleanup()
    etapa = 'cheio'
    renderizarEm('/configuracoes/acessos-rahz')
    expect(await screen.findByText('Suporte Rahz')).toBeVisible()
    expect(screen.getByText('Ajudar no cadastro dos locais')).toBeVisible()
    expect(screen.getByText('28/11/2026 10:30')).toBeVisible()
    expect(screen.getByText('Em andamento')).toBeVisible()

    // Equipe é bloqueada sem consultar /api/nucleo/acessos-suporte.
    cleanup()
    const fetchEquipe = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.equipeA, nome: 'Professor Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: espacoExemplo({ papel: 'equipe' }), membros: [] })
      }
      if (url === '/api/espacos') {
        return jsonResposta({ espacos: [espacoExemplo({ papel: 'equipe' })] })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchEquipe)

    renderizarEm('/configuracoes/acessos-rahz')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(
      fetchEquipe.mock.calls.some(([u]) => String(u).includes('/api/nucleo/acessos-suporte')),
    ).toBe(false)
  })
})
