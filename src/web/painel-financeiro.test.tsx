import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaPainelFinanceiroDto } from '@/lib/painel-financeiro'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import TelaPainelFinanceiro from './painel-financeiro'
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

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function criarPainelDto(override: Partial<RespostaPainelFinanceiroDto> = {}): RespostaPainelFinanceiroDto {
  return {
    periodo: '2026-11',
    mesAnterior: '2026-10',
    hoje: '2026-11-15',
    fuso: 'America/Sao_Paulo',
    atual: {
      periodo: '2026-11',
      inicio: '2026-11-01',
      fim: '2026-11-30',
      entradasCentavos: 612000,
      recebimentosCentavos: 512000,
      lancamentosReceitaCentavos: 100000,
      saidasCentavos: 320000,
      pagamentosContasCentavos: 200000,
      lancamentosDespesaCentavos: 120000,
      resultadoCentavos: 292000,
      previstoFimMes: {
        aReceberCentavos: 68000,
        quantidadeCobrancasAVencer: 2,
        aPagarCentavos: 85000,
        quantidadeContasAPagar: 2,
        saldoRestanteCentavos: -17000,
        fechamentoPrevistoCentavos: 275000,
      },
      emAberto: {
        cobrancasCentavos: 108000,
        quantidadeCobrancas: 3,
        emAtrasoCentavos: 40000,
        quantidadeEmAtraso: 1,
      },
    },
    anterior: {
      periodo: '2026-10',
      inicio: '2026-10-01',
      fim: '2026-10-31',
      entradasCentavos: 440000,
      recebimentosCentavos: 400000,
      lancamentosReceitaCentavos: 40000,
      saidasCentavos: 200000,
      pagamentosContasCentavos: 180000,
      lancamentosDespesaCentavos: 20000,
      resultadoCentavos: 240000,
      previstoFimMes: {
        aReceberCentavos: 0,
        quantidadeCobrancasAVencer: 0,
        aPagarCentavos: 0,
        quantidadeContasAPagar: 0,
        saldoRestanteCentavos: 0,
        fechamentoPrevistoCentavos: 240000,
      },
      emAberto: {
        cobrancasCentavos: 32400,
        quantidadeCobrancas: 1,
        emAtrasoCentavos: 32400,
        quantidadeEmAtraso: 1,
      },
    },
    despesasPorCategoria: [
      {
        categoriaId: 'cat-aluguel',
        categoriaNome: 'Aluguel',
        valorCentavos: 200000,
        percentual: 63,
        valorMesAnteriorCentavos: 180000,
      },
      {
        categoriaId: 'cat-prof',
        categoriaNome: 'Professores',
        valorCentavos: 70000,
        percentual: 22,
        valorMesAnteriorCentavos: 0,
      },
      {
        categoriaId: 'cat-material',
        categoriaNome: 'Material',
        valorCentavos: 50000,
        percentual: 16,
        valorMesAnteriorCentavos: 20000,
      },
    ],
    ...override,
  }
}

function criarPainelVazio(periodo = '2026-11', mesAnterior = '2026-10'): RespostaPainelFinanceiroDto {
  const mesZero = {
    periodo,
    inicio: `${periodo}-01`,
    fim: `${periodo}-30`,
    entradasCentavos: 0,
    recebimentosCentavos: 0,
    lancamentosReceitaCentavos: 0,
    saidasCentavos: 0,
    pagamentosContasCentavos: 0,
    lancamentosDespesaCentavos: 0,
    resultadoCentavos: 0,
    previstoFimMes: {
      aReceberCentavos: 0,
      quantidadeCobrancasAVencer: 0,
      aPagarCentavos: 0,
      quantidadeContasAPagar: 0,
      saldoRestanteCentavos: 0,
      fechamentoPrevistoCentavos: 0,
    },
    emAberto: {
      cobrancasCentavos: 0,
      quantidadeCobrancas: 0,
      emAtrasoCentavos: 0,
      quantidadeEmAtraso: 0,
    },
  }
  return {
    periodo,
    mesAnterior,
    hoje: `${periodo}-15`,
    fuso: 'America/Sao_Paulo',
    atual: mesZero,
    anterior: { ...mesZero, periodo: mesAnterior, inicio: `${mesAnterior}-01`, fim: `${mesAnterior}-31` },
    despesasPorCategoria: [],
  }
}

function montarTela(espaco: EspacoUsuario = ESPACO_DONO) {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={cliente}>
      <TelaPainelFinanceiro espaco={espaco} />
    </QueryClientProvider>,
  )
}

