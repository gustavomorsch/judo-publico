import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemPendenteDto, RespostaListaPendentesDto } from '@/lib/pendentes'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const AGORA_ISO = '2026-12-28T15:00:00.000Z'

function criarItem(parcial: Partial<ItemPendenteDto> & { id: string }): ItemPendenteDto {
  return {
    fonte: 'atendimento',
    titulo: 'Carla Souza',
    tipo: 'Responsável de Ana Souza',
    esperandoDesde: '2026-12-28T14:35:00.000Z',
    vistoAte: '2026-12-28T14:35:00.000Z',
    linkConversa: 'https://wa.me/5521999990020',
    ...parcial,
  }
}

function dadosComPapel(papel: 'dono' | 'equipe' | 'rahz'): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel },
  }
}

function montarPendentes({
  papel = 'dono',
  caminhoInicial = '/pendentes',
  itensIniciais = [
    criarItem({
      id: 'c1',
      titulo: 'Carla Souza',
      tipo: 'Responsável de Ana Souza',
      esperandoDesde: '2026-12-28T14:35:00.000Z',
      vistoAte: '2026-12-28T14:35:00.000Z',
      linkConversa: 'https://wa.me/5521999990020',
    }),
  ],
  fontesComFalha = [] as string[],
  falharGet = false,
  statusResolver = 200,
  atrasoResolverMs = 0,
}: {
  papel?: 'dono' | 'equipe' | 'rahz'
  caminhoInicial?: string
  itensIniciais?: ItemPendenteDto[]
  fontesComFalha?: string[]
  falharGet?: boolean
  statusResolver?: 200 | 409 | 500
  atrasoResolverMs?: number
} = {}) {
  let itens = [...itensIniciais]
  let falhasAtuais = [...fontesComFalha]
  let tentativasGet = 0
  const resolucoesChamadas: Array<{ url: string; vistoAte: string }> = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Mestre Exemplo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel)), { status: 200 })
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-12-28', fuso: 'America/Sao_Paulo', espacoNome: 'Judô Exemplo', cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }

    if (url.startsWith('/api/pendentes?') && metodo === 'GET') {
      tentativasGet += 1
      if (falharGet && tentativasGet === 1) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Servidor fora do ar.' } }),
          { status: 500 },
        )
      }
      const resposta: RespostaListaPendentesDto = {
        agora: AGORA_ISO,
        fuso: 'America/Sao_Paulo',
        total: itens.length,
        itens,
        pagina: 0,
        limite: 20,
        proximaPagina: null,
        fontesComFalha: falhasAtuais,
        podeResolver: papel === 'dono',
      }
      return new Response(JSON.stringify(resposta), { status: 200 })
    }

    const matchResolver = /^\/api\/pendentes\/([^/]+)\/([^/]+)\/resolver$/.exec(url)
    if (matchResolver && metodo === 'POST') {
      if (atrasoResolverMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, atrasoResolverMs))
      }
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { vistoAte: string }
      resolucoesChamadas.push({ url, vistoAte: corpo.vistoAte })
      if (statusResolver === 409) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              message: 'Chegou uma nova mensagem deste contato depois que a lista carregou. Atualize antes de resolver.',
            },
          }),
          { status: 409 },
        )
      }
      if (statusResolver === 500) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro ao salvar.' } }),
          { status: 500 },
        )
      }
      const idAlvo = decodeURIComponent(matchResolver[2]!)
      itens = itens.filter((i) => i.id !== idAlvo)
      return new Response(JSON.stringify({ resolvido: true, jaResolvido: false }), { status: 200 })
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminhoInicial] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return {
    fetchMock,
    resolucoesChamadas,
    limparFalhaParcial: () => {
      falhasAtuais = []
    },
  }
}

