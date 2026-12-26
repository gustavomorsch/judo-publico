import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CompromissoDto, RespostaSemanaAgenda } from '@/lib/agenda'
import type { GrupoDto } from '@/lib/grupos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const GRUPO: GrupoDto = {
  id: 'grupo-infantil',
  espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
  localId: 'local-colegio',
  localNome: 'Colégio X',
  nome: 'Infantil 6 a 9',
  diasSemana: [2, 4],
  horaInicio: '17:00',
  duracaoMin: 60,
  idadeMin: 6,
  idadeMax: 9,
  capacidade: 20,
  inicioEm: '2026-01-01',
  fimEm: null,
  ativa: true,
  criadoEm: '2026-11-28T10:00:00.000Z',
  atualizadoEm: '2026-11-28T10:00:00.000Z',
}

function aula(parcial: Partial<CompromissoDto> & Pick<CompromissoDto, 'id' | 'dia'>): CompromissoDto {
  return {
    grupoId: GRUPO.id,
    grupoNome: GRUPO.nome,
    localId: GRUPO.localId,
    localNome: GRUPO.localNome,
    horaInicio: '17:00',
    duracaoMin: 60,
    situacao: 'prevista',
    tipo: 'grupo',
    origemId: null,
    motivoCancelamento: null,
    remarcadaPara: null,
    ...parcial,
  }
}

function dados(papel: 'dono' | 'equipe'): RespostaEspacoAtivo {
  return { ...CENARIOS_BLOCOS.muitos, demoBlocos: true, espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel } }
}

