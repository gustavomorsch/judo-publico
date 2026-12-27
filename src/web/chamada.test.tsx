import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ListaPresencaCompromissoDto } from '@/lib/presencas'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  fecharBancoLocal,
  obterArmazenamentoFila,
} from './fila/banco'
import { criarRoteador } from './rotas'

const AULA_ID = '019a0000-0000-7000-8000-000000009001'

function dadosEspacoBase(
  overrides: Partial<RespostaEspacoAtivo['espaco']> = {},
): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: true,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel: 'equipe',
      ...overrides,
    },
  }
}

function listaBase(parcial: Partial<ListaPresencaCompromissoDto> = {}): ListaPresencaCompromissoDto {
  return {
    compromisso: {
      id: AULA_ID,
      grupoId: '019a0000-0000-7000-8000-000000000901',
      grupoNome: 'Infantil 6 a 9',
      localId: '019a0000-0000-7000-8000-000000000703',
      localNome: 'Colégio X',
      dia: '2026-11-28',
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'grupo',
      motivoCancelamento: null,
    },
    hojeLocal: '2026-11-28',
    aulaFutura: false,
    prazoEquipeEncerrado: false,
    jaRegistrada: false,
    padraoSituacao: 'presente',
    pessoas: [
      {
        pessoaId: '019a0000-0000-7000-8000-000000000201',
        nome: 'Ana Paula',
        nivel: { id: 'n1', nome: 'Amarela', cor: '#facc15' },
        situacaoAtual: null,
        marcadoEm: null,
      },
      {
        pessoaId: '019a0000-0000-7000-8000-000000000202',
        nome: 'Bruno Silva',
        nivel: { id: 'n2', nome: 'Branca', cor: '#f5f5f5' },
        situacaoAtual: null,
        marcadoEm: null,
      },
      {
        pessoaId: '019a0000-0000-7000-8000-000000000203',
        nome: 'Carla Dias',
        nivel: null,
        situacaoAtual: null,
        marcadoEm: null,
      },
    ],
    ...parcial,
  }
}

function montarApp({
  dadosEspaco = dadosEspacoBase(),
  responderLista,
  responderFila,
  responderFilaObservacao,
}: {
  dadosEspaco?: RespostaEspacoAtivo
  responderLista: () => Response | Promise<Response>
  responderFila?: (
    corpo: { espacoId: string; itens: Array<{ id: string; dados: Record<string, unknown> }> },
  ) => Response | Promise<Response>
  responderFilaObservacao?: (
    corpo: { espacoId: string; itens: Array<{ id: string; dados: Record<string, unknown> }> },
  ) => Response | Promise<Response>
}) {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  const lotesEnviados: Array<{ espacoId: string; itens: Array<{ id: string; dados: Record<string, unknown> }> }> = []
  const lotesObservacao: Array<{ espacoId: string; itens: Array<{ id: string; dados: Record<string, unknown> }> }> = []

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: '019a0000-0000-7000-8000-000000000012', nome: 'Rodolfo' } }), {
        status: 200,
      })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url === `/api/presencas/compromissos/${AULA_ID}` && metodo === 'GET') {
      return responderLista()
    }
    if (url === '/api/fila/presenca' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        espacoId: string
        itens: Array<{ id: string; dados: Record<string, unknown> }>
      }
      lotesEnviados.push(corpo)
      if (responderFila) return responderFila(corpo)
      return new Response(
        JSON.stringify({
          resultados: corpo.itens.map((item) => ({ id: item.id, situacao: 'aceito' })),
        }),
        { status: 200 },
      )
    }
    if (url === '/api/fila/observacao' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as {
        espacoId: string
        itens: Array<{ id: string; dados: Record<string, unknown> }>
      }
      lotesObservacao.push(corpo)
      if (responderFilaObservacao) return responderFilaObservacao(corpo)
      return new Response(
        JSON.stringify({
          resultados: corpo.itens.map((item) => ({ id: item.id, situacao: 'aceito' })),
        }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [`/compromissos/${AULA_ID}/chamada`] }),
  )

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { fetchMock, lotesEnviados, lotesObservacao }
}

