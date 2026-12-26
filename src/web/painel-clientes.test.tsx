import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinhaPainelClientesDto, RespostaPainelClientesDto } from '@/lib/painel-clientes'
import { BLOCOS } from '@/pacotes/tipos'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

const AZUL = { id: '019a0000-0000-7000-8000-0000000000a1', nome: 'Azul' }
const VERDE = { id: '019a0000-0000-7000-8000-0000000000a2', nome: 'Verde' }
const ID = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`
const pessoa = (n: number, nome: string, grupos = [AZUL]) => ({ pessoaId: ID(n), nome, grupos })

const linhaAzul: LinhaPainelClientesDto = {
  ...AZUL,
  ocupacao: { ativos: 15, vagas: { ocupadas: 15, total: 20, percentual: 75 }, gruposSemCapacidade: 0 },
  frequenciaPercentual: 82,
  emRisco: 6,
}
const linhaVerde: LinhaPainelClientesDto = {
  ...VERDE,
  ocupacao: { ativos: 12, vagas: null, gruposSemCapacidade: 1 },
  frequenciaPercentual: null,
  emRisco: 2,
}

function criarDto(override: Partial<RespostaPainelClientesDto> = {}): RespostaPainelClientesDto {
  const saida = (n: number, motivo: RespostaPainelClientesDto['saidas'][number]['motivo']) => ({
    ...pessoa(n, `Saiu ${n}`),
    dia: '2026-11-06',
    motivo,
  })
  return {
    mes: '2026-11',
    hoje: '2026-11-15',
    fuso: 'America/Sao_Paulo',
    ativos: 182,
    variacaoNoMes: 4,
    entradas: Array.from({ length: 9 }, (_, i) => ({ ...pessoa(20 + i, `Nova ${i}`), dia: '2026-11-04', retorno: i === 0 })),
    saidas: [saida(31, 'horario'), saida(32, 'horario'), saida(33, 'horario'), saida(34, 'financeiro'), saida(35, 'troca_de_grupo')],
    saidasPorMotivo: [
      { motivo: 'horario', total: 3 },
      { motivo: 'financeiro', total: 1 },
      { motivo: 'troca_de_grupo', total: 1 },
    ],
    risco: {
      calculadoEm: '2026-11-15T09:00:00.000Z',
      desatualizado: false,
      pessoas: [
        { ...pessoa(1, 'Ana', [AZUL, VERDE]), sinais: ['Faltou às 3 últimas aulas', 'Pagamento atrasado há mais de 15 dias'] },
        ...Array.from({ length: 5 }, (_, i) => ({ ...pessoa(2 + i, `Risco ${i}`), sinais: ['Não veio nos últimos 14 dias'] })),
        { ...pessoa(7, 'Verônica', [VERDE]), sinais: ['Frequência caiu de 90% para 40%'] },
      ],
    },
    frequenciaDisponivel: true,
    locais: [
      {
        id: ID(90),
        nome: 'Sede',
        ocupacao: { ativos: 27, vagas: { ocupadas: 15, total: 20, percentual: 75 }, gruposSemCapacidade: 1 },
        frequenciaPercentual: 82,
        emRisco: 7,
        gruposDoLocal: [linhaAzul, linhaVerde],
      },
    ],
    metas: [],
    ...override,
  }
}

const VAZIO = criarDto({
  ativos: 0,
  variacaoNoMes: 0,
  entradas: [],
  saidas: [],
  saidasPorMotivo: [],
  risco: { calculadoEm: null, desatualizado: false, pessoas: [] },
  locais: [],
})

type Resposta = RespostaPainelClientesDto | Response | Promise<Response>

function abrir(respostas: Resposta[], { papel = 'dono' as 'dono' | 'equipe', dicionario = {} as EspacoUsuario['dicionario'] } = {}) {
  const espaco: EspacoUsuario = {
    id: ID(500),
    nome: 'Judô Exemplo',
    papel,
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario,
  }
  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })
  const chamadas: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') return json({ usuario: { id: ID(501), nome: 'Usuário Demo' } })
    if (url === '/api/espacos/ativo') {
      return json({ espaco, membros: [{ nome: 'Usuário Demo', papel }], demoBlocos: false } satisfies RespostaEspacoAtivo)
    }
    if (url.startsWith('/api/painel/clientes')) {
      chamadas.push(url)
      const resposta = await respostas[Math.min(chamadas.length, respostas.length) - 1]!
      return resposta instanceof Response ? resposta : json(resposta)
    }
    return json({}, 404)
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: ['/painel/clientes'] }))} />
    </QueryClientProvider>,
  )
  return { chamadas }
}

const lista = () => screen.getByRole('region', { name: /\(\d/ })
const nomesDaLista = () => within(lista()).getAllByRole('link').map((link) => link.textContent)

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('Painel de clientes (GES.3)', () => {
  it('carregando não parece vazio', async () => {
    abrir([new Promise<Response>(() => {})])
    expect(await screen.findByLabelText('Carregando painel de alunos')).toBeVisible()
    expect(screen.queryByText(/Ainda não há/)).not.toBeInTheDocument()
  })

  it('erro não parece vazio, e tentar de novo leva ao estado vazio com o próximo passo', async () => {
    abrir([
      new Response(JSON.stringify({ error: { message: 'Falha temporária no servidor.' } }), { status: 500 }),
      VAZIO,
    ])
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária no servidor.')
    expect(screen.queryByText(/Ainda não há/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Ainda não há alunos com matrícula ativa' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Cadastrar aluno' })).toHaveAttribute('href', '/clientes/novo')
  })

  it('CA1 e CA2: mostra a frase do topo e as saídas do mês por motivo', async () => {
    const { chamadas } = abrir([criarDto()])
    expect(await screen.findByRole('heading', { name: 'Painel de alunos', level: 1 })).toBeVisible()
    expect(screen.getByTestId('resumo-painel-clientes').textContent).toBe(
      'Ativos: 182 (+4 no mês) · Entradas: 9 · Saídas: 5 · Em risco: 7',
    )
    expect(screen.getByRole('link', { name: 'Ativos: 182 (+4 no mês)' })).toHaveAttribute('href', '/clientes?situacao=ativos')
    expect(screen.getByText(/Risco calculado em 15\/11\/2026 06:00/)).toBeVisible()
    // Sem meta cadastrada, nada muda na tela.
    expect(screen.queryByRole('heading', { name: 'Metas' })).not.toBeInTheDocument()

    const motivos = screen.getByRole('list', { name: 'Saídas do mês por motivo' })
    expect(within(motivos).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Horário: 3',
      'Financeiro: 1',
      'Troca de turma: 1',
    ])
    fireEvent.click(within(motivos).getByRole('button', { name: 'Horário: 3' }))
    expect(nomesDaLista()).toEqual(['Saiu 31', 'Saiu 32', 'Saiu 33'])
    // Nada da pessoa vai para o endereço da consulta.
    expect(chamadas).toEqual(['/api/painel/clientes'])
  })

  it('CA3: cada turma mostra ocupação, frequência média e em risco; sem capacidade não aparece percentual', async () => {
    abrir([criarDto()])
    const tabela = await screen.findByRole('table', { name: 'Sede' })
    expect(within(tabela).getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Ocupação',
      'Frequência média',
      'Em risco',
    ])
    const celulas = (i: number) => within(within(tabela).getAllByRole('rowgroup')[i]!).getAllByRole('cell').map((td) => td.textContent)
    expect(celulas(1)).toEqual(['15 de 20 (75%)', '82%', '6'])
    expect(celulas(2)).toEqual(['12 (sem limite de vagas)', 'Sem aula no mês', '2'])
    expect(celulas(3)).toEqual(['15 de 20 (75%)Fora da conta, sem limite de vagas: 1 turma', '82%', '7'])
    expect(within(tabela).getByRole('link', { name: 'Ocupação de Azul: 15 de 20 (75%)' })).toHaveAttribute(
      'href',
      `/clientes?grupo=${AZUL.id}&situacao=ativos`,
    )
  })

  it('o total do local mostra a ocupação sem link; cada turma continua com o seu, e "Em risco" do total abre a lista', async () => {
    abrir([criarDto()])
    const grupos = within(await screen.findByRole('table', { name: 'Sede' })).getAllByRole('rowgroup')
    expect(within(grupos[1]!).getByRole('link')).toHaveAttribute('href', `/clientes?grupo=${AZUL.id}&situacao=ativos`)
    expect(within(grupos[2]!).getByRole('link')).toHaveAttribute('href', `/clientes?grupo=${VERDE.id}&situacao=ativos`)
    const total = within(grupos[3]!)
    expect(total.getByRole('rowheader', { name: 'Total do local de aula' })).toBeVisible()
    expect(total.getByText('15 de 20 (75%)')).toBeVisible()
    expect(total.queryByRole('link')).not.toBeInTheDocument()
    fireEvent.click(total.getByRole('button', { name: 'Em risco em Sede: 7' }))
    expect(nomesDaLista()).toHaveLength(7)
  })

  it('CA4: tocar em "Em risco: 7" abre os 7 com o sinal de cada um, e fechar devolve o foco', async () => {
    abrir([criarDto()])
    const botao = await screen.findByRole('button', { name: 'Em risco: 7' })
    botao.focus()
    fireEvent.click(botao)
    expect(screen.getByRole('heading', { name: 'Em risco hoje (7)' })).toHaveFocus()
    const itens = within(lista()).getAllByRole('listitem')
    expect(itens).toHaveLength(7)
    expect(itens[0]).toHaveTextContent('Faltou às 3 últimas aulas. Pagamento atrasado há mais de 15 dias. · Azul · Verde')
    expect(itens[6]).toHaveTextContent('Frequência caiu de 90% para 40%')
    expect(within(itens[0]!).getByRole('link', { name: 'Ana' })).toHaveAttribute('href', `/clientes/${ID(1)}`)

    fireEvent.click(screen.getByRole('button', { name: 'Fechar lista' }))
    expect(screen.queryByRole('heading', { name: /Em risco hoje/ })).not.toBeInTheDocument()
    expect(botao).toHaveFocus()
  })

  it('em risco de uma turma abre só quem é dela; quem está em duas aparece nas duas', async () => {
    abrir([criarDto()])
    fireEvent.click(await screen.findByRole('button', { name: 'Em risco em Verde: 2' }))
    expect(nomesDaLista()).toEqual(['Ana', 'Verônica'])
    fireEvent.click(screen.getByRole('button', { name: 'Em risco em Azul: 6' }))
    expect(nomesDaLista()).toHaveLength(6)
    expect(nomesDaLista()).toContain('Ana')
  })

  it('entradas mostram o dia e quem voltou', async () => {
    abrir([criarDto()])
    fireEvent.click(await screen.findByRole('button', { name: 'Entradas: 9' }))
    const itens = within(lista()).getAllByRole('listitem')
    expect(itens[0]).toHaveTextContent('Voltou em 04/11/2026 · Azul')
    expect(itens[1]).toHaveTextContent('Entrou em 04/11/2026 · Azul')
  })

  it('sem cálculo de risco diz isso, em vez de mostrar zero', async () => {
    abrir([
      criarDto({
        risco: { calculadoEm: null, desatualizado: false, pessoas: [] },
        locais: [{ ...criarDto().locais![0]!, emRisco: null, gruposDoLocal: [{ ...linhaAzul, emRisco: null }] }],
      }),
    ])
    expect(await screen.findByText('Em risco: ainda não calculado')).toBeVisible()
    expect(screen.queryByText(/Em risco: 0/)).not.toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: 'Sede' })).getByText('Não calculado')).toBeVisible()
  })

  it('cálculo desatualizado vira aviso com a data', async () => {
    abrir([criarDto({ risco: { ...criarDto().risco!, desatualizado: true } })])
    expect(await screen.findByText(/O cálculo de risco está desatualizado: o último foi em 15\/11\/2026 06:00/)).toBeVisible()
  })

  it('presenças e agenda desligadas somem do painel sem quebrar o resto', async () => {
    abrir([criarDto({ risco: null, frequenciaDisponivel: false, locais: null })])
    expect(await screen.findByRole('button', { name: 'Saídas: 5' })).toBeVisible()
    expect(screen.queryByText(/risco/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('pior caso: 1.234 em risco abrem em partes, variação negativa e nomes no limite', async () => {
    const nome = 'Maximiliana'.repeat(18)
    abrir([
      criarDto({
        variacaoNoMes: -12,
        risco: {
          ...criarDto().risco!,
          pessoas: Array.from({ length: 1234 }, (_, i) => ({ ...pessoa(1000 + i, i === 0 ? nome : `P ${i}`), sinais: ['Não veio'] })),
        },
      }),
    ])
    expect(await screen.findByRole('link', { name: 'Ativos: 182 (-12 no mês)' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Em risco: 1.234' }))
    expect(within(lista()).getAllByRole('listitem')).toHaveLength(50)
    expect(screen.getByRole('link', { name: nome })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais (1.184)' }))
    expect(within(lista()).getAllByRole('listitem')).toHaveLength(100)
    expect(document.body.textContent).not.toMatch(/\b(undefined|null|NaN|Invalid Date)\b/)
  })

  it('usa o dicionário do espaço no título, no menu e nos textos', async () => {
    abrir([criarDto()], {
      dicionario: {
        cliente: { singular: 'atleta', plural: 'atletas', genero: 'm' },
        grupo: { singular: 'equipe', plural: 'equipes', genero: 'f' },
        local: { singular: 'unidade', plural: 'unidades', genero: 'f' },
      },
    })
    expect(await screen.findByRole('heading', { name: 'Painel de atletas', level: 1 })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Por equipe e por unidade' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Troca de equipe: 1' })).toBeVisible()
    expect(screen.getByRole('rowheader', { name: 'Total da unidade' })).toBeVisible()
    const menu = screen.getByRole('navigation', { name: 'Funções do espaço' })
    expect(within(menu).getByRole('link', { name: 'Painel de atletas' })).toHaveAttribute('href', '/painel/clientes')
    expect(within(menu).getByRole('link', { name: 'Painel' })).toHaveAttribute('href', '/painel/financeiro')
  })

  it('GES.4 CA3: mostra o realizado contra a meta no painel quando há metas e exibe o aviso quando semHistoricoNoPrazo for verdadeiro', async () => {
    abrir([
      criarDto({
        metas: [
          {
            metaId: ID(801),
            indicadorId: 'pessoas.clientes_ativos',
            indicadorNome: 'Alunos ativos',
            unidade: 'numero',
            sentidoBom: 'subir',
            tipoRitmo: 'posicao',
            inicio: '2026-10-15',
            fim: '2027-03-31',
            valorInicial: 178,
            valorAtual: 182,
            valorAlvo: 220,
            faltam: 38,
            ritmoNecessario: 8.5,
            ritmoAtual: 4,
            unidadeRitmo: 'mes',
            percentualConcluido: 10,
            situacao: 'abaixo_do_ritmo',
            disponibilidade: 'disponivel',
            semHistoricoNoPrazo: false,
          },
          {
            metaId: ID(802),
            indicadorId: 'pessoas.entradas',
            indicadorNome: 'Entradas de alunos',
            unidade: 'numero',
            sentidoBom: 'subir',
            tipoRitmo: 'fluxo_mensal',
            inicio: '2026-11-01',
            fim: '2026-11-30',
            valorInicial: 0,
            valorAtual: 9,
            valorAlvo: 12,
            faltam: 3,
            ritmoNecessario: 1.4,
            ritmoAtual: 4.2,
            unidadeRitmo: 'semana',
            percentualConcluido: 75,
            situacao: 'no_ritmo',
            disponibilidade: 'disponivel',
            semHistoricoNoPrazo: false,
          },
          {
            metaId: ID(803),
            indicadorId: 'gestao.clientes_ativos_em_dia',
            indicadorNome: 'Alunos ativos com pagamento em dia',
            unidade: 'numero',
            sentidoBom: 'subir',
            tipoRitmo: 'posicao',
            inicio: '2026-09-01',
            fim: '2026-10-31',
            valorInicial: 150,
            valorAtual: 170,
            valorAlvo: 180,
            faltam: 10,
            ritmoNecessario: null,
            ritmoAtual: null,
            unidadeRitmo: 'mes',
            percentualConcluido: 67,
            situacao: 'prazo_vencido',
            disponibilidade: 'disponivel',
            semHistoricoNoPrazo: true,
          },
        ],
      }),
    ])

    expect(await screen.findByRole('heading', { name: 'Metas' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Gerenciar metas' })).toHaveAttribute('href', '/metas')
    const listaMetas = screen.getByRole('list', { name: 'Metas' })
    expect(within(listaMetas).getByText('Alunos ativos')).toBeVisible()
    expect(within(listaMetas).getByText(/182 · meta 220 · Abaixo do ritmo · prazo 31\/03\/2027/)).toBeVisible()
    expect(within(listaMetas).getByText('Entradas de alunos')).toBeVisible()
    expect(within(listaMetas).getByText(/9 · meta 12 · No ritmo · prazo 30\/11\/2026/)).toBeVisible()
    expect(within(listaMetas).getByText(/Este indicador não guarda histórico da data final/)).toBeVisible()
  })

  it('equipe não vê o menu, não abre a tela e não chama a API', async () => {
    const { chamadas } = abrir([criarDto()], { papel: 'equipe' })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Painel de alunos' })).not.toBeInTheDocument()
    expect(chamadas).toEqual([])
  })
})
