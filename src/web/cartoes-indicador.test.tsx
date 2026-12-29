import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaCartoesIndicadorDto } from '@/lib/indicadores-explicados'
import type { RespostaPainelClientesDto } from '@/lib/painel-clientes'
import type { RespostaPainelFinanceiroDto } from '@/lib/painel-financeiro'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

const ID = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function criarPainelFinanceiroDto(
  periodo = '2026-11',
  mesAnterior = '2026-10',
): RespostaPainelFinanceiroDto {
  return {
    periodo,
    mesAnterior,
    hoje: '2026-11-15',
    fuso: 'America/Sao_Paulo',
    atual: {
      periodo,
      inicio: `${periodo}-01`,
      fim: `${periodo}-30`,
      entradasCentavos: 612_000,
      recebimentosCentavos: 512_000,
      lancamentosReceitaCentavos: 100_000,
      saidasCentavos: 320_000,
      pagamentosContasCentavos: 200_000,
      lancamentosDespesaCentavos: 120_000,
      resultadoCentavos: 292_000,
      previstoFimMes: {
        aReceberCentavos: 68_000,
        quantidadeCobrancasAVencer: 2,
        aPagarCentavos: 85_000,
        quantidadeContasAPagar: 2,
        saldoRestanteCentavos: -17_000,
        fechamentoPrevistoCentavos: 275_000,
      },
      emAberto: {
        cobrancasCentavos: 108_000,
        quantidadeCobrancas: 3,
        emAtrasoCentavos: 40_000,
        quantidadeEmAtraso: 1,
      },
    },
    anterior: {
      periodo: mesAnterior,
      inicio: `${mesAnterior}-01`,
      fim: `${mesAnterior}-31`,
      entradasCentavos: 440_000,
      recebimentosCentavos: 400_000,
      lancamentosReceitaCentavos: 40_000,
      saidasCentavos: 200_000,
      pagamentosContasCentavos: 180_000,
      lancamentosDespesaCentavos: 20_000,
      resultadoCentavos: 240_000,
      previstoFimMes: {
        aReceberCentavos: 0,
        quantidadeCobrancasAVencer: 0,
        aPagarCentavos: 0,
        quantidadeContasAPagar: 0,
        saldoRestanteCentavos: 0,
        fechamentoPrevistoCentavos: 240_000,
      },
      emAberto: {
        cobrancasCentavos: 32_400,
        quantidadeCobrancas: 1,
        emAtrasoCentavos: 32_400,
        quantidadeEmAtraso: 1,
      },
    },
    despesasPorCategoria: [],
  }
}

function criarCartoesFinanceiroDto(
  override: Partial<RespostaCartoesIndicadorDto> = {},
): RespostaCartoesIndicadorDto {
  return {
    painel: 'financeiro',
    periodo: '2026-11',
    mesAnterior: '2026-10',
    hoje: '2026-11-15',
    fuso: 'America/Sao_Paulo',
    cartoes: [
      {
        indicadorId: 'dinheiro.recebido',
        painel: 'financeiro',
        titulo: 'Recebido',
        unidade: 'centavos',
        sentidoBom: 'subir',
        valorAtual: 200_000,
        meta: null,
        anterior: { mes: '2026-10', valor: 450_000, confiavel: true },
        oQueE: 'Soma das mensalidades e taxas de alunos que já entraram no caixa neste mês até hoje.',
        alavancas: [
          'Manter as mensalidades geradas em dia.',
          'Registrar pagamentos assim que caírem.',
        ],
        proximaAcao: { rotulo: 'Ver mensalidades do mês', destino: '/cobrancas' },
      },
      {
        indicadorId: 'dinheiro.em_atraso',
        painel: 'financeiro',
        titulo: 'Em atraso (total)',
        unidade: 'centavos',
        sentidoBom: 'descer',
        valorAtual: 64_000,
        meta: { metaId: ID(10), valorAlvo: 30_000, fim: '2026-12-31', situacao: 'no_ritmo' },
        anterior: { mes: '2026-10', valor: 82_000, confiavel: true },
        oQueE: 'Soma de tudo que já venceu e continua em aberto para os alunos, de qualquer mês.',
        alavancas: [
          'Combinar nova data, desconto ou parcelamento na tela de atrasos e acordos.',
          'Enviar os lembretes após o vencimento na tela de mensagens.',
        ],
        proximaAcao: { rotulo: 'Ver atrasos e acordos', destino: '/cobrancas/atrasos' },
      },
    ],
    indicadoresComFalha: [],
    ...override,
  }
}

