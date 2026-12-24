import { NOME_GRUPO_HOJE_LIMITE, NOME_LOCAL_HOJE_LIMITE } from '../../tests/fixtures/agenda-hoje.pior-caso'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaHoje } from '@/lib/hoje'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal, salvarEspacoAtivoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ESPACO_BASE: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000101',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

function montarApp(opcoes?: {
  caminho?: string
  demoBlocos?: boolean
  espaco?: EspacoUsuario
  membros?: RespostaEspacoAtivo['membros']
  respostaHoje?: RespostaHoje
  statusHoje?: number
  falhaRedeHoje?: boolean
  pausaHoje?: Promise<void>
  respostaDemoHoje?: RespostaHoje
}) {
  const espaco = opcoes?.espaco ?? ESPACO_BASE
  const estado = {
    statusHoje: opcoes?.statusHoje ?? 200,
    falhaRedeHoje: opcoes?.falhaRedeHoje ?? false,
    respostaHoje: opcoes?.respostaHoje ?? {
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: espaco.nome,
      cartoes: [],
    },
  }

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco,
        membros: opcoes?.membros ?? [
          { nome: 'Mestre Exemplo', papel: 'dono' },
          { nome: 'Rodolfo', papel: 'equipe' },
        ],
        demoBlocos: opcoes?.demoBlocos ?? true,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/teste/papeis') {
      return json({ error: { code: 'NOT_FOUND' } }, 404)
    }
    if (url === '/api/hoje') {
      if (opcoes?.pausaHoje) await opcoes.pausaHoje
      if (estado.falhaRedeHoje) throw new TypeError('Failed to fetch')
      if (estado.statusHoje !== 200) {
        return json({ error: { code: 'SERVICO_INDISPONIVEL', message: 'Erro interno.' } }, estado.statusHoje)
      }
      return json(estado.respostaHoje)
    }
    if (url.startsWith('/api/demo/hoje')) {
      return json(
        opcoes?.respostaDemoHoje ?? {
          data: '2026-11-28',
          fuso: 'America/Sao_Paulo',
          espacoNome: espaco.nome,
          cartoes: [],
        },
      )
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [opcoes?.caminho ?? '/hoje'] }),
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { fetchMock, queryClient, router, estado }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('tela Hoje, prova /demo/hoje e /membros (NUC.6)', () => {
  it('CA1: exibe carregando, depois data por extenso, nome do espaço e "Nada marcado para hoje" quando não há cartões', async () => {
    let liberar!: () => void
    const pausaHoje = new Promise<void>((resolve) => {
      liberar = resolve
    })

    montarApp({ pausaHoje })
    expect(await screen.findByLabelText('Carregando o dia de hoje')).toBeVisible()

    await act(async () => {
      liberar()
    })

    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByText('sábado, 28 de novembro')).toBeVisible()
    expect(screen.getByText('Nada marcado para hoje')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Membros' })).toHaveAttribute('href', '/membros')
  })

  it('CA2 e CA3: exibe cartões em ordem e cartão de erro isolado com "Não foi possível carregar esta parte"', async () => {
    montarApp({
      respostaHoje: {
        data: '2026-11-28',
        fuso: 'America/Sao_Paulo',
        espacoNome: 'Judô Exemplo',
        cartoes: [
          {
            id: 'manha',
            encaixeId: 'teste.horario-manha',
            bloco: 'agenda',
            titulo: 'Aula da manhã',
            horario: '09:00',
            prioridade: 1,
            conteudo: {
              tipo: 'lista',
              itens: [{ id: 'i1', titulo: 'Sala principal', detalhe: 'Confirmado' }],
            },
            acao: { rotulo: 'Abrir locais', destino: '/locais' },
          },
          {
            id: 'tarde',
            encaixeId: 'teste.horario-tarde',
            bloco: 'agenda',
            titulo: 'Aula da tarde',
            horario: '17:00',
            prioridade: 2,
            conteudo: { tipo: 'texto', mensagem: 'Sessão das 17h.' },
          },
          {
            id: 'erro:teste.erro-sql',
            encaixeId: 'teste.erro-sql',
            bloco: 'nucleo',
            titulo: 'Parte indisponível',
            prioridade: 40,
            erro: true,
            conteudo: { tipo: 'erro', mensagem: 'Não foi possível carregar esta parte' },
          },
        ],
      },
    })

    const lista = await screen.findByRole('list', { name: 'Cartões de hoje' })
    const itens = Array.from(lista.children) as HTMLElement[]
    expect(itens).toHaveLength(3)
    expect(itens[0]).toHaveTextContent('09:00')
    expect(itens[0]).toHaveTextContent('Aula da manhã')
    expect(itens[0]).toHaveTextContent('Sala principal')
    expect(itens[1]).toHaveTextContent('17:00')
    expect(itens[1]).toHaveTextContent('Aula da tarde')
    expect(itens[2]).toHaveTextContent('Não foi possível carregar esta parte')
    expect(within(itens[2]!).getByRole('alert')).toBeVisible()
    expect(screen.queryByText('Nada marcado para hoje')).not.toBeInTheDocument()
  })

  it('diferencia falta de conexão ("Sem conexão no momento") de erro do servidor e nunca mostra "Nada marcado para hoje"', async () => {
    await salvarEspacoAtivoLocal({ id: 'u-1', nome: 'Mestre Exemplo' }, ESPACO_BASE)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    const { fetchMock } = montarApp({ falhaRedeHoje: true })
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    expect(await screen.findByText('Sem conexão no momento')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeVisible()
    expect(screen.queryByText('Nada marcado para hoje')).not.toBeInTheDocument()
    expect(screen.queryByText('Não foi possível carregar o dia de hoje')).not.toBeInTheDocument()
    // Menu continua disponível sem rede.
    expect(screen.getByRole('navigation', { name: 'Funções do espaço' })).toBeVisible()
  })

  it('erro 503 do servidor exibe estado de erro geral com "Tentar de novo" e recupera ao tentar novamente', async () => {
    const { estado } = montarApp({ statusHoje: 503 })

    expect(await screen.findByText('Não foi possível carregar o dia de hoje')).toBeVisible()
    expect(screen.queryByText('Sem conexão no momento')).not.toBeInTheDocument()
    expect(screen.queryByText('Nada marcado para hoje')).not.toBeInTheDocument()

    estado.statusHoje = 200
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nada marcado para hoje')).toBeVisible()
  })

  it('/demo/hoje dá 404 visual sem consultar /api/demo/hoje quando demoBlocos é falso, e renderiza quando demoBlocos é true', async () => {
    const { fetchMock } = montarApp({ caminho: '/demo/hoje', demoBlocos: false })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/demo/hoje'))).toHaveLength(0)

    montarApp({
      caminho: '/demo/hoje',
      demoBlocos: true,
      respostaDemoHoje: {
        data: '2026-11-28',
        fuso: 'America/Sao_Paulo',
        espacoNome: 'Judô Exemplo',
        cartoes: [
          {
            id: 'teste.horario-manha:1',
            encaixeId: 'teste.horario-manha',
            bloco: 'nucleo',
            titulo: 'Aula da manhã',
            horario: '09:00',
            prioridade: 30,
            conteudo: { tipo: 'texto', mensagem: 'Primeiro cartão.' },
          },
        ],
      },
    })
    expect(await screen.findByText('Aula da manhã')).toBeVisible()
  })

  it('/membros mostra a lista de membros e o estado vazio quando não há membros', async () => {
    montarApp({ caminho: '/membros' })
    expect(await screen.findByRole('heading', { name: 'Membros' })).toBeVisible()
    const secao = await screen.findByRole('region', { name: 'Membros do espaço' })
    expect(within(secao).getByText('Mestre Exemplo')).toBeVisible()
    expect(within(secao).getByText('Rodolfo')).toBeVisible()

    montarApp({ caminho: '/membros', membros: [] })
    expect(await screen.findByText('Nenhum membro encontrado neste espaço.')).toBeVisible()
  })
})

it('AGD.6: mostra local, singular, situação e destino da chamada no cartão com nomes longos', async () => {
  montarApp({ respostaHoje: {
    data: '2026-12-01', fuso: 'America/Sao_Paulo', espacoNome: 'Judô Exemplo',
    cartoes: [{
      id: 'agenda.compromisso:teste', encaixeId: 'agenda.compromissos_hoje', bloco: 'agenda', prioridade: 20,
      horario: '14:30', titulo: NOME_GRUPO_HOJE_LIMITE,
      subtitulo: NOME_LOCAL_HOJE_LIMITE,
      conteudo: { tipo: 'lista', itens: [{ id: 'resumo', titulo: 'Chamada a fazer', detalhe: '1 aluno' }] },
      acao: { rotulo: 'Fazer chamada', destino: '/compromissos/teste/chamada' },
    }],
  } })
  expect(NOME_GRUPO_HOJE_LIMITE).toHaveLength(120)
  expect(NOME_LOCAL_HOJE_LIMITE).toHaveLength(200)
  expect(await screen.findByText('14:30')).toBeInTheDocument()
  expect(screen.getByText('1 aluno')).toBeInTheDocument()
  expect(screen.getByText('Chamada a fazer')).toBeInTheDocument()
  expect(screen.getByText(NOME_LOCAL_HOJE_LIMITE)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Fazer chamada' })).toHaveAttribute('href', '/compromissos/teste/chamada')
})

it('PRE.6: renderiza cartão Chamada pendente com botão individual por item e indicador Aulas sem chamada', async () => {
  montarApp({
    respostaHoje: {
      data: '2026-12-02',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        {
          id: 'presenca.pendentes',
          encaixeId: 'presenca.pendentes',
          bloco: 'presenca',
          prioridade: 12,
          titulo: 'Chamada pendente',
          conteudo: {
            tipo: 'lista',
            itens: [
              {
                id: 'aula-ontem',
                titulo: NOME_GRUPO_HOJE_LIMITE,
                detalhe: `Ontem, 17:00 · ${NOME_LOCAL_HOJE_LIMITE}`,
                acao: { rotulo: 'Fazer chamada', destino: '/compromissos/aula-ontem/chamada' },
              },
            ],
          },
        },
        {
          id: 'presenca.sem_registro',
          encaixeId: 'presenca.sem_registro',
          bloco: 'presenca',
          prioridade: 16,
          titulo: 'Aulas sem chamada',
          conteudo: { tipo: 'indicador', valor: '1', descricao: 'aula após o prazo de correção' },
          acao: { rotulo: 'Ver aulas', destino: '/presencas/sem-registro' },
        },
      ],
    },
  })

  expect(await screen.findByRole('heading', { name: 'Chamada pendente' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Fazer chamada' })).toHaveAttribute('href', '/compromissos/aula-ontem/chamada')
  expect(screen.getByRole('heading', { name: 'Aulas sem chamada' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Ver aulas' })).toHaveAttribute('href', '/presencas/sem-registro')
})

it('PRE.4: cartão Completar cadastro exibe nome, tipo e data e navega preservando presencaId na query string', async () => {
  const presencaId = '019a0000-0000-7000-8000-000000001399'
  montarApp({
    respostaHoje: {
      data: '2026-11-19',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        {
          id: 'presenca.completar_cadastro',
          encaixeId: 'presenca.completar_cadastro',
          bloco: 'presenca',
          prioridade: 14,
          titulo: 'Completar cadastro',
          conteudo: {
            tipo: 'lista',
            itens: [
              {
                id: presencaId,
                titulo: 'Completar cadastro: Lucas (aula experimental em 19/11)',
                detalhe: 'Infantil 6 a 9',
                acao: {
                  rotulo: 'Completar cadastro',
                  destino: `/clientes/novo?presencaId=${presencaId}`,
                },
              },
            ],
          },
        },
      ],
    },
  })

  expect(
    await screen.findByText('Completar cadastro: Lucas (aula experimental em 19/11)'),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Completar cadastro' })).toHaveAttribute(
    'href',
    `/clientes/novo?presencaId=${presencaId}`,
  )
})

it('RET.2: alerta de afastamento mostra o sinal, a sugestão e o botão que abre o WhatsApp do contato em outra aba', async () => {
  montarApp({
    respostaHoje: {
      data: '2026-11-28',
      fuso: 'America/Sao_Paulo',
      espacoNome: 'Judô Exemplo',
      cartoes: [
        {
          id: 'retencao.risco_afastamento',
          encaixeId: 'retencao.risco_afastamento',
          bloco: 'presenca',
          prioridade: 13,
          titulo: 'Sinais de afastamento (2)',
          conteudo: {
            tipo: 'lista',
            itens: [
              {
                id: 'ana',
                titulo: 'Ana Souza',
                detalhe: 'Frequência caiu de 90% para 40%. Ligar para a Carla.',
                acao: { rotulo: 'WhatsApp', destino: 'https://wa.me/5521999990020', rotuloAcessivel: 'WhatsApp de Carla' },
              },
              { id: 'bia', titulo: 'Bia Lima', detalhe: 'Ligar para Rui (sem telefone cadastrado).' },
            ],
          },
        },
      ],
    },
  })

  expect(await screen.findByText('Frequência caiu de 90% para 40%. Ligar para a Carla.')).toBeVisible()
  const botao = screen.getByRole('link', { name: 'WhatsApp de Carla' })
  expect(botao).toHaveTextContent('WhatsApp')
  expect(botao).toHaveAttribute('href', 'https://wa.me/5521999990020')
  expect(botao).toHaveAttribute('target', '_blank')
  expect(botao).toHaveAttribute('rel', 'noopener noreferrer')
  expect(screen.getAllByRole('link', { name: /WhatsApp/ })).toHaveLength(1)
})
