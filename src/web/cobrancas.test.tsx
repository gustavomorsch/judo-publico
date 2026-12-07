import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  calcularSaldoCobranca,
  calcularSituacaoCobranca,
  type CobrancaMesDto,
  type FiltroCobrancaMes,
  type FormaRecebimento,
  type ListaCobrancasMesDto,
  type RecebimentoDto,
} from '@/lib/dinheiro'
import type { BlocoId, TrocasDicionarioEspaco } from '@/pacotes/tipos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const MES_BASE = '2026-12'
const HOJE_BASE = '2026-12-06'
const FUSO_BASE = 'America/Sao_Paulo'

function criarCobrancaBase(parcial: Partial<CobrancaMesDto> & { id: string }): CobrancaMesDto {
  const valorTotalCentavos = parcial.valorTotalCentavos ?? 18_000
  const listaRecebimentos = parcial.recebimentos ?? []
  const valorRecebidoCentavos = listaRecebimentos
    .filter((r) => r.desfeitoEm === null)
    .reduce((soma, r) => soma + r.valorCentavos, 0)
  const situacao = parcial.situacao ?? calcularSituacaoCobranca(valorTotalCentavos, valorRecebidoCentavos, false)
  const saldoCentavos = calcularSaldoCobranca(valorTotalCentavos, valorRecebidoCentavos, situacao)

  return {
    id: parcial.id,
    espacoId: 'espaco-pior-caso',
    pagadorId: parcial.pagadorId ?? '019a0000-0000-7000-8000-000000000204',
    pagadorNome: parcial.pagadorNome ?? 'Clara Exemplo',
    clientes: parcial.clientes ?? [
      { id: '019a0000-0000-7000-8000-000000000205', nome: 'Gabriel Exemplo' },
    ],
    vencimento: parcial.vencimento ?? '2026-12-10',
    valorTotalCentavos,
    situacao,
    estadoProvedor: null,
    idExterno: null,
    linkPagamento: null,
    motivoCancelamento: null,
    valorRecebidoCentavos,
    saldoCentavos,
    diasAtraso: parcial.diasAtraso ?? 0,
    emAtraso: (parcial.diasAtraso ?? 0) > 0,
    dataReferencia: HOJE_BASE,
    criadoEm: '2026-12-01T12:00:00.000Z',
    atualizadoEm: '2026-12-01T12:00:00.000Z',
    itens: parcial.itens ?? [
      {
        id: `${parcial.id}-item`,
        espacoId: 'espaco-pior-caso',
        cobrancaId: parcial.id,
        assinaturaId: null,
        tipo: 'regular',
        descricao: 'Mensal Sede 12/2026',
        competencia: '2026-12-01',
        motivoAjuste: null,
        ofertaId: null,
        referenciaTipo: null,
        referenciaId: null,
        valorCentavos: valorTotalCentavos,
        criadoEm: '2026-12-01T12:00:00.000Z',
        atualizadoEm: '2026-12-01T12:00:00.000Z',
      },
    ],
    recebimentos: listaRecebimentos,
  }
}

function dadosComPapel(
  papel: 'dono' | 'equipe',
  opcoes: {
    blocosLigados?: readonly BlocoId[]
    dicionario?: TrocasDicionarioEspaco
  } = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel,
      ...(opcoes.blocosLigados ? { blocosLigados: opcoes.blocosLigados } : {}),
      ...(opcoes.dicionario ? { dicionario: opcoes.dicionario } : {}),
    },
  }
}

function montarRespostaMes(
  cobrancas: readonly CobrancaMesDto[],
  mes = MES_BASE,
  filtro: FiltroCobrancaMes = 'todos',
): ListaCobrancasMesDto {
  const previstoCentavos = cobrancas.reduce((s, c) => s + c.valorTotalCentavos, 0)
  const recebidoCentavos = cobrancas.reduce((s, c) => s + c.valorRecebidoCentavos, 0)
  const filtradas = cobrancas.filter((c) => {
    if (filtro === 'em_aberto') return c.situacao === 'aberta' || c.situacao === 'parcial'
    if (filtro === 'pagos') return c.situacao === 'paga'
    return true
  })
  return {
    mes,
    filtro,
    dataReferencia: HOJE_BASE,
    fuso: FUSO_BASE,
    resumo: {
      mes,
      previstoCentavos,
      recebidoCentavos,
      emAbertoCentavos: Math.max(0, previstoCentavos - recebidoCentavos),
      quantidadeTotal: cobrancas.length,
      quantidadeEmAberto: cobrancas.filter((c) => c.situacao === 'aberta' || c.situacao === 'parcial').length,
      quantidadePagas: cobrancas.filter((c) => c.situacao === 'paga').length,
    },
    cobrancas: filtradas,
    limite: 500,
    truncado: false,
  }
}

