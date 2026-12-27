import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gerarPreviaModeloMensagem, type ModeloMensagemDto } from '@/lib/comunicacao'
import { criarTradutorDoEspaco } from '@/lib/dicionario'
import { MODELOS_MENSAGEM_ARTES_MARCIAIS } from '@/pacotes/artes-marciais/mensagens'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const tPadrao = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })

function criarModelosIniciais(): ModeloMensagemDto[] {
  return MODELOS_MENSAGEM_ARTES_MARCIAIS.map((item) => ({
    chave: item.chave,
    titulo: item.titulo,
    texto: item.texto,
    textoPadrao: item.texto,
    previa: gerarPreviaModeloMensagem(item.texto, tPadrao),
    categoriaMeta: item.categoriaMeta,
    variaveis: item.variaveis.map((v) => ({ chave: v, rotulo: v })),
    personalizado: item.chave === 'lembrete_depois',
    atualizadoEm: item.chave === 'lembrete_depois' ? '2026-12-10T15:00:00.000Z' : null,
  }))
}

function dadosComPapel(
  papel: 'dono' | 'equipe',
  dicionario: RespostaEspacoAtivo['espaco']['dicionario'] = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel, dicionario },
  }
}

function montarApp({
  papel = 'dono',
  modelosIniciais = criarModelosIniciais(),
  falharGet = false,
  dicionario = {},
  responderSalvar,
  responderRestaurar,
}: {
  papel?: 'dono' | 'equipe'
  modelosIniciais?: ModeloMensagemDto[]
  falharGet?: boolean
  dicionario?: RespostaEspacoAtivo['espaco']['dicionario']
  responderSalvar?: (chave: string, texto: string) => Response
  responderRestaurar?: (chave: string) => Response
} = {}) {
  let modelos = [...modelosIniciais]
  let tentativasGet = 0
  const salvamentos: Array<{ chave: string; texto: string }> = []
  const restauracoes: string[] = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Mestre Exemplo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel, dicionario)), { status: 200 })
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-12-10', fuso: 'America/Sao_Paulo', espacoNome: 'Escola', cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url === '/api/comunicacao/regras-envio') return new Response(JSON.stringify({ regras: { silencioInicio: 1260, silencioFim: 480, limiteSemanalMensagens: 3 } }))
    if (url === '/api/comunicacao/modelos' && metodo === 'GET') {
      tentativasGet += 1
      if (falharGet && tentativasGet === 1) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Falha ao buscar modelos.' } }),
          { status: 500 },
        )
      }
      return new Response(JSON.stringify({ modelos }), { status: 200 })
    }
    if (url.startsWith('/api/comunicacao/modelos/') && metodo === 'PUT') {
      const chave = decodeURIComponent(url.replace('/api/comunicacao/modelos/', ''))
      const { texto } = JSON.parse(String(init?.body ?? '{}')) as { texto: string }
      salvamentos.push({ chave, texto })
      if (responderSalvar) return responderSalvar(chave, texto)
      const alvo = modelos.find((m) => m.chave === chave)!
      const atualizado: ModeloMensagemDto = {
        ...alvo,
        texto,
        previa: gerarPreviaModeloMensagem(texto, tPadrao),
        personalizado: texto !== alvo.textoPadrao,
        atualizadoEm: texto !== alvo.textoPadrao ? '2026-12-14T12:00:00.000Z' : null,
      }
      modelos = modelos.map((m) => (m.chave === chave ? atualizado : m))
      return new Response(JSON.stringify({ modelo: atualizado }), { status: 200 })
    }
    if (url.startsWith('/api/comunicacao/modelos/') && metodo === 'DELETE') {
      const chave = decodeURIComponent(url.replace('/api/comunicacao/modelos/', ''))
      restauracoes.push(chave)
      if (responderRestaurar) return responderRestaurar(chave)
      const alvo = modelos.find((m) => m.chave === chave)!
      const restaurado: ModeloMensagemDto = {
        ...alvo,
        texto: alvo.textoPadrao,
        previa: gerarPreviaModeloMensagem(alvo.textoPadrao, tPadrao),
        personalizado: false,
        atualizadoEm: null,
      }
      modelos = modelos.map((m) => (m.chave === chave ? restaurado : m))
      return new Response(JSON.stringify({ modelo: restaurado }), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={criarRoteador(createMemoryHistory({ initialEntries: ['/configuracoes/mensagens'] }))}
      />
    </QueryClientProvider>,
  )

  return { fetchMock, salvamentos, restauracoes }
}

