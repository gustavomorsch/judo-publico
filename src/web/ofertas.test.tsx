import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deslocarDataIso } from '@/lib/agenda'
import {
  formatarDataIsoBr,
  type OfertaComPrecoDto,
  type OfertaDetalhadaDto,
  type PrecoOfertaDto,
} from '@/lib/dinheiro'
import type { LocalDto } from '@/lib/locais'
import type { BlocoId, TrocasDicionarioEspaco } from '@/pacotes/tipos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

function hojeIsoUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

const LOCAL_SEDE: LocalDto = {
  id: '019a0000-0000-7000-8000-000000001001',
  espacoId: 'espaco-pior-caso',
  nome: 'Sede',
  tipo: 'sede',
  endereco: null,
  organizacaoId: null,
  organizacaoNome: null,
  ativo: true,
  gruposAtivos: 2,
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-01T12:00:00.000Z',
}

const LOCAL_COLEGIO: LocalDto = {
  id: '019a0000-0000-7000-8000-000000001002',
  espacoId: 'espaco-pior-caso',
  nome: 'Colégio X',
  tipo: 'colegio_parceiro',
  endereco: null,
  organizacaoId: null,
  organizacaoNome: null,
  ativo: true,
  gruposAtivos: 1,
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-01T12:00:00.000Z',
}

function criarOfertaMensalBase(dataRef = hojeIsoUtc()): OfertaComPrecoDto {
  const inicio = deslocarDataIso(dataRef, -30)
  return {
    id: '019a0000-0000-7000-8000-000000002001',
    espacoId: 'espaco-pior-caso',
    nome: 'Mensal Sede',
    tipo: 'recorrente',
    periodicidade: 'mensal',
    creditos: null,
    validadeDias: null,
    localId: LOCAL_SEDE.id,
    localNome: LOCAL_SEDE.nome,
    idadeMin: 6,
    idadeMax: 12,
    ativa: true,
    criadoEm: '2026-12-01T12:00:00.000Z',
    atualizadoEm: '2026-12-01T12:00:00.000Z',
    dataReferencia: dataRef,
    precoVigente: {
      id: '019a0000-0000-7000-8000-000000003001',
      espacoId: 'espaco-pior-caso',
      ofertaId: '019a0000-0000-7000-8000-000000002001',
      valorCentavos: 18_000,
      valeDesde: inicio,
      criadoEm: '2026-12-01T12:00:00.000Z',
      atualizadoEm: '2026-12-01T12:00:00.000Z',
    },
    proximoReajuste: null,
    assinaturasAtivas: 0,
  }
}

