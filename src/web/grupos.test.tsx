import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FrequenciaGrupoDto } from '@/lib/frequencia'
import type { GrupoListadoDto } from '@/lib/grupos'
import type { LocalDto } from '@/lib/locais'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import { FREQUENCIA_GRUPOS_PIOR_CASO } from '../../tests/fixtures/frequencia.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const ESPACO_ID = CENARIOS_BLOCOS.muitos.espaco.id

function grupo(parcial: Partial<GrupoListadoDto> & Pick<GrupoListadoDto, 'id' | 'nome'>): GrupoListadoDto {
  return {
    espacoId: ESPACO_ID,
    localId: 'local-colegio',
    localNome: 'Colégio X',
    diasSemana: [2, 4],
    horaInicio: '17:00',
    duracaoMin: 60,
    idadeMin: 6,
    idadeMax: 9,
    capacidade: 25,
    inicioEm: '2026-01-01',
    fimEm: null,
    ativa: true,
    criadoEm: '2026-11-27T10:00:00.000Z',
    atualizadoEm: '2026-11-27T10:00:00.000Z',
    ativos: 18,
    ...parcial,
  }
}

const GRUPOS_TESTE: GrupoListadoDto[] = [
  grupo({ id: 'g-infantil', nome: 'Infantil 6 a 9' }),
  grupo({
    id: 'g-juvenil',
    nome: 'Juvenil',
    localId: 'local-sede',
    localNome: 'Sede',
    diasSemana: [1, 3],
    horaInicio: '18:00',
    idadeMin: 10,
    idadeMax: 14,
    capacidade: null,
  }),
  grupo({
    id: 'g-cedo',
    nome: 'Baby',
    localId: 'local-sede',
    localNome: 'Sede',
    diasSemana: [1],
    horaInicio: '09:00',
    idadeMin: 4,
    idadeMax: 5,
    capacidade: 10,
    ativos: 1,
  }),
]

const LOCAIS_TESTE: LocalDto[] = [
  {
    id: 'local-sede',
    espacoId: ESPACO_ID,
    nome: 'Sede',
    tipo: 'sede',
    endereco: null,
    organizacaoId: null,
    organizacaoNome: null,
    ativo: true,
    gruposAtivos: 2,
    criadoEm: '2026-11-27T10:00:00.000Z',
    atualizadoEm: '2026-11-27T10:00:00.000Z',
  },
  {
    id: 'local-colegio',
    espacoId: ESPACO_ID,
    nome: 'Colégio X',
    tipo: 'colegio_parceiro',
    endereco: null,
    organizacaoId: null,
    organizacaoNome: null,
    ativo: true,
    gruposAtivos: 1,
    criadoEm: '2026-11-27T10:00:00.000Z',
    atualizadoEm: '2026-11-27T10:00:00.000Z',
  },
]

function dadosComPapel(papel: 'dono' | 'equipe', blocos = CENARIOS_BLOCOS.muitos): RespostaEspacoAtivo {
  return { ...blocos, demoBlocos: false, espaco: { ...blocos.espaco, papel } }
}

