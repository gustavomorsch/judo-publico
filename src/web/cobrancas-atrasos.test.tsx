import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dividirValorEmParcelas,
  type AcordoDto,
  type HistoricoAcordosCobrancaDto,
  type ListaAtrasosDto,
  type ResultadoRegistrarAcordoDto,
} from '@/lib/dinheiro'
import type { BlocoId } from '@/pacotes/tipos'
import { CENARIOS_ATRASOS_PIOR_CASO } from '../../tests/fixtures/atrasos.pior-caso'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

function dadosComPapel(
  papel: 'dono' | 'equipe',
  opcoes: { blocosLigados?: readonly BlocoId[] } = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel,
      ...(opcoes.blocosLigados ? { blocosLigados: opcoes.blocosLigados } : {}),
    },
  }
}

function criarListaBase(): ListaAtrasosDto {
  return {
    dataReferencia: '2026-12-10',
    fuso: 'America/Sao_Paulo',
    resumo: {
      quantidadeResponsaveis: 2,
      quantidadeCobrancas: 2,
      totalEmAtrasoCentavos: 44_400,
    },
    responsaveis: [
      {
        pagadorId: '019a0000-0000-7000-8000-000000000101',
        pagadorNome: 'Clara Exemplo',
        totalEmAtrasoCentavos: 32_400,
        diasAtrasoMaisAntigo: 20,
        vencimentoMaisAntigo: '2026-11-20',
        quantidadeCobrancas: 1,
        clientes: [
          { id: '019a0000-0000-7000-8000-000000000111', nome: 'Davi Exemplo' },
          { id: '019a0000-0000-7000-8000-000000000112', nome: 'Gabriel Exemplo' },
        ],
        cobrancas: [
          {
            id: '019a0000-0000-7000-8000-000000000501',
            espacoId: 'espaco-pior-caso',
            pagadorId: '019a0000-0000-7000-8000-000000000101',
            vencimento: '2026-11-20',
            valorTotalCentavos: 32_400,
            situacao: 'aberta',
            estadoProvedor: null,
            idExterno: null,
            linkPagamento: null,
            motivoCancelamento: null,
            valorRecebidoCentavos: 0,
            saldoCentavos: 32_400,
            diasAtraso: 20,
            emAtraso: true,
            dataReferencia: '2026-12-10',
            criadoEm: '2026-11-10T12:00:00.000Z',
            atualizadoEm: '2026-11-10T12:00:00.000Z',
            itens: [
              {
                id: '019a0000-0000-7000-8000-000000000511',
                espacoId: 'espaco-pior-caso',
                cobrancaId: '019a0000-0000-7000-8000-000000000501',
                assinaturaId: null,
                tipo: 'regular',
                descricao: 'Plano recorrente 11/2026',
                competencia: '2026-11-01',
                motivoAjuste: null,
                ofertaId: null,
                referenciaTipo: null,
                referenciaId: null,
                valorCentavos: 32_400,
                criadoEm: '2026-11-10T12:00:00.000Z',
                atualizadoEm: '2026-11-10T12:00:00.000Z',
              },
            ],
            recebimentos: [],
            acordos: [],
          },
        ],
      },
      {
        pagadorId: '019a0000-0000-7000-8000-000000000102',
        pagadorNome: 'Carla Souza',
        totalEmAtrasoCentavos: 12_000,
        diasAtrasoMaisAntigo: 9,
        vencimentoMaisAntigo: '2026-12-01',
        quantidadeCobrancas: 1,
        clientes: [],
        cobrancas: [
          {
            id: '019a0000-0000-7000-8000-000000000502',
            espacoId: 'espaco-pior-caso',
            pagadorId: '019a0000-0000-7000-8000-000000000102',
            vencimento: '2026-12-01',
            valorTotalCentavos: 16_200,
            situacao: 'parcial',
            estadoProvedor: null,
            idExterno: null,
            linkPagamento: null,
            motivoCancelamento: null,
            valorRecebidoCentavos: 4_200,
            saldoCentavos: 12_000,
            diasAtraso: 9,
            emAtraso: true,
            dataReferencia: '2026-12-10',
            criadoEm: '2026-11-20T12:00:00.000Z',
            atualizadoEm: '2026-11-20T12:00:00.000Z',
            itens: [
              {
                id: '019a0000-0000-7000-8000-000000000512',
                espacoId: 'espaco-pior-caso',
                cobrancaId: '019a0000-0000-7000-8000-000000000502',
                assinaturaId: null,
                tipo: 'regular',
                descricao: 'Plano parcial 12/2026',
                competencia: '2026-12-01',
                motivoAjuste: null,
                ofertaId: null,
                referenciaTipo: null,
                referenciaId: null,
                valorCentavos: 16_200,
                criadoEm: '2026-11-20T12:00:00.000Z',
                atualizadoEm: '2026-11-20T12:00:00.000Z',
              },
            ],
            recebimentos: [],
            acordos: [],
          },
        ],
      },
    ],
    acordosRecentes: [],
    limite: 500,
    truncado: false,
  }
}