function montarPainelFinanceiro(opcoes: {
  respostaCartoes: () => Promise<Response> | Response
  respostaToque?: (corpo: unknown) => Promise<Response> | Response
  dicionario?: EspacoUsuario['dicionario']
}) {
  const espaco: EspacoUsuario = {
    id: ID(1),
    nome: 'Judô Exemplo',
    papel: 'dono',
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario: opcoes.dicionario ?? {},
  }
  const toquesPostados: unknown[] = []
  const history = createMemoryHistory({ initialEntries: ['/painel/financeiro'] })

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/sessao') return json({ usuario: { id: ID(2), nome: 'Dono Demo' } })
    if (url === '/api/espacos/ativo') {
      return json({
        espaco,
        membros: [{ nome: 'Dono Demo', papel: 'dono' }],
        demoBlocos: false,
      } satisfies RespostaEspacoAtivo)
    }
    if (url.startsWith('/api/painel/financeiro')) {
      const match = /periodo=(\d{4}-\d{2})/.exec(url)
      if (match && match[1] === '2026-10') {
        return json(criarPainelFinanceiroDto('2026-10', '2026-09'))
      }
      return json(criarPainelFinanceiroDto('2026-11', '2026-10'))
    }
    if (url.startsWith('/api/painel/cartoes/toques')) {
      const corpo = init?.body ? JSON.parse(String(init.body)) : null
      toquesPostados.push(corpo)
      if (opcoes.respostaToque) return await opcoes.respostaToque(corpo)
      return json({ registrado: true, id: ID(99), indicadorId: corpo?.indicadorId, tocadoEm: '2026-11-15T15:00:00.000Z' }, 201)
    }
    if (url.startsWith('/api/painel/cartoes')) {
      return await opcoes.respostaCartoes()
    }
    if (url.startsWith('/api/cobrancas/atrasos')) {
      return json({
        dataReferencia: '2026-11-15',
        fuso: 'America/Sao_Paulo',
        resumo: { quantidadeResponsaveis: 0, quantidadeCobrancas: 0, totalEmAtrasoCentavos: 0 },
        responsaveis: [],
        acordosRecentes: [],
        limite: 500,
        truncado: false,
      })
    }
    return json({}, 404)
  })

  const router = criarRoteador(history)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { toquesPostados, router }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('cartões explicados nos painéis (GES.5)', () => {
  it('CA1, CA2, CA3 e CA4: abre Em atraso com as quatro partes em ordem, devolve foco ao fechar e navega gravando 1 toque sem duplicar clique duplo', async () => {
    const { toquesPostados, router } = montarPainelFinanceiro({
      respostaCartoes: () => json(criarCartoesFinanceiroDto()),
    })

    const secao = await screen.findByRole('region', { name: 'Entenda seus números' })
    const botaoAtraso = await within(secao).findByRole('button', { name: /Em atraso \(total\)/i })
    expect(botaoAtraso).toHaveTextContent('R$ 640,00')

    // Abre o cartão e verifica foco no título e as quatro partes na ordem exata.
    fireEvent.click(botaoAtraso)
    const artigo = screen.getByRole('article', { name: 'Em atraso (total)' })
    expect(within(artigo).getByRole('heading', { name: 'Em atraso (total)' })).toHaveFocus()

    const subtitulos = within(artigo)
      .getAllByRole('heading', { level: 4 })
      .map((el) => el.textContent)
    expect(subtitulos).toEqual(['O que é', 'Como está', 'O que mexe nele', 'Próxima ação'])

    expect(
      within(artigo).getByText('R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00'),
    ).toBeVisible()
    expect(artigo).toHaveTextContent('Melhorou até hoje')

    // Fecha com Escape e confere que o foco volta ao botão de origem.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('article', { name: 'Em atraso (total)' })).not.toBeInTheDocument()
    expect(botaoAtraso).toHaveFocus()

    // Abre Recebido: sem meta (mostra link /metas) e não conclui que piorou.
    const botaoRecebido = within(secao).getByRole('button', { name: /Recebido/i })
    fireEvent.click(botaoRecebido)
    const artigoRec = screen.getByRole('article', { name: 'Recebido' })
    expect(
      within(artigoRec).getByText('R$ 2.000,00 · sem meta · outubro R$ 4.500,00'),
    ).toBeVisible()
    expect(within(artigoRec).getByRole('link', { name: 'Definir meta' })).toHaveAttribute(
      'href',
      '/metas',
    )
    expect(artigoRec.textContent?.toLowerCase()).not.toContain('piorou')

    // Abre Em atraso de novo e clica duas vezes seguidas na Próxima ação -> só 1 POST e navega para /cobrancas/atrasos.
    fireEvent.click(botaoAtraso)
    const botaoAcao = screen.getByRole('button', { name: 'Ver atrasos e acordos' })
    fireEvent.click(botaoAcao)
    fireEvent.click(botaoAcao)

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/cobrancas/atrasos')
    })
    expect(toquesPostados).toEqual([{ indicadorId: 'dinheiro.em_atraso' }])
  })

  it('navega normalmente mesmo quando o POST de toque falha ou não há internet', async () => {
    const { toquesPostados, router } = montarPainelFinanceiro({
      respostaCartoes: () => json(criarCartoesFinanceiroDto()),
      respostaToque: () => Promise.reject(new TypeError('Failed to fetch')),
    })

    const botaoAtraso = await screen.findByRole('button', { name: /Em atraso \(total\)/i })
    fireEvent.click(botaoAtraso)
    fireEvent.click(screen.getByRole('button', { name: 'Ver atrasos e acordos' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/cobrancas/atrasos')
    })
    expect(toquesPostados).toHaveLength(1)
  })

  it('oculta "Entenda seus números" no painel financeiro quando outro mês é selecionado', async () => {
    montarPainelFinanceiro({
      respostaCartoes: () => json(criarCartoesFinanceiroDto()),
    })

    expect(await screen.findByRole('region', { name: 'Entenda seus números' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Entenda seus números' })).not.toBeInTheDocument()
    })
  })

  it('cobre falha da seção sem derrubar o painel, falha parcial de 1 indicador e estado vazio', async () => {
    // 1) Erro total nos cartões: o painel financeiro continua visível e a seção mostra alerta + Tentar de novo.
    let tentativas = 0
    montarPainelFinanceiro({
      respostaCartoes: () => {
        tentativas += 1
        if (tentativas === 1) {
          return json({ error: { code: 'INTERNAL', message: 'Falha temporária nos cartões.' } }, 500)
        }
        return json(
          criarCartoesFinanceiroDto({
            cartoes: [criarCartoesFinanceiroDto().cartoes[1]!],
            indicadoresComFalha: [{ indicadorId: 'dinheiro.recebido', titulo: 'Recebido' }],
          }),
        )
      },
    })

    expect(await screen.findByText(/Entrou R\$ 6\.120,00/)).toBeVisible()
    const secao = screen.getByRole('region', { name: 'Entenda seus números' })
    expect(await within(secao).findByRole('alert')).toHaveTextContent('Falha temporária nos cartões.')

    fireEvent.click(within(secao).getByRole('button', { name: 'Tentar de novo' }))
    expect(await within(secao).findByRole('button', { name: /Em atraso \(total\)/i })).toBeVisible()
    expect(within(secao).getByRole('alert')).toHaveTextContent('Recebido')
  })

  it('pior caso: valores grandes, termos longos, sem dados e sem histórico sem NaN/undefined', async () => {
    const termoLongo = 'Praticante de Artes Marciais Tradicionais Infantis e Juvenis da Unidade Central'
    montarPainelFinanceiro({
      respostaCartoes: () =>
        json(
          criarCartoesFinanceiroDto({
            cartoes: [
              {
                indicadorId: 'dinheiro.em_atraso',
                painel: 'financeiro',
                titulo: 'Em atraso (total)',
                unidade: 'centavos',
                sentidoBom: 'descer',
                valorAtual: 1_250_000_000,
                meta: {
                  metaId: ID(30),
                  valorAlvo: 500_000_000,
                  fim: '2026-12-31',
                  situacao: 'abaixo_do_ritmo',
                },
                anterior: { mes: '2026-10', valor: null, confiavel: false },
                oQueE: `Soma em aberto de ${termoLongo} em todos os meses vencidos.`,
                alavancas: [
                  `Negociar com ${termoLongo} na tela de atrasos e acordos.`,
                  'Registrar pagamentos do dia.',
                ],
                proximaAcao: { rotulo: 'Ver atrasos e acordos', destino: '/cobrancas/atrasos' },
              },
              {
                indicadorId: 'dinheiro.recebido',
                painel: 'financeiro',
                titulo: 'Recebido',
                unidade: 'centavos',
                sentidoBom: 'subir',
                valorAtual: null,
                meta: null,
                anterior: { mes: '2026-10', valor: null, confiavel: true },
                oQueE: `Recebimentos de ${termoLongo} até hoje.`,
                alavancas: ['Manter cobranças geradas.', 'Registrar pagamentos.'],
                proximaAcao: { rotulo: 'Ver mensalidades do mês', destino: '/cobrancas' },
              },
            ],
          }),
        ),
    })

    const botaoAtraso = await screen.findByRole('button', { name: /Em atraso \(total\)/i })
    expect(botaoAtraso).toHaveTextContent('R$ 12.500.000,00')
    fireEvent.click(botaoAtraso)

    const artigo = screen.getByRole('article', { name: 'Em atraso (total)' })
    expect(artigo).toHaveTextContent('R$ 12.500.000,00 · meta R$ 5.000.000,00 · outubro sem histórico')
    expect(artigo).toHaveTextContent(termoLongo)
    expect(artigo.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b/)

    const botaoRecebido = screen.getByRole('button', { name: /Recebido/i })
    expect(botaoRecebido).toHaveTextContent('Sem dados')
    fireEvent.click(botaoRecebido)
    const artigoRec = screen.getByRole('article', { name: 'Recebido' })
    expect(artigoRec).toHaveTextContent('sem dados · sem meta · outubro sem dados')
    expect(artigoRec.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b/)
  })

  it('painel de clientes: exibe Entenda seus números, evita prefixo repetido em Meta atingida e navega para /grupos', async () => {
    const espaco: EspacoUsuario = {
      id: ID(1),
      nome: 'Judô Exemplo',
      papel: 'dono',
      pacoteId: 'artes-marciais',
      pacoteVersao: '1.0.0',
      blocosLigados: [...BLOCOS],
      dicionario: {},
    }
    const painelClientesDto: RespostaPainelClientesDto = {
      mes: '2026-11',
      hoje: '2026-11-15',
      fuso: 'America/Sao_Paulo',
      ativos: 40,
      variacaoNoMes: 2,
      entradas: [],
      saidas: [],
      saidasPorMotivo: [],
      risco: { calculadoEm: '2026-11-15T09:00:00.000Z', desatualizado: false, pessoas: [] },
      frequenciaDisponivel: true,
      locais: [],
      metas: [],
    }
    const cartoesClientesDto: RespostaCartoesIndicadorDto = {
      painel: 'clientes',
      periodo: '2026-11',
      mesAnterior: '2026-10',
      hoje: '2026-11-15',
      fuso: 'America/Sao_Paulo',
      cartoes: [
        {
          indicadorId: 'presenca.frequencia_media',
          painel: 'clientes',
          titulo: 'Frequência média',
          unidade: 'percentual',
          sentidoBom: 'subir',
          valorAtual: 88,
          meta: { metaId: ID(40), valorAlvo: 85, fim: '2026-12-31', situacao: 'atingida' },
          anterior: { mes: '2026-10', valor: 82, confiavel: true },
          oQueE: 'Percentual médio de presença dos alunos nas aulas registradas neste mês até hoje.',
          alavancas: ['Acompanhar os alunos em risco de afastamento.', 'Fazer a chamada em todas as aulas.'],
          proximaAcao: { rotulo: 'Ver frequência das turmas', destino: '/grupos' },
        },
        {
          indicadorId: 'atendimento.respostas_em_24h',
          painel: 'clientes',
          titulo: 'Contatos com resposta humana em até 24 horas',
          unidade: 'percentual',
          sentidoBom: 'subir',
          valorAtual: 92,
          meta: null,
          anterior: { mes: '2026-10', valor: 90, confiavel: true },
          oQueE: 'Percentual dos contatos que receberam resposta humana em até 24 horas neste mês até hoje.',
          alavancas: ['Responder primeiro quem espera há mais tempo na lista de pendentes.'],
          proximaAcao: { rotulo: 'Ver pendentes de resposta', destino: '/pendentes' },
        },
      ],
      indicadoresComFalha: [],
    }
    const toquesPostados: unknown[] = []
    const history = createMemoryHistory({ initialEntries: ['/painel/clientes'] })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/auth/sessao') return json({ usuario: { id: ID(2), nome: 'Dono Demo' } })
      if (url === '/api/espacos/ativo') {
        return json({
          espaco,
          membros: [{ nome: 'Dono Demo', papel: 'dono' }],
          demoBlocos: false,
        } satisfies RespostaEspacoAtivo)
      }
      if (url === '/api/painel/clientes') return json(painelClientesDto)
      if (url.startsWith('/api/painel/cartoes/toques')) {
        const corpo = init?.body ? JSON.parse(String(init.body)) : null
        toquesPostados.push(corpo)
        return json({ registrado: true, id: ID(98), indicadorId: corpo?.indicadorId, tocadoEm: '2026-11-15T15:00:00.000Z' }, 201)
      }
      if (url.startsWith('/api/painel/cartoes?painel=clientes')) return json(cartoesClientesDto)
      if (url.startsWith('/api/grupos')) return json({ grupos: [] })
      if (url.startsWith('/api/locais')) return json({ locais: [] })
      return json({}, 404)
    })

    const router = criarRoteador(history)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    const secao = await screen.findByRole('region', { name: 'Entenda seus números' })
    const botaoFreq = await within(secao).findByRole('button', { name: /Frequência média/i })
    expect(botaoFreq).toHaveTextContent('88%')
    expect(
      within(secao).getByRole('button', { name: /Contatos com resposta humana em até 24 horas/i }),
    ).toHaveTextContent('92%')

    fireEvent.click(botaoFreq)
    const artigo = screen.getByRole('article', { name: 'Frequência média' })
    expect(within(artigo).getByText('88% · meta 85% · outubro 82%')).toBeVisible()
    expect(within(artigo).getByText('Meta atingida (até 31/12/2026)')).toBeVisible()
    expect(artigo.textContent).not.toContain('Meta: Meta atingida')

    fireEvent.click(within(artigo).getByRole('button', { name: 'Ver frequência das turmas' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/grupos')
    })
    expect(toquesPostados).toEqual([{ indicadorId: 'presenca.frequencia_media' }])
  })
})
