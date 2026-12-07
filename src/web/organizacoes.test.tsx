import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalDto } from '@/lib/locais'
import type { OrganizacaoDetalheDto, OrganizacaoResumoDto } from '@/lib/organizacoes'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ORG_ID = '019a0000-0000-7000-8000-000000000103'

function criarEspacoBase(override?: Partial<EspacoUsuario>): EspacoUsuario {
  return {
    id: '019a0000-0000-7000-8000-000000000001',
    nome: 'Judô Exemplo',
    papel: 'dono',
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario: {},
    ...override,
  }
}

function montarApp(opcoes?: {
  caminho?: string
  espaco?: Partial<EspacoUsuario>
  organizacoesIniciais?: OrganizacaoResumoDto[]
  detalheInicial?: OrganizacaoDetalheDto
  locaisIniciais?: LocalDto[]
  falharLista?: boolean
  pausaLista?: Promise<void>
}) {
  const espaco = criarEspacoBase(opcoes?.espaco)
  let organizacoes: OrganizacaoResumoDto[] = opcoes?.organizacoesIniciais ?? [
    {
      id: ORG_ID,
      espacoId: espaco.id,
      nome: 'Colégio X',
      tipo: 'parceira',
      observacao: 'Aulas no contraturno.',
      totalContatos: 2,
      criadoEm: '2026-11-28T10:00:00.000Z',
      atualizadoEm: '2026-11-28T10:00:00.000Z',
    },
  ]
  let detalhe: OrganizacaoDetalheDto = opcoes?.detalheInicial ?? {
    id: ORG_ID,
    espacoId: espaco.id,
    nome: 'Colégio X',
    tipo: 'parceira',
    observacao: 'Aulas no contraturno.',
    criadoEm: '2026-11-28T10:00:00.000Z',
    atualizadoEm: '2026-11-28T10:00:00.000Z',
    contatos: [
      {
        id: '019a0000-0000-7000-8000-000000000501',
        nome: 'Ana Diretora',
        telefone: '+5521988881111',
        email: 'ana@colegiox.example',
        origem: null,
        dataNascimento: null,
        veioDe: null,
      },
      {
        id: '019a0000-0000-7000-8000-000000000502',
        nome: 'Bruno Financeiro',
        telefone: null,
        email: 'bruno@colegiox.example',
        origem: null,
        dataNascimento: null,
        veioDe: null,
      },
    ],
  }
  const locais: LocalDto[] = opcoes?.locaisIniciais ?? [
    {
      id: '019a0000-0000-7000-8000-000000000703',
      espacoId: espaco.id,
      nome: 'Colégio X - Unidade Centro',
      tipo: 'colegio_parceiro',
      endereco: 'Av. das Américas, 300',
      organizacaoId: ORG_ID,
      organizacaoNome: 'Colégio X',
      ativo: true,
      gruposAtivos: 1,
      criadoEm: '2026-11-28T10:00:00.000Z',
      atualizadoEm: '2026-11-28T10:00:00.000Z',
    },
    {
      id: '019a0000-0000-7000-8000-000000000704',
      espacoId: espaco.id,
      nome: 'Colégio X - Unidade Tijuca',
      tipo: 'colegio_parceiro',
      endereco: 'Rua Conde de Bonfim, 500',
      organizacaoId: ORG_ID,
      organizacaoNome: 'Colégio X',
      ativo: false,
      gruposAtivos: 0,
      criadoEm: '2026-11-28T10:00:00.000Z',
      atualizadoEm: '2026-11-28T10:00:00.000Z',
    },
  ]
  const estado = { falharLista: opcoes?.falharLista ?? false }

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({ espaco, membros: [], demoBlocos: false } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/hoje') {
      return json({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] })
    }
    if (url === '/api/teste/papeis') {
      return json({ error: { code: 'NOT_FOUND' } }, 404)
    }
    if (url === '/api/organizacoes' && metodo === 'GET') {
      if (opcoes?.pausaLista) await opcoes.pausaLista
      if (estado.falharLista) {
        return json({ error: { code: 'INTERNAL', message: 'Falha ao carregar lista.' } }, 500)
      }
      return json({ organizacoes })
    }
    if (url === '/api/organizacoes' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        nome: string
        tipo: OrganizacaoResumoDto['tipo']
        observacao: string | null
      }
      const nova: OrganizacaoResumoDto = {
        id: '019a0000-0000-7000-8000-000000000199',
        espacoId: espaco.id,
        nome: corpo.nome,
        tipo: corpo.tipo,
        observacao: corpo.observacao,
        totalContatos: 0,
        criadoEm: '2026-11-28T12:00:00.000Z',
        atualizadoEm: '2026-11-28T12:00:00.000Z',
      }
      organizacoes = [...organizacoes, nova]
      return json({ organizacao: nova }, 201)
    }
    if (url === `/api/organizacoes/${ORG_ID}` && metodo === 'GET') {
      return json({ organizacao: detalhe })
    }
    if (url === `/api/organizacoes/${ORG_ID}` && metodo === 'PATCH') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Partial<OrganizacaoDetalheDto>
      detalhe = { ...detalhe, ...corpo }
      return json({ organizacao: detalhe })
    }
    if (url === `/api/organizacoes/${ORG_ID}/contatos` && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        nome: string
        telefone: string | null
        email: string | null
      }
      if (!corpo.telefone && !corpo.email) {
        return json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Informe um telefone ou um responsável com telefone',
            },
          },
          400,
        )
      }
      const novo = {
        id: '019a0000-0000-7000-8000-000000000599',
        nome: corpo.nome,
        telefone: corpo.telefone ? '+5521977770000' : null,
        email: corpo.email,
        origem: null,
        dataNascimento: null,
        veioDe: null,
      }
      detalhe = { ...detalhe, contatos: [...detalhe.contatos, novo] }
      return json({ contato: novo }, 201)
    }
    if (url.startsWith('/api/locais?organizacaoId=')) {
      return json({ locais })
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [opcoes?.caminho ?? '/organizacoes'] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { fetchMock, router, estado }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('telas /organizacoes e /organizacoes/$id (PES.9)', () => {
  it('exibe estados carregando, erro recuperável e vazio, usa dicionário e não oferece botão de excluir', async () => {
    let liberar!: () => void
    const pausaLista = new Promise<void>((resolve) => {
      liberar = resolve
    })

    const { estado } = montarApp({ pausaLista, falharLista: true, organizacoesIniciais: [] })
    expect(
      await screen.findByLabelText('Carregando colégios parceiros', {}, { timeout: 5000 }),
    ).toBeVisible()

    await act(async () => {
      liberar()
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao carregar lista.')
    estado.falharLista = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText('Nenhum colégio parceiro cadastrado.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /excluir|apagar|remover/i })).not.toBeInTheDocument()
  })

  it('CA1, CA2 e CA3: página do colégio mostra contatos com WhatsApp só quando há telefone, cria contato, lista dois locais (com selo Inativo) e não tem excluir', async () => {
    montarApp({ caminho: `/organizacoes/${ORG_ID}` })

    expect(await screen.findByRole('heading', { name: 'Colégio X' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /excluir|apagar|remover/i })).not.toBeInTheDocument()

    // Contatos: Ana tem telefone -> link WhatsApp válido; Bruno só tem e-mail -> sem botão WhatsApp.
    const secaoContatos = screen.getByRole('region', { name: 'Contatos' })
    const linkAna = within(secaoContatos).getByRole('link', { name: 'Abrir WhatsApp de Ana Diretora' })
    expect(linkAna).toHaveAttribute('href', 'https://wa.me/5521988881111')
    expect(linkAna).toHaveAttribute('target', '_blank')
    expect(linkAna).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(secaoContatos).queryByRole('link', { name: /Bruno Financeiro/i })).not.toBeInTheDocument()

    // Adicionar contato via POST /api/organizacoes/:id/contatos.
    fireEvent.click(within(secaoContatos).getByRole('button', { name: 'Novo contato' }))
    fireEvent.change(screen.getByLabelText('Nome do contato'), { target: { value: 'Carla Secretaria' } })
    fireEvent.change(screen.getByLabelText('Telefone'), { target: { value: '(21) 97777-0000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar contato' }))

    const linkCarla = await within(secaoContatos).findByRole('link', {
      name: 'Abrir WhatsApp de Carla Secretaria',
    })
    expect(linkCarla).toHaveAttribute('href', 'https://wa.me/5521977770000')

    // CA2: dois locais ligados aparecem, inclusive o inativo com selo "Inativo".
    const secaoLocais = screen.getByRole('region', { name: 'Locais ligados' })
    expect(await within(secaoLocais).findByText('Av. das Américas, 300')).toBeVisible()
    expect(within(secaoLocais).getByText('Rua Conde de Bonfim, 500')).toBeVisible()
    expect(within(secaoLocais).getByText('Inativo')).toBeVisible()
  })

  it('CA4: equipe não vê "Colégios parceiros" no menu e recebe acesso negado sem chamar /api/organizacoes ou /api/locais', async () => {
    const { fetchMock } = montarApp({ caminho: '/hoje', espaco: { papel: 'equipe' } })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Colégios parceiros' })).not.toBeInTheDocument()

    montarApp({ caminho: '/organizacoes', espaco: { papel: 'equipe' } })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/organizacoes'))).toHaveLength(0)

    montarApp({ caminho: `/organizacoes/${ORG_ID}`, espaco: { papel: 'equipe' } })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/locais'))).toHaveLength(0)
  })

  it('quando o bloco agenda está desligado, página do colégio funciona sem consultar /api/locais', async () => {
    const { fetchMock } = montarApp({
      caminho: `/organizacoes/${ORG_ID}`,
      espaco: { blocosLigados: ['nucleo', 'pessoas'] },
    })
    expect(await screen.findByRole('heading', { name: 'Colégio X' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Locais ligados' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/locais'))).toHaveLength(0)
  })
})
