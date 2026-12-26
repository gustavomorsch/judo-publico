import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROTULO_BOTAO_FALAR_RAHZ } from '@/lib/contato-rahz'
import {
  MENSAGEM_AVALIACAO_JA_REGISTRADA,
  type ConteudoAvaliacaoPublicaDto,
} from '@/lib/reputacao'
import { criarRoteador } from './rotas'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const TOKEN = 'teste-avaliacao-'.padEnd(40, '0')
const URL_GOOGLE = 'https://g.page/r/judo-exemplo-demo/review'
const CLIQUE_TOKEN = 'clique-avaliacao-'.padEnd(40, '1')

const CONTEUDO_BASE: ConteudoAvaliacaoPublicaDto = {
  escola: 'Judô Exemplo',
  marca: { corPrincipal: '#0F766E', logo: null },
  pacoteId: 'artes-marciais',
  dicionario: {},
  jaRespondida: false,
}

function montarEm(caminho: string) {
  window.history.replaceState(null, '', caminho)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('telas públicas de avaliação (/e/:apelido/avaliar e /l/:token, REP.1)', () => {
  it('CA1, CA2 e CA3: link geral mostra marca, nota 1 a 5 e comentário, e entrega exatamente o mesmo agradecimento e botão "Avaliar no Google" para nota 1 e nota 5', async () => {
    const snapshotsPorNota: Record<number, { heading: string; texto: string; href: string | null }> = {}

    for (const nota of [1, 5] as const) {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input)
        if (url === '/api/publico/avaliacao/contexto') {
          return json({ avaliacao: CONTEUDO_BASE })
        }
        if (url === '/api/publico/avaliacao/geral') {
          return json(
            { ok: true, respondidoEm: '2026-12-26T15:00:00.000Z', urlGoogle: URL_GOOGLE, cliqueToken: CLIQUE_TOKEN },
            201,
          )
        }
        if (url === '/api/publico/avaliacao/clique-google') {
          return json({ ok: true }, 200)
        }
        return json({}, 404)
      })

      const { unmount } = montarEm('/e/judo-exemplo/avaliar')

      expect(await screen.findByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
      expect(screen.getByText('Judô Exemplo')).toBeVisible()
      expect(screen.queryByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })).toBeNull()
      // Não dispara verificação de sessão autenticada na página pública.
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/auth/sessao')).toBe(false)

      // Submeter sem nota mostra erro acessível.
      fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Escolha uma nota de 1 a 5.')

      fireEvent.click(screen.getByLabelText(`Nota ${nota} de 5`))
      fireEvent.change(screen.getByLabelText('Comentário (opcional)'), {
        target: { value: `Comentário de teste nota ${nota}.` },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }))

      const status = await screen.findByRole('status')
      const botaoGoogle = screen.getByRole('link', { name: 'Avaliar no Google' })
      expect(botaoGoogle).toHaveAttribute('href', URL_GOOGLE)
      expect(botaoGoogle).toHaveAttribute('target', '_blank')
      expect(botaoGoogle).toHaveAttribute('rel', 'noopener noreferrer')

      snapshotsPorNota[nota] = {
        heading: screen.getByRole('heading', { level: 1 }).textContent ?? '',
        texto: status.textContent ?? '',
        href: botaoGoogle.getAttribute('href'),
      }

      // Clique no botão envia cliqueToken para /api/publico/avaliacao/clique-google.
      fireEvent.click(botaoGoogle)
      await waitFor(() => {
        const chamadaClique = fetchMock.mock.calls.find(
          ([url]) => String(url) === '/api/publico/avaliacao/clique-google',
        )
        expect(chamadaClique).toBeDefined()
        expect(JSON.parse(String(chamadaClique?.[1]?.body))).toEqual({ cliqueToken: CLIQUE_TOKEN })
      })

      unmount()
      vi.restoreAllMocks()
    }

    // PR-22: texto e botão do Google não mudam em nada entre nota 1 e nota 5.
    expect(snapshotsPorNota[1]).toEqual(snapshotsPorNota[5])
  })

  it('sem endereço do Google configurado, agradece sem exibir botão quebrado', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/publico/avaliacao/contexto') {
        return json({ avaliacao: CONTEUDO_BASE })
      }
      if (url === '/api/publico/avaliacao/geral') {
        return json(
          { ok: true, respondidoEm: '2026-12-26T15:00:00.000Z', urlGoogle: null, cliqueToken: null },
          201,
        )
      }
      return json({}, 404)
    })

    montarEm('/e/judo-exemplo/avaliar')
    expect(await screen.findByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
    fireEvent.click(screen.getByLabelText('Nota 4 de 5'))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }))

    expect(await screen.findByRole('heading', { name: 'Obrigado pela sua avaliação' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Avaliar no Google' })).toBeNull()
  })

  it('CA5: link pessoal mostra "Obrigado, sua avaliação já foi registrada" com botão "Avaliar no Google" (sem registrar novo clique) quando já respondido', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/publico/link') {
        return json({
          valido: true,
          finalidade: 'avaliacao',
          avaliacao: { ...CONTEUDO_BASE, jaRespondida: true, urlGoogle: URL_GOOGLE },
        })
      }
      return json({}, 404)
    })

    montarEm(`/l/${TOKEN}`)
    expect(await screen.findByRole('heading', { name: MENSAGEM_AVALIACAO_JA_REGISTRADA })).toBeVisible()
    expect(window.location.pathname).toBe('/l')

    const botaoGoogle = screen.getByRole('link', { name: 'Avaliar no Google' })
    expect(botaoGoogle).toHaveAttribute('href', URL_GOOGLE)
    expect(botaoGoogle).toHaveAttribute('target', '_blank')
    expect(botaoGoogle).toHaveAttribute('rel', 'noopener noreferrer')
    fireEvent.click(botaoGoogle)
    expect(
      fetchMock.mock.calls.some(([url]) => String(url) === '/api/publico/avaliacao/clique-google'),
    ).toBe(false)
  })

  it('permite nova tentativa de registrar o clique no Google quando a primeira resposta falha ou não é 2xx', async () => {
    let tentativasClique = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/publico/avaliacao/contexto') {
        return json({ avaliacao: CONTEUDO_BASE })
      }
      if (url === '/api/publico/avaliacao/geral') {
        return json(
          { ok: true, respondidoEm: '2026-12-26T15:00:00.000Z', urlGoogle: URL_GOOGLE, cliqueToken: CLIQUE_TOKEN },
          201,
        )
      }
      if (url === '/api/publico/avaliacao/clique-google') {
        tentativasClique += 1
        if (tentativasClique === 1) return json({ error: { code: 'SERVICO_INDISPONIVEL' } }, 503)
        return json({ ok: true }, 200)
      }
      return json({}, 404)
    })

    montarEm('/e/judo-exemplo/avaliar')
    expect(await screen.findByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
    fireEvent.click(screen.getByLabelText('Nota 4 de 5'))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }))

    const botaoGoogle = await screen.findByRole('link', { name: 'Avaliar no Google' })
    fireEvent.click(botaoGoogle)
    await waitFor(() => expect(tentativasClique).toBe(1))

    // Após falha 503, um novo clique tenta novamente e conclui com 200.
    fireEvent.click(botaoGoogle)
    await waitFor(() => expect(tentativasClique).toBe(2))

    // Depois de 2xx, clique repetido não envia nova requisição.
    fireEvent.click(botaoGoogle)
    expect(tentativasClique).toBe(2)
  })

  it('link pessoal trata 409 no envio exibindo "Obrigado, sua avaliação já foi registrada" e botão do Google quando configurado', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/publico/link') {
        return json({
          valido: true,
          finalidade: 'avaliacao',
          avaliacao: { ...CONTEUDO_BASE, urlGoogle: URL_GOOGLE },
        })
      }
      if (url === '/api/publico/avaliacao') {
        return json({ error: { code: 'JA_RESPONDIDA', message: MENSAGEM_AVALIACAO_JA_REGISTRADA } }, 409)
      }
      return json({}, 404)
    })

    montarEm(`/l/${TOKEN}`)
    expect(await screen.findByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
    fireEvent.click(screen.getByLabelText('Nota 3 de 5'))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }))

    expect(await screen.findByRole('heading', { name: MENSAGEM_AVALIACAO_JA_REGISTRADA })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Avaliar no Google' })).toHaveAttribute('href', URL_GOOGLE)
  })

  it('cobre 404, 429, erro com retentativa e pior caso com dicionário customizado (gênero masculino) e nome longo', async () => {
    let tentativas = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/publico/avaliacao/contexto') {
        tentativas += 1
        if (tentativas === 1) return json({ error: { code: 'SERVICO_INDISPONIVEL' } }, 503)
        return json({
          avaliacao: {
            escola: 'Associação Esportiva e Cultural de Artes Marciais Vila Mariana Central',
            marca: { corPrincipal: '#1D4ED8', logo: null },
            pacoteId: 'artes-marciais',
            dicionario: {
              espaco: { singular: 'clube', plural: 'clubes', genero: 'm' },
            },
            jaRespondida: false,
          } satisfies ConteudoAvaliacaoPublicaDto,
        })
      }
      return json({}, 404)
    })

    const { unmount } = montarEm('/e/clube-central/avaliar')
    expect(await screen.findByRole('heading', { name: 'Não foi possível abrir a página de avaliação' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
    expect(screen.getByText(/para o clube Associação Esportiva/)).toBeVisible()
    unmount()
    vi.restoreAllMocks()

    // 404 para apelido inexistente
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ error: { code: 'NOT_FOUND' } }, 404))
    const view404 = montarEm('/e/inexistente/avaliar')
    expect(await screen.findByRole('heading', { name: 'Página de avaliação não encontrada' })).toBeVisible()
    view404.unmount()
    vi.restoreAllMocks()

    // 429 para limite de tentativas
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ error: { code: 'RATE_LIMITED' } }, 429))
    montarEm('/e/judo-exemplo/avaliar')
    expect(await screen.findByRole('heading', { name: 'Muitas tentativas' })).toBeVisible()
  })
})