function criarOfertaCreditosBase(dataRef = hojeIsoUtc()): OfertaComPrecoDto {
  const inicio = deslocarDataIso(dataRef, -15)
  return {
    id: '019a0000-0000-7000-8000-000000002002',
    espacoId: 'espaco-pior-caso',
    nome: 'Pacote 10 créditos',
    tipo: 'creditos',
    periodicidade: null,
    creditos: 10,
    validadeDias: 90,
    localId: null,
    localNome: null,
    idadeMin: null,
    idadeMax: null,
    ativa: true,
    criadoEm: '2026-12-01T12:00:00.000Z',
    atualizadoEm: '2026-12-01T12:00:00.000Z',
    dataReferencia: dataRef,
    precoVigente: {
      id: '019a0000-0000-7000-8000-000000003002',
      espacoId: 'espaco-pior-caso',
      ofertaId: '019a0000-0000-7000-8000-000000002002',
      valorCentavos: 32_000,
      valeDesde: inicio,
      criadoEm: '2026-12-01T12:00:00.000Z',
      atualizadoEm: '2026-12-01T12:00:00.000Z',
    },
    proximoReajuste: null,
    assinaturasAtivas: 0,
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

function montarApp({
  papel = 'dono',
  blocosLigados,
  dicionario,
  ofertasIniciais = [criarOfertaMensalBase(), criarOfertaCreditosBase()],
  locaisIniciais = [LOCAL_SEDE, LOCAL_COLEGIO],
  responderListar,
  responderCriar,
  responderAtualizar,
  responderReajustar,
}: {
  papel?: 'dono' | 'equipe'
  blocosLigados?: readonly BlocoId[]
  dicionario?: TrocasDicionarioEspaco
  ofertasIniciais?: OfertaComPrecoDto[]
  locaisIniciais?: LocalDto[]
  responderListar?: () => Promise<Response> | Response
  responderCriar?: (corpo: Record<string, unknown>) => Promise<Response> | Response
  responderAtualizar?: (id: string, corpo: Record<string, unknown>) => Promise<Response> | Response
  responderReajustar?: (id: string, corpo: Record<string, unknown>) => Promise<Response> | Response
} = {}) {
  const dataRef = hojeIsoUtc()
  let listaAtual = [...ofertasIniciais]
  const criacoes: Record<string, unknown>[] = []
  const atualizacoes: Array<{ id: string; corpo: Record<string, unknown> }> = []
  const reajustes: Array<{ id: string; corpo: Record<string, unknown> }> = []
  const chamadasLocais: string[] = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), {
        status: 200,
      })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(
        JSON.stringify(dadosComPapel(papel, { blocosLigados, dicionario })),
        { status: 200 },
      )
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: dataRef, fuso: 'America/Sao_Paulo', espacoNome: 'Escola', cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url.startsWith('/api/locais') && metodo === 'GET') {
      chamadasLocais.push(url)
      return new Response(JSON.stringify({ locais: locaisIniciais }), { status: 200 })
    }
    if (url.startsWith('/api/ofertas') && metodo === 'GET') {
      if (responderListar) return responderListar()
      return new Response(JSON.stringify({ ofertas: listaAtual }), { status: 200 })
    }
    if (url === '/api/ofertas' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      criacoes.push(corpo)
      if (responderCriar) return responderCriar(corpo)
      const novoId = `019a0000-0000-7000-8000-0000000099${String(criacoes.length).padStart(2, '0')}`
      const localEncontrado = locaisIniciais.find((l) => l.id === corpo.localId) ?? null
      const precoInicial: PrecoOfertaDto = {
        id: `019a0000-0000-7000-8000-0000000088${String(criacoes.length).padStart(2, '0')}`,
        espacoId: 'espaco-pior-caso',
        ofertaId: novoId,
        valorCentavos: Number(corpo.valorCentavos),
        valeDesde: dataRef,
        criadoEm: '2026-12-05T13:00:00.000Z',
        atualizadoEm: '2026-12-05T13:00:00.000Z',
      }
      const nova: OfertaDetalhadaDto = {
        id: novoId,
        espacoId: 'espaco-pior-caso',
        nome: String(corpo.nome),
        tipo: corpo.tipo as OfertaComPrecoDto['tipo'],
        periodicidade: (corpo.periodicidade as OfertaComPrecoDto['periodicidade']) ?? null,
        creditos: typeof corpo.creditos === 'number' ? corpo.creditos : null,
        validadeDias: typeof corpo.validadeDias === 'number' ? corpo.validadeDias : null,
        localId: typeof corpo.localId === 'string' ? corpo.localId : null,
        localNome: localEncontrado?.nome ?? null,
        idadeMin: typeof corpo.idadeMin === 'number' ? corpo.idadeMin : null,
        idadeMax: typeof corpo.idadeMax === 'number' ? corpo.idadeMax : null,
        ativa: true,
        criadoEm: '2026-12-05T13:00:00.000Z',
        atualizadoEm: '2026-12-05T13:00:00.000Z',
        dataReferencia: dataRef,
        precoVigente: precoInicial,
        proximoReajuste: null,
        assinaturasAtivas: 0,
        precos: [precoInicial],
      }
      listaAtual = [nova, ...listaAtual]
      return new Response(JSON.stringify({ oferta: nova }), { status: 201 })
    }
    if (/^\/api\/ofertas\/[^/]+\/precos$/.test(url) && metodo === 'POST') {
      const id = decodeURIComponent(url.replace('/api/ofertas/', '').replace('/precos', ''))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      reajustes.push({ id, corpo })
      if (responderReajustar) return responderReajustar(id, corpo)
      const encontrada = listaAtual.find((o) => o.id === id)!
      const novoPreco: PrecoOfertaDto = {
        id: `019a0000-0000-7000-8000-0000000077${String(reajustes.length).padStart(2, '0')}`,
        espacoId: 'espaco-pior-caso',
        ofertaId: id,
        valorCentavos: Number(corpo.valorCentavos),
        valeDesde: String(corpo.valeDesde),
        criadoEm: '2026-12-05T13:00:00.000Z',
        atualizadoEm: '2026-12-05T13:00:00.000Z',
      }
      const ehFuturo = novoPreco.valeDesde > encontrada.dataReferencia
      const atualizada: OfertaDetalhadaDto = {
        ...encontrada,
        precoVigente: ehFuturo ? encontrada.precoVigente : novoPreco,
        proximoReajuste: ehFuturo ? novoPreco : encontrada.proximoReajuste,
        precos: [novoPreco],
      }
      listaAtual = listaAtual.map((o) => (o.id === id ? atualizada : o))
      return new Response(JSON.stringify({ preco: novoPreco, oferta: atualizada }), { status: 201 })
    }
    if (url.startsWith('/api/ofertas/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.replace('/api/ofertas/', ''))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      atualizacoes.push({ id, corpo })
      if (responderAtualizar) return responderAtualizar(id, corpo)
      const encontrada = listaAtual.find((o) => o.id === id)!
      const localIdFinal =
        corpo.localId === undefined ? encontrada.localId : (corpo.localId as string | null)
      const localEncontrado = locaisIniciais.find((l) => l.id === localIdFinal) ?? null
      const atualizada: OfertaDetalhadaDto = {
        ...encontrada,
        nome: typeof corpo.nome === 'string' ? corpo.nome : encontrada.nome,
        localId: localIdFinal,
        localNome: localIdFinal ? (localEncontrado?.nome ?? encontrada.localNome) : null,
        idadeMin:
          corpo.idadeMin === undefined ? encontrada.idadeMin : (corpo.idadeMin as number | null),
        idadeMax:
          corpo.idadeMax === undefined ? encontrada.idadeMax : (corpo.idadeMax as number | null),
        ativa: typeof corpo.ativa === 'boolean' ? corpo.ativa : encontrada.ativa,
        atualizadoEm: '2026-12-05T14:00:00.000Z',
        precos: encontrada.precoVigente ? [encontrada.precoVigente] : [],
      }
      listaAtual = listaAtual.map((o) => (o.id === id ? atualizada : o))
      return new Response(JSON.stringify({ oferta: atualizada }), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: ['/ofertas'] }))} />
    </QueryClientProvider>,
  )
  return { criacoes, atualizacoes, reajustes, chamadasLocais }
}

