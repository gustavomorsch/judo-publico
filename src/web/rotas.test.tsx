import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { MENSAGEM_ENVIO_CODIGO, MENSAGEM_LIMITE_LOGIN } from '@/lib/validacao-auth'
import { criarRoteador } from './rotas'
import { contarItensNaoEnviadosUsuario, fecharBancoLocal } from './fila'

const RESPOSTA_ESPACO_A = {
  espaco: { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono' as const },
  membros: [
    { nome: 'Mestre Exemplo', papel: 'dono' as const },
    { nome: 'Rodolfo', papel: 'equipe' as const },
  ],
}

const RESPOSTA_ESPACO_B = {
  espaco: { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' as const },
  membros: [
    { nome: 'Mestre Filial', papel: 'dono' as const },
    { nome: 'Operador Rahz', papel: 'rahz' as const },
  ],
}

function jsonResposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderizarApp(caminhoInicial: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminhoInicial] }))
  const resultado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, queryClient, unmount: resultado.unmount }
}

describe('blocos por espaço no navegador', () => {
  afterEach(async () => { vi.restoreAllMocks(); await fecharBancoLocal() })

  it('Chamada usa as marcações persistidas da demonstração e identifica a prova técnica', async () => {
    const marcacoes = [{ id: 'marcacao-persistida', itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-26T14:00:00.000Z' }]
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/auth/sessao') return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      if (url === '/api/espacos/ativo') return jsonResposta({
        ...RESPOSTA_ESPACO_B, espaco: { ...RESPOSTA_ESPACO_B.espaco, blocosLigados: ['nucleo', 'presenca'] }, demoBlocos: true,
      })
      if (url === '/api/fila/demo-marcacao' && init?.method === 'POST') {
        const corpo = JSON.parse(String(init.body)) as { espacoId: string; itens: { id: string; dados: { itemCodigo: string; marcado: boolean; marcadoEm: string } }[] }
        expect(corpo.espacoId).toBe(DEMO_IDS.espacoB)
        marcacoes.push(...corpo.itens.map((item) => ({ id: item.id, ...item.dados })))
        return jsonResposta({ resultados: corpo.itens.map(({ id }) => ({ id, situacao: 'aceito' })) })
      }
      if (url === '/api/fila/demo-marcacao') return jsonResposta({ marcacoes })
      return jsonResposta({}, 404)
    })
    renderizarApp('/demo/presenca')
    expect(await screen.findByText('Demonstração técnica de presença')).toBeVisible()
    expect(await screen.findByRole('button', { name: /Lucas Oliveira\s*Salvo no banco/ })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /Sofia Mendes\s*Marcar/ }))
    expect(await screen.findByRole('button', { name: /Sofia Mendes\s*Salvo no banco/ })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith('/api/fila/demo-marcacao', expect.objectContaining({ method: 'POST' }))
    expect(await contarItensNaoEnviadosUsuario(DEMO_IDS.membroAmbos)).toBe(0)
  })

  it('não monta a demonstração da fila nem consulta presença sem configuração de blocos', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      if (url === '/api/espacos/ativo') return jsonResposta({ ...RESPOSTA_ESPACO_B, demoBlocos: true })
      if (url === '/api/fila/demo-marcacao') return jsonResposta({ marcacoes: [] })
      return jsonResposta({}, 404)
    })
    renderizarApp('/demo/fila')
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/fila/demo-marcacao')).toHaveLength(0)
  })
})

