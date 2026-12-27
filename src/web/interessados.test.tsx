import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InteressadoDto } from '@/lib/interessados'
import type { EspacoUsuario } from './espacos-api'
import TelaInteressados from './interessados'

const ESPACO: EspacoUsuario = {
  id: '01950000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas'],
  dicionario: {},
  camposExtrasPessoa: [],
}
const AULAS = [
  { compromissoId: 'aula-1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', dia: '2026-12-31', horaInicio: '18:00' },
  { compromissoId: 'aula-2', grupoId: 'g2', grupoNome: 'Juvenil', dia: '2026-12-30', horaInicio: '19:00' },
]
const LUCAS: InteressadoDto = {
  id: 'i1',
  etapa: 'experimental_marcada',
  responsavelNome: 'Marina Souza',
  responsavelNomeAConfirmar: false,
  telefone: '+5521988887777',
  tipoRelacao: 'mae',
  criancaNome: 'Lucas',
  criancaIdade: 7,
  origem: 'Indicação',
  proximaAcao: null,
  proximaAcaoEm: null,
  experimental: { compromissoId: 'aula-1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', dia: '2026-12-31', horaInicio: '18:00', semRegistro: false },
  pessoaId: null,
  criadoEm: '2026-12-26T12:00:00.000Z',
}