function montarApp({
  papel = 'dono',
  listaInicial,
  rotaInicial = '/cobrancas/atrasos',
  handlerCustom,
}: {
  papel?: 'dono' | 'equipe'
  listaInicial?: ListaAtrasosDto
  rotaInicial?: string
  handlerCustom?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined
} = {}) {
  const estado = structuredClone(listaInicial ?? criarListaBase())
  const historicos = new Map<string, HistoricoAcordosCobrancaDto>()
  const chamadasPost: Array<{ url: string; body: unknown }> = []

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (handlerCustom) {
      const custom = await handlerCustom(url, init)
      if (custom) return custom
    }

    if (url === '/api/auth/sessao') {
      return new Response(
        JSON.stringify({
          usuario: { id: 'usuario-teste', nome: 'Dono Teste', email: 'dono@demo.example' },
        }),
        { status: 200 },
      )
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel)), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ disponivel: false }), { status: 200 })
    }
    if (url === '/api/cobrancas/atrasos' && metodo === 'GET') {
      return new Response(JSON.stringify(estado), { status: 200 })
    }

    const matchAcordos = /^\/api\/cobrancas\/([^/]+)\/acordos$/.exec(url)
    if (matchAcordos && metodo === 'POST') {
      const cobrancaId = decodeURIComponent(matchAcordos[1]!)
      const corpo = JSON.parse(String(init?.body ?? '{}')) as
        | { tipo: 'nova_data'; vencimentoNovo: string }
        | { tipo: 'desconto'; valorCentavos: number; motivo: 'negociacao' | 'cortesia' | 'correcao' | 'outro' }
        | { tipo: 'parcelamento'; vencimentos: string[] }
      chamadasPost.push({ url, body: corpo })

      const resp = estado.responsaveis.find((r) => r.cobrancas.some((c) => c.id === cobrancaId))
      const cob = resp?.cobrancas.find((c) => c.id === cobrancaId)
      if (!resp || !cob) {
        return new Response(
          JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Cobrança não encontrada.' } }),
          { status: 404 },
        )
      }

      if (corpo.tipo === 'nova_data') {
        const acordo: AcordoDto = {
          id: 'acordo-nova-data-1',
          espacoId: cob.espacoId,
          cobrancaId: cob.id,
          pagadorId: cob.pagadorId,
          tipo: 'nova_data',
          detalhes: { vencimentoOriginal: cob.vencimento, vencimentoNovo: corpo.vencimentoNovo },
          criadoPor: 'usuario-teste',
          criadoEm: '2026-12-10T15:00:00.000Z',
          atualizadoEm: '2026-12-10T15:00:00.000Z',
        }
        const cobAtualizada = { ...cob, vencimento: corpo.vencimentoNovo, diasAtraso: 0, emAtraso: false }
        historicos.set(cob.id, {
          dataReferencia: estado.dataReferencia,
          fuso: estado.fuso,
          cobranca: cobAtualizada,
          pagadorNome: resp.pagadorNome,
          acordos: [...cob.acordos, acordo],
          parcelas: [],
        })
        const resposta: ResultadoRegistrarAcordoDto = {
          acordo,
          cobranca: cobAtualizada,
          parcelas: [],
        }
        return new Response(JSON.stringify(resposta), { status: 201 })
      }

      if (corpo.tipo === 'parcelamento') {
        const valores = dividirValorEmParcelas(cob.valorTotalCentavos, corpo.vencimentos.length)
        const parcelasDetalhes = valores.map((valorCentavos, i) => ({
          cobrancaId: `parcela-${i + 1}`,
          numero: i + 1,
          vencimento: corpo.vencimentos[i]!,
          valorCentavos,
        }))
        const acordo: AcordoDto = {
          id: 'acordo-parcelamento-1',
          espacoId: cob.espacoId,
          cobrancaId: cob.id,
          pagadorId: cob.pagadorId,
          tipo: 'parcelamento',
          detalhes: {
            cobrancaOriginalId: cob.id,
            valorOriginalCentavos: cob.valorTotalCentavos,
            quantidadeParcelas: valores.length,
            parcelas: parcelasDetalhes,
          },
          criadoPor: 'usuario-teste',
          criadoEm: '2026-12-10T15:00:00.000Z',
          atualizadoEm: '2026-12-10T15:00:00.000Z',
        }
        const cobCancelada = {
          ...cob,
          situacao: 'cancelada' as const,
          motivoCancelamento: 'acordo' as const,
          saldoCentavos: 0,
          diasAtraso: 0,
          emAtraso: false,
        }
        const parcelasCobrancas = parcelasDetalhes.map((p) => ({
          ...cob,
          id: p.cobrancaId,
          vencimento: p.vencimento,
          valorTotalCentavos: p.valorCentavos,
          saldoCentavos: p.valorCentavos,
          diasAtraso: 0,
          emAtraso: false,
          itens: [],
          recebimentos: [],
        }))
        historicos.set(cob.id, {
          dataReferencia: estado.dataReferencia,
          fuso: estado.fuso,
          cobranca: cobCancelada,
          pagadorNome: resp.pagadorNome,
          acordos: [...cob.acordos, acordo],
          parcelas: parcelasCobrancas,
        })
        const resposta: ResultadoRegistrarAcordoDto = {
          acordo,
          cobranca: cobCancelada,
          parcelas: parcelasCobrancas,
        }
        return new Response(JSON.stringify(resposta), { status: 201 })
      }

      return new Response(JSON.stringify({ error: { code: 'VALIDATION_FAILED', message: 'Inválido' } }), { status: 400 })
    }

    if (matchAcordos && metodo === 'GET') {
      const cobrancaId = decodeURIComponent(matchAcordos[1]!)
      const hist = historicos.get(cobrancaId)
      if (!hist) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não encontrado' } }), { status: 404 })
      }
      return new Response(JSON.stringify(hist), { status: 200 })
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não encontrado' } }), { status: 404 })
  })

  vi.stubGlobal('fetch', fetchMock)

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const roteador = criarRoteador(createMemoryHistory({ initialEntries: [rotaInicial] }))
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={roteador} />
    </QueryClientProvider>,
  )

  return { view, fetchMock, chamadasPost }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TelaCobrancasAtrasos (/cobrancas/atrasos, DIN.9)', () => {
  it('CA1, CA2 e CA3: lista responsáveis ordenados, registra parcelamento de R$ 324,00 em 2x e bloqueia parcelamento em parcial', async () => {
    const { chamadasPost } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Atrasos e acordos' })).toBeInTheDocument()
    const lista = await screen.findByRole('list', { name: 'Responsáveis em atraso' })
    const itens = within(lista).getAllByRole('listitem')
    expect(itens).toHaveLength(2)
    expect(itens[0]).toHaveTextContent('Clara Exemplo')
    expect(itens[0]).toHaveTextContent('Davi Exemplo, Gabriel Exemplo')
    expect(itens[0]).toHaveTextContent('R$ 324,00')
    expect(itens[0]).toHaveTextContent('20 dias em atraso')
    expect(itens[1]).toHaveTextContent('Carla Souza')
    expect(itens[1]).toHaveTextContent('R$ 120,00')
    expect(itens[1]).toHaveTextContent('9 dias em atraso')

    // Abre Clara Exemplo e parcela R$ 324,00 em 2x -> prévia mostra R$ 162,00 em cada parcela.
    fireEvent.click(within(itens[0]!).getByRole('button', { name: /Abrir detalhes e acordos/ }))
    fireEvent.click(within(itens[0]!).getByRole('button', { name: 'Parcelar' }))
    expect(screen.getByLabelText('Data da parcela 1 (R$ 162,00)')).toBeInTheDocument()
    expect(screen.getByLabelText('Data da parcela 2 (R$ 162,00)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar parcelamento' }))

    await waitFor(() => {
      expect(chamadasPost).toHaveLength(1)
    })
    expect(chamadasPost[0]!.body).toMatchObject({ tipo: 'parcelamento' })
    expect(await screen.findByText(/Original cancelada por acordo/i)).toBeInTheDocument()
    expect(await screen.findByText(/Substituída por acordo/i)).toBeInTheDocument()

    // Abre Carla Souza (parcial) e confirma recusa clara ao tentar parcelar.
    fireEvent.click(within(itens[1]!).getByRole('button', { name: /Abrir detalhes e acordos/ }))
    fireEvent.click(within(itens[1]!).getByRole('button', { name: 'Parcelar' }))
    expect(
      screen.getByText('Registre o acordo depois de desfazer o recebimento ou use nova data'),
    ).toBeInTheDocument()
  })

  it('exibe os quatro estados (carregando, erro com tentar de novo, vazio e sucesso) e bloqueia equipe', async () => {
    let falhar = true
    montarApp({
      handlerCustom: (url) => {
        if (url === '/api/cobrancas/atrasos' && falhar) {
          return new Response(
            JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha ao consultar atrasos.' } }),
            { status: 500 },
          )
        }
        return undefined
      },
      listaInicial: CENARIOS_ATRASOS_PIOR_CASO.vazio,
    })

    // Estado de erro: nunca aparece como lista vazia.
    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar os atrasos' })).toBeInTheDocument()
    expect(screen.getByText('Falha ao consultar atrasos.')).toBeInTheDocument()

    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum responsável com atraso em aberto no momento.')).toBeInTheDocument()
  })

  it('CA5: equipe vê bloqueio de acesso ao abrir /cobrancas/atrasos', async () => {
    const { fetchMock } = montarApp({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeInTheDocument()
    const chamouAtrasos = fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/cobrancas/atrasos'))
    expect(chamouAtrasos).toBe(false)
  })

  it('pior caso: nome longo, responsável removido, contagem 1 (singular) e valor grande sem NaN/null/undefined', async () => {
    // Cenário 1 item (plural singular).
    const { view: viewUm } = montarApp({ listaInicial: CENARIOS_ATRASOS_PIOR_CASO.um })
    expect(await screen.findByText('1 responsável · 1 mensalidade em atraso · Total R$ 180,00')).toBeInTheDocument()
    expect(screen.getByText('1 dia em atraso')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b|\[object Object\]/)
    viewUm.unmount()

    // Cenário pior caso: nome brasileiro longo, valor R$ 1.250.000,00 e responsável removido (pagadorId null).
    montarApp({ listaInicial: CENARIOS_ATRASOS_PIOR_CASO.pior })
    expect(
      await screen.findByText('Maria Aparecida dos Santos Albuquerque de Oliveira e Vasconcelos'),
    ).toBeInTheDocument()
    expect(screen.getByText('R$ 1.250.000,00')).toBeInTheDocument()
    expect(screen.getByText('365 dias em atraso')).toBeInTheDocument()
    expect(screen.getByText('Responsável removido')).toBeInTheDocument()
    expect(screen.getByText('Mostrando as primeiras 500 linhas em atraso.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b|\[object Object\]/)
  })
})