function montar(papel: 'dono' | 'equipe', compromissosIniciais: CompromissoDto[], titular = false) {
  let estado = compromissosIniciais.map((c) => ({ ...c }))
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') return new Response(JSON.stringify({ usuario: { id: 'u-1', nome: 'Teste' } }), { status: 200 })
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dados(papel)), { status: 200 })
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ disponivel: false }), { status: 404 })
    if (url.startsWith('/api/grupos')) return new Response(JSON.stringify({ grupos: [{...GRUPO,podeGerir:titular}] }), { status: 200 })
    if (url.startsWith('/api/agenda/semana')) {
      const semana: RespostaSemanaAgenda = {
        semana: { inicio: '2026-11-16', fim: '2026-11-22', hoje: '2026-11-17', fuso: 'America/Sao_Paulo' },
        compromissos: estado,
      }
      return new Response(JSON.stringify(semana), { status: 200 })
    }
    const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>
    const cancelar = url.match(/^\/api\/agenda\/compromissos\/([^/]+)\/cancelar$/)
    if (cancelar && metodo === 'POST') {
      estado = estado.map((c) => (c.id === cancelar[1] ? { ...c, situacao: 'cancelada', motivoCancelamento: corpo.motivo! } : c))
      return new Response(JSON.stringify({ id: cancelar[1] }), { status: 200 })
    }
    const remarcar = url.match(/^\/api\/agenda\/compromissos\/([^/]+)\/remarcar$/)
    if (remarcar && metodo === 'POST') {
      estado = estado.map((c) =>
        c.id === remarcar[1] ? { ...c, situacao: 'cancelada', motivoCancelamento: 'remarcada', remarcadaPara: corpo.dia! } : c,
      )
      estado.push(aula({ id: 'aula-nova', dia: corpo.dia!, horaInicio: corpo.horaInicio!, tipo: 'extra', origemId: remarcar[1]! }))
      return new Response(JSON.stringify({ id: remarcar[1], novoId: 'aula-nova' }), { status: 201 })
    }
    if (url === '/api/agenda/compromissos' && metodo === 'POST') {
      estado.push(aula({ id: 'aula-extra', dia: corpo.dia!, horaInicio: corpo.horaInicio!, tipo: 'extra' }))
      return new Response(JSON.stringify({ id: 'aula-extra' }), { status: 201 })
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não encontrado.' } }), { status: 404 })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: ['/demo/agenda'] }))} />
    </QueryClientProvider>,
  )
  return { fetchMock }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('cancelar, remarcar e aula extra na agenda da semana (AGD.5)', () => {
  it('CA1: dono cancela a aula de hoje por chuva; ela aparece riscada com "Cancelada: chuva" e sem ações', async () => {
    const { fetchMock } = montar('dono', [aula({ id: 'aula-hoje', dia: '2026-11-17' })])
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar aula de 17:00' }))
    const formulario = screen.getByRole('form', { name: 'Cancelar aula' })
    const motivos = within(formulario).getAllByRole('option').map((o) => o.textContent)
    expect(motivos).toEqual(['Chuva', 'Feriado', 'Professor ausente', 'Evento do colégio parceiro', 'Outro'])
    fireEvent.change(within(formulario).getByLabelText('Motivo'), { target: { value: 'chuva' } })
    fireEvent.click(within(formulario).getByRole('button', { name: 'Confirmar cancelamento' }))

    expect(await screen.findByText('Cancelada: chuva')).toBeVisible()
    expect(screen.getByText('Infantil 6 a 9', { selector: 'p' })).toHaveClass('line-through')
    expect(screen.queryByRole('button', { name: 'Cancelar aula de 17:00' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remarcar aula de 17:00' })).not.toBeInTheDocument()
    const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/cancelar'))
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ motivo: 'chuva' })
  })

  it('CA2: dono remarca para sábado; a original mostra "Remarcada para 21/11" e a nova aparece como aula extra', async () => {
    const { fetchMock } = montar('dono', [aula({ id: 'aula-ter', dia: '2026-11-17' })])
    fireEvent.click(await screen.findByRole('button', { name: 'Remarcar aula de 17:00' }))
    const formulario = screen.getByRole('form', { name: 'Remarcar aula' })
    fireEvent.change(within(formulario).getByLabelText('Novo dia'), { target: { value: '2026-11-21' } })
    fireEvent.change(within(formulario).getByLabelText('Horário'), { target: { value: '09:00' } })
    fireEvent.click(within(formulario).getByRole('button', { name: 'Confirmar remarcação' }))

    expect(await screen.findByText('Remarcada para 21/11')).toBeVisible()
    expect(screen.getByText('Aula extra', { selector: 'span' })).toBeVisible()
    const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/remarcar'))
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ dia: '2026-11-21', horaInicio: '09:00' })
  })

  it('CA3: dono cria uma aula extra da turma pelo formulário', async () => {
    const { fetchMock } = montar('dono', [])
    fireEvent.click(await screen.findByRole('button', { name: 'Aula extra' }))
    const formulario = screen.getByRole('form', { name: 'Aula extra' })
    await within(formulario).findByRole('option', { name: 'Infantil 6 a 9' })
    fireEvent.change(within(formulario).getByLabelText('Turma'), { target: { value: GRUPO.id } })
    fireEvent.change(within(formulario).getByLabelText('Dia'), { target: { value: '2026-11-19' } })
    fireEvent.change(within(formulario).getByLabelText('Horário'), { target: { value: '08:00' } })
    fireEvent.click(within(formulario).getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Aula extra criada.')
    const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/agenda/compromissos' && init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ grupoId: GRUPO.id, dia: '2026-11-19', horaInicio: '08:00' })
    expect(await screen.findByText('08:00')).toBeVisible()
  })

  it('equipe vê a aula cancelada com o motivo, mas sem os botões de cancelar, remarcar e aula extra', async () => {
    montar('equipe', [
      aula({ id: 'aula-a', dia: '2026-11-17' }),
      aula({ id: 'aula-b', dia: '2026-11-19', situacao: 'cancelada', motivoCancelamento: 'equipe_ausente' }),
    ])
    expect(await screen.findByText('Cancelada: professor ausente')).toBeVisible()
    expect(screen.queryByRole('button', { name: /^Cancelar aula/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Remarcar aula/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aula extra' })).not.toBeInTheDocument()
    // Aula de hoje mostra "Fazer chamada" para equipe; aula cancelada não mostra.
    expect(screen.getByRole('link', { name: /Fazer chamada/ })).toHaveAttribute(
      'href',
      '/compromissos/aula-a/chamada',
    )
  })

  it('AGD.9: aula cancelada por recesso mostra o nome do período; sem ele, só o motivo', async () => {
    const recesso = { situacao: 'cancelada', motivoCancelamento: 'recesso' } as const
    montar('dono', [
      aula({ id: 'com-nome', dia: '2026-11-17', ...recesso, motivoDetalhe: 'Férias do Colégio X' }),
      aula({ id: 'sem-nome', dia: '2026-11-19', ...recesso, motivoDetalhe: null }),
    ])
    expect(await screen.findByText('Recesso: Férias do Colégio X')).toBeVisible()
    expect(screen.getByText('Cancelada: recesso')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Cancelar aula de/ })).not.toBeInTheDocument()
  })

  it('PRE.2: mostra "Chamada feita" em aula realizada e "Fazer chamada" só em prevista/realizada de hoje ou antes (nunca cancelada nem futura)', async () => {
    montar('equipe', [
      aula({ id: 'aula-passada', dia: '2026-11-16', horaInicio: '16:00', situacao: 'realizada' }),
      aula({ id: 'aula-hoje', dia: '2026-11-17', horaInicio: '17:00', situacao: 'prevista' }),
      aula({ id: 'aula-cancelada', dia: '2026-11-17', horaInicio: '18:00', situacao: 'cancelada', motivoCancelamento: 'chuva' }),
      aula({ id: 'aula-futura', dia: '2026-11-19', horaInicio: '19:00', situacao: 'prevista' }),
    ])

    expect(await screen.findByText('Chamada feita')).toBeVisible()
    const linksChamada = screen.getAllByRole('link', { name: /Fazer chamada/ })
    expect(linksChamada.map((el) => el.getAttribute('href'))).toEqual([
      '/compromissos/aula-passada/chamada',
      '/compromissos/aula-hoje/chamada',
    ])
  })
})

it('EQP.2: titular recebe ações da própria aula e pode abrir aula extra', async () => {
 montar('equipe', [aula({id:'aula-titular',dia:'2026-11-17',podeGerir:true})], true)
 expect(await screen.findByRole('button',{name:'Cancelar aula de 17:00'})).toBeVisible()
 expect(screen.getByRole('button',{name:'Remarcar aula de 17:00'})).toBeVisible()
 expect(screen.getByRole('button',{name:'Aula extra'})).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Aula extra'}))
 expect(screen.getByRole('form',{name:'Aula extra'})).toBeVisible()
})