describe('TelaOfertas (/ofertas, DIN.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1: lista mostra cada plano com tipo, preço vigente, local, faixa etária e respeita o dicionário', async () => {
    montarApp()

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    const lista = await screen.findByRole('list', { name: 'Lista de planos' })
    expect(
      within(lista).getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Mensal Sede · R$ 180,00 por mês'),
    ).toBeInTheDocument()
    expect(within(lista).getByText('Recorrente')).toBeInTheDocument()
    expect(within(lista).getByText('Sede')).toBeInTheDocument()
    expect(within(lista).getByText('6 a 12 anos')).toBeInTheDocument()

    expect(
      within(lista).getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Pacote 10 créditos · R$ 320,00'),
    ).toBeInTheDocument()
    expect(within(lista).getByText('Pacote de créditos')).toBeInTheDocument()
    expect(within(lista).getByText('10 créditos · validade de 90 dias')).toBeInTheDocument()
  })

  it('usa o termo configurado no dicionário do espaço em título, menu e botões (nunca "Planos" fixo)', async () => {
    montarApp({
      dicionario: {
        oferta: { singular: 'modalidade', plural: 'modalidades', genero: 'f' },
      },
      ofertasIniciais: [],
    })

    expect(await screen.findByRole('heading', { name: 'Modalidades' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Modalidades' })).toHaveAttribute('href', '/ofertas')
    expect(screen.getByRole('button', { name: 'Nova modalidade' })).toBeInTheDocument()
    expect(screen.getByText('Nenhuma modalidade cadastrada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar primeira modalidade' })).toBeInTheDocument()
  })

  it('CA2: "Reajustar" com R$ 200,00 a partir de data futura mostra "Passa a R$ 200,00 em DD/MM/AAAA"', async () => {
    const dataFutura = deslocarDataIso(hojeIsoUtc(), 90)
    const dataFuturaBr = formatarDataIsoBr(dataFutura)
    const { reajustes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reajustar Mensal Sede' }))

    fireEvent.change(screen.getByLabelText('Novo valor (R$)'), { target: { value: '200,00' } })
    fireEvent.change(screen.getByLabelText('Vale a partir de'), { target: { value: dataFutura } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar reajuste' }))

    expect(await screen.findByText(`Passa a R$ 200,00 em ${dataFuturaBr}`)).toBeInTheDocument()
    expect(reajustes).toEqual([
      {
        id: '019a0000-0000-7000-8000-000000002001',
        corpo: { valorCentavos: 20_000, valeDesde: dataFutura },
      },
    ])
  })

  it('CA2 erro do servidor: data repetida (409) aparece no campo de data, foca o campo e preserva o digitado', async () => {
    const dataRepetida = deslocarDataIso(hojeIsoUtc(), 60)
    montarApp({
      responderReajustar: () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              message: 'Já existe um preço cadastrado para esta data.',
            },
          }),
          { status: 409 },
        ),
    })

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reajustar Mensal Sede' }))
    fireEvent.change(screen.getByLabelText('Novo valor (R$)'), { target: { value: '215,50' } })
    fireEvent.change(screen.getByLabelText('Vale a partir de'), { target: { value: dataRepetida } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar reajuste' }))

    expect(
      await screen.findByText('Já existe um preço cadastrado para esta data.'),
    ).toBeInTheDocument()
    const campoData = screen.getByLabelText('Vale a partir de') as HTMLInputElement
    expect(document.activeElement).toBe(campoData)
    expect(campoData.value).toBe(dataRepetida)
    expect((screen.getByLabelText('Novo valor (R$)') as HTMLInputElement).value).toBe('215,50')
  })

  it('CA2 data mínima: campo define min=hoje, recusa data anterior a hoje no cliente com foco no campo e aceita hoje', async () => {
    const hojeRef = hojeIsoUtc()
    const ontem = deslocarDataIso(hojeRef, -1)
    const { reajustes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reajustar Mensal Sede' }))

    const campoData = screen.getByLabelText('Vale a partir de') as HTMLInputElement
    expect(campoData).toHaveAttribute('min', hojeRef)

    fireEvent.change(screen.getByLabelText('Novo valor (R$)'), { target: { value: '205,00' } })
    fireEvent.change(campoData, { target: { value: ontem } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar reajuste' }))

    expect(
      await screen.findByText('A data do reajuste não pode ser anterior a hoje.'),
    ).toBeInTheDocument()
    expect(document.activeElement).toBe(campoData)
    expect(campoData.value).toBe(ontem)
    expect((screen.getByLabelText('Novo valor (R$)') as HTMLInputElement).value).toBe('205,00')
    expect(reajustes).toHaveLength(0)

    // Data de hoje é aceita e envia normalmente.
    fireEvent.change(campoData, { target: { value: hojeRef } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar reajuste' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      `Reajuste de "Mensal Sede" salvo (R$ 205,00 a partir de ${formatarDataIsoBr(hojeRef)}).`,
    )
    expect(reajustes).toEqual([
      {
        id: '019a0000-0000-7000-8000-000000002001',
        corpo: { valorCentavos: 20_500, valeDesde: hojeRef },
      },
    ])
  })

  it('CA3: mostra apenas "Desativar" e "Reativar" (nunca "Excluir") e atualiza o estado via PATCH', async () => {
    const { atualizacoes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Excluir/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Desativar Mensal Sede' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Plano "Mensal Sede" desativado.')
    expect(screen.getByText('Desativado')).toBeInTheDocument()
    expect(atualizacoes).toEqual([
      { id: '019a0000-0000-7000-8000-000000002001', corpo: { ativa: false } },
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Reativar Mensal Sede' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Plano "Mensal Sede" reativado.')
  })

  it('CA4: campo de valor grava 18000 centavos para "180" e 18050 centavos para "180,50"', async () => {
    const { criacoes } = montarApp({ ofertasIniciais: [] })

    expect(await screen.findByText('Nenhum plano cadastrado')).toBeInTheDocument()

    // Primeiro plano com "180" -> 18000 centavos.
    fireEvent.click(screen.getByRole('button', { name: 'Criar primeiro plano' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Anual Colégio X' } })
    fireEvent.change(screen.getByLabelText('Periodicidade'), { target: { value: 'anual' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '180' } })
    fireEvent.change(screen.getByLabelText('Local (opcional)'), { target: { value: LOCAL_COLEGIO.id } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Plano "Anual Colégio X" criado.')

    // Segundo plano com "180,50" -> 18050 centavos.
    fireEvent.click(screen.getByRole('button', { name: 'Novo plano' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Taxa com centavos' } })
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'avulsa' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '180,50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Plano "Taxa com centavos" criado.')

    expect(criacoes).toEqual([
      {
        nome: 'Anual Colégio X',
        tipo: 'recorrente',
        periodicidade: 'anual',
        valorCentavos: 18_000,
        localId: LOCAL_COLEGIO.id,
        idadeMin: null,
        idadeMax: null,
      },
      {
        nome: 'Taxa com centavos',
        tipo: 'avulsa',
        valorCentavos: 18_050,
        localId: null,
        idadeMin: null,
        idadeMax: null,
      },
    ])
  })

  it('permite editar nome, local e faixa etária de um plano existente', async () => {
    const { atualizacoes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Editar Mensal Sede' }))

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Mensal Sede Infantil' } })
    fireEvent.change(screen.getByLabelText('Idade mínima (opcional)'), { target: { value: '7' } })
    fireEvent.change(screen.getByLabelText('Idade máxima (opcional)'), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Plano "Mensal Sede Infantil" atualizado.',
    )
    expect(atualizacoes).toEqual([
      {
        id: '019a0000-0000-7000-8000-000000002001',
        corpo: {
          nome: 'Mensal Sede Infantil',
          localId: LOCAL_SEDE.id,
          idadeMin: 7,
          idadeMax: 10,
        },
      },
    ])
  })

  it('exibe os quatro estados: carregando, erro com Tentar de novo (sem lista vazia), vazio e sucesso', async () => {
    let resolverLista: ((resposta: Response) => void) | undefined
    let tentativa = 0
    montarApp({
      responderListar: () => {
        tentativa += 1
        if (tentativa === 1) {
          return new Promise<Response>((resolver) => {
            resolverLista = resolver
          })
        }
        return new Response(JSON.stringify({ ofertas: [] }), { status: 200 })
      },
    })

    expect(await screen.findByLabelText('Carregando os planos')).toHaveAttribute('aria-busy', 'true')
    resolverLista?.(
      new Response(JSON.stringify({ error: { message: 'Falha temporária no servidor.' } }), {
        status: 500,
      }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária no servidor.')
    expect(screen.queryByText('Nenhum plano cadastrado')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum plano cadastrado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar primeiro plano' })).toBeInTheDocument()
  })

  it('mostra erro por campo, foca primeiro campo inválido, bloqueia clique duplo e preserva o digitado no erro do servidor', async () => {
    let resolverCriar: ((resposta: Response) => void) | undefined
    const { criacoes } = montarApp({
      responderCriar: () =>
        new Promise<Response>((resolver) => {
          resolverCriar = resolver
        }),
    })

    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Novo plano' }))

    // Envio vazio foca o campo Nome.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))
    expect(screen.getByText('Informe o nome do plano.')).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByLabelText('Nome'))
    expect(criacoes).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Pacote Especial' } })
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'creditos' } })
    fireEvent.change(screen.getByLabelText('Quantidade de créditos'), { target: { value: '12' } })
    fireEvent.change(screen.getByLabelText('Validade (dias)'), { target: { value: '60' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '250,00' } })

    // Clique duplo dispara apenas um POST e desabilita o botão.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar plano' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Salvando...' })).toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Salvando...' }))
    expect(criacoes).toHaveLength(1)

    // Erro por campo vindo do servidor preserva o que o usuário digitou.
    resolverCriar?.(
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Verifique os dados informados.',
            details: { valorCentavos: ['O valor ultrapassa o limite permitido.'] },
          },
        }),
        { status: 400 },
      ),
    )

    expect(await screen.findByText('O valor ultrapassa o limite permitido.')).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByLabelText('Valor (R$)'))
    expect((screen.getByLabelText('Nome') as HTMLInputElement).value).toBe('Pacote Especial')
    expect((screen.getByLabelText('Valor (R$)') as HTMLInputElement).value).toBe('250,00')
  })

  it('pior caso: nome de 120 caracteres sem espaço, valor grande, 1 crédito/1 dia e preço ausente sem textos quebrados', async () => {
    const dataRef = hojeIsoUtc()
    const dataFutura = deslocarDataIso(dataRef, 45)
    const nomeLongo = 'PlanoSuperExtensoParaEscolasComMultiplosHorariosEModalidadesSemNenhumEspaco'.padEnd(
      120,
      'Z',
    )
    montarApp({
      ofertasIniciais: [
        {
          id: '019a0000-0000-7000-8000-000000009901',
          espacoId: 'espaco-pior-caso',
          nome: nomeLongo,
          tipo: 'creditos',
          periodicidade: null,
          creditos: 1,
          validadeDias: 1,
          localId: null,
          localNome: null,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
          criadoEm: '2026-12-05T12:00:00.000Z',
          atualizadoEm: '2026-12-05T12:00:00.000Z',
          dataReferencia: dataRef,
          precoVigente: {
            id: '019a0000-0000-7000-8000-000000009902',
            espacoId: 'espaco-pior-caso',
            ofertaId: '019a0000-0000-7000-8000-000000009901',
            valorCentavos: 99_999_999,
            valeDesde: dataRef,
            criadoEm: '2026-12-05T12:00:00.000Z',
            atualizadoEm: '2026-12-05T12:00:00.000Z',
          },
          proximoReajuste: {
            id: '019a0000-0000-7000-8000-000000009903',
            espacoId: 'espaco-pior-caso',
            ofertaId: '019a0000-0000-7000-8000-000000009901',
            valorCentavos: 100_000_000,
            valeDesde: dataFutura,
            criadoEm: '2026-12-05T12:00:00.000Z',
            atualizadoEm: '2026-12-05T12:00:00.000Z',
          },
          assinaturasAtivas: 1,
        },
        {
          id: '019a0000-0000-7000-8000-000000009904',
          espacoId: 'espaco-pior-caso',
          nome: 'Avulsa futura',
          tipo: 'avulsa',
          periodicidade: null,
          creditos: null,
          validadeDias: null,
          localId: null,
          localNome: null,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
          criadoEm: '2026-12-05T12:00:00.000Z',
          atualizadoEm: '2026-12-05T12:00:00.000Z',
          dataReferencia: dataRef,
          precoVigente: null,
          proximoReajuste: null,
          assinaturasAtivas: 0,
        },
      ],
    })

    expect(await screen.findByText(nomeLongo)).toBeInTheDocument()
    expect(screen.getByText('R$ 999.999,99')).toBeInTheDocument()
    expect(screen.getByText('1 crédito · validade de 1 dia')).toBeInTheDocument()
    expect(
      screen.getByText(`Passa a R$ 1.000.000,00 em ${formatarDataIsoBr(dataFutura)}`),
    ).toBeInTheDocument()
    expect(screen.getByText('Valor não informado')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
  })

  it('bloqueia acesso da equipe, devolve Página não encontrada com bloco desligado e não consulta locais se agenda estiver desligada', async () => {
    const primeira = montarApp({ papel: 'equipe' })
    expect(
      await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' }),
    ).toBeInTheDocument()
    expect(primeira.chamadasLocais).toHaveLength(0)
  })

  it('devolve Página não encontrada quando o bloco dinheiro está desligado', async () => {
    montarApp({ papel: 'dono', blocosLigados: ['nucleo'] })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument()
  })

  it('funciona sem consultar /api/locais quando o bloco agenda está desligado', async () => {
    const { chamadasLocais } = montarApp({
      papel: 'dono',
      blocosLigados: ['nucleo', 'dinheiro'],
    })
    expect(await screen.findByRole('heading', { name: 'Planos' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Novo plano' }))
    expect(screen.queryByLabelText('Local (opcional)')).not.toBeInTheDocument()
    expect(chamadasLocais).toHaveLength(0)
  })

  it('DIN.5 (DIN.3 seção 2.3): exibe contador assinaturasAtivas pelo dicionário no singular e no plural e omite quando zero', async () => {
    const mensal = { ...criarOfertaMensalBase(), assinaturasAtivas: 3 }
    const creditos = { ...criarOfertaCreditosBase(), assinaturasAtivas: 1 }
    const semAssinatura = {
      ...criarOfertaCreditosBase(),
      id: '019a0000-0000-7000-8000-000000002099',
      nome: 'Avulsa sem uso',
      assinaturasAtivas: 0,
    }

    montarApp({
      papel: 'dono',
      ofertasIniciais: [mensal, creditos, semAssinatura],
    })

    expect(await screen.findByText('3 alunos')).toBeInTheDocument()
    expect(screen.getByText('1 aluno')).toBeInTheDocument()
    expect(screen.queryByText('0 alunos')).not.toBeInTheDocument()
  })
})
