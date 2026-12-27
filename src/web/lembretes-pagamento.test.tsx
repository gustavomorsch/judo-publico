import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaListaMensagensDto } from '@/lib/comunicacao'
import { gerarLinkWhatsApp } from '@/lib/organizacoes'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import { CENARIOS_LEMBRETES_PIOR_CASO } from '../../tests/fixtures/lembretes-pagamento.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

function dadosComPapel(papel: 'dono' | 'equipe', demoBlocos = false): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos,
    espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel },
  }
}

function montarLembretes({
  papel = 'dono',
  demoBlocos = false,
  cenario = CENARIOS_LEMBRETES_PIOR_CASO.um,
  falharGet = false,
}: {
  papel?: 'dono' | 'equipe'
  demoBlocos?: boolean
  cenario?: RespostaListaMensagensDto
  falharGet?: boolean
} = {}) {
  let estadoMensagens = [...cenario.mensagens]
  let contagens = { ...cenario.contagens }
  let tentativasGet = 0
  const urlsGet: string[] = []
  const chamadasDemoLembretes: Array<{ data?: string }> = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Mestre Exemplo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel, demoBlocos)), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url.startsWith('/api/comunicacao/mensagens?') && metodo === 'GET') {
      urlsGet.push(url)
      tentativasGet += 1
      if (falharGet && tentativasGet === 1) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha ao carregar lembretes.' } }),
          { status: 500 },
        )
      }
      const params = new URL(url, 'http://localhost').searchParams
      const situacao = params.get('situacao') ?? 'preparada'
      const origem = params.get('origem')
      const filtradas = estadoMensagens.filter(
        (m) =>
          (situacao === 'todas' || m.situacao === situacao) &&
          (!origem || m.origemBloco === origem),
      )
      return new Response(
        JSON.stringify({ mensagens: filtradas, contagens, fuso: cenario.fuso }),
        { status: 200 },
      )
    }
    const matchEnviar = /^\/api\/comunicacao\/mensagens\/([^/]+)\/enviar$/.exec(url)
    if (matchEnviar && metodo === 'POST') {
      const id = decodeURIComponent(matchEnviar[1]!)
      estadoMensagens = estadoMensagens.map((m) =>
        m.id === id ? { ...m, situacao: 'enviada', enviadaEm: '2026-12-17T10:00:00.000Z' } : m,
      )
      contagens = {
        preparadas: Math.max(0, contagens.preparadas - 1),
        enviadas: contagens.enviadas + 1,
      }
      const enviada = estadoMensagens.find((m) => m.id === id)!
      return new Response(JSON.stringify({ mensagem: enviada }), { status: 200 })
    }
    if (url === '/api/demo/cobrancas/lembretes' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { data?: string }
      chamadasDemoLembretes.push(corpo)
      return new Response(
        JSON.stringify({
          lembretes: {
            dataReferencia: corpo.data ?? '2026-12-17',
            dataVencimentoAntes: '2026-12-20',
            dataVencimentoDepois: '2026-12-16',
            cobrancasAvaliadas: 2,
            mensagensCriadas: 1,
            mensagensJaExistentes: 0,
            lembretesAntesCriados: 1,
            lembretesDepoisCriados: 0,
            ignoradasSemTelefone: 1,
            ignoradasSemTelefoneCobrancasIds: ['019a0000-0000-7000-8000-000000009999'],
            truncado: false,
          },
        }),
        { status: 200 },
      )
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container, unmount } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={criarRoteador(createMemoryHistory({ initialEntries: ['/cobrancas/lembretes'] }))}
      />
    </QueryClientProvider>,
  )

  return { container, fetchMock, urlsGet, chamadasDemoLembretes, unmount }
}

describe('Lembretes de hoje (/cobrancas/lembretes, DIN.15 e pior caso)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1, CA2 e CA5: filtra por origem=dinheiro, mostra Carla com link, abre WhatsApp e marca como enviada', async () => {
    const janela = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(janela as unknown as Window)
    const { urlsGet } = montarLembretes({ cenario: CENARIOS_LEMBRETES_PIOR_CASO.um })

    expect(await screen.findByRole('heading', { name: 'Lembretes de hoje' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Carla Souza' })).toBeInTheDocument()
    expect(urlsGet.some((url) => url.includes('origem=dinheiro'))).toBe(true)

    const campoTexto = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    expect(campoTexto.value).toContain('Carla')
    expect(campoTexto.value).toContain('https://pag.example/cobranca-carla-1')

    const linkEnviar = screen.getByRole('link', { name: 'Enviar' })
    expect(linkEnviar).toHaveAttribute('href', '#enviar')
    expect(janela.location.href).toBe('')

    fireEvent.click(linkEnviar)
    expect(await screen.findByText(/Marcada como enviada\./)).toBeInTheDocument()
    expect(janela.location.href).toBe(gerarLinkWhatsApp('+5521999990020', campoTexto.value))
  })

  it('cobre estado de erro com Tentar de novo, estado vazio e botão demo de preparo com data simulada', async () => {
    const { chamadasDemoLembretes } = montarLembretes({
      cenario: CENARIOS_LEMBRETES_PIOR_CASO.vazio,
      falharGet: true,
      demoBlocos: true,
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao carregar lembretes.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum lembrete para enviar hoje')).toBeInTheDocument()

    const campoData = screen.getByLabelText('Data simulada (demonstração)')
    fireEvent.change(campoData, { target: { value: '2026-12-17' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preparar lembretes do dia' }))

    await waitFor(() => expect(chamadasDemoLembretes).toEqual([{ data: '2026-12-17' }]))
    expect(
      await screen.findByText('1 lembrete preparado. 1 contato sem telefone foi ignorado.'),
    ).toBeInTheDocument()
  })

  it('pior caso: nomes longos, link longo, 1 item, muitos itens (1.284 em pt-BR) sem undefined/null/NaN e equipe bloqueada', async () => {
    const { container, unmount } = montarLembretes({ cenario: CENARIOS_LEMBRETES_PIOR_CASO.pior })
    expect(
      await screen.findByRole('heading', {
        name: 'Maria Aparecida dos Santos Albuquerque de Oliveira',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Enviadas (1.284)' })).toBeInTheDocument()
    expect(screen.getByText('Mais 2 lembretes na fila')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Enviar' })).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
    unmount()

    const muitos = montarLembretes({ cenario: CENARIOS_LEMBRETES_PIOR_CASO.muitos })
    expect(await screen.findByRole('tab', { name: 'A enviar (1.284)' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Enviadas (2.500)' })).toBeInTheDocument()
    expect(screen.getByText('Mais 49 lembretes na fila')).toBeInTheDocument()
    expect(muitos.container.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
    muitos.unmount()

    // Equipe não vê o item no menu nem acessa /cobrancas/lembretes.
    montarLembretes({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Lembretes de hoje' })).not.toBeInTheDocument()
  })
})