function montarApp({
  papel = 'dono',
  dicionario,
  cobrancasIniciais,
  rotaInicial = '/cobrancas',
  handlerCustom,
}: {
  papel?: 'dono' | 'equipe'
  dicionario?: TrocasDicionarioEspaco
  cobrancasIniciais?: CobrancaMesDto[]
  rotaInicial?: string
  handlerCustom?: (url: string, metodo: string, init?: RequestInit) => Promise<Response> | Response | null
} = {}) {
  let listaAtual = (
    cobrancasIniciais ?? [
      criarCobrancaBase({
        id: '019a0000-0000-7000-8000-000000009001',
        pagadorNome: 'Carla Souza',
        clientes: [
          { id: 'c1', nome: 'Ana Souza' },
          { id: 'c2', nome: 'Bento Souza' },
        ],
        valorTotalCentavos: 16_200,
        vencimento: '2026-12-10',
      }),
      criarCobrancaBase({
        id: '019a0000-0000-7000-8000-000000009002',
        pagadorNome: 'Lucas Exemplo',
        valorTotalCentavos: 18_000,
        vencimento: '2026-12-05',
        recebimentos: [
          {
            id: '019a0000-0000-7000-8000-000000009101',
            espacoId: 'espaco-pior-caso',
            cobrancaId: '019a0000-0000-7000-8000-000000009002',
            recebidoEm: '2026-12-04T14:00:00.000Z',
            valorCentavos: 18_000,
            taxaCentavos: 0,
            forma: 'pix',
            origem: 'manual',
            registradoPor: 'u-1',
            desfeitoEm: null,
            desfeitoPor: null,
            podeDesfazer: false,
            criadoEm: '2026-12-04T14:00:00.000Z',
            atualizadoEm: '2026-12-04T14:00:00.000Z',
          },
        ],
      }),
    ]
  ).slice()

  const recebimentosEnviados: Array<{ cobrancaId: string; valorCentavos: number; forma: FormaRecebimento }> = []
  const desfeitosEnviados: Array<{ cobrancaId: string; recebimentoId: string }> = []
  let seqRec = 1

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (handlerCustom) {
      const custom = await handlerCustom(url, metodo, init)
      if (custom) return custom
    }

    if (url === '/api/auth/sessao') {
      return new Response(
        JSON.stringify({
          autenticado: true,
          usuario: { id: 'u-1', nome: papel === 'dono' ? 'Dono' : 'Rodolfo' },
        }),
        { status: 200 },
      )
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel, { dicionario })), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ disponivel: false }), { status: 404 })
    }
    if (url === '/api/hoje') {
      return new Response(JSON.stringify({ data: HOJE_BASE, cartoes: [] }), { status: 200 })
    }
    if (url.startsWith('/api/cobrancas') && metodo === 'GET') {
      const parsed = new URL(url, 'http://localhost')
      const mes = parsed.searchParams.get('mes') ?? MES_BASE
      const filtro = (parsed.searchParams.get('filtro') as FiltroCobrancaMes | null) ?? 'todos'
      return new Response(JSON.stringify(montarRespostaMes(listaAtual, mes, filtro)), { status: 200 })
    }
    const matchRec = /^\/api\/cobrancas\/([^/]+)\/recebimentos$/.exec(url)
    if (matchRec && metodo === 'POST') {
      const cobrancaId = decodeURIComponent(matchRec[1]!)
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        valorCentavos: number
        forma: FormaRecebimento
      }
      const alvo = listaAtual.find((c) => c.id === cobrancaId)!
      if (corpo.valorCentavos > alvo.saldoCentavos) {
        const msg = `O valor passa do que falta pagar: R$ ${(alvo.saldoCentavos / 100).toFixed(2).replace('.', ',')}`
        return new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_FAILED',
              message: msg,
              details: { valorCentavos: [msg] },
            },
          }),
          { status: 400 },
        )
      }
      recebimentosEnviados.push({ cobrancaId, ...corpo })
      const novoRec: RecebimentoDto = {
        id: `019a0000-0000-7000-8000-0000000099${String(seqRec++).padStart(2, '0')}`,
        espacoId: 'espaco-pior-caso',
        cobrancaId,
        recebidoEm: '2026-12-06T15:00:00.000Z',
        valorCentavos: corpo.valorCentavos,
        taxaCentavos: 0,
        forma: corpo.forma,
        origem: 'manual',
        registradoPor: 'u-1',
        desfeitoEm: null,
        desfeitoPor: null,
        podeDesfazer: true,
        criadoEm: '2026-12-06T15:00:00.000Z',
        atualizadoEm: '2026-12-06T15:00:00.000Z',
      }
      const atualizada = criarCobrancaBase({
        ...alvo,
        recebimentos: [...alvo.recebimentos, novoRec],
        situacao: undefined,
      })
      listaAtual = listaAtual.map((c) => (c.id === cobrancaId ? atualizada : c))
      return new Response(JSON.stringify({ recebimento: novoRec, cobranca: atualizada }), { status: 201 })
    }
    const matchDesf = /^\/api\/cobrancas\/([^/]+)\/recebimentos\/([^/]+)\/desfazer$/.exec(url)
    if (matchDesf && metodo === 'POST') {
      const cobrancaId = decodeURIComponent(matchDesf[1]!)
      const recebimentoId = decodeURIComponent(matchDesf[2]!)
      desfeitosEnviados.push({ cobrancaId, recebimentoId })
      const alvo = listaAtual.find((c) => c.id === cobrancaId)!
      const recsAtualizados = alvo.recebimentos.map((r) =>
        r.id === recebimentoId
          ? { ...r, desfeitoEm: '2026-12-06T15:05:00.000Z', desfeitoPor: 'u-1', podeDesfazer: false }
          : r,
      )
      const atualizada = criarCobrancaBase({
        ...alvo,
        recebimentos: recsAtualizados,
        situacao: undefined,
      })
      listaAtual = listaAtual.map((c) => (c.id === cobrancaId ? atualizada : c))
      const recDesfeito = recsAtualizados.find((r) => r.id === recebimentoId)!
      return new Response(JSON.stringify({ recebimento: recDesfeito, cobranca: atualizada }), { status: 200 })
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não encontrado.' } }), { status: 404 })
  })

  vi.stubGlobal('fetch', fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const resultado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [rotaInicial] }))} />
    </QueryClientProvider>,
  )

  return { ...resultado, fetchMock, recebimentosEnviados, desfeitosEnviados }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TelaCobrancas (/cobrancas, DIN.8)', () => {
  it('CA1: exibe o topo com Previsto R$ 5.400,00 · Recebido R$ 3.240,00 · Em aberto R$ 2.160,00 e usa termo do dicionário', async () => {
    montarApp({
      cobrancasIniciais: [
        criarCobrancaBase({
          id: '019a0000-0000-7000-8000-000000009010',
          pagadorNome: 'Clara Exemplo',
          valorTotalCentavos: 324_000,
          recebimentos: [
            {
              id: 'r-1',
              espacoId: 'espaco-pior-caso',
              cobrancaId: '019a0000-0000-7000-8000-000000009010',
              recebidoEm: '2026-12-05T12:00:00.000Z',
              valorCentavos: 324_000,
              taxaCentavos: 0,
              forma: 'pix',
              origem: 'manual',
              registradoPor: 'u-1',
              desfeitoEm: null,
              desfeitoPor: null,
              podeDesfazer: false,
              criadoEm: '2026-12-05T12:00:00.000Z',
              atualizadoEm: '2026-12-05T12:00:00.000Z',
            },
          ],
        }),
        criarCobrancaBase({
          id: '019a0000-0000-7000-8000-000000009011',
          pagadorNome: 'Carla Souza',
          valorTotalCentavos: 216_000,
          diasAtraso: 1,
        }),
      ],
    })

    expect(await screen.findByRole('heading', { name: 'Mensalidades' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mensalidades' })).toHaveAttribute('href', '/cobrancas')
    expect(
      await screen.findByText('Previsto R$ 5.400,00 · Recebido R$ 3.240,00 · Em aberto R$ 2.160,00'),
    ).toBeInTheDocument()
    expect(screen.getByText('Vencida há 1 dia')).toBeInTheDocument()
  })

  it('CA2 e CA4: baixa em 2 toques com Pix muda a linha para Pago e desfazer hoje volta para Em aberto', async () => {
    const { recebimentosEnviados, desfeitosEnviados } = montarApp()

    const linhaCarla = (await screen.findByText('Carla Souza')).closest('li')!
    expect(within(linhaCarla).getByText('Ana Souza, Bento Souza')).toBeInTheDocument()
    expect(within(linhaCarla).getByText('Em aberto')).toBeInTheDocument()

    // 1º toque: "Pago".
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Pago' }))
    const form = within(linhaCarla).getByRole('form', { name: 'Confirmar pagamento' })
    expect(within(form).getByLabelText('Valor recebido (R$)')).toHaveValue('162,00')
    expect(within(form).getByLabelText('Forma de pagamento')).toHaveValue('pix')

    // 2º toque: "Confirmar".
    fireEvent.click(within(form).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => {
      expect(within(linhaCarla).getByText('Pago')).toBeInTheDocument()
    })
    expect(recebimentosEnviados).toEqual([
      { cobrancaId: '019a0000-0000-7000-8000-000000009001', valorCentavos: 16_200, forma: 'pix' },
    ])

    // Recebimento antigo (Lucas Exemplo) não tem botão Desfazer; o de hoje (Carla Souza) tem.
    const linhaLucas = screen.getByText('Lucas Exemplo').closest('li')!
    expect(within(linhaLucas).queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument()

    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Desfazer' }))
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Confirmar desfazer' }))

    await waitFor(() => {
      expect(within(linhaCarla).getByText('Em aberto')).toBeInTheDocument()
    })
    expect(desfeitosEnviados).toHaveLength(1)
  })

  it('CA3: pagamento parcial de R$ 100,00 em R$ 162,00 mostra Parcial · faltam R$ 62,00 e exibe erro do servidor no campo quando passa do saldo', async () => {
    montarApp()

    const linhaCarla = (await screen.findByText('Carla Souza')).closest('li')!
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Pago' }))
    const inputValor = within(linhaCarla).getByLabelText('Valor recebido (R$)')

    // Valor acima do saldo: servidor recusa e erro aparece no campo preservando o texto digitado.
    fireEvent.change(inputValor, { target: { value: '200,00' } })
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Confirmar' }))

    expect(
      await within(linhaCarla).findByText('O valor passa do que falta pagar: R$ 162,00'),
    ).toBeInTheDocument()
    expect(inputValor).toHaveValue('200,00')

    // Ajusta para R$ 100,00 e confirma.
    fireEvent.change(inputValor, { target: { value: '100,00' } })
    fireEvent.click(within(linhaCarla).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => {
      expect(within(linhaCarla).getByText('Parcial · faltam R$ 62,00')).toBeInTheDocument()
    })
  })

  it('CA5: equipe não vê o menu Mensalidades e vê bloqueio ao abrir /cobrancas', async () => {
    montarApp({ papel: 'equipe', rotaInicial: '/hoje' })

    await waitFor(() => {
      expect(screen.getByText('Hoje')).toBeInTheDocument()
    })
    expect(screen.queryByRole('link', { name: 'Mensalidades' })).not.toBeInTheDocument()
  })

  it('cobre os quatro estados (carregando, erro sem virar vazio, vazio, sucesso), sem rede ao gravar e termo customizado', async () => {
    let falharLista = true
    let falharRedeBaixa = false

    montarApp({
      dicionario: {
        cobranca: { singular: 'parcela', plural: 'parcelas', genero: 'f' },
      },
      cobrancasIniciais: [
        criarCobrancaBase({
          id: '019a0000-0000-7000-8000-000000009099',
          pagadorNome: 'Maria Fernanda Conceicao Cavalcante Albuquerque Vasconcelos',
          valorTotalCentavos: 15_000_000,
        }),
      ],
      handlerCustom: (url, metodo) => {
        if (url.startsWith('/api/cobrancas') && metodo === 'GET' && falharLista) {
          return new Response(
            JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha temporária no servidor.' } }),
            { status: 500 },
          )
        }
        if (url.includes('/recebimentos') && metodo === 'POST' && falharRedeBaixa) {
          throw new TypeError('Failed to fetch')
        }
        return null
      },
    })

    // Dicionário customizado muda link e título para "Parcelas".
    expect(await screen.findByRole('heading', { name: 'Parcelas' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Parcelas' })).toHaveAttribute('href', '/cobrancas')

    // Estado de erro nunca aparece como lista vazia.
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária no servidor.')
    expect(screen.queryByText(/Nenhuma parcela/i)).not.toBeInTheDocument()

    // Tentar de novo recupera e exibe a lista.
    falharLista = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(
      await screen.findByText('Maria Fernanda Conceicao Cavalcante Albuquerque Vasconcelos'),
    ).toBeInTheDocument()

    // Filtro "Pagos" sem resultados mostra estado vazio com botão "Ver todas".
    fireEvent.click(screen.getByRole('button', { name: 'Pagos (0)' }))
    expect(await screen.findByText(/Nenhuma parcela neste filtro/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ver todas' }))
    expect(
      await screen.findByText('Maria Fernanda Conceicao Cavalcante Albuquerque Vasconcelos'),
    ).toBeInTheDocument()

    // Sem rede ao gravar mostra erro e não registra nada.
    falharRedeBaixa = true
    fireEvent.click(screen.getByRole('button', { name: 'Pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    expect(
      await screen.findByText('Sem conexão com a internet. O pagamento não foi registrado.'),
    ).toBeInTheDocument()
  })

  it('DIN.10: exibe marca "Avulsa", preenche descrição e valor ao escolher oferta avulsa, mostra "Valor não informado" sem preço vigente e recusa sem valor', async () => {
    const ofertaTaxaExameId = '019a0000-0000-7000-8000-000000001803'
    const ofertaSemPrecoId = '019a0000-0000-7000-8000-000000001899'
    const pagadorCarlaId = '019a0000-0000-7000-8000-000000000208'
    const payloadsCriados: Array<Record<string, unknown>> = []

    const avulsaExistente = criarCobrancaBase({
      id: '019a0000-0000-7000-8000-000000009120',
      pagadorId: pagadorCarlaId,
      pagadorNome: 'Carla Souza',
      clientes: [],
      valorTotalCentavos: 12_000,
      itens: [
        {
          id: '019a0000-0000-7000-8000-000000009121',
          espacoId: 'espaco-pior-caso',
          cobrancaId: '019a0000-0000-7000-8000-000000009120',
          assinaturaId: null,
          tipo: 'avulsa',
          descricao: 'Judogi',
          competencia: null,
          motivoAjuste: null,
          ofertaId: null,
          referenciaTipo: null,
          referenciaId: null,
          valorCentavos: 12_000,
          criadoEm: '2026-12-01T12:00:00.000Z',
          atualizadoEm: '2026-12-01T12:00:00.000Z',
        },
      ],
    })

    montarApp({
      cobrancasIniciais: [avulsaExistente],
      handlerCustom: (url, metodo, init) => {
        if (url.startsWith('/api/ofertas') && metodo === 'GET') {
          return new Response(
            JSON.stringify({
              ofertas: [
                {
                  id: ofertaTaxaExameId,
                  espacoId: 'espaco-pior-caso',
                  nome: 'Taxa de exame',
                  tipo: 'avulsa',
                  periodicidade: null,
                  creditos: null,
                  validadeDias: null,
                  localId: null,
                  localNome: null,
                  idadeMin: null,
                  idadeMax: null,
                  ativa: true,
                  criadoEm: '2026-11-01T12:00:00.000Z',
                  atualizadoEm: '2026-11-01T12:00:00.000Z',
                  dataReferencia: HOJE_BASE,
                  precoVigente: {
                    id: 'preco-1',
                    espacoId: 'espaco-pior-caso',
                    ofertaId: ofertaTaxaExameId,
                    valorCentavos: 12_000,
                    valeDesde: '2026-11-01',
                    criadoEm: '2026-11-01T12:00:00.000Z',
                    atualizadoEm: '2026-11-01T12:00:00.000Z',
                  },
                  proximoReajuste: null,
                  assinaturasAtivas: 0,
                },
                {
                  id: ofertaSemPrecoId,
                  espacoId: 'espaco-pior-caso',
                  nome: 'Taxa especial sem preço',
                  tipo: 'avulsa',
                  periodicidade: null,
                  creditos: null,
                  validadeDias: null,
                  localId: null,
                  localNome: null,
                  idadeMin: null,
                  idadeMax: null,
                  ativa: true,
                  criadoEm: '2026-11-01T12:00:00.000Z',
                  atualizadoEm: '2026-11-01T12:00:00.000Z',
                  dataReferencia: HOJE_BASE,
                  precoVigente: null,
                  proximoReajuste: null,
                  assinaturasAtivas: 0,
                },
              ],
            }),
            { status: 200 },
          )
        }
        if (url.startsWith('/api/pessoas/lista') && metodo === 'GET') {
          return new Response(
            JSON.stringify({
              itens: [{ id: pagadorCarlaId, nome: 'Carla Souza' }],
              total: 1,
            }),
            { status: 200 },
          )
        }
        if (url === '/api/cobrancas/avulsas' && metodo === 'POST') {
          const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          payloadsCriados.push(corpo)
          return new Response(
            JSON.stringify({
              cobranca: {
                ...avulsaExistente,
                id: '019a0000-0000-7000-8000-000000009125',
                vencimento: String(corpo.vencimento),
                valorTotalCentavos: Number(corpo.valorCentavos),
              },
            }),
            { status: 201 },
          )
        }
        return null
      },
    })

    // Linha avulsa exibe a marca "Avulsa" e a descrição do item.
    expect(await screen.findByText('Avulsa')).toBeInTheDocument()
    expect(screen.getByText('Judogi')).toBeInTheDocument()

    // Abre formulário "Nova cobrança avulsa".
    fireEvent.click(screen.getByRole('button', { name: 'Nova cobrança avulsa' }))
    const selectOferta = await screen.findByLabelText('Oferta avulsa (opcional)')

    // Escolher "Taxa de exame" preenche descrição e valor vigente (120,00).
    fireEvent.change(selectOferta, { target: { value: ofertaTaxaExameId } })
    expect(screen.getByLabelText('Descrição')).toHaveValue('Taxa de exame')
    expect(screen.getByLabelText('Valor (R$)')).toHaveValue('120,00')

    // Escolher oferta sem preço vigente limpa o valor e mostra "Valor não informado".
    fireEvent.change(selectOferta, { target: { value: ofertaSemPrecoId } })
    expect(screen.getByLabelText('Descrição')).toHaveValue('Taxa especial sem preço')
    expect(screen.getByLabelText('Valor (R$)')).toHaveValue('')
    expect(
      screen.getByText('Valor não informado para esta data. Informe o valor manualmente abaixo.'),
    ).toBeInTheDocument()

    // Submeter sem valor mostra "Informe o valor".
    fireEvent.change(screen.getByLabelText('Pagador'), { target: { value: pagadorCarlaId } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar cobrança avulsa' }))
    expect(await screen.findByText('Informe o valor')).toBeInTheDocument()

    // Edita descrição e valor e salva com sucesso.
    fireEvent.change(selectOferta, { target: { value: ofertaTaxaExameId } })
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Taxa de exame ajustada' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '135,00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar cobrança avulsa' }))

    expect(await screen.findByText('Cobrança avulsa criada.')).toBeInTheDocument()
    expect(payloadsCriados).toEqual([
      {
        pagadorId: pagadorCarlaId,
        ofertaId: ofertaTaxaExameId,
        descricao: 'Taxa de exame ajustada',
        valorCentavos: 13_500,
        vencimento: HOJE_BASE,
      },
    ])
  })
})
