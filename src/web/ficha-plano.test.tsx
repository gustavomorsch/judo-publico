import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DescontoDto,
  OfertaComPrecoDto,
  PlanoEPagamentoPessoaDto,
} from '@/lib/dinheiro'
import type { FichaDto } from '@/lib/ficha'
import type { BlocoId } from '@/pacotes/tipos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const PESSOA_ID = '019b0000-0000-7000-8000-000000100003'
const CARLA_ID = '019b0000-0000-7000-8000-000000100001'
const VINCULO_1 = '019b0000-0000-7000-8000-000000200001'
const VINCULO_2 = '019b0000-0000-7000-8000-000000200002'
const OFERTA_MENSAL_ID = '019b0000-0000-7000-8000-000000300001'
const OFERTA_ANUAL_ID = '019b0000-0000-7000-8000-000000300002'
const OFERTA_CREDITOS_ID = '019b0000-0000-7000-8000-000000300003'
const DESCONTO_IRMAO_ID = '019b0000-0000-7000-8000-000000400001'
const ASSINATURA_1_ID = '019b0000-0000-7000-8000-000000500001'
const ASSINATURA_2_ID = '019b0000-0000-7000-8000-000000500002'
const ORG_COLEGIO_ID = '019b0000-0000-7000-8000-000000600001'

const FICHA_BASE: FichaDto = {
  pessoa: { id: PESSOA_ID, nome: 'Ana Souza', idade: 8, dataNascimento: '2018-05-10', telefone: null },
  situacao: { ativo: true, desde: '2026-02-01' },
  vinculos: [{ id: VINCULO_1, grupoId: 'g1', grupoNome: 'Infantil 6 a 9', localNome: 'Sede', inicioEm: '2026-02-01' }],
  ultimoGrupoId: null,
  responsaveis: [
    { pessoaId: CARLA_ID, nome: 'Carla Souza', tipo: 'mae', telefone: '+5521998887777', contatoPrincipal: true },
  ],
  secoes: [],
  linhaDoTempo: [],
}

const OFERTAS: OfertaComPrecoDto[] = [
  {
    id: OFERTA_MENSAL_ID,
    espacoId: 'espaco-pior-caso',
    nome: 'Mensal Sede',
    tipo: 'recorrente',
    periodicidade: 'mensal',
    creditos: null,
    validadeDias: null,
    localId: null,
    localNome: 'Sede',
    idadeMin: null,
    idadeMax: null,
    ativa: true,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
    dataReferencia: '2026-12-06',
    precoVigente: {
      id: 'p1',
      espacoId: 'espaco-pior-caso',
      ofertaId: OFERTA_MENSAL_ID,
      valorCentavos: 18000,
      valeDesde: '2026-11-01',
      criadoEm: '2026-11-01T12:00:00.000Z',
      atualizadoEm: '2026-11-01T12:00:00.000Z',
    },
    proximoReajuste: null,
    assinaturasAtivas: 2,
  },
  {
    id: OFERTA_ANUAL_ID,
    espacoId: 'espaco-pior-caso',
    nome: 'Anual Sede',
    tipo: 'recorrente',
    periodicidade: 'anual',
    creditos: null,
    validadeDias: null,
    localId: null,
    localNome: 'Sede',
    idadeMin: null,
    idadeMax: null,
    ativa: true,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
    dataReferencia: '2026-12-06',
    precoVigente: {
      id: 'p2',
      espacoId: 'espaco-pior-caso',
      ofertaId: OFERTA_ANUAL_ID,
      valorCentavos: 180000,
      valeDesde: '2026-11-01',
      criadoEm: '2026-11-01T12:00:00.000Z',
      atualizadoEm: '2026-11-01T12:00:00.000Z',
    },
    proximoReajuste: null,
    assinaturasAtivas: 0,
  },
  {
    id: OFERTA_CREDITOS_ID,
    espacoId: 'espaco-pior-caso',
    nome: 'Pacote 10 aulas',
    tipo: 'creditos',
    periodicidade: null,
    creditos: 10,
    validadeDias: 90,
    localId: null,
    localNome: null,
    idadeMin: null,
    idadeMax: null,
    ativa: true,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
    dataReferencia: '2026-12-06',
    precoVigente: {
      id: 'p3',
      espacoId: 'espaco-pior-caso',
      ofertaId: OFERTA_CREDITOS_ID,
      valorCentavos: 32000,
      valeDesde: '2026-11-01',
      criadoEm: '2026-11-01T12:00:00.000Z',
      atualizadoEm: '2026-11-01T12:00:00.000Z',
    },
    proximoReajuste: null,
    assinaturasAtivas: 0,
  },
]