describe('telas de autenticação, espaço ativo e proteção de rotas', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('redireciona / e /hoje para /entrar quando não há sessão (401)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResposta({ error: { code: 'UNAUTHENTICATED', message: 'Sem sessão.' } }, 401),
    )

    for (const caminho of ['/', '/hoje', '/espacos']) {
      const { router, unmount } = renderizarApp(caminho)
      expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeVisible()
      await waitFor(() => {
        expect(router.state.location.pathname).toBe('/entrar')
      })
      unmount()
    }
  })

  it('mostra estado de erro com Tentar de novo quando a checagem de sessão falha com 500', async () => {
    let tentativasSessao = 0
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        tentativasSessao += 1
        if (tentativasSessao === 1) {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Erro.' } }, 500)
        }
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta(RESPOSTA_ESPACO_A)
      }
      if (url === '/api/hoje') {
        return jsonResposta({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: RESPOSTA_ESPACO_A.espaco.nome, cartoes: [] })
      }
      if (url === '/api/teste/papeis') {
        return jsonResposta({ error: { code: 'NOT_FOUND' } }, 404)
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    renderizarApp('/hoje')
    expect(await screen.findByRole('heading', { name: 'Não foi possível verificar sua sessão' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/sessao', expect.anything())
  })

  it('conduz o fluxo completo de pedir código, tratar 429 mantendo e-mail, validar código e entrar em /hoje sem passar por /espacos', async () => {
    let autenticado = false
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return autenticado
          ? jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
          : jsonResposta({ error: { code: 'UNAUTHENTICATED', message: 'Sem sessão.' } }, 401)
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta(RESPOSTA_ESPACO_A)
      }
      if (url === '/api/hoje') {
        return jsonResposta({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: RESPOSTA_ESPACO_A.espaco.nome, cartoes: [] })
      }
      if (url === '/api/teste/papeis') {
        return jsonResposta({ error: { code: 'NOT_FOUND' } }, 404)
      }
      if (url === '/api/auth/pedir-codigo') {
        const chamada = fetchMock.mock.calls.filter(([u]) => String(u) === '/api/auth/pedir-codigo').length
        if (chamada === 1) {
          return jsonResposta({ error: { code: 'RATE_LIMITED', message: MENSAGEM_LIMITE_LOGIN } }, 429)
        }
        return jsonResposta({ ok: true, mensagem: MENSAGEM_ENVIO_CODIGO })
      }
      if (url === '/api/auth/verificar-codigo') {
        autenticado = true
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const { router } = renderizarApp('/entrar')
    const campoEmail = await screen.findByLabelText('E-mail')

    // Validação no formulário com e-mail inválido.
    fireEvent.change(campoEmail, { target: { value: 'invalido' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))
    expect(await screen.findByText('Informe um e-mail válido.')).toBeVisible()

    // 429 mantém o e-mail preenchido e exibe a mensagem exata.
    fireEvent.change(campoEmail, { target: { value: 'dono-a@demo.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))
    expect(await screen.findByText(MENSAGEM_LIMITE_LOGIN)).toBeVisible()
    expect((screen.getByLabelText('E-mail') as HTMLInputElement).value).toBe('dono-a@demo.example')

    // Pedido aceito: avança para etapa do código com a mensagem padrão.
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))
    expect(await screen.findByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()

    const campoCodigo = screen.getByLabelText('Código de 6 dígitos')
    fireEvent.change(campoCodigo, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sair' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Trocar espaço' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/hoje')
  })

  it('ao clicar em Sair, chama /api/auth/sair, limpa IndexedDB e caches e volta para /entrar', async () => {
    let autenticado = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return autenticado
          ? jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
          : jsonResposta({ error: { code: 'UNAUTHENTICATED', message: 'Sem sessão.' } }, 401)
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta(RESPOSTA_ESPACO_A)
      }
      if (url === '/api/hoje') {
        return jsonResposta({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: RESPOSTA_ESPACO_A.espaco.nome, cartoes: [] })
      }
      if (url === '/api/teste/papeis') {
        return jsonResposta({ error: { code: 'NOT_FOUND' } }, 404)
      }
      if (url === '/api/auth/sair') {
        autenticado = false
        return jsonResposta({ ok: true })
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const apagarDb = vi.fn().mockImplementation(() => {
      const req: { onsuccess?: () => void } = {}
      queueMicrotask(() => req.onsuccess?.())
      return req
    })
    const apagarCache = vi.fn().mockResolvedValue(true)

    const idbOriginal = globalThis.indexedDB
    const cachesOriginal = globalThis.caches
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        databases: vi.fn().mockResolvedValue([{ name: 'fila-teste' }]),
        deleteDatabase: apagarDb,
      },
    })
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['workbox-precache']),
        delete: apagarCache,
      },
    })

    try {
      const { router } = renderizarApp('/hoje')
      expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()

      fireEvent.click(screen.getByRole('button', { name: 'Sair' }))
      expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeVisible()
      await waitFor(() => {
        expect(router.state.location.pathname).toBe('/entrar')
      })
      expect(apagarDb).toHaveBeenCalledWith('fila-teste')
      expect(apagarCache).toHaveBeenCalledWith('workbox-precache')
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idbOriginal })
      Object.defineProperty(globalThis, 'caches', { configurable: true, value: cachesOriginal })
    }
  })

  it('redireciona membro de 2 espaços para /espacos, permite escolher A, trocar para B pelo cabeçalho e limpa o cache de A', async () => {
    let espacoAtual: string | null = null
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador Rahz' } })
      }
      if (url === '/api/espacos') {
        return jsonResposta({
          espacos: [
            { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz' },
            { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' },
          ],
        })
      }
      if (url === '/api/espacos/ativo' && init?.method === 'POST') {
        const corpo = JSON.parse(String(init.body ?? '{}')) as { espacoId: string }
        espacoAtual = corpo.espacoId
        return jsonResposta({
          espaco:
            espacoAtual === DEMO_IDS.espacoA
              ? { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz' }
              : { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' },
        })
      }
      if (url === '/api/espacos/ativo') {
        if (!espacoAtual) {
          return jsonResposta(
            { error: { code: 'ESPACO_NAO_SELECIONADO', message: 'Selecione um espaço para continuar.' } },
            409,
          )
        }
        return jsonResposta(espacoAtual === DEMO_IDS.espacoA
          ? { ...RESPOSTA_ESPACO_A, espaco: { ...RESPOSTA_ESPACO_A.espaco, papel: 'rahz', blocosLigados: ['nucleo', 'presenca'] }, demoBlocos: true }
          : RESPOSTA_ESPACO_B)
      }
      if (url === '/api/hoje') {
        return jsonResposta({
          data: '2026-11-28',
          fuso: 'America/Sao_Paulo',
          espacoNome: espacoAtual === DEMO_IDS.espacoA ? 'Judô Exemplo' : 'Judô Filial Demo',
          cartoes: [],
        })
      }
      if (url === '/api/teste/papeis') {
        return jsonResposta({ error: { code: 'NOT_FOUND' } }, 404)
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const { router, queryClient } = renderizarApp('/hoje')

    // Sem espaço selecionado, vai para /espacos e vê os dois.
    expect(await screen.findByRole('heading', { name: 'Escolher espaço' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/espacos')

    // Escolhe espaço A.
    fireEvent.click(screen.getByRole('button', { name: /Judô Exemplo/ }))
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/hoje')
    expect(await screen.findByRole('link', { name: 'Chamada' })).toBeVisible()
    fireEvent.click(screen.getByRole('link', { name: 'Membros' }))
    expect(await screen.findByText('Mestre Exemplo')).toBeVisible()

    // Troca para espaço B pelo cabeçalho.
    queryClient.setQueryData(['demo-marcacoes', DEMO_IDS.espacoA], [{ id: 'marcacao-do-a', itemCodigo: 'demo-01' }])
    fireEvent.click(screen.getByRole('link', { name: 'Trocar espaço' }))
    expect(await screen.findByRole('heading', { name: 'Escolher espaço' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: /Judô Filial Demo/ }))
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    fireEvent.click(screen.getByRole('link', { name: 'Membros' }))
    expect(await screen.findByText('Mestre Filial')).toBeVisible()
    expect(screen.queryByText('Mestre Exemplo')).not.toBeInTheDocument()
    expect(screen.getByTitle('Judô Filial Demo')).toBeVisible()
    expect(queryClient.getQueryData(['espaco-ativo', DEMO_IDS.espacoA])).toBeUndefined()
    expect(queryClient.getQueryData(['demo-marcacoes', DEMO_IDS.espacoA])).toBeUndefined()
    expect(screen.queryByRole('link', { name: 'Chamada' })).not.toBeInTheDocument()
  })

  it('quando a API devolve 403 por cookie de espaço alheio, limpa o cache e volta para /espacos', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.donoA, nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta(
          { error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' } },
          403,
        )
      }
      if (url === '/api/espacos') {
        return jsonResposta({
          espacos: [{ id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono' }],
        })
      }
      throw new Error(`Chamada inesperada: ${url}`)
    })

    const { router } = renderizarApp('/hoje')
    expect(await screen.findByRole('heading', { name: 'Escolher espaço' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/espacos')
    expect(screen.getByRole('button', { name: /Judô Exemplo/ })).toBeVisible()
  })
})