describe('tela /pendentes (ATD.4)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1 e CA3: exibe "há 25 min", link "Abrir conversa" em nova aba sem resolver, e "Resolvido" remove item', async () => {
    const { resolucoesChamadas } = montarPendentes()

    expect(await screen.findByRole('heading', { name: 'Pendentes' })).toBeVisible()
    expect(await screen.findByText('Carla Souza')).toBeVisible()
    expect(screen.getByText('Responsável de Ana Souza')).toBeVisible()
    expect(screen.getByText('há 25 min')).toBeVisible()

    const linkConversa = screen.getByRole('link', { name: /Abrir conversa/ })
    expect(linkConversa).toHaveAttribute('href', 'https://wa.me/5521999990020')
    expect(linkConversa).toHaveAttribute('target', '_blank')
    expect(linkConversa).toHaveAttribute('rel', 'noopener noreferrer')

    // Clicar em "Abrir conversa" não chama resolver.
    fireEvent.click(linkConversa)
    expect(resolucoesChamadas).toHaveLength(0)

    // Clicar em "Resolvido" resolve o contato e passa para estado vazio.
    fireEvent.click(screen.getByRole('button', { name: /Marcar Carla Souza como resolvido/ }))
    await waitFor(() => {
      expect(resolucoesChamadas).toHaveLength(1)
    })
    expect(resolucoesChamadas[0]!.url).toBe('/api/pendentes/atendimento/c1/resolver')
    expect(await screen.findByText('Contato marcado como resolvido.')).toBeVisible()
    expect(await screen.findByText('Nenhum pendente no momento.')).toBeVisible()
  })

  it('erro total nunca aparece como lista vazia e permite tentar de novo', async () => {
    montarPendentes({ falharGet: true, itensIniciais: [] })

    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar os pendentes' })).toBeVisible()
    expect(screen.queryByText('Nenhum pendente no momento.')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum pendente no momento.')).toBeVisible()
  })

  it('falha parcial mostra aviso e mantém os itens das outras fontes visíveis; falha com 0 itens nunca mostra estado vazio', async () => {
    const { limparFalhaParcial } = montarPendentes({
      fontesComFalha: ['retencao'],
      itensIniciais: [
        criarItem({
          id: 'c-longo',
          titulo: 'Maria Aparecida Conceição Albuquerque Fernandes de Oliveira Santos Junior',
          tipo: 'Cadastro sem matrícula',
          esperandoDesde: '2026-12-26T15:00:00.000Z',
        }),
      ],
    })

    expect(
      await screen.findByText('Uma parte dos pendentes não carregou. Os itens abaixo continuam disponíveis.'),
    ).toBeVisible()
    expect(
      screen.getByText('Maria Aparecida Conceição Albuquerque Fernandes de Oliveira Santos Junior'),
    ).toBeVisible()
    expect(screen.getByText('há 2 dias')).toBeVisible()

    limparFalhaParcial()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => {
      expect(
        screen.queryByText('Uma parte dos pendentes não carregou. Os itens abaixo continuam disponíveis.'),
      ).not.toBeInTheDocument()
    })
  })

  it('falha total por fontesComFalha com lista vazia exibe erro e não estado vazio', async () => {
    montarPendentes({ fontesComFalha: ['atendimento'], itensIniciais: [] })

    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar os pendentes' })).toBeVisible()
    expect(screen.queryByText('Nenhum pendente no momento.')).not.toBeInTheDocument()
  })

  it('Rahz vê os itens em modo leitura sem botão "Resolvido"; equipe não vê link no menu nem acessa /pendentes', async () => {
    montarPendentes({ papel: 'rahz' })
    expect(await screen.findByText('Carla Souza')).toBeVisible()
    expect(screen.getByText('Somente leitura: apenas o dono pode resolver.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /resolvido/i })).not.toBeInTheDocument()
  })

  it('equipe não vê "Pendentes" no menu e tem acesso bloqueado em /pendentes', async () => {
    montarPendentes({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Pendentes' })).not.toBeInTheDocument()
  })

  it('conflito 409 exibe aviso de nova mensagem e mantém botão protegido contra clique duplo', async () => {
    const { resolucoesChamadas } = montarPendentes({ statusResolver: 409, atrasoResolverMs: 30 })

    const botao = await screen.findByRole('button', { name: /Marcar Carla Souza como resolvido/ })
    fireEvent.click(botao)
    fireEvent.click(botao)

    expect(
      await screen.findByText(
        'Chegou uma nova mensagem deste contato depois que a lista carregou. Atualize antes de resolver.',
      ),
    ).toBeVisible()
    expect(resolucoesChamadas).toHaveLength(1)
  })

  it('exibe resposta ao cuidado com nomes longos e dois irmãos mantendo ações acessíveis (RET.1)', async () => {
    const tituloLongo =
      'Resposta ao cuidado: Maria Aparecida Conceição (Maximiliano Frederico e Constância Albuquerque)'
    montarPendentes({
      itensIniciais: [
        criarItem({
          id: 'c-cuidado',
          titulo: tituloLongo,
          tipo: 'Resposta ao cuidado',
        }),
      ],
    })

    expect(await screen.findByRole('heading', { name: tituloLongo })).toBeVisible()
    expect(screen.getByText('Resposta ao cuidado')).toBeVisible()
    expect(screen.getByRole('link', { name: `Abrir conversa com ${tituloLongo}` })).toBeVisible()
    expect(screen.getByRole('button', { name: `Marcar ${tituloLongo} como resolvido` })).toBeVisible()
  })
})