const DESCONTOS: DescontoDto[] = [
  {
    id: DESCONTO_IRMAO_ID,
    espacoId: 'espaco-pior-caso',
    nome: 'Irmão 10%',
    tipo: 'percentual',
    valor: 1000,
    motivo: 'irmao',
    ativo: true,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
  },
]

function planoBase(sobrescrever: Partial<PlanoEPagamentoPessoaDto> = {}): PlanoEPagamentoPessoaDto {
  return {
    pessoaId: PESSOA_ID,
    pessoaNome: 'Ana Souza',
    dataReferencia: '2026-12-06',
    fuso: 'America/Sao_Paulo',
    responsavelFinanceiroId: CARLA_ID,
    pagadores: [
      { id: CARLA_ID, nome: 'Carla Souza', tipo: 'mae', financeiro: true, ehPropriaPessoa: false },
      { id: PESSOA_ID, nome: 'Ana Souza', tipo: null, financeiro: false, ehPropriaPessoa: true },
    ],
    vinculos: [
      {
        vinculoId: VINCULO_1,
        grupoId: 'g1',
        grupoNome: 'Infantil 6 a 9',
        localId: 'l1',
        localNome: 'Sede',
        inicioEm: '2026-02-01',
        fimEm: null,
        ativo: true,
        vigente: {
          id: ASSINATURA_1_ID,
          espacoId: 'espaco-pior-caso',
          vinculoId: VINCULO_1,
          ofertaId: OFERTA_MENSAL_ID,
          descontoId: DESCONTO_IRMAO_ID,
          valorCombinadoCentavos: 16200,
          pagadorId: CARLA_ID,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: '2026-11-06',
          fimEm: null,
          assinaturaAnteriorId: null,
          origemCriacao: 'nova',
          cicloInicioEm: '2026-11-06',
          criadoEm: '2026-11-06T12:00:00.000Z',
          atualizadoEm: '2026-11-06T12:00:00.000Z',
          ofertaNome: 'Mensal Sede',
          ofertaTipo: 'recorrente',
          ofertaPeriodicidade: 'mensal',
          descontoNome: 'Irmão 10%',
          descontoMotivo: 'irmao',
          pagadorNome: 'Carla Souza',
          organizacaoRecebedoraNome: null,
        },
        historico: [],
      },
    ],
    situacaoMes: {
      mes: '2026-12',
      pessoaId: PESSOA_ID,
      dataReferencia: '2026-12-06',
      situacaoMes: 'parcial',
      previstoCentavos: 16200,
      recebidoCentavos: 10000,
      emAbertoCentavos: 6200,
      maiorDiasAtraso: 0,
      cobrancas: [],
    },
    ...sobrescrever,
  }
}