function montarApp({
  dadosEspaco,
  caminho = '/grupos',
  gruposIniciais = GRUPOS_TESTE,
  falharLista = false,
  frequenciasIniciais = FREQUENCIA_GRUPOS_PIOR_CASO.pior,
  falharFrequencia = false,
}: {
  dadosEspaco: RespostaEspacoAtivo
  caminho?: string
  gruposIniciais?: GrupoListadoDto[]
  falharLista?: boolean
  frequenciasIniciais?: FrequenciaGrupoDto[]
  falharFrequencia?: boolean
}) {
  let estado = gruposIniciais.map((item) => ({ ...item }))
  let deveFalhar = falharLista
  let deveFalharFrequencia = falharFrequencia

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === '/api/equipe/alocacoes') return new Response(JSON.stringify({ alocacoes: [], hoje: '2026-11-30' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url === '/api/presencas/grupos/frequencia') {
      if (deveFalharFrequencia) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro simulado na frequência.' } }),
          { status: 500 },
        )
      }
      return new Response(
        JSON.stringify({
          periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
          grupos: frequenciasIniciais,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-11-28', fuso: 'America/Sao_Paulo', espacoNome: dadosEspaco.espaco.nome, cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === '/api/locais' && metodo === 'GET') return new Response(JSON.stringify({ locais: LOCAIS_TESTE }), { status: 200 })
    if (url === '/api/grupos' && metodo === 'GET') {
      if (deveFalhar) {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Erro simulado ao carregar.' } }), { status: 500 })
      }
      return new Response(JSON.stringify({ grupos: estado }), { status: 200 })
    }
    if (url === '/api/grupos' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Omit<GrupoListadoDto, 'id'>
      const local = LOCAIS_TESTE.find((l) => l.id === corpo.localId)!
      const novo = grupo({ ...corpo, id: 'g-novo', localNome: local.nome, ativos: 0 })
      estado = [...estado, novo]
      return new Response(JSON.stringify({ grupo: novo }), { status: 201 })
    }
    if (url.startsWith('/api/grupos/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.slice('/api/grupos/'.length))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Partial<GrupoListadoDto>
      estado = estado.map((g) => (g.id === id ? { ...g, ...corpo } : g))
      return new Response(JSON.stringify({ grupo: estado.find((g) => g.id === id) }), { status: 200 })
    }
    return new Response(JSON.stringify({ marcacoes: [] }), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: [caminho] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return {
    fetchMock,
    definirFalha: (valor: boolean) => {
      deveFalhar = valor
    },
    definirFalhaFrequencia: (valor: boolean) => {
      deveFalharFrequencia = valor
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tela /grupos, Turmas (AGD.3)', () => {
  it('o menu mostra Turmas pelo dicionário e a lista agrupa por local com horário e ocupação (CA1 e CA4)', async () => {
    montarApp({ dadosEspaco: dadosComPapel('dono'), caminho: '/hoje' })
    expect(await screen.findByRole('heading', { name: 'Hoje' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Turmas' })).toHaveAttribute('href', '/grupos')

    montarApp({ dadosEspaco: dadosComPapel('dono') })
    expect(await screen.findByRole('heading', { name: 'Turmas', level: 1 })).toBeVisible()

    const colegio = await screen.findByRole('region', { name: 'Colégio X' })
    expect(within(colegio).getByText('Infantil 6 a 9')).toBeVisible()
    expect(within(colegio).getByText('Ter e Qui, 17h00')).toBeVisible()
    expect(within(colegio).getByText('6 a 9 anos · 18 de 25 alunos')).toBeVisible()

    const sede = screen.getByRole('region', { name: 'Sede' })
    // Sem capacidade: só "18 alunos". Dentro do local, em ordem de horário.
    expect(within(sede).getByText('10 a 14 anos · 18 alunos')).toBeVisible()
    expect(within(sede).getByText('4 a 5 anos · 1 de 10 alunos')).toBeVisible()
    const nomes = within(sede).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(nomes).toEqual(['Baby', 'Juvenil'])
    // Locais em ordem alfabética.
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Colégio X', 'Sede'])
  })

  it('dono cria uma turma pelos chips de dia, hora e idade, e ela aparece no local certo (CA2)', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono') })
    fireEvent.click(await screen.findByRole('button', { name: 'Nova turma' }))
    const formulario = await screen.findByRole('form', { name: 'Nova turma' })
    await within(formulario).findByRole('option', { name: 'Sede' })

    fireEvent.change(within(formulario).getByLabelText('Local'), { target: { value: 'local-sede' } })
    fireEvent.change(within(formulario).getByLabelText('Nome'), { target: { value: 'Adulto' } })
    fireEvent.click(within(formulario).getByRole('button', { name: 'Segunda' }))
    fireEvent.click(within(formulario).getByRole('button', { name: 'Quarta' }))
    fireEvent.click(within(formulario).getByRole('button', { name: '19h00' }))
    fireEvent.click(within(formulario).getByRole('button', { name: 'A partir de 18 anos' }))
    expect(within(formulario).getByRole('button', { name: 'Segunda' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(formulario).getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Turma criada.')
    const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/grupos' && init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      localId: 'local-sede',
      nome: 'Adulto',
      diasSemana: [1, 3],
      horaInicio: '19:00',
      duracaoMin: 60,
      idadeMin: 18,
      idadeMax: null,
      capacidade: null,
    })
    const sede = await screen.findByRole('region', { name: 'Sede' })
    expect(await within(sede).findByText('Adulto')).toBeVisible()
    expect(within(sede).getByText('Seg e Qua, 19h00')).toBeVisible()
    expect(within(sede).getByText('A partir de 18 anos · 0 alunos')).toBeVisible()
  })

  it('sem dia escolhido, o formulário avisa e não envia', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono') })
    fireEvent.click(await screen.findByRole('button', { name: 'Nova turma' }))
    const formulario = await screen.findByRole('form', { name: 'Nova turma' })
    await within(formulario).findByRole('option', { name: 'Sede' })
    fireEvent.change(within(formulario).getByLabelText('Nome'), { target: { value: 'Sem dia' } })
    fireEvent.click(within(formulario).getByRole('button', { name: 'Salvar' }))
    expect(await within(formulario).findByRole('alert')).toHaveTextContent('Escolha pelo menos um dia')
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/grupos' && init?.method === 'POST')).toBe(false)
  })

  it('dono edita uma turma existente com o formulário preenchido', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono') })
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Infantil 6 a 9' }))
    const formulario = await screen.findByRole('form', { name: 'Editar Infantil 6 a 9' })
    expect(within(formulario).getByLabelText('Nome')).toHaveValue('Infantil 6 a 9')
    expect(within(formulario).getByRole('button', { name: 'Terça' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(formulario).getByRole('button', { name: '18h00' }))
    fireEvent.click(within(formulario).getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Turma atualizada.')).toBeVisible()
    const patch = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/grupos/g-infantil' && init?.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({ horaInicio: '18:00', diasSemana: [2, 4], localId: 'local-colegio' })
    expect(await screen.findByText('Ter e Qui, 18h00')).toBeVisible()
  })

  it('a visão Semana mostra cada dia com as turmas em ordem de horário (CA3)', async () => {
    montarApp({ dadosEspaco: dadosComPapel('equipe') })
    fireEvent.click(await screen.findByRole('button', { name: 'Semana' }))
    const segunda = await screen.findByRole('region', { name: 'Segunda' })
    const itens = within(segunda).getAllByRole('listitem').map((item) => item.textContent)
    expect(itens).toEqual(['09h00Baby · Sede', '18h00Juvenil · Sede'])
    const terca = screen.getByRole('region', { name: 'Terça' })
    expect(within(terca).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['17h00Infantil 6 a 9 · Colégio X'])
    expect(within(screen.getByRole('region', { name: 'Domingo' })).getByText('Sem turmas')).toBeVisible()
  })

  it('equipe vê a lista sem os botões de criar e editar', async () => {
    montarApp({ dadosEspaco: dadosComPapel('equipe') })
    expect(await screen.findByText('Infantil 6 a 9')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Nova turma' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Editar/ })).not.toBeInTheDocument()
  })

  it('mostra os estados vazio e erro (erro nunca vira lista vazia) e permite tentar de novo', async () => {
    montarApp({ dadosEspaco: dadosComPapel('dono'), gruposIniciais: [] })
    expect(await screen.findByText('Nenhuma turma cadastrada')).toBeVisible()

    const { definirFalha } = montarApp({ dadosEspaco: dadosComPapel('dono'), falharLista: true })
    expect(await screen.findByText('Erro simulado ao carregar.')).toBeVisible()
    expect(screen.getAllByText('Nenhuma turma cadastrada')).toHaveLength(1)
    definirFalha(false)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findAllByText('Infantil 6 a 9')).not.toHaveLength(0)
  })

  it('com o bloco agenda desligado, /grupos mostra Página não encontrada sem consultar a API', async () => {
    const { fetchMock } = montarApp({ dadosEspaco: dadosComPapel('dono', CENARIOS_BLOCOS.um) })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/grupos'))).toHaveLength(0)
  })

  it('PRE.7 (CA4): exibe frequência média no mês, trata turma sem aulas sem NaN e mostra erro com Tentar de novo', async () => {
    const { definirFalhaFrequencia } = montarApp({
      dadosEspaco: dadosComPapel('equipe'),
      falharFrequencia: true,
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Erro simulado na frequência.')
    expect(screen.queryByText(/Frequência média no mês/)).not.toBeInTheDocument()

    definirFalhaFrequencia(false)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    const colegio = await screen.findByRole('region', { name: 'Colégio X' })
    expect(await within(colegio).findByText('Frequência média no mês: 88%')).toBeVisible()

    const sede = screen.getByRole('region', { name: 'Sede' })
    expect(within(sede).getByText('Frequência média no mês: nenhuma aula realizada')).toBeVisible()
    expect(within(sede).getByText('Frequência média no mês: 0%')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/NaN|undefined|null/)
  })

  it('PRE.7: com bloco presenca desligado, /grupos não consulta a API de frequência', async () => {
    const semPresenca: RespostaEspacoAtivo = {
      ...dadosComPapel('dono'),
      espaco: {
        ...dadosComPapel('dono').espaco,
        blocosLigados: ['nucleo', 'pessoas', 'agenda', 'equipe'],
      },
    }
    const { fetchMock } = montarApp({ dadosEspaco: semPresenca })
    expect(await screen.findByText('Infantil 6 a 9')).toBeVisible()
    expect(screen.queryByText(/Frequência média no mês/)).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/presencas/'))).toHaveLength(0)
  })
})
