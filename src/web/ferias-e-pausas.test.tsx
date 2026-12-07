// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { criarRoteador } from './rotas'
import { SecaoPlano } from './ficha-plano'
import type { EspacoUsuario } from './espacos-api'
import type { FichaDto } from '@/lib/ficha'

const ESPACO_DONO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas', 'agenda', 'dinheiro'],
}

const ESPACO_EQUIPE: EspacoUsuario = {
  ...ESPACO_DONO,
  papel: 'equipe',
}

function criarFichaBase(): FichaDto {
  return {
    pessoa: {
      id: '019a0000-0000-7000-8000-000000000205',
      nome: 'Gabriel Conceição Albuquerque Nascimento da Silva Ferreira',
      idade: 10,
      dataNascimento: '2016-05-10',
      telefone: null,
    },
    situacao: {
      ativo: true,
      desde: '2026-01-01',
    },
    vinculos: [],
    ultimoGrupoId: null,
    responsaveis: [],
    secoes: [],
    linhaDoTempo: [],
  }
}

function respostaJson(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TelaFeriasEPausas (/configuracoes/ferias-e-pausas, DIN.11)', () => {
  function montarRota(papel: 'dono' | 'equipe') {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const router = criarRoteador(
      createMemoryHistory({ initialEntries: ['/configuracoes/ferias-e-pausas'] }),
    )
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    return { papel }
  }

  it('cobre estados de erro com retentativa, vazio, pior caso (textos longos e motivo ausente), criação e encerramento', async () => {
    let falharPrimeira = true
    const regrasEstado: Array<{
      id: string
      espacoId: string
      nome: string
      inicio: string
      fim: string
      regra: 'normal' | 'desconto' | 'pausar'
      percentual: number | null
      localId: string | null
      localNome: string | null
      ativa: boolean
      criadoEm: string
      atualizadoEm: string
    }> = [
      {
        id: '019a0000-0000-7000-8000-000000001881',
        espacoId: ESPACO_DONO.id,
        nome: 'RecessoEstendidoDeInvernoComDescontoEspecialParaTodosLocais1',
        inicio: '2027-07-01',
        fim: '2027-07-31',
        regra: 'desconto',
        percentual: 50,
        localId: null,
        localNome: null,
        ativa: true,
        criadoEm: '2026-12-01T12:00:00.000Z',
        atualizadoEm: '2026-12-01T12:00:00.000Z',
      },
    ]
    const pausasEstado = [
      {
        id: '019a0000-0000-7000-8000-000000001891',
        espacoId: ESPACO_DONO.id,
        assinaturaId: '019a0000-0000-7000-8000-000000001831',
        inicio: '2027-08-01',
        fim: '2027-08-31',
        motivo: null,
        ativa: true,
        criadoEm: '2026-12-01T12:00:00.000Z',
        atualizadoEm: '2026-12-01T12:00:00.000Z',
        pessoaId: '019a0000-0000-7000-8000-000000000205',
        pessoaNome: 'Maria Fernanda Conceição Albuquerque Nascimento da Silva Ferreira',
        ofertaNome: 'Mensal Sede',
        grupoNome: 'Infantil',
        localNome: 'Unidade Principal do Centro Histórico',
      },
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const metodo = init?.method ?? 'GET'
      if (url === '/api/auth/sessao') {
        return respostaJson({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
      }
      if (url === '/api/espacos/ativo') {
        return respostaJson({ espaco: ESPACO_DONO, membros: [], demoBlocos: false })
      }
      if (url === '/api/teste/papeis') {
        return respostaJson({ disponivel: false }, 404)
      }
      if (url === '/api/locais') {
        return respostaJson({
          locais: [
            { id: '019a0000-0000-7000-8000-000000000701', nome: 'Sede', ativo: true },
            { id: '019a0000-0000-7000-8000-000000000703', nome: 'Colégio X', ativo: true },
          ],
        })
      }
      if (url === '/api/regras-periodo' && metodo === 'GET') {
        if (falharPrimeira) {
          falharPrimeira = false
          return respostaJson({ error: { message: 'Falha temporária nas regras.' } }, 500)
        }
        return respostaJson({ regras: [...regrasEstado] })
      }
      if (url === '/api/pausas' && metodo === 'GET') {
        return respostaJson({ pausas: [...pausasEstado] })
      }
      if (url === '/api/regras-periodo' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          nome: string
          inicio: string
          fim: string
          regra: 'normal' | 'desconto' | 'pausar'
          percentual: number | null
          localId: string | null
        }
        const nova = {
          id: '019a0000-0000-7000-8000-000000001889',
          espacoId: ESPACO_DONO.id,
          nome: corpo.nome,
          inicio: corpo.inicio,
          fim: corpo.fim,
          regra: corpo.regra,
          percentual: corpo.percentual,
          localId: corpo.localId,
          localNome: corpo.localId ? 'Colégio X' : null,
          ativa: true,
          criadoEm: '2026-12-01T12:00:00.000Z',
          atualizadoEm: '2026-12-01T12:00:00.000Z',
        }
        regrasEstado.push(nova)
        return respostaJson({ regra: nova }, 201)
      }
      if (url.startsWith('/api/regras-periodo/') && metodo === 'PATCH') {
        const id = url.split('/').at(-1)
        const idx = regrasEstado.findIndex((r) => r.id === id)
        const removida = regrasEstado.splice(idx, 1)[0]!
        return respostaJson({ regra: { ...removida, ativa: false } })
      }
      if (url.startsWith('/api/pausas/') && metodo === 'PATCH') {
        const id = url.split('/').at(-1)
        const idx = pausasEstado.findIndex((p) => p.id === id)
        const removida = pausasEstado.splice(idx, 1)[0]!
        return respostaJson({ pausa: { ...removida, ativa: false } })
      }
      return respostaJson({})
    })
    vi.stubGlobal('fetch', fetchMock)

    montarRota('dono')

    // 1. Erro com retentativa na seção de regras + aviso de efeito não retroativo.
    expect(await screen.findByText('Falha temporária nas regras.')).toBeInTheDocument()
    expect(
      screen.getByText(/não alteram essa cobrança/i),
    ).toBeInTheDocument()

    // 2. Retenta e exibe dados de pior caso (nome de 60 chars, nome longo brasileiro, motivo ausente).
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(
      await screen.findByText('RecessoEstendidoDeInvernoComDescontoEspecialParaTodosLocais1'),
    ).toBeInTheDocument()
    expect(screen.getByText('Desconto de 50%')).toBeInTheDocument()
    expect(
      screen.getByText('Maria Fernanda Conceição Albuquerque Nascimento da Silva Ferreira'),
    ).toBeInTheDocument()

    // 3. Cria nova regra ligada ao local Colégio X.
    fireEvent.click(screen.getByRole('button', { name: 'Nova regra' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Férias de janeiro' } })
    fireEvent.change(screen.getByLabelText('Início'), { target: { value: '2027-01-01' } })
    fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2027-01-31' } })
    fireEvent.change(screen.getByLabelText('Tipo de regra'), { target: { value: 'pausar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar regra' }))

    expect(await screen.findByText('Regra "Férias de janeiro" criada.')).toBeInTheDocument()
    expect(await screen.findByText('Férias de janeiro')).toBeInTheDocument()

    // 4. Encerra pausa individual -> cai no estado vazio da seção de pausas.
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Encerrar pausa de Maria Fernanda Conceição Albuquerque Nascimento da Silva Ferreira',
      }),
    )
    expect(await screen.findByText('Pausa encerrada.')).toBeInTheDocument()
    expect(await screen.findByText('Nenhuma pausa ativa ou futura')).toBeInTheDocument()
  })

  it('bloqueia equipe em /configuracoes/ferias-e-pausas sem chamar a API de regras', async () => {
    const chamadasRegras: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url === '/api/auth/sessao') {
          return respostaJson({ usuario: { id: 'u-eq', nome: 'Rodolfo' } })
        }
        if (url === '/api/espacos/ativo') {
          return respostaJson({ espaco: ESPACO_EQUIPE, membros: [], demoBlocos: false })
        }
        if (url.startsWith('/api/regras-periodo') || url.startsWith('/api/pausas')) {
          chamadasRegras.push(url)
        }
        return respostaJson({})
      }),
    )

    montarRota('equipe')

    expect(
      await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' }),
    ).toBeInTheDocument()
    expect(chamadasRegras).toEqual([])
  })
})