function montarFicha({
  papel = 'dono',
  blocosLigados = CENARIOS_BLOCOS.muitos.espaco.blocosLigados,
  responderAssinaturas = () => Response.json(planoBase()),
  responderCriar,
  responderTrocar,
}: {
  papel?: 'dono' | 'equipe'
  blocosLigados?: readonly BlocoId[]
  responderAssinaturas?: () => Response
  responderCriar?: (corpo: Record<string, unknown>) => Response
  responderTrocar?: (id: string, corpo: Record<string, unknown>) => Response
} = {}) {
  const chamadasAssinaturas: string[] = []
  const criacoes: Record<string, unknown>[] = []
  const criacoesAvulsas: Record<string, unknown>[] = []
  const trocas: Array<{ id: string; corpo: Record<string, unknown> }> = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return Response.json({ usuario: { id: 'u1', nome: papel === 'dono' ? 'Mestre' : 'Rodolfo' } })
    }
    if (url === '/api/espacos/ativo') {
      const resposta: RespostaEspacoAtivo = {
        ...CENARIOS_BLOCOS.muitos,
        demoBlocos: false,
        espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel, blocosLigados },
      }
      return Response.json(resposta)
    }
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === `/api/pessoas/${PESSOA_ID}/ficha`) return Response.json(FICHA_BASE)
    if (url.startsWith('/api/assinaturas') && metodo === 'GET') {
      chamadasAssinaturas.push(url)
      return responderAssinaturas()
    }
    if (url === '/api/assinaturas' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      criacoes.push(corpo)
      if (responderCriar) return responderCriar(corpo)
      return Response.json({ assinatura: { id: ASSINATURA_1_ID, valorCombinadoCentavos: 16200, recebedor: 'espaco' } }, { status: 201 })
    }
    if (/^\/api\/assinaturas\/[^/]+\/trocar$/.test(url) && metodo === 'POST') {
      const id = decodeURIComponent(url.replace('/api/assinaturas/', '').replace('/trocar', ''))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      trocas.push({ id, corpo })
      if (responderTrocar) return responderTrocar(id, corpo)
      return Response.json({
        assinaturaAnterior: { id, fimEm: '2026-12-06' },
        assinaturaNova: { id: ASSINATURA_2_ID, valorCombinadoCentavos: 180000, recebedor: 'espaco' },
      })
    }
    if (url === '/api/cobrancas/avulsas' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      criacoesAvulsas.push(corpo)
      return Response.json(
        {
          cobranca: {
            id: '019a0000-0000-7000-8000-000000009501',
            espacoId: 'espaco-pior-caso',
            pagadorId: corpo.pagadorId,
            vencimento: corpo.vencimento,
            valorTotalCentavos: corpo.valorCentavos,
            situacao: 'aberta',
            estadoProvedor: null,
            idExterno: null,
            linkPagamento: null,
            motivoCancelamento: null,
            valorRecebidoCentavos: 0,
            saldoCentavos: corpo.valorCentavos,
            diasAtraso: 0,
            emAtraso: false,
            dataReferencia: '2026-12-06',
            criadoEm: '2026-12-06T12:00:00.000Z',
            atualizadoEm: '2026-12-06T12:00:00.000Z',
            itens: [],
            recebimentos: [],
          },
        },
        { status: 201 },
      )
    }
    if (url.startsWith('/api/ofertas')) return Response.json({ ofertas: OFERTAS })
    if (url === '/api/descontos') return Response.json({ descontos: DESCONTOS })
    if (url === '/api/organizacoes') {
      return Response.json({ organizacoes: [{ id: ORG_COLEGIO_ID, nome: 'Colégio X' }] })
    }
    if (url.startsWith('/api/niveis/pessoas/')) return Response.json({ hoje: '2026-12-06', atual: null, historico: [], proximaPagina: null })
    if (url.startsWith('/api/presencas/pessoas/')) {
      return Response.json({
        pessoaId: PESSOA_ID,
        periodo: { inicio: '2026-12-01', fim: '2026-12-06' },
        presencas: 1,
        realizadas: 1,
        justificadas: 0,
        faltas: 0,
        percentual: 100,
        ausenciasSeguidas: 0,
        mediaTresMesesAnteriores: {
          inicio: '2026-09-01',
          fim: '2026-11-30',
          presencas: 10,
          realizadas: 12,
          justificadas: 0,
          faltas: 2,
          percentual: 83,
        },
      })
    }
    if (url.includes('/observacoes')) return Response.json({ observacoes: [], total: 0, restritas: 0, fuso: 'America/Sao_Paulo', proximaPagina: null })
    if (url.includes('/api/documentos/pessoas/')) return Response.json({ termos: [], fuso: 'America/Sao_Paulo' })
    return Response.json({})
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [`/clientes/${PESSOA_ID}`] }))} />
    </QueryClientProvider>,
  )
  return { chamadasAssinaturas, criacoes, criacoesAvulsas, trocas }
}