type Resposta = (corpo: Record<string, unknown>) => Response | Promise<Response>
function montar(respostas: Record<string, Resposta>, espaco = ESPACO) {
  const pedidos: Array<{ chave: string; corpo: Record<string, unknown> }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const chave = `${init?.method ?? 'GET'} ${String(url).replace('/api/interessados', '')}`
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    pedidos.push({ chave, corpo })
    const resposta = respostas[chave]
    if (resposta) return resposta(corpo)
    if (chave === 'GET /datas') return Response.json(AULAS)
    return Response.json({ hojeLocal: '2026-12-26', itens: [], temMais: false })
  })
  const raiz = createRootRoute()
  const rota = (path: string, component: () => React.ReactNode) => createRoute({ getParentRoute: () => raiz, path, component })
  const router = createRouter({
    routeTree: raiz.addChildren([
      rota('/', () => <TelaInteressados espaco={espaco} />),
      rota('/clientes/novo', () => <p>Cadastro</p>),
      rota('/clientes/$id', () => <p>Ficha</p>),
      rota('/grupos', () => <p>Grupos</p>),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  )
  return pedidos
}
const lista = (...itens: InteressadoDto[]) => () => Response.json({ hojeLocal: '2026-12-26', itens, temMais: false })

afterEach(() => { vi.restoreAllMocks() })

describe('TelaInteressados (VND.1)', () => {
  it('mostra carregando, erro com nova tentativa e vazio, sem confundir erro com lista vazia', async () => {
    let falhar = true
    montar({
      'GET ?situacao=abertos': async () => {
        await new Promise((resolver) => setTimeout(resolver, 20))
        return falhar
          ? Response.json({ error: { message: 'Banco fora do ar.' } }, { status: 500 })
          : Response.json({ hojeLocal: '2026-12-26', itens: [], temMais: false })
      },
    })
    expect(await screen.findByLabelText('Carregando interessados')).toHaveAttribute('aria-busy', 'true')
    expect(await screen.findByText('Banco fora do ar.')).toBeInTheDocument()
    expect(screen.queryByText('Nenhum interessado em andamento.')).not.toBeInTheDocument()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum interessado em andamento.')).toBeInTheDocument()
  })

  it('CA1: cadastra Marina, mãe do Lucas, 7 anos, com turma e dia da experimental', async () => {
    const pedidos = montar({ 'POST ': () => Response.json(LUCAS, { status: 201 }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Novo interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findAllByText('Informe o nome.')).toHaveLength(2)
    await waitFor(() => expect(screen.getByLabelText('Nome do responsável')).toHaveFocus())
    expect(pedidos.some((p) => p.chave === 'POST ')).toBe(false)

    const preencher = (rotulo: string, valor: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } })
    preencher('Nome do responsável', 'Marina')
    preencher('Telefone', '(21) 98888-7777')
    preencher('Relação (opcional)', 'mae')
    preencher('Nome da criança', 'Lucas')
    preencher('Idade (anos)', '7')
    preencher('Origem', 'Indicação')
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g1' } })
    expect(within(screen.getByLabelText('Dia')).getAllByRole('option')).toHaveLength(2)
    preencher('Dia', 'aula-1')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText(/Lucas: experimental marcada para/)).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST ')?.corpo).toEqual({
      responsavelNome: 'Marina', telefone: '(21) 98888-7777', tipoRelacao: 'mae', criancaNome: 'Lucas', criancaIdade: 7,
      origem: 'Indicação', compromissoId: 'aula-1',
    })
  })

  it('erro do servidor aparece no campo e mantém o que foi digitado', async () => {
    montar({
      'POST ': () => Response.json(
        { error: { message: 'Informe um telefone válido.', details: { telefone: ['Informe um telefone válido.'] } } },
        { status: 400 },
      ),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Novo interessado' }))
    for (const [rotulo, valor] of [
      ['Nome do responsável', 'Marina'], ['Telefone', '123'], ['Nome da criança', 'Lucas'], ['Idade (anos)', '7'], ['Origem', 'Site'],
    ] as const) fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByLabelText('Telefone')).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByLabelText('Nome da criança')).toHaveValue('Lucas')
  })

  it('CA4 e CA5: "Matricular" leva o interessado ao cadastro e a falta oferece "Remarcar"', async () => {
    const pedidos = montar({
      'GET ?situacao=abertos': lista({ ...LUCAS, etapa: 'nao_compareceu', proximaAcao: 'remarcar', proximaAcaoEm: '2027-01-01' }),
      'POST /i1/experimental': () => Response.json(LUCAS),
    })
    expect(await screen.findByText('Não compareceu')).toBeInTheDocument()
    expect(screen.getByText('Próxima ação: Remarcar')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Matricular' })).toHaveAttribute('href', '/clientes/novo?oportunidadeId=i1')
    fireEvent.click(screen.getByRole('button', { name: 'Remarcar' }))
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g2' } })
    fireEvent.change(screen.getByLabelText('Dia'), { target: { value: 'aula-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar data' }))
    expect(await screen.findByText('Lucas: experimental marcada.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST /i1/experimental')?.corpo).toEqual({ compromissoId: 'aula-2' })
  })

  it('avisa quando o dia passou sem registro e leva à chamada', async () => {
    montar({ 'GET ?situacao=abertos': lista({ ...LUCAS, experimental: { ...LUCAS.experimental!, semRegistro: true } }) })
    expect(await screen.findByRole('link', { name: 'Abrir a chamada' })).toHaveAttribute('href', '/compromissos/aula-1/chamada')
  })

  it('só apaga depois de confirmar', async () => {
    const pedidos = montar({
      'GET ?situacao=abertos': lista(LUCAS),
      'POST /i1/apagar': () => Response.json({ id: 'i1' }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Apagar dados', hidden: true }))
    expect(pedidos.some((p) => p.chave.endsWith('/apagar'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }))
    expect(await screen.findByText('Dados apagados.')).toBeInTheDocument()
  })

  it('a Rahz em suporte não vê "Apagar dados"', async () => {
    montar({ 'GET ?situacao=abertos': lista(LUCAS) }, { ...ESPACO, papel: 'rahz' })
    expect(await screen.findByRole('heading', { name: 'Lucas, 7 anos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apagar dados', hidden: true })).not.toBeInTheDocument()
  })

  it('ATD.2: mostra interessado do WhatsApp com "a confirmar" e "Responder", permite confirmar, editar sem criança, marcar respondido e seguir para experimental', async () => {
    const WHATSAPP: InteressadoDto = {
      id: 'i-wa',
      etapa: 'novo',
      responsavelNome: 'Fernanda Perfil',
      responsavelNomeAConfirmar: true,
      telefone: '+5521988880001',
      tipoRelacao: null,
      criancaNome: null,
      criancaIdade: null,
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
      experimental: null,
      pessoaId: null,
      criadoEm: '2026-12-26T15:00:00.000Z',
    }
    const pedidos = montar({
      'GET ?situacao=abertos': lista(WHATSAPP),
      'PATCH /i-wa': () => Response.json({ ...WHATSAPP, responsavelNomeAConfirmar: false }),
      'POST /i-wa/respondido': () => Response.json({ ...WHATSAPP, proximaAcao: 'marcar_experimental' }),
      'POST /i-wa/experimental': () => Response.json({ ...WHATSAPP, etapa: 'experimental_marcada', criancaNome: 'Pedro', proximaAcao: null }),
    })

    expect(await screen.findByText('a confirmar')).toBeInTheDocument()
    expect(screen.getByText('Origem: WhatsApp')).toBeInTheDocument()
    expect(screen.getByText('Próxima ação: Responder')).toBeInTheDocument()

    // Confirmar nome em 1 toque
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar nome' }))
    expect(await screen.findByText('Nome confirmado.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'PATCH /i-wa')?.corpo).toEqual({ responsavelNomeAConfirmar: false })

    // Marcar como respondido
    fireEvent.click(screen.getByRole('button', { name: 'Já respondi' }))
    expect(await screen.findByText('Resposta anotada como feita.')).toBeInTheDocument()
    expect(pedidos.some((p) => p.chave === 'POST /i-wa/respondido')).toBe(true)

    // Mudar só a origem na edição NÃO envia responsavelNome e não confirma o nome sem querer
    fireEvent.click(screen.getByRole('button', { name: 'Editar', hidden: true }))
    fireEvent.change(screen.getByLabelText('Origem'), { target: { value: 'Instagram' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Dados atualizados.')).toBeInTheDocument()
    expect(pedidos.filter((p) => p.chave === 'PATCH /i-wa').at(-1)?.corpo).toEqual({
      origem: 'Instagram',
    })

    // Editar apenas o nome do responsável sem preencher criança ou idade
    fireEvent.click(screen.getByRole('button', { name: 'Editar', hidden: true }))
    fireEvent.change(screen.getByLabelText('Nome do responsável'), { target: { value: 'Fernanda Confirmada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByText('Dados atualizados.')).toBeInTheDocument()
    expect(pedidos.filter((p) => p.chave === 'PATCH /i-wa').at(-1)?.corpo).toEqual({
      responsavelNome: 'Fernanda Confirmada',
    })

    // Seguir direto para a experimental preenchendo o nome da criança inline
    fireEvent.click(screen.getByRole('button', { name: 'Marcar experimental' }))
    fireEvent.change(screen.getByLabelText('Nome da criança'), { target: { value: 'Pedro' } })
    fireEvent.change(await screen.findByLabelText('Turma'), { target: { value: 'g1' } })
    fireEvent.change(screen.getByLabelText('Dia'), { target: { value: 'aula-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar data' }))
    expect(await screen.findByText('Pedro: experimental marcada.')).toBeInTheDocument()
    expect(pedidos.find((p) => p.chave === 'POST /i-wa/experimental')?.corpo).toEqual({
      compromissoId: 'aula-1',
      criancaNome: 'Pedro',
    })
  })

  it('ATD.2 pior caso: nome de perfil com 120 caracteres sem espaço, texto com tags HTML e interessado sem nome', async () => {
    const nomeLongoSemEspaco = 'A'.repeat(120)
    const nomeHtml = ['<', 'script>alert(1)<', '/script> Maria'].join('')
    montar({
      'GET ?situacao=abertos': lista(
        {
          id: 'i-longo',
          etapa: 'novo',
          responsavelNome: nomeLongoSemEspaco,
          responsavelNomeAConfirmar: true,
          telefone: '+5521988880002',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          criadoEm: '2026-12-26T15:00:00.000Z',
        },
        {
          id: 'i-html',
          etapa: 'novo',
          responsavelNome: nomeHtml,
          responsavelNomeAConfirmar: true,
          telefone: '+5521988880003',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          criadoEm: '2026-12-26T15:01:00.000Z',
        },
        {
          id: 'i-sem-nome',
          etapa: 'novo',
          responsavelNome: null,
          responsavelNomeAConfirmar: false,
          telefone: '+5521988880004',
          tipoRelacao: null,
          criancaNome: null,
          criancaIdade: null,
          origem: 'WhatsApp',
          proximaAcao: 'responder',
          proximaAcaoEm: '2026-12-26',
          experimental: null,
          pessoaId: null,
          criadoEm: '2026-12-26T15:02:00.000Z',
        },
      ),
    })

    expect(await screen.findByText(nomeLongoSemEspaco)).toBeInTheDocument()
    expect(screen.getByText(nomeHtml)).toBeInTheDocument()
    expect(document.querySelector('script')).toBeNull()
    expect(screen.getByText('Responsável sem nome', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('a confirmar')).toHaveLength(2)
  })
})