describe('SecaoPlano na ficha: Pausar plano e encerrar pausa (DIN.11)', () => {
  it('permite pausar assinatura recorrente ativa, exibe pausa programada e permite encerrar', async () => {
    let pausasAtuais: Array<{
      id: string
      espacoId: string
      assinaturaId: string
      inicio: string
      fim: string
      motivo: 'lesao' | 'viagem' | 'financeiro' | 'outro' | null
      ativa: boolean
      criadoEm: string
      atualizadoEm: string
    }> = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const metodo = init?.method ?? 'GET'
      if (url.startsWith('/api/assinaturas?pessoaId=')) {
        return respostaJson({
          pessoaId: '019a0000-0000-7000-8000-000000000205',
          pessoaNome: 'Gabriel',
          dataReferencia: '2026-11-15',
          fuso: 'America/Sao_Paulo',
          responsavelFinanceiroId: '019a0000-0000-7000-8000-000000000204',
          pagadores: [],
          situacaoMes: {
            mes: '2026-11',
            pessoaId: '019a0000-0000-7000-8000-000000000205',
            dataReferencia: '2026-11-15',
            situacaoMes: 'pago',
            previstoCentavos: 18000,
            recebidoCentavos: 18000,
            emAbertoCentavos: 0,
            maiorDiasAtraso: 0,
            cobrancas: [],
          },
          vinculos: [
            {
              vinculoId: '019a0000-0000-7000-8000-000000001101',
              grupoId: '019a0000-0000-7000-8000-000000000901',
              grupoNome: 'Infantil',
              localId: '019a0000-0000-7000-8000-000000000701',
              localNome: 'Sede',
              inicioEm: '2026-01-01',
              fimEm: null,
              ativo: true,
              vigente: {
                id: '019a0000-0000-7000-8000-000000001831',
                espacoId: ESPACO_DONO.id,
                vinculoId: '019a0000-0000-7000-8000-000000001101',
                ofertaId: '019a0000-0000-7000-8000-000000001801',
                descontoId: null,
                valorCombinadoCentavos: 18000,
                pagadorId: '019a0000-0000-7000-8000-000000000204',
                recebedor: 'espaco',
                organizacaoRecebedoraId: null,
                diaVencimento: 10,
                creditosSaldo: null,
                inicioEm: '2026-01-01',
                fimEm: null,
                assinaturaAnteriorId: null,
                origemCriacao: 'nova',
                cicloInicioEm: null,
                criadoEm: '2026-01-01T12:00:00.000Z',
                atualizadoEm: '2026-01-01T12:00:00.000Z',
                ofertaNome: 'Mensal Sede',
                ofertaTipo: 'recorrente',
                ofertaPeriodicidade: 'mensal',
                descontoNome: null,
                descontoMotivo: null,
                pagadorNome: 'Clara Exemplo',
                organizacaoRecebedoraNome: null,
                pausas: [...pausasAtuais],
              },
              historico: [],
            },
          ],
        })
      }
      if (url.endsWith('/pausas') && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          inicio: string
          fim: string
          motivo: 'lesao' | 'viagem' | 'financeiro' | 'outro' | null
        }
        const nova = {
          id: '019a0000-0000-7000-8000-000000001899',
          espacoId: ESPACO_DONO.id,
          assinaturaId: '019a0000-0000-7000-8000-000000001831',
          inicio: corpo.inicio,
          fim: corpo.fim,
          motivo: corpo.motivo,
          ativa: true,
          criadoEm: '2026-11-15T12:00:00.000Z',
          atualizadoEm: '2026-11-15T12:00:00.000Z',
        }
        pausasAtuais = [nova]
        return respostaJson({ pausa: nova }, 201)
      }
      if (url.startsWith('/api/pausas/') && metodo === 'PATCH') {
        const antiga = pausasAtuais[0]!
        pausasAtuais = []
        return respostaJson({ pausa: { ...antiga, ativa: false } })
      }
      return respostaJson({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoPlano espaco={ESPACO_DONO} ficha={criarFichaBase()} />
      </QueryClientProvider>,
    )

    const botaoPausar = await screen.findByRole('button', { name: 'Pausar plano' })
    fireEvent.click(botaoPausar)

    expect(screen.getByText('Pausas não alteram cobranças já geradas.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Início da pausa'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Fim da pausa'), { target: { value: '2027-01-31' } })
    fireEvent.change(screen.getByLabelText('Motivo (opcional)'), { target: { value: 'lesao' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar pausa' }))

    expect(
      await screen.findByText('Pausa programada: 01/12/2026 a 31/01/2027'),
    ).toBeInTheDocument()
    expect(screen.getByText('Motivo: Lesão')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Encerrar pausa' }))
    await waitFor(() => {
      expect(screen.queryByText('Pausa programada: 01/12/2026 a 31/01/2027')).not.toBeInTheDocument()
    })
  })
})
