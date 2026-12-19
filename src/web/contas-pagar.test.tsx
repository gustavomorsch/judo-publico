import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContaPagarDto, ListaContasPagarDto } from '@/lib/contas-pagar'
import type { CategoriaDto } from '@/lib/lancamentos'
import { BLOCOS } from '@/pacotes/tipos'
import TelaContasPagar from './contas-pagar'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

const ESPACO_DONO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

const CATEGORIAS_DEMO: CategoriaDto[] = [
  { id: 'cat-aluguel', nome: 'Aluguel', tipo: 'despesa', ativa: true, podeExcluir: false },
  { id: 'cat-federacao', nome: 'Federação', tipo: 'despesa', ativa: true, podeExcluir: false },
  { id: 'cat-receita', nome: 'Mensalidades', tipo: 'receita', ativa: true, podeExcluir: false },
]

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function criarContaDto(override: Partial<ContaPagarDto> = {}): ContaPagarDto {
  return {
    id: '019a0000-0000-7000-8000-000000002200',
    espacoId: ESPACO_DONO.id,
    favorecidoPessoaId: null,
    favorecidoOrganizacaoId: null,
    favorecidoTexto: 'Locador da sede',
    favorecidoNome: 'Locador da sede',
    categoriaId: 'cat-aluguel',
    categoriaTipo: 'despesa',
    categoriaNome: 'Aluguel',
    descricao: 'Aluguel da sede',
    valorCentavos: 150000,
    vencimento: '2026-06-05',
    recorrente: true,
    recorrenciaOrigemId: null,
    competencia: '2026-06-01',
    situacao: 'aberta',
    criadoEm: '2026-06-01T12:00:00.000Z',
    atualizadoEm: '2026-06-01T12:00:00.000Z',
    pagamento: null,
    ...override,
  }
}

function montarTela(espaco: EspacoUsuario = ESPACO_DONO) {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={cliente}>
      <TelaContasPagar espaco={espaco} />
    </QueryClientProvider>,
  )
}

function montarAppComRoteador(opcoes: { caminho: string; papel: 'dono' | 'equipe' }) {
  const espaco: EspacoUsuario = { ...ESPACO_DONO, papel: opcoes.papel }
  const chamadasContas: string[] = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Usuário Demo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco,
        membros: [{ nome: 'Usuário Demo', papel: opcoes.papel }],
        demoBlocos: false,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/teste/papeis') return json({ error: { code: 'NOT_FOUND' } }, 404)
    if (url === '/api/hoje') {
      return json({ data: '2026-06-15', fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] })
    }
    if (url.startsWith('/api/contas-pagar')) {
      chamadasContas.push(url)
      return json({
        contas: [],
        proximaPagina: null,
        hoje: '2026-06-15',
        ate: '2026-07-15',
        fuso: 'America/Sao_Paulo',
      } satisfies ListaContasPagarDto)
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [opcoes.caminho] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { chamadasContas }
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await fecharBancoLocal()
})