function montarAppComRoteador(opcoes: {
  caminho: string
  papel: 'dono' | 'equipe'
  respostaPainel?: RespostaPainelFinanceiroDto
}) {
  const espaco: EspacoUsuario = { ...ESPACO_DONO, papel: opcoes.papel }
  const chamadasPainel: string[] = []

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
      return json({ data: '2026-11-15', fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] })
    }
    if (url.startsWith('/api/painel/financeiro')) {
      chamadasPainel.push(url)
      return json(opcoes.respostaPainel ?? criarPainelDto())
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
  return { chamadasPainel }
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await fecharBancoLocal()
})

describe('TelaPainelFinanceiro (GES.2)', () => {
  it('exibe estado de carregamento sem mostrar estado vazio', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    montarTela()
    expect(screen.getByLabelText('Carregando painel financeiro')).toBeVisible()
    expect(screen.queryByText('Nenhuma movimentação financeira neste mês')).not.toBeInTheDocument()
  })

  it('exibe estado de erro sem aparecer como vazio e recupera ao tentar de novo até estado vazio', async () => {
    let tentativas = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Dono Demo' } })
      }
      if (url === '/api/espacos/ativo') {
        return json({
          espaco: ESPACO_DONO,
          membros: [{ nome: 'Dono Demo', papel: 'dono' }],
          demoBlocos: false,
        } satisfies RespostaEspacoAtivo)
      }
      if (url === '/api/teste/papeis') return json({ error: { code: 'NOT_FOUND' } }, 404)
      if (url.startsWith('/api/painel/financeiro')) {
        tentativas += 1
        if (tentativas === 1) {
          return json({ error: { message: 'Falha temporária no servidor.' } }, 500)
        }
        return json(criarPainelVazio())
      }
      return json({}, 404)
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = criarRoteador(createMemoryHistory({ initialEntries: ['/painel/financeiro'] }))
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Não foi possível carregar o painel financeiro')).toBeVisible()
    expect(screen.getByText('Falha temporária no servidor.')).toBeVisible()
    expect(screen.queryByText('Nenhuma movimentação financeira neste mês')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma movimentação financeira neste mês')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Ver mensalidades' })).toHaveAttribute('href', '/cobrancas')
    expect(screen.getByRole('link', { name: 'Ver contas a pagar' })).toHaveAttribute('href', '/contas')
  })

  it('CA1, CA2, CA3 e CA4: exibe resumo de caixa, previsto até o fim do mês, barras por categoria em ordem e comparação com o mês anterior', async () => {
    const urlsChamadas: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Dono Demo' } })
      }
      if (url === '/api/espacos/ativo') {
        return json({
          espaco: ESPACO_DONO,
          membros: [{ nome: 'Dono Demo', papel: 'dono' }],
          demoBlocos: false,
        } satisfies RespostaEspacoAtivo)
      }
      if (url === '/api/teste/papeis') return json({ error: { code: 'NOT_FOUND' } }, 404)
      if (url.startsWith('/api/painel/financeiro')) {
        urlsChamadas.push(url)
        if (url.includes('periodo=2026-10')) {
          return json(
            criarPainelDto({
              periodo: '2026-10',
              mesAnterior: '2026-09',
              atual: { ...criarPainelDto().anterior },
              despesasPorCategoria: [
                {
                  categoriaId: 'cat-aluguel',
                  categoriaNome: 'Aluguel',
                  valorCentavos: 180000,
                  percentual: 90,
                  valorMesAnteriorCentavos: 180000,
                },
              ],
            }),
          )
        }
        return json(criarPainelDto())
      }
      return json({}, 404)
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = criarRoteador(createMemoryHistory({ initialEntries: ['/painel/financeiro'] }))
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    // CA1
    expect(
      await screen.findByText('Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00'),
    ).toBeVisible()
    expect(screen.getByText('No azul')).toBeVisible()

    // CA4
    expect(screen.getByText('Resultado: R$ 2.920,00 (outubro: R$ 2.400,00)')).toBeVisible()
    expect(screen.getByText('Entrou: R$ 6.120,00 (outubro: R$ 4.400,00)')).toBeVisible()
    expect(screen.getByText('Saiu: R$ 3.200,00 (outubro: R$ 2.000,00)')).toBeVisible()

    // CA2
    const secaoPrevisto = screen.getByRole('region', { name: 'Previsto até o fim do mês' })
    expect(within(secaoPrevisto).getByText('Mensalidades a vencer: R$ 680,00 (outubro: R$ 0,00)')).toBeVisible()
    expect(within(secaoPrevisto).getByText('Contas a pagar abertas: R$ 850,00 (outubro: R$ 0,00)')).toBeVisible()
    expect(within(secaoPrevisto).getByText('Fechamento previsto: R$ 2.750,00 (outubro: R$ 2.400,00)')).toBeVisible()

    // CA3: despesas por categoria da maior para a menor com percentuais e mês anterior
    const secaoDespesas = screen.getByRole('region', { name: 'Despesas por categoria' })
    const itens = within(secaoDespesas).getAllByRole('listitem')
    expect(itens).toHaveLength(3)
    expect(itens[0]?.textContent).toContain('Aluguel')
    expect(itens[0]?.textContent).toContain('R$ 2.000,00')
    expect(itens[0]?.textContent).toContain('(63%)')
    expect(itens[0]?.textContent).toContain('(outubro: R$ 1.800,00)')
    expect(itens[1]?.textContent).toContain('Professores')
    expect(itens[1]?.textContent).toContain('(22%)')
    expect(itens[2]?.textContent).toContain('Material')
    expect(itens[2]?.textContent).toContain('(16%)')

    // Troca para o mês anterior
    fireEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
    expect(
      await screen.findByText('Entrou R$ 4.400,00 · Saiu R$ 2.000,00 · Resultado R$ 2.400,00'),
    ).toBeVisible()
    expect(urlsChamadas).toContain('/api/painel/financeiro?periodo=2026-10')
  })

  it('resiste ao pior caso (categoria longa sem espaços, resultado negativo, virada de ano, contagem 1 singular)', async () => {
    const categoriaLonga = 'CategoriaFinanceiraMuitoLongaSemNenhumEspacoParaValidarQuebraDeLinha'.repeat(2)
    const dtoPiorCaso = criarPainelDto({
      periodo: '2026-01',
      mesAnterior: '2025-12',
      atual: {
        ...criarPainelDto().atual,
        periodo: '2026-01',
        entradasCentavos: 100000,
        saidasCentavos: 50000000,
        resultadoCentavos: -49900000,
        previstoFimMes: {
          aReceberCentavos: 18000,
          quantidadeCobrancasAVencer: 1,
          aPagarCentavos: 150000,
          quantidadeContasAPagar: 1,
          saldoRestanteCentavos: -132000,
          fechamentoPrevistoCentavos: -50032000,
        },
        emAberto: {
          cobrancasCentavos: 18000,
          quantidadeCobrancas: 1,
          emAtrasoCentavos: 18000,
          quantidadeEmAtraso: 1,
        },
      },
      despesasPorCategoria: [
        {
          categoriaId: 'cat-longa',
          categoriaNome: categoriaLonga,
          valorCentavos: 50000000,
          percentual: 100,
          valorMesAnteriorCentavos: 0,
        },
      ],
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/auth/sessao') {
        return json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Dono Demo' } })
      }
      if (url === '/api/espacos/ativo') {
        return json({
          espaco: ESPACO_DONO,
          membros: [{ nome: 'Dono Demo', papel: 'dono' }],
          demoBlocos: false,
        } satisfies RespostaEspacoAtivo)
      }
      if (url === '/api/teste/papeis') return json({ error: { code: 'NOT_FOUND' } }, 404)
      if (url.startsWith('/api/painel/financeiro')) return json(dtoPiorCaso)
      return json({}, 404)
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = criarRoteador(createMemoryHistory({ initialEntries: ['/painel/financeiro'] }))
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('No vermelho')).toBeVisible()
    expect(screen.getByText('Resultado: -R$ 499.000,00 (dezembro de 2025: R$ 2.400,00)')).toBeVisible()
    expect(screen.getByText(categoriaLonga)).toBeVisible()
    expect(screen.getAllByText('1 mensalidade').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('1 conta aberta')).toBeVisible()
    expect(screen.getByText('1 mensalidade vencida')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b/)
  })

  it('CA5: dono vê o menu "Painel" apontando para /painel/financeiro e equipe não vê o menu nem chama /api/painel/financeiro', async () => {
    const { chamadasPainel: chamadasDono } = montarAppComRoteador({ caminho: '/hoje', papel: 'dono' })
    const navDono = await screen.findByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navDono).getByRole('link', { name: 'Painel' })).toHaveAttribute('href', '/painel/financeiro')
    expect(chamadasDono).toHaveLength(0)

    vi.restoreAllMocks()
    await fecharBancoLocal()
    document.body.innerHTML = ''

    const { chamadasPainel: chamadasEquipe } = montarAppComRoteador({
      caminho: '/painel/financeiro',
      papel: 'equipe',
    })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    const navEquipe = screen.getByRole('navigation', { name: 'Funções do espaço' })
    expect(within(navEquipe).queryByRole('link', { name: 'Painel' })).not.toBeInTheDocument()
    expect(chamadasEquipe).toHaveLength(0)
  })
})