describe('TelaMensagens (/configuracoes/mensagens, COM.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA1, CA2 e CA4: lista modelos do pacote com prévia, edita com prévia ao vivo e restaura padrão', async () => {
    const { salvamentos, restauracoes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Mensagens' })).toBeInTheDocument()
    for (const modelo of MODELOS_MENSAGEM_ARTES_MARCIAIS) {
      expect(await screen.findByRole('heading', { name: modelo.titulo })).toBeInTheDocument()
    }

    // CA2: editar lembrete_antes e conferir a prévia exata antes e depois de salvar.
    fireEvent.click(screen.getByRole('button', { name: 'Editar Lembrete antes do vencimento' }))
    const campo = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    fireEvent.change(campo, {
      target: { value: 'Oi, {{responsavel}}! A mensalidade de {{aluno}} vence dia {{vencimento}}.' },
    })

    const previaBox = screen.getByLabelText('Prévia de Lembrete antes do vencimento')
    expect(previaBox).toHaveTextContent('Oi, Carla! A mensalidade de Ana vence dia 10/12.')

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Modelo "Lembrete antes do vencimento" salvo.',
    )
    expect(salvamentos).toEqual([
      {
        chave: 'lembrete_antes',
        texto: 'Oi, {{responsavel}}! A mensalidade de {{aluno}} vence dia {{vencimento}}.',
      },
    ])

    // CA4: restaurar padrão volta para o texto do pacote.
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão de Lembrete antes do vencimento' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Modelo "Lembrete antes do vencimento" restaurado para o padrão.',
    )
    expect(restauracoes).toEqual(['lembrete_antes'])
    const textoPadrao = MODELOS_MENSAGEM_ARTES_MARCIAIS[0]!.texto
    expect(screen.getByText(textoPadrao)).toBeInTheDocument()
  })

  it('CA3: exibe erro do servidor para {{cpf}} e preserva o texto digitado no campo', async () => {
    montarApp({
      responderSalvar: () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Variável desconhecida: cpf',
              details: { texto: ['Variável desconhecida: cpf'] },
            },
          }),
          { status: 400 },
        ),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Editar Lembrete antes do vencimento' }))
    const campo = screen.getByLabelText('Texto da mensagem')
    fireEvent.change(campo, { target: { value: 'Oi, {{responsavel}}! CPF: {{cpf}}.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Variável desconhecida: cpf')
    expect(screen.getByLabelText('Texto da mensagem')).toHaveValue('Oi, {{responsavel}}! CPF: {{cpf}}.')
  })

  it('cobre estado de erro com "Tentar de novo", estado vazio e dicionário do espaço na prévia', async () => {
    // Estado de erro -> Tentar de novo recupera a lista.
    montarApp({
      falharGet: true,
      dicionario: { espaco: { singular: 'academia', plural: 'academias', genero: 'f' } },
    })

    const alerta = await screen.findByRole('alert')
    expect(alerta).toHaveTextContent('Falha ao buscar modelos.')
    fireEvent.click(within(alerta).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Lembrete antes do vencimento' })).toBeInTheDocument()
    expect(screen.getByLabelText('Prévia de Lembrete antes do vencimento')).toHaveTextContent(
      'Academia Exemplo',
    )
  })

  it('exibe estado vazio quando não há modelos disponíveis', async () => {
    montarApp({ modelosIniciais: [] })
    expect(await screen.findByText('Nenhum modelo de mensagem disponível')).toBeInTheDocument()
  })

  it('CA5: equipe não abre Configurações > Mensagens nem consulta a API', async () => {
    const { fetchMock } = montarApp({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Configurações > Mensagens' })).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/comunicacao/')),
    ).toHaveLength(0)
  })
})
