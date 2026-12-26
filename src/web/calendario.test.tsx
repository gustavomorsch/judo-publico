// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarioDto, ExcecaoLocalDto } from '@/lib/calendario'
import type { EspacoUsuario } from './espacos-api'
import { criarRoteador } from './rotas'

const ESPACO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas', 'agenda'],
}
const SEDE = { id: '019a0000-0000-7000-8000-000000000701', nome: 'Sede', ativo: true }
const COLEGIO = { id: '019a0000-0000-7000-8000-000000000703', nome: 'Colégio X', ativo: true }
const FERIAS: ExcecaoLocalDto = {
  id: '019a0000-0000-7000-8000-000000000711',
  localId: COLEGIO.id,
  localNome: COLEGIO.nome,
  inicio: '2026-07-01',
  fim: '2026-07-31',
  tipo: 'sem_aula',
  descricao: 'Férias do Colégio X',
}

function calendarioBase(): CalendarioDto {
  return {
    ano: 2026,
    localizacao: { uf: 'RJ', municipioIbge: '3304557' },
    feriados: [
      { data: '2026-11-20', ignorado: false, itens: [
        { nome: 'Dia Nacional de Zumbi e da Consciência Negra', abrangencia: 'nacional' },
        { nome: 'Dia da Consciência Negra', abrangencia: 'estadual' },
      ] },
      { data: '2026-12-25', ignorado: false, itens: [{ nome: 'Natal', abrangencia: 'nacional' }] },
    ],
    excecoes: [],
  }
}

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })
}

let estado: CalendarioDto
let pedidos: { metodo: string; url: string; corpo: unknown }[]
// Resposta forçada para a próxima chamada que casar com "MÉTODO caminho".
let forcadas: Map<string, () => Response | Promise<Response>>
// O que o servidor diz que mudou na agenda ao cadastrar e ao apagar um período.
let efeito: { cancelados: number; comPresenca: number }
let devolvidos: number

beforeEach(() => {
  estado = calendarioBase()
  pedidos = []
  forcadas = new Map()
  efeito = { cancelados: 0, comPresenca: 0 }
  devolvidos = 0
  vi.stubGlobal('fetch', vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const url = String(entrada)
    const metodo = init?.method ?? 'GET'
    if (url === '/api/auth/sessao') return json({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
    if (url === '/api/espacos/ativo') return json({ espaco: ESPACO, membros: [], demoBlocos: false })
    if (url === '/api/teste/papeis') return json({ disponivel: false }, 404)
    const [caminho, busca] = url.split('?')
    if (caminho === '/api/locais' || caminho?.startsWith('/api/calendario')) {
      const corpo = init?.body ? JSON.parse(String(init.body)) : undefined
      pedidos.push({ metodo, url, corpo })
      const forcada = forcadas.get(`${metodo} ${caminho}`)
      if (forcada) {
        forcadas.delete(`${metodo} ${caminho}`)
        return forcada()
      }
      if (caminho === '/api/locais') return json({ locais: [SEDE, COLEGIO] })
      if (metodo === 'GET') {
        const ano = Number(new URLSearchParams(busca).get('ano') ?? estado.ano)
        return json({ calendario: ano === estado.ano ? estado : { ...estado, ano, feriados: [], excecoes: [] } })
      }
      if (metodo === 'POST') {
        const criada = { ...corpo, id: `novo-${estado.excecoes.length}`, localNome: corpo.localId ? COLEGIO.nome : null }
        estado = { ...estado, excecoes: [...estado.excecoes, criada] }
        return json({ excecao: criada, compromissos: efeito }, 201)
      }
      const data = caminho.split('/').at(-1)
      if (caminho.includes('/feriados-ignorados/')) {
        estado = { ...estado, feriados: estado.feriados.map((dia) => dia.data === data ? { ...dia, ignorado: metodo === 'PUT' } : dia) }
      } else if (metodo === 'DELETE') {
        estado = { ...estado, excecoes: estado.excecoes.filter((item) => item.id !== data) }
        return json({ id: data, devolvidos })
      } else {
        estado = { ...estado, localizacao: corpo }
      }
      return json({})
    }
    return json({}, 404)
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function abrir() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: ['/configuracoes/calendario'] }))} />
    </QueryClientProvider>,
  )
}