describe('TelaChamada (/compromissos/:id/chamada, PRE.2)', () => {
  it('não consulta a lista periodicamente quando a chamada fica online e parada por 65 segundos', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    vi.useFakeTimers()
    try {
      const { fetchMock } = montarApp({ responderLista: () => new Response(JSON.stringify(listaBase())) })
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      await vi.waitFor(() => expect(screen.getByRole('button', { name: /Ana Paula: Presente/ })).toBeVisible())
      const contarListas = () => fetchMock.mock.calls.filter(([url]) => String(url) === `/api/presencas/compromissos/${AULA_ID}`).length
      expect(contarListas()).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
      expect(contarListas()).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it('anuncia tem alerta no nome acessível da pessoa, sem incluir conteúdo de saúde', async () => {
    const dados = listaBase()
    dados.pessoas[0]!.temAlerta = true
    montarApp({ responderLista: () => new Response(JSON.stringify(dados)) })
    expect(await screen.findByRole('button', { name: /Ana Paula: Presente\. Tem alerta, ver ficha\./ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Bruno Silva: Presente/ })).not.toHaveAccessibleName(/Tem alerta/)
  })

  afterEach(async () => {
    await fecharBancoLocal()
    definirArmazenamentoFilaParaTeste(null)
    vi.restoreAllMocks()
  })

  it('cicla Presente -> Falta -> Falta justificada -> Presente, atualiza contador e envia todos na primeira chamada pela fila', async () => {
    let estado = listaBase()
    const { lotesEnviados } = montarApp({
      responderLista: () => new Response(JSON.stringify(estado), { status: 200 }),
      responderFila: (corpo) => {
        estado = {
          ...estado,
          jaRegistrada: true,
          compromisso: { ...estado.compromisso, situacao: 'realizada' },
          pessoas: estado.pessoas.map((p) => {
            const enviado = corpo.itens.find((i) => i.dados.pessoaId === p.pessoaId)
            return enviado
              ? {
                  ...p,
                  situacaoAtual: enviado.dados.situacao as ListaPresencaCompromissoDto['pessoas'][number]['situacaoAtual'],
                  marcadoEm: String(enviado.dados.marcadoEm),
                }
              : p
          }),
        }
        return new Response(
          JSON.stringify({
            resultados: corpo.itens.map((item) => ({ id: item.id, situacao: 'aceito' })),
          }),
          { status: 200 },
        )
      },
    })

    expect(await screen.findByRole('heading', { name: 'Chamada' })).toBeInTheDocument()
    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    expect(screen.getByText('Amarela')).toBeInTheDocument()

    // 1o toque em Ana -> Falta.
    const linhaAna = screen.getByRole('button', { name: /^Ana Paula:/ })
    fireEvent.click(linhaAna)
    expect(screen.getByText('2 presentes · 1 falta')).toBeInTheDocument()

    // 2o toque em Ana -> Falta justificada.
    fireEvent.click(linhaAna)
    expect(screen.getByText('2 presentes · 0 faltas · 1 justificada')).toBeInTheDocument()

    // 3o toque em Ana -> volta para Presente.
    fireEvent.click(linhaAna)
    expect(screen.getByText('3 presentes · 0 faltas')).toBeInTheDocument()

    // Marca Bruno como Falta e Carla como Falta justificada.
    fireEvent.click(screen.getByRole('button', { name: /^Bruno Silva:/ }))
    const linhaCarla = screen.getByRole('button', { name: /^Carla Dias:/ })
    fireEvent.click(linhaCarla)
    fireEvent.click(linhaCarla)
    expect(screen.getByText('1 presente · 1 falta · 1 justificada')).toBeInTheDocument()

    // Fecha chamada: grava os 3 em 1 lote na fila.
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    expect(await screen.findByText('Chamada feita.')).toBeInTheDocument()
    expect(lotesEnviados).toHaveLength(1)
    expect(lotesEnviados[0]!.itens).toHaveLength(3)

    // Reabertura sem mudança: avisa sem mandar novo lote.
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    expect(await screen.findByText('Nenhuma alteração para salvar.')).toBeInTheDocument()
    expect(lotesEnviados).toHaveLength(1)

    // Reabertura alterando apenas Bruno (Falta -> Falta justificada): envia só 1 item.
    fireEvent.click(screen.getByRole('button', { name: /^Bruno Silva:/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    await waitFor(() => {
      expect(lotesEnviados).toHaveLength(2)
    })
    expect(lotesEnviados[1]!.itens).toHaveLength(1)
    expect(lotesEnviados[1]!.itens[0]!.dados).toMatchObject({
      pessoaId: '019a0000-0000-7000-8000-000000000202',
      situacao: 'falta_justificada',
    })
  })

  it('divide turma com 60 alunos em 2 lotes de fila (50 + 10)', async () => {
    const sessenta = Array.from({ length: 60 }, (_, idx) => ({
      pessoaId: `019a0000-0000-7000-8000-0000005${String(idx + 1).padStart(5, '0')}`,
      nome: `Pessoa ${String(idx + 1).padStart(2, '0')}`,
      nivel: null,
      situacaoAtual: null,
      marcadoEm: null,
    }))
    const { lotesEnviados } = montarApp({
      responderLista: () =>
        new Response(JSON.stringify(listaBase({ pessoas: sessenta })), { status: 200 }),
    })

    expect(await screen.findByText('60 presentes · 0 faltas')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))

    expect(await screen.findByText('Chamada feita.')).toBeInTheDocument()
    expect(lotesEnviados).toHaveLength(2)
    expect(lotesEnviados[0]!.itens).toHaveLength(50)
    expect(lotesEnviados[1]!.itens).toHaveLength(10)
  })

  it('sem sinal no fechamento guarda na fila aguardando envio sem dizer "Chamada feita"', async () => {
    montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase()), { status: 200 }),
      responderFila: () => Promise.reject(new TypeError('Failed to fetch')),
    })

    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))

    expect(
      await screen.findByText('3 marcações guardadas na fila, aguardando envio.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Chamada feita.')).not.toBeInTheDocument()
  })

  it('mostra a mensagem exata de recusa devolvida pelo servidor (ex.: Prazo de correção encerrado)', async () => {
    montarApp({
      responderLista: () =>
        new Response(JSON.stringify(listaBase({ prazoEquipeEncerrado: true })), { status: 200 }),
      responderFila: (corpo) =>
        new Response(
          JSON.stringify({
            resultados: corpo.itens.map((item) => ({
              id: item.id,
              situacao: 'recusado',
              codigo: 'PRAZO_ENCERRADO',
              mensagem: 'Prazo de correção encerrado',
            })),
          }),
          { status: 200 },
        ),
    })

    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))

    const alerta = await within(screen.getByRole('main')).findByRole('alert')
    expect(alerta).toHaveTextContent('Prazo de correção encerrado')
    expect(screen.queryByText('Chamada feita.')).not.toBeInTheDocument()
  })

  it('cobre erro com Tentar de novo (nunca vira lista vazia) e vazio com termos do dicionário', async () => {
    let falhar = true
    montarApp({
      dadosEspaco: dadosEspacoBase({
        dicionario: {
          cliente: { singular: 'aluna', plural: 'alunas', genero: 'f' },
          presenca: { singular: 'frequência', plural: 'frequências', genero: 'f' },
        },
      }),
      responderLista: () => {
        if (falhar) {
          return new Response(
            JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro temporário ao buscar.' } }),
            { status: 500 },
          )
        }
        return new Response(JSON.stringify(listaBase({ pessoas: [] })), { status: 200 })
      },
    })

    expect(await screen.findByRole('heading', { name: 'Frequência' })).toBeInTheDocument()
    expect(await screen.findByText('Erro temporário ao buscar.')).toBeInTheDocument()
    expect(screen.queryByText(/Nenhuma aluna/)).not.toBeInTheDocument()

    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhuma aluna ativa nesta turma nesta data.')).toBeInTheDocument()
  })

  it('PRE.4 CA1: "+ Visitante", nome "Lucas" e "Aula experimental" acrescentam Lucas como experimental e enviam pela fila com pessoaId nulo (inclusive sem alunos matriculados e nome longo)', async () => {
    const lotes: Array<{ itens: Array<{ id: string; dados: Record<string, unknown> }> }> = []
    montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase({ pessoas: [] })), { status: 200 }),
      responderFila: (corpo) => {
        lotes.push(corpo as { itens: Array<{ id: string; dados: Record<string, unknown> }> })
        return new Response(
          JSON.stringify({
            resultados: corpo.itens.map((item) => ({ id: item.id, situacao: 'aceito' })),
          }),
          { status: 200 },
        )
      },
    })

    expect(await screen.findByText('Nenhum aluno ativo nesta turma nesta data.')).toBeInTheDocument()

    // Toque 1: "+ Visitante"
    fireEvent.click(screen.getByRole('button', { name: '+ Visitante' }))
    const campoNome = screen.getByLabelText('Nome')
    expect(campoNome).toHaveFocus()

    // Validação de nome vazio
    fireEvent.click(screen.getByRole('button', { name: 'Aula experimental' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o nome.')

    // Digita "Lucas" e toque 2: "Aula experimental"
    fireEvent.change(campoNome, { target: { value: 'Lucas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aula experimental' }))

    expect(screen.getByText('Lucas')).toBeInTheDocument()
    expect(screen.getByText('Experimental')).toBeInTheDocument()
    expect(screen.getByText('0 presentes · 0 faltas · 1 experimental')).toBeInTheDocument()

    // Pior caso: nome longo (120 caracteres) como Visitante
    const nomeLongo = 'Maria Aparecida dos Santos Albuquerque de Oliveira Conceição Fernandes da Silva Pereira Costa Nascimento Rodrigues'.slice(0, 120)
    fireEvent.click(screen.getByRole('button', { name: '+ Visitante' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: nomeLongo } })
    fireEvent.click(screen.getByRole('button', { name: 'Visitante' }))
    expect(screen.getByText(nomeLongo)).toBeInTheDocument()
    expect(screen.getByText('0 presentes · 0 faltas · 1 experimental · 1 visitante')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    expect(await screen.findByText('Chamada feita.')).toBeInTheDocument()
    expect(lotes).toHaveLength(1)
    expect(lotes[0]?.itens.map((i) => i.dados)).toEqual([
      expect.objectContaining({ pessoaId: null, nomeVisitante: 'Lucas', situacao: 'experimental' }),
      expect.objectContaining({ pessoaId: null, nomeVisitante: nomeLongo, situacao: 'visitante' }),
    ])
  })

  it('PRE.4: sem sinal, acrescenta experimental e guarda na fila aguardando envio sem afirmar chamada feita', async () => {
    montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase()), { status: 200 }),
      responderFila: () => {
        throw new TypeError('Failed to fetch')
      },
    })

    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ Visitante' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Lucas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aula experimental' }))

    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    expect(await screen.findByText(/4 marcações guardadas na fila, aguardando envio/)).toBeInTheDocument()
    expect(screen.queryByText('Chamada feita.')).not.toBeInTheDocument()
  })

  it('PRE.4 revisão: pessoa ligada no mesmo dia mostra situação Experimental e fechar chamada sem alteração não cria marcação duplicada', async () => {
    let postFila = 0
    montarApp({
      responderLista: () =>
        new Response(
          JSON.stringify(
            listaBase({
              jaRegistrada: true,
              pessoas: [
                {
                  pessoaId: '019a0000-0000-7000-8000-000000000205',
                  nome: 'Ana',
                  nivel: null,
                  situacaoAtual: 'presente',
                  marcadoEm: '2026-12-02T15:00:00.000Z',
                },
                {
                  pessoaId: '019a0000-0000-7000-8000-000000000299',
                  nome: 'Lucas',
                  nivel: null,
                  situacaoAtual: 'experimental',
                  marcadoEm: '2026-12-02T15:00:00.000Z',
                },
              ],
              visitantes: [],
            }),
          ),
          { status: 200 },
        ),
      responderFila: () => {
        postFila += 1
        return new Response(JSON.stringify({ resultados: [] }), { status: 200 })
      },
    })

    expect(await screen.findByText('1 presente · 0 faltas · 1 experimental')).toBeInTheDocument()
    expect(screen.getAllByText('Lucas')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /Lucas: Experimental\./ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    expect(await screen.findByText('Nenhuma alteração para salvar.')).toBeInTheDocument()
    expect(postFila).toBe(0)
  })

  it('PRE.5 (CA1): ícone de nota abre campo sem mudar presença, valida vazio, mostra contador e envia observação ligada à aula', async () => {
    const { lotesObservacao } = montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase()), { status: 200 }),
    })

    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    const botaoAna = screen.getByRole('button', { name: /Ana Paula: Presente\./ })
    const botaoNotaAna = screen.getByRole('button', { name: 'Anotar observação sobre Ana Paula' })

    fireEvent.click(botaoNotaAna)
    // Tocar no ícone de nota não altera a situação de presença da Ana.
    expect(botaoAna).toHaveAccessibleName(/Ana Paula: Presente\./)
    expect(screen.getByText('3 presentes · 0 faltas')).toBeInTheDocument()

    const campoTexto = screen.getByLabelText('Observação sobre Ana Paula')
    expect(campoTexto).toHaveFocus()
    expect(screen.getByText('0 / 1.000 caracteres')).toBeInTheDocument()

    // Validação de texto vazio mantém o foco no campo.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Escreva a observação.')
    expect(campoTexto).toHaveFocus()

    const textoLongo = 'A'.repeat(1000)
    fireEvent.change(campoTexto, { target: { value: textoLongo } })
    expect(screen.getByText('1.000 / 1.000 caracteres')).toBeInTheDocument()

    fireEvent.change(campoTexto, { target: { value: 'Pediu pausa por dor no tornozelo.' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'É sobre saúde' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))

    expect(await screen.findByText('Observação sobre Ana Paula salva na ficha.')).toBeInTheDocument()
    expect(lotesObservacao).toHaveLength(1)
    expect(lotesObservacao[0]?.itens[0]?.dados).toEqual({
      pessoaId: '019a0000-0000-7000-8000-000000000201',
      compromissoId: AULA_ID,
      texto: 'Pediu pausa por dor no tornozelo.',
      saude: true,
    })
    // Depois de enviada, o texto sumiu do armazenamento local.
    expect(await obterArmazenamentoFila().listarTodosItens()).toEqual([])
  })

  it('PRE.5 (CA2 e CA4): sem sinal guarda observação na fila com indicador na linha, e em recusa apaga texto local', async () => {
    montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase()), { status: 200 }),
      responderFilaObservacao: () => {
        throw new TypeError('Failed to fetch')
      },
    })

    expect(await screen.findByText('3 presentes · 0 faltas')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Anotar observação sobre Ana Paula' }))
    fireEvent.change(screen.getByLabelText('Observação sobre Ana Paula'), {
      target: { value: 'Anotação feita sem internet.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))

    expect(
      await screen.findByText(
        'Observação sobre Ana Paula guardada na fila. O texto sai do celular assim que for enviado.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('1 nota na fila')).toBeInTheDocument()
    expect(await obterArmazenamentoFila().listarTodosItens()).toHaveLength(1)

    // Agora simula recusa do servidor para outra observação: o texto não pode ficar salvo localmente.
    vi.restoreAllMocks()
    await fecharBancoLocal()
    montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase()), { status: 200 }),
      responderFilaObservacao: (corpo) =>
        new Response(
          JSON.stringify({
            resultados: corpo.itens.map((i) => ({
              id: i.id,
              situacao: 'recusado',
              codigo: 'ITEM_RECUSADO',
              mensagem: 'Item não pôde ser registrado.',
            })),
          }),
          { status: 200 },
        ),
    })

    const botoesNota = await screen.findAllByRole('button', { name: 'Anotar observação sobre Bruno Silva' })
    fireEvent.click(botoesNota.at(-1)!)
    fireEvent.change(screen.getByLabelText('Observação sobre Bruno Silva'), {
      target: { value: 'Texto que será recusado e limpo.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar observação' }))

    expect(await screen.findByText('Bruno Silva: Item não pôde ser registrado.')).toBeInTheDocument()
    const itensRestantes = await obterArmazenamentoFila().listarTodosItens()
    expect(JSON.stringify(itensRestantes)).not.toContain('Texto que será recusado e limpo.')
  })

  it('VND.1: a experimental marcada aparece na lista; tocar marca que veio e o envio leva o interessado', async () => {
    const lucas = { oportunidadeId: '019a0000-0000-7000-8000-000000002901', nome: 'Lucas', veio: null, marcadoEm: null }
    const bia = { oportunidadeId: '019a0000-0000-7000-8000-000000002902', nome: 'Bia', veio: null, marcadoEm: null }
    const { lotesEnviados } = montarApp({
      responderLista: () => new Response(JSON.stringify(listaBase({ pessoas: [], experimentais: [bia, lucas] })), { status: 200 }),
    })
    const linha = await screen.findByRole('button', { name: /^Lucas, Experimental: não veio/ })
    expect(linha).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(linha)
    expect(screen.getByRole('button', { name: /^Lucas, Experimental: veio/ })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Fechar chamada' }))
    await waitFor(() => expect(lotesEnviados).toHaveLength(1))
    expect(lotesEnviados[0]!.itens.map((i) => i.dados)).toEqual([
      expect.objectContaining({ oportunidadeId: bia.oportunidadeId, pessoaId: null, situacao: 'falta' }),
      expect.objectContaining({ oportunidadeId: lucas.oportunidadeId, pessoaId: null, situacao: 'experimental' }),
    ])
  })
})