describe('SecaoPlano na ficha (/clientes/:id, DIN.5)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1 e situação do mês DIN.8: dono vê resumo exato com desconto de irmão e situação parcial sem ações de baixa', async () => {
    montarFicha({ papel: 'dono' })

    expect(await screen.findByRole('heading', { name: 'Plano e pagamento' })).toBeInTheDocument()
    expect(
      await screen.findByText('Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10'),
    ).toBeInTheDocument()
    expect(screen.getByText('Parcial · faltam R$ 62,00')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pago' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Trocar plano' })).toBeInTheDocument()
  })

  it('CA2: trocar plano para Anual Sede mostra aviso de novo ciclo, envia troca e exibe as duas no histórico com datas pt-BR', async () => {
    let trocado = false
    const { trocas } = montarFicha({
      papel: 'dono',
      responderAssinaturas: () => {
        if (!trocado) return Response.json(planoBase())
        const anterior = planoBase().vinculos[0]!.vigente!
        return Response.json(
          planoBase({
            vinculos: [
              {
                ...planoBase().vinculos[0]!,
                vigente: {
                  ...anterior,
                  id: ASSINATURA_2_ID,
                  ofertaId: OFERTA_ANUAL_ID,
                  ofertaNome: 'Anual Sede',
                  ofertaPeriodicidade: 'anual',
                  descontoId: null,
                  descontoNome: null,
                  descontoMotivo: null,
                  valorCombinadoCentavos: 180000,
                  inicioEm: '2026-12-06',
                },
                historico: [{ ...anterior, fimEm: '2026-12-06' }],
              },
            ],
          }),
        )
      },
      responderTrocar: () => {
        trocado = true
        return Response.json({
          assinaturaAnterior: { id: ASSINATURA_1_ID, fimEm: '2026-12-06' },
          assinaturaNova: { id: ASSINATURA_2_ID, valorCombinadoCentavos: 180000, recebedor: 'espaco' },
        })
      },
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Trocar plano' }))

    const selectPlano = await screen.findByLabelText('Plano')
    fireEvent.change(selectPlano, { target: { value: OFERTA_ANUAL_ID } })
    fireEvent.change(screen.getByLabelText('Desconto (opcional)'), { target: { value: '' } })

    expect(screen.getByText('Valor combinado: R$ 1.800,00')).toBeInTheDocument()
    expect(screen.getByText(/Periodicidade diferente: começa um novo ciclo hoje/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    expect(await screen.findByText('Plano trocado para Anual Sede.')).toBeInTheDocument()
    expect(trocas).toHaveLength(1)
    expect(trocas[0]).toEqual({
      id: ASSINATURA_1_ID,
      corpo: {
        ofertaId: OFERTA_ANUAL_ID,
        descontoId: null,
        pagadorId: CARLA_ID,
        recebedor: 'espaco',
        organizacaoRecebedoraId: null,
        diaVencimento: 10,
      },
    })

    const historico = await screen.findByRole('list', { name: 'Histórico de planos' })
    expect(within(historico).getByText('Anual Sede · R$ 1.800,00')).toBeInTheDocument()
    expect(within(historico).getByText('Desde 06/12/2026')).toBeInTheDocument()
    expect(within(historico).getByText('Mensal Sede · R$ 162,00')).toBeInTheDocument()
    expect(within(historico).getByText('06/11/2026 a 06/12/2026')).toBeInTheDocument()
  })

  it('estado vazio com Escolher plano, prévia com desconto e erro do servidor "Marque um responsável financeiro" no campo certo', async () => {
    const semPlano = planoBase({
      responsavelFinanceiroId: null,
      pagadores: [{ id: PESSOA_ID, nome: 'Ana Souza', tipo: null, financeiro: false, ehPropriaPessoa: true }],
      vinculos: [{ ...planoBase().vinculos[0]!, vigente: null, historico: [] }],
      situacaoMes: {
        ...planoBase().situacaoMes,
        situacaoMes: 'sem_cobranca',
      },
    })

    montarFicha({
      papel: 'dono',
      responderAssinaturas: () => Response.json(semPlano),
      responderCriar: () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Marque um responsável financeiro',
              details: { pagadorId: ['Marque um responsável financeiro'] },
            },
          }),
          { status: 400 },
        ),
    })

    expect(await screen.findByText('Nenhum plano definido ainda.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Escolher plano' }))

    fireEvent.change(await screen.findByLabelText('Plano'), { target: { value: OFERTA_MENSAL_ID } })
    fireEvent.change(screen.getByLabelText('Desconto (opcional)'), { target: { value: DESCONTO_IRMAO_ID } })
    expect(screen.getByText('Valor combinado: R$ 162,00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))
    expect(await screen.findByText('Marque um responsável financeiro')).toBeInTheDocument()
    expect(screen.getByLabelText('Pagador')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Plano')).toHaveValue(OFERTA_MENSAL_ID)
  })

  it('estado de erro mostra Tentar de novo e múltiplas matrículas mostram cada grupo e recebedor organização', async () => {
    let falhar = true
    const duasMatriculas = planoBase({
      vinculos: [
        planoBase().vinculos[0]!,
        {
          vinculoId: VINCULO_2,
          grupoId: 'g2',
          grupoNome: 'Contraturno Colégio X',
          localId: 'l2',
          localNome: 'Colégio X',
          inicioEm: '2026-03-01',
          fimEm: null,
          ativo: true,
          vigente: {
            ...planoBase().vinculos[0]!.vigente!,
            id: ASSINATURA_2_ID,
            vinculoId: VINCULO_2,
            descontoId: null,
            descontoNome: null,
            descontoMotivo: null,
            recebedor: 'organizacao',
            organizacaoRecebedoraId: ORG_COLEGIO_ID,
            organizacaoRecebedoraNome: 'Colégio X',
          },
          historico: [],
        },
      ],
    })

    montarFicha({
      papel: 'dono',
      responderAssinaturas: () =>
        falhar
          ? new Response(
              JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha ao consultar assinaturas.' } }),
              { status: 500 },
            )
          : Response.json(duasMatriculas),
    })

    expect(await screen.findByText('Falha ao consultar assinaturas.')).toBeInTheDocument()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText('Mensal Sede · recebe Colégio X')).toBeInTheDocument()
    const secao = screen.getByRole('heading', { name: 'Plano e pagamento' }).closest('[data-slot="card"]')!
    expect(within(secao as HTMLElement).getByText('Infantil 6 a 9 (Sede)')).toBeInTheDocument()
    expect(within(secao as HTMLElement).getByText('Contraturno Colégio X (Colégio X)')).toBeInTheDocument()
  })

  it('CA4: ficha aberta pela equipe não mostra "Plano e pagamento" e não consulta /api/assinaturas', async () => {
    const { chamadasAssinaturas } = montarFicha({ papel: 'equipe' })

    expect(await screen.findByRole('heading', { name: 'Ana Souza' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Plano e pagamento' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Escolher plano|Trocar plano|Nova cobrança avulsa/i })).not.toBeInTheDocument()
    expect(chamadasAssinaturas).toHaveLength(0)
  })

  it('DIN.10: na ficha do dono, "Nova cobrança avulsa" pré-seleciona o responsável financeiro e cria a cobrança', async () => {
    const { criacoesAvulsas } = montarFicha({ papel: 'dono' })

    const botaoNova = await screen.findByRole('button', { name: 'Nova cobrança avulsa' })
    fireEvent.click(botaoNova)

    const selectPagador = await screen.findByLabelText('Pagador')
    expect(selectPagador).toHaveValue(CARLA_ID)

    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Judogi' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '120,00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar cobrança avulsa' }))

    expect(await screen.findByText('Cobrança avulsa criada.')).toBeInTheDocument()
    expect(criacoesAvulsas).toEqual([
      {
        pagadorId: CARLA_ID,
        ofertaId: null,
        descricao: 'Judogi',
        valorCentavos: 12_000,
        vencimento: '2026-12-06',
      },
    ])
  })
})