describe('TelaContasPagar (DIN.14)', () => {
  it('exibe estado de carregamento sem mostrar lista vazia', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    montarTela()
    expect(screen.getByLabelText('Carregando contas a pagar')).toBeVisible()
    expect(screen.queryByText(/Nenhuma conta/)).not.toBeInTheDocument()
  })

  it('exibe estado de erro sem aparecer como lista vazia e permite tentar de novo até estado vazio', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { message: 'Falha temporária no servidor.' } }, 500))
      .mockResolvedValueOnce(
        json({
          contas: [],
          proximaPagina: null,
          hoje: '2026-06-15',
          ate: '2026-07-15',
          fuso: 'America/Sao_Paulo',
        } satisfies ListaContasPagarDto),
      )
    vi.stubGlobal('fetch', fetchMock)

    montarTela()

    expect(await screen.findByText('Não foi possível carregar as contas a pagar')).toBeVisible()
    expect(screen.getByText('Falha temporária no servidor.')).toBeVisible()
    expect(screen.queryByText(/Nenhuma conta/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(
      await screen.findByText('Nenhuma conta vencida ou a vencer nos próximos 30 dias.'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cadastrar conta' })).toBeVisible()
  })

  it('CA1: ordena contas dos próximos 30 dias com as vencidas no topo em destaque', async () => {
    const lista: ListaContasPagarDto = {
      hoje: '2026-06-15',
      ate: '2026-07-15',
      fuso: 'America/Sao_Paulo',
      proximaPagina: null,
      contas: [
        criarContaDto({
          id: 'c-vencida-1',
          descricao: 'Aluguel da sede',
          vencimento: '2026-06-05',
          valorCentavos: 150000,
        }),
        criarContaDto({
          id: 'c-vencida-2',
          descricao: 'Luz da academia',
          vencimento: '2026-06-14',
          valorCentavos: 32000,
          recorrente: false,
        }),
        criarContaDto({
          id: 'c-hoje',
          descricao: 'Internet',
          vencimento: '2026-06-15',
          valorCentavos: 12000,
          recorrente: false,
        }),
        criarContaDto({
          id: 'c-futura',
          descricao: 'Federação',
          favorecidoOrganizacaoId: 'org-fed',
          favorecidoTexto: null,
          favorecidoNome: 'Federação de Judô do RJ',
          categoriaId: 'cat-federacao',
          categoriaNome: 'Federação',
          vencimento: '2026-06-25',
          valorCentavos: 25000,
          recorrente: false,
        }),
      ],
    }

    vi.stubGlobal('fetch', vi.fn(async () => json(lista)))
    montarTela()

    const regiaoVencidas = await screen.findByRole('region', { name: 'Contas vencidas' })
    const regiaoProximas = screen.getByRole('region', { name: 'A vencer nos próximos 30 dias' })

    expect(
      regiaoVencidas.compareDocumentPosition(regiaoProximas) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    expect(within(regiaoVencidas).getByText('Vencidas (2)')).toBeVisible()
    expect(within(regiaoVencidas).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Aluguel da sede',
      'Luz da academia',
    ])
    expect(within(regiaoVencidas).getByText('Vencida há 10 dias')).toBeVisible()
    expect(within(regiaoVencidas).getByText('Vencida há 1 dia')).toBeVisible()

    expect(within(regiaoProximas).getByText('A vencer nos próximos 30 dias (2)')).toBeVisible()
    expect(within(regiaoProximas).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Internet',
      'Federação',
    ])
    expect(within(regiaoProximas).getByText('Vence hoje')).toBeVisible()
    expect(within(regiaoProximas).getByText('Vence em 10 dias')).toBeVisible()
  })

  it('CA2: cria conta "Federação" escolhendo organização "Federação de Judô do RJ" e também suporta pessoa e texto livre', async () => {
    const payloadsEnviados: Array<{ url: string; body: Record<string, unknown> }> = []
    let resolverPost: ((r: Response) => void) | null = null

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      const metodo = init?.method ?? 'GET'
      if (url.startsWith('/api/contas-pagar') && metodo === 'GET') {
        return json({
          contas: [],
          proximaPagina: null,
          hoje: '2026-06-15',
          ate: '2026-07-15',
          fuso: 'America/Sao_Paulo',
        } satisfies ListaContasPagarDto)
      }
      if (url === '/api/categorias' && metodo === 'GET') {
        return json({ categorias: CATEGORIAS_DEMO, hoje: '2026-06-15' })
      }
      if (url === '/api/organizacoes' && metodo === 'GET') {
        return json({
          organizacoes: [
            { id: 'org-colegio', nome: 'Colégio X' },
            { id: 'org-fed', nome: 'Federação de Judô do RJ' },
          ],
        })
      }
      if (url.startsWith('/api/pessoas/lista') && metodo === 'GET') {
        return json({
          itens: [{ id: 'pes-1', nome: 'Lucas Exemplo' }],
        })
      }
      if (url === '/api/contas-pagar' && metodo === 'POST') {
        payloadsEnviados.push({ url, body: JSON.parse(String(init?.body)) })
        return new Promise<Response>((resolve) => {
          resolverPost = resolve
        })
      }
      return json({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    montarTela()
    await screen.findByText('Nenhuma conta vencida ou a vencer nos próximos 30 dias.')

    fireEvent.click(screen.getByRole('button', { name: 'Nova conta' }))
    expect(await screen.findByRole('option', { name: 'Federação de Judô do RJ' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Mensalidades' })).not.toBeInTheDocument()

    // Busca de organização filtra a lista.
    fireEvent.change(screen.getByLabelText('Buscar organização'), { target: { value: 'federacao' } })
    expect(screen.queryByRole('option', { name: 'Colégio X' })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Federação de Judô do RJ' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Federação' } })
    fireEvent.change(screen.getByLabelText('Selecionar organização'), { target: { value: 'org-fed' } })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'cat-federacao' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '250,00' } })
    fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '2026-06-25' } })

    const botaoSalvar = screen.getByRole('button', { name: 'Salvar conta' })
    // Clique duplo não grava duas vezes.
    fireEvent.click(botaoSalvar)
    fireEvent.click(botaoSalvar)

    await waitFor(() => expect(payloadsEnviados).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Salvando...' })).toBeDisabled()
    expect(payloadsEnviados[0]!.body).toEqual({
      descricao: 'Federação',
      favorecidoOrganizacaoId: 'org-fed',
      categoriaId: 'cat-federacao',
      valorCentavos: 25000,
      vencimento: '2026-06-25',
      recorrente: false,
    })

    resolverPost!(json({ conta: { id: 'conta-nova' } }, 201))
    expect(await screen.findByText('Conta salva.')).toBeVisible()

    // Abre novamente para provar criação por busca de pessoa e por texto livre.
    fireEvent.click(screen.getByRole('button', { name: 'Nova conta' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Pessoa' }))
    expect(await screen.findByRole('option', { name: 'Lucas Exemplo' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Buscar pessoa'), { target: { value: 'Lucas' } })
    fireEvent.change(screen.getByLabelText('Selecionar pessoa'), { target: { value: 'pes-1' } })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'cat-aluguel' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '2026-06-28' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar conta' }))

    await waitFor(() => expect(payloadsEnviados).toHaveLength(2))
    expect(payloadsEnviados[1]!.body).toEqual({
      favorecidoPessoaId: 'pes-1',
      categoriaId: 'cat-aluguel',
      valorCentavos: 10000,
      vencimento: '2026-06-28',
      recorrente: false,
    })
    resolverPost!(json({ conta: { id: 'conta-pessoa' } }, 201))
    expect(await screen.findByText('Conta salva.')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Nova conta' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Texto livre' }))
    fireEvent.change(screen.getByLabelText('Nome do favorecido'), { target: { value: 'Locador da sede' } })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'cat-aluguel' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '1500,00' } })
    fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '2026-06-30' } })
    fireEvent.click(screen.getByLabelText('Conta recorrente (repetir todo mês)'))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar conta' }))

    await waitFor(() => expect(payloadsEnviados).toHaveLength(3))
    expect(payloadsEnviados[2]!.body).toEqual({
      favorecidoTexto: 'Locador da sede',
      categoriaId: 'cat-aluguel',
      valorCentavos: 150000,
      vencimento: '2026-06-30',
      recorrente: true,
    })
    resolverPost!(json({ error: { message: 'Erro ao gravar.' } }, 500))
    expect(await screen.findByText('Erro ao gravar.')).toBeVisible()
    // Erro da API preserva o que foi digitado.
    expect(screen.getByLabelText('Nome do favorecido')).toHaveValue('Locador da sede')
  })

  it('mostra erro claro em 409 (pagamento parcial/repetido) sem marcar sucesso e conclui pagamento integral', async () => {
    const conta = criarContaDto({
      id: 'conta-aluguel',
      descricao: 'Aluguel da sede',
      valorCentavos: 150000,
      vencimento: '2026-06-20',
    })
    const pagamentosEnviados: Array<Record<string, unknown>> = []
    let situacaoAtual: 'aberta' | 'paga' = 'aberta'

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const metodo = init?.method ?? 'GET'
        if (url.startsWith('/api/contas-pagar') && metodo === 'GET') {
          return json({
            contas: situacaoAtual === 'aberta' ? [conta] : [],
            proximaPagina: null,
            hoje: '2026-06-15',
            ate: '2026-07-15',
            fuso: 'America/Sao_Paulo',
          } satisfies ListaContasPagarDto)
        }
        if (url === '/api/contas-pagar/conta-aluguel/pagamentos' && metodo === 'POST') {
          const corpo = JSON.parse(String(init?.body)) as Record<string, unknown>
          pagamentosEnviados.push(corpo)
          if (corpo.valorCentavos !== 150000) {
            return json({ error: { code: 'CONFLICT', message: 'Informe o valor integral da conta.' } }, 409)
          }
          situacaoAtual = 'paga'
          return json({ pagamento: { id: 'pag-1' } }, 201)
        }
        return json({}, 404)
      }),
    )

    montarTela()
    expect(await screen.findByText('Aluguel da sede')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Marcar como paga: Aluguel da sede' }))
    const campoValor = screen.getByLabelText('Valor pago (R$)')
    expect(campoValor).toHaveValue('1500,00')

    // Tentativa parcial -> 409 exibido como erro, formulário preservado e nada de sucesso.
    fireEvent.change(campoValor, { target: { value: '500,00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))

    expect(await screen.findByText('Informe o valor integral da conta.')).toBeVisible()
    expect(screen.queryByText('Pagamento registrado.')).not.toBeInTheDocument()
    expect(campoValor).toHaveValue('500,00')

    // Corrige para valor integral e confirma.
    fireEvent.change(campoValor, { target: { value: '1500,00' } })
    fireEvent.change(screen.getByLabelText('Forma de pagamento'), { target: { value: 'transferencia' } })
    fireEvent.change(screen.getByLabelText('Data do pagamento'), { target: { value: '2026-06-14' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))

    expect(await screen.findByText('Pagamento registrado.')).toBeVisible()
    expect(pagamentosEnviados[1]).toEqual({
      valorCentavos: 150000,
      forma: 'transferencia',
      pagoEm: '2026-06-14T12:00:00-03:00',
    })
  })

  it('resiste ao pior caso de dados (nome longo sem espaços, valor alto, data antiga e paginação)', async () => {
    const nomeLongo = 'FornecedorInternacionalDeEquipamentosEsportivosSemEspacosParaQuebraDeLinha'.repeat(2)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          hoje: '2026-06-15',
          ate: '2026-07-15',
          fuso: 'America/Sao_Paulo',
          proximaPagina: 1,
          contas: [
            criarContaDto({
              id: 'conta-pior',
              descricao: null,
              favorecidoTexto: nomeLongo,
              favorecidoNome: nomeLongo,
              valorCentavos: 100_000_000,
              vencimento: '2020-01-10',
              recorrente: false,
            }),
          ],
        } satisfies ListaContasPagarDto),
      ),
    )

    montarTela()
    expect(await screen.findByRole('heading', { level: 3, name: nomeLongo })).toBeVisible()
    expect(screen.getByText('R$ 1.000.000,00')).toBeVisible()
    expect(screen.getByText('Vencimento: 10/01/2020')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeVisible()
    expect(document.body.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b/)
  })

  it('CA4: dono vê o menu "Contas a pagar" e equipe não vê o menu nem chama /api/contas-pagar ao abrir /contas', async () => {
    const { chamadasContas: chamadasDono } = montarAppComRoteador({ caminho: '/hoje', papel: 'dono' })
    const navDono = await screen.findByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navDono).getByRole('link', { name: 'Contas a pagar' })).toHaveAttribute('href', '/contas')
    expect(chamadasDono).toHaveLength(0)

    vi.restoreAllMocks()
    await fecharBancoLocal()
    document.body.innerHTML = ''

    const { chamadasContas: chamadasEquipe } = montarAppComRoteador({ caminho: '/contas', papel: 'equipe' })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    const navEquipe = screen.getByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navEquipe).queryByRole('link', { name: 'Contas a pagar' })).not.toBeInTheDocument()
    expect(chamadasEquipe).toHaveLength(0)
  })
})