const gravacoes = () => pedidos.filter((pedido) => pedido.metodo !== 'GET')

describe('Configurações > Calendário (AGD.8)', () => {
  it('mostra carregando, erro com nova tentativa e nunca erro como lista vazia', async () => {
    let liberar: (resposta: Response) => void = () => undefined
    forcadas.set('GET /api/calendario', () => new Promise<Response>((resolver) => { liberar = resolver }))
    abrir()
    expect(await screen.findByLabelText('Carregando calendário')).toBeInTheDocument()
    await waitFor(() => expect(pedidos.some((pedido) => pedido.url === '/api/calendario')).toBe(true))
    liberar(json({ error: { message: 'Não foi possível carregar o calendário no momento.' } }, 500))

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar o calendário no momento.')
    expect(screen.queryByText(/Nenhum período cadastrado/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum período cadastrado em 2026.')).toBeInTheDocument()
    expect(screen.getByText('Natal')).toBeInTheDocument()
  })

  it('CA3: "Temos aula neste feriado" tira a data da lista, com todos os feriados do dia, e dá para voltar', async () => {
    abrir()
    const doAno = await screen.findByRole('list', { name: 'Feriados do ano' })
    expect(within(doAno).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Temos aula neste feriado: 20/11/2026' }))

    const comAula = await screen.findByRole('list', { name: 'Feriados com aula' })
    expect(within(comAula).getByText('Dia da Consciência Negra')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Feriados do ano' })).queryByText(/Consciência Negra/)).not.toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: 'Voltar a ser feriado: 20/11/2026' }))
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Feriados com aula' })).not.toBeInTheDocument())
    expect(gravacoes().map((pedido) => `${pedido.metodo} ${pedido.url}`)).toEqual([
      'PUT /api/calendario/feriados-ignorados/2026-11-20',
      'DELETE /api/calendario/feriados-ignorados/2026-11-20',
    ])
  })

  it('CA2: cadastra as férias do Colégio X e o período aparece no calendário dele, não no da Sede', async () => {
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'Novo período' }))
    await waitFor(() => expect(screen.getByLabelText('Vale para')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: ' Férias do Colégio X ' } })
    fireEvent.change(screen.getByLabelText('Vale para'), { target: { value: COLEGIO.id } })
    fireEvent.change(screen.getByLabelText('Início'), { target: { value: '2026-07-01' } })
    fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2026-06-30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar período' }))
    expect(await screen.findByText('A data final não pode ser antes da inicial.')).toBeInTheDocument()
    expect(screen.getByLabelText('Fim')).toHaveFocus()
    expect(gravacoes()).toEqual([])

    fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2026-07-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar período' }))
    expect(await screen.findByText('Período "Férias do Colégio X" cadastrado.')).toBeInTheDocument()
    expect(gravacoes()[0]?.corpo).toEqual({
      localId: COLEGIO.id, inicio: '2026-07-01', fim: '2026-07-31', tipo: 'sem_aula', descricao: 'Férias do Colégio X',
    })
    expect(await screen.findByText('01/07/2026 a 31/07/2026')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Ver calendário de'), { target: { value: COLEGIO.id } })
    expect(screen.getByText('Férias do Colégio X')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Ver calendário de'), { target: { value: SEDE.id } })
    expect(screen.queryByText('Férias do Colégio X')).not.toBeInTheDocument()
    expect(screen.getByText('Nenhum período cadastrado em 2026.')).toBeInTheDocument()
  })

  it('avisa períodos que coincidem e só apaga depois de confirmar', async () => {
    const recesso = { ...FERIAS, id: 'recesso', localId: null, localNome: null, inicio: '2026-07-31', descricao: 'Recesso geral', fim: '2026-08-02' }
    estado = { ...estado, excecoes: [FERIAS, recesso] }
    abrir()
    expect(await screen.findByText('Coincide com: Recesso geral.')).toBeInTheDocument()
    expect(screen.getByText('Coincide com: Férias do Colégio X.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Apagar Recesso geral' }))
    expect(gravacoes()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e apagar Recesso geral' }))
    expect(await screen.findByText('Período apagado.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/Coincide com/)).not.toBeInTheDocument())
  })

  it.each([
    [{ cancelados: 1, comPresenca: 1 }, 1,
      'Período "Recesso" cadastrado. 1 aula cancelada.', '1 aula com chamada ficou fora do recesso',
      'Período apagado. 1 aula voltou para a agenda.'],
    [{ cancelados: 8, comPresenca: 2 }, 8,
      'Período "Recesso" cadastrado. 8 aulas canceladas.', '2 aulas com chamada ficaram fora do recesso',
      'Período apagado. 8 aulas voltaram para a agenda.'],
  ])('AGD.9 CA4: ao cadastrar %j, diz o que mudou na agenda, e ao apagar, o que voltou', async (aoCadastrar, voltam, cadastrado, aviso, apagado) => {
    efeito = aoCadastrar
    devolvidos = voltam
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'Novo período' }))
    await waitFor(() => expect(screen.getByLabelText('Vale para')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Recesso' } })
    fireEvent.change(screen.getByLabelText('Início'), { target: { value: '2026-07-01' } })
    fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2026-07-05' } })
    // O aviso vem antes de salvar, e só para o tipo que cancela.
    const antesDeSalvar = 'Ao salvar, as aulas previstas no período são canceladas, menos as que já têm chamada.'
    expect(screen.getByText(antesDeSalvar)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'horario_especial' } })
    expect(screen.queryByText(antesDeSalvar)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'sem_aula' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar período' }))
    expect(await screen.findByText(cadastrado)).toBeInTheDocument()
    expect(screen.getByText(aviso)).toHaveAttribute('role', 'status')

    fireEvent.click(await screen.findByRole('button', { name: 'Apagar Recesso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e apagar Recesso' }))
    expect(await screen.findByText(apagado)).toBeInTheDocument()
    expect(screen.queryByText(aviso)).not.toBeInTheDocument()
  })

  it('mostra a recusa do servidor no formulário e mantém o que foi digitado', async () => {
    forcadas.set('POST /api/calendario/excecoes', () => json({ error: { message: 'Já existe um período igual, com as mesmas datas e o mesmo local.' } }, 409))
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'Novo período' }))
    await waitFor(() => expect(screen.getByLabelText('Vale para')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Recesso' } })
    fireEvent.change(screen.getByLabelText('Início'), { target: { value: '2026-07-01' } })
    fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2026-07-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar período' }))
    expect(await screen.findByText(/Já existe um período igual/)).toBeInTheDocument()
    expect(screen.getByLabelText('Descrição')).toHaveValue('Recesso')
  })

  it('sem os locais, avisa e não deixa salvar um período "para todos" por engano', async () => {
    forcadas.set('GET /api/locais', () => json({ error: { message: 'Não foi possível carregar os locais no momento.' } }, 500))
    abrir()
    expect(await screen.findByText('Não foi possível carregar os locais no momento.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Novo período' }))
    expect(screen.getByRole('button', { name: 'Salvar período' })).toBeDisabled()
  })

  it('sem estado, pede a localização; ano sem carga não é mostrado como ano sem feriados', async () => {
    estado = { ...estado, localizacao: { uf: null, municipioIbge: null } }
    abrir()
    expect(await screen.findByText(/Escolha o estado para ver também/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Cidade')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'RJ' } })
    fireEvent.change(screen.getByLabelText('Cidade'), { target: { value: '3304557' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar localização' }))
    expect(await screen.findByText('Localização salva.')).toBeInTheDocument()
    expect(gravacoes()[0]?.corpo).toEqual({ uf: 'RJ', municipioIbge: '3304557' })

    fireEvent.click(screen.getByRole('button', { name: 'Ver 2027' }))
    expect(await screen.findByText(/Os feriados de 2027 ainda não foram carregados/)).toBeInTheDocument()
  })
})
