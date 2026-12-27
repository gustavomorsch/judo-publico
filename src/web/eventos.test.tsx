import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EVENTO_PIOR_CASO, EVENTO_RESUMO, LISTA_EVENTOS, OPCOES_EVENTO } from '../../tests/fixtures/eventos.pior-caso'
import { resumirPainelEvento, type EventoComInscricoesDto } from '@/lib/eventos'
import type { EspacoUsuario } from './espacos-api'
import TelaEvento from './evento'
import TelaEventos from './eventos'

const DONO: EspacoUsuario = { id: 'espaco-sintetico', nome: 'Exemplo', papel: 'dono', pacoteId: 'artes-marciais', blocosLigados: ['niveis', 'pessoas'] }
const EQUIPE: EspacoUsuario = { ...DONO, papel: 'equipe' }
const VAZIA = { proximos: [], passados: [], haMaisPassados: false }

const responder = (corpo: unknown, status = 200) => Response.json(corpo, { status })
const erro = (message: string, status: number, details?: Record<string, string[]>) => responder({ error: { code: 'X', message, details } }, status)
const chamadas = (fetch: ReturnType<typeof vi.spyOn>) =>
  (fetch.mock.calls as [RequestInfo, RequestInit?][])
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [String(url), JSON.parse(String(init!.body))])

function montar(tela: ReactNode) {
  const raiz = createRootRoute()
  const inicio = createRoute({ getParentRoute: () => raiz, path: '/', component: () => tela })
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createRouter({ routeTree: raiz.addChildren([inicio]), history: createMemoryHistory() }) as never} />
    </QueryClientProvider>,
  )
}
const SEM_LIXO = /undefined|null|NaN|Invalid Date|\[object Object\]/

afterEach(() => vi.restoreAllMocks())

describe('resumo do painel', () => {
  it('CA3: escreve a linha do painel, com singular, milhar e sem faltas zeradas', () => {
    expect(resumirPainelEvento({ convidados: 22, inscritos: 15, confirmados: 12, semAutorizacao: 3, semPagamento: 0, recebidoCentavos: 180_000 }))
      .toBe('22 convidados · 15 inscritos · 12 confirmados · 3 sem autorização · R$ 1.800,00 recebidos')
    expect(resumirPainelEvento({ convidados: 1, inscritos: 1, confirmados: 1, semAutorizacao: null })).toBe('1 convidado · 1 inscrito · 1 confirmado')
    expect(resumirPainelEvento({ convidados: 1_022, inscritos: 0, confirmados: 0 })).toBe('1.022 convidados · 0 inscritos · 0 confirmados')
  })
})

describe('Tela de eventos (EVT.2)', () => {
  it('distingue carregando, erro e vazio', async () => {
    let resolver!: (r: Response) => void
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => new Promise((r) => { resolver = r }))
      .mockResolvedValueOnce(responder(VAZIA))
    montar(<TelaEventos espaco={DONO} />)
    expect(await screen.findByLabelText('Carregando eventos')).toHaveAttribute('aria-busy', 'true')
    resolver(erro('Não foi possível carregar.', 500))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar.')
    expect(screen.queryByText(/Nenhum evento/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum evento por vir. Toque em Criar evento para começar.')).toBeVisible()
    expect(screen.getByText('Nenhum evento no histórico.')).toBeVisible()
  })

  it('mostra próximos e passados com o painel, e a devolução a decidir', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(LISTA_EVENTOS))
    const { container } = montar(<TelaEventos espaco={DONO} />)
    const proximos = within(await screen.findByRole('region', { name: 'Próximos' }))
    expect(proximos.getByRole('link', { name: EVENTO_RESUMO.nome })).toHaveAttribute('href', `/eventos/${EVENTO_RESUMO.id}`)
    expect(proximos.getByText('15/12/2026 10:00 · Exame de faixa')).toBeVisible()
    expect(proximos.getByText('1.022 convidados · 15 inscritos · 12 confirmados')).toBeVisible()
    expect(proximos.getByText('2 taxas pagas: decidir devolução')).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Passados' })).getByText('01/10/2026 · cancelado')).toBeVisible()
    expect(screen.getByText('Aqui aparecem só os 1 mais recentes.')).toBeVisible()
    expect(container.textContent).not.toMatch(SEM_LIXO)
  })

  it('a equipe não cria e lê que vê só as próprias turmas', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(VAZIA))
    montar(<TelaEventos espaco={EQUIPE} />)
    expect(await screen.findByText('Nenhum evento por vir.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Criar evento' })).not.toBeInTheDocument()
    expect(screen.getByText(/só quem é das turmas em que você é titular/)).toBeVisible()
  })

  it('CA1: usa a lista do exame, avisa quando ela está vazia e envia o evento uma vez só', async () => {
    let criar!: (r: Response) => void
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (init?.method === 'POST') return new Promise<Response>((r) => { criar = r })
      return responder(String(url).endsWith('/opcoes') ? OPCOES_EVENTO : VAZIA)
    })
    montar(<TelaEventos espaco={DONO} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Criar evento' }))
    const formulario = await screen.findByRole('form', { name: 'Criar evento' })
    const enviar = within(formulario).getByRole('button', { name: 'Criar evento' })
    expect(enviar).toBeDisabled()
    expect(within(formulario).getByText(/O convite ainda não é enviado pelo aplicativo/)).toBeVisible()
    expect(within(formulario).getByRole('option', { name: 'Taxa sem preço (Valor não informado)' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Quem convidar'), { target: { value: 'segmento' } })
    expect(screen.getByRole('status')).toHaveTextContent('Salve uma lista na tela de alunos')
    expect(enviar).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Quem convidar'), { target: { value: 'lista_avaliacao' } })
    expect(screen.getByRole('option', { name: 'Usar a lista do exame de faixa' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Lista confirmada'), { target: { value: '2026-12-20' } })
    expect(screen.getByRole('status')).toHaveTextContent('A lista de 20/12/2026 está vazia')
    fireEvent.change(screen.getByLabelText('Lista confirmada'), { target: { value: '2026-12-15' } })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Exame de dezembro' } })
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-12-15' } })
    fireEvent.change(screen.getByLabelText('Taxa'), { target: { value: OPCOES_EVENTO.taxas[0]!.id } })
    fireEvent.submit(formulario)
    fireEvent.submit(formulario)
    expect(await screen.findByRole('button', { name: 'Criando...' })).toBeDisabled()
    expect(chamadas(fetch)).toEqual([['/api/eventos', {
      tipo: 'exame_faixa', nome: 'Exame de dezembro', data: '2026-12-15', hora: null, localId: OPCOES_EVENTO.locais[0]!.id,
      publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-15' }, prazoInscricao: null, ofertaTaxaId: OPCOES_EVENTO.taxas[0]!.id, termoExigidoId: null,
    }]])
    criar(responder({ ...EVENTO_RESUMO, nome: 'Exame de dezembro', convidados: 22, inativos: 0 }, 201))
    expect(await screen.findByRole('status')).toHaveTextContent('Exame de dezembro: criado com 22 convidados. Abrir')
  })

  it('evento criado sem convidados avisa em vez de comemorar', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) =>
      init?.method === 'POST' ? responder({ ...EVENTO_RESUMO, nome: 'Exame', convidados: 0, inativos: 0 }, 201) : responder(String(url).endsWith('/opcoes') ? OPCOES_EVENTO : VAZIA))
    montar(<TelaEventos espaco={DONO} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Criar evento' }))
    fireEvent.change(await screen.findByLabelText('Quem convidar'), { target: { value: 'lista_avaliacao' } })
    fireEvent.change(screen.getByLabelText('Lista confirmada'), { target: { value: '2026-12-20' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Criar evento' }))
    expect(await screen.findByText(/criado sem convidados/)).toBeVisible()
  })

  it('evento criado avisa quem ficou de fora por não estar mais ativo', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) =>
      init?.method === 'POST' ? responder({ ...EVENTO_RESUMO, nome: 'Exame', convidados: 2, inativos: 1 }, 201) : responder(String(url).endsWith('/opcoes') ? OPCOES_EVENTO : VAZIA))
    montar(<TelaEventos espaco={DONO} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Criar evento' }))
    fireEvent.change(await screen.findByLabelText('Quem convidar'), { target: { value: 'lista_avaliacao' } })
    fireEvent.change(screen.getByLabelText('Lista confirmada'), { target: { value: '2026-12-15' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Criar evento' }))
    expect(await screen.findByText(/criado com 2 convidados\. 1 pessoa da lista ficou de fora/)).toBeVisible()
  })

  it('erro da API aparece no campo, o que foi digitado fica, e sem lista confirmada aponta onde montar', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) =>
      init?.method === 'POST'
        ? erro('O prazo não pode passar do dia do evento.', 400, { prazoInscricao: ['O prazo não pode passar do dia do evento.'] })
        : responder(String(url).endsWith('/opcoes') ? { ...OPCOES_EVENTO, listasAvaliacao: [] } : VAZIA))
    montar(<TelaEventos espaco={DONO} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Criar evento' }))
    fireEvent.change(await screen.findByLabelText('Quem convidar'), { target: { value: 'lista_avaliacao' } })
    expect(screen.getByRole('link', { name: 'Montar exame de faixa' })).toHaveAttribute('href', '/graduacoes/montar-exame')
    fireEvent.change(screen.getByLabelText('Quem convidar'), { target: { value: 'grupo' } })
    fireEvent.change(screen.getByLabelText('Turma'), { target: { value: OPCOES_EVENTO.grupos[0]!.id } })
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Festa' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Criar evento' }))
    const prazo = screen.getByLabelText('Inscrições até (opcional)')
    await waitFor(() => expect(prazo).toHaveAttribute('aria-invalid', 'true'))
    expect(prazo).toHaveAccessibleDescription('O prazo não pode passar do dia do evento.')
    await waitFor(() => expect(prazo).toHaveFocus())
    expect(screen.getByLabelText('Nome')).toHaveValue('Festa')
  })
})

describe('Painel de um evento (EVT.2)', () => {
  const tela = (espaco = DONO) => <TelaEvento espaco={espaco} id={EVENTO_RESUMO.id} />
  const secao = async (nome: string) => within(await screen.findByRole('region', { name: nome }))

  it('distingue carregando, erro e vazio', async () => {
    let resolver!: (r: Response) => void
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => new Promise((r) => { resolver = r }))
      .mockResolvedValueOnce(responder({ ...EVENTO_PIOR_CASO, inscricoes: [] }))
    montar(tela())
    expect(await screen.findByLabelText('Carregando evento')).toHaveAttribute('aria-busy', 'true')
    resolver(erro('Evento não encontrado neste espaço.', 404))
    expect(await screen.findByRole('alert')).toHaveTextContent('Evento não encontrado neste espaço.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Ninguém por aqui ainda')).toBeVisible()
  })

  it('CA3: mostra o painel, o que falta para cada pessoa e só deixa confirmar quem está em dia', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => responder(init?.method === 'POST' ? {} : EVENTO_PIOR_CASO))
    const { container } = montar(tela())
    expect(await screen.findByText('22 convidados · 15 inscritos · 12 confirmados · 3 sem autorização · 1 sem pagamento · R$ 1.800,00 recebidos')).toBeVisible()
    expect(screen.getByText(/O convite ainda não é enviado pelo aplicativo/)).toBeVisible()
    const inscritos = await secao('Inscritos')
    expect(inscritos.getByText('Para confirmar, falta a autorização e o pagamento da taxa.')).toBeVisible()
    expect(inscritos.getAllByRole('button', { name: /^Confirmar / })).toHaveLength(1)
    fireEvent.click(inscritos.getByRole('button', { name: 'Confirmar Ana Exemplo' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Inscrição confirmada: Ana Exemplo.')
    expect(chamadas(fetch)).toEqual([[`/api/eventos/inscricoes/${EVENTO_PIOR_CASO.inscricoes[0]!.id}/confirmar`, {}]])
    expect(container.textContent).not.toMatch(SEM_LIXO)
  })

  it('EVT.4: mostra o resultado de quem veio e só oferece marcar presença quando o servidor libera', async () => {
    const inscricoes = EVENTO_PIOR_CASO.inscricoes.map((i) => (i.situacao === 'compareceu' ? { ...i, resultado: 'aprovado' } : i))
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder({ ...EVENTO_PIOR_CASO, inscricoes, podeMarcarPresenca: true }))
    const noDia = montar(tela())
    expect(await screen.findByText('Compareceu · Aprovado')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Marcar presença' })).toHaveAttribute('href', `/eventos/${EVENTO_PIOR_CASO.id}/presenca`)
    noDia.unmount()
    fetch.mockResolvedValue(responder({ ...EVENTO_PIOR_CASO, podeMarcarPresenca: false }))
    montar(tela())
    await secao('Confirmados')
    expect(screen.queryByRole('link', { name: 'Marcar presença' })).not.toBeInTheDocument()
  })

  it('cancelar pede confirmação, explica a taxa e o erro aparece ao lado da pessoa', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      init?.method === 'POST' ? erro('Esta inscrição acabou de mudar. Atualize e tente de novo.', 409) : responder(EVENTO_PIOR_CASO))
    montar(tela())
    const confirmados = await secao('Confirmados')
    fireEvent.click(confirmados.getByRole('button', { name: 'Cancelar inscrição' }))
    expect(chamadas(fetch)).toEqual([])
    const grupo = within(confirmados.getByRole('group', { name: 'Cancelar inscrição' }))
    expect(grupo.getByText(/Se algo já foi pago, você decide a devolução/)).toBeVisible()
    fireEvent.click(grupo.getByRole('button', { name: 'Voltar' }))
    expect(confirmados.queryByRole('group')).not.toBeInTheDocument()
    fireEvent.click(confirmados.getByRole('button', { name: 'Cancelar inscrição' }))
    fireEvent.click(within(confirmados.getByRole('group')).getByRole('button', { name: 'Cancelar inscrição' }))
    expect(await confirmados.findByRole('alert')).toHaveTextContent('Esta inscrição acabou de mudar')
  })

  it('isentar da taxa só aparece para quem deve, e pede confirmação', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => responder(init?.method === 'POST' ? {} : EVENTO_PIOR_CASO))
    montar(tela())
    const inscritos = await secao('Inscritos')
    expect(inscritos.getByText('Eva Exemplo')).toBeVisible()
    fireEvent.click(inscritos.getByRole('button', { name: 'Isentar da taxa' }))
    expect(chamadas(fetch)).toEqual([])
    fireEvent.click(inscritos.getByRole('button', { name: 'Isentar' }))
    expect(await screen.findByText(/^Taxa isentada: Maria/)).toBeVisible()
    expect(chamadas(fetch)).toEqual([[`/api/eventos/inscricoes/${EVENTO_PIOR_CASO.inscricoes[1]!.id}/isentar`, {}]])
  })

  it.each([
    ['Devolvi', 'Sim, devolvi', 'devolvida'],
    ['Fiquei com o valor', 'Sim, fiquei', 'mantida'],
  ])('decidir devolução: "%s" registra o desfecho depois de confirmar', async (botao, sim, desfecho) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => responder(init?.method === 'POST' ? {} : EVENTO_PIOR_CASO))
    montar(tela())
    const devolucao = await secao('Taxa paga: decidir devolução')
    expect(devolucao.getByText(/· R\$ 12\.345,67/)).toBeVisible()
    fireEvent.click(devolucao.getByRole('button', { name: botao }))
    expect(chamadas(fetch)).toEqual([])
    fireEvent.click(devolucao.getByRole('button', { name: sim }))
    await waitFor(() => expect(chamadas(fetch)).toEqual([[`/api/cobrancas/${EVENTO_PIOR_CASO.inscricoes[5]!.devolucao!.cobrancaId}/conferir-pendencia`, { desfecho }]]))
    expect(await screen.findByRole('status')).toBeVisible()
  })

  it('atualizar convidados diz quantos entraram, ou que não havia ninguém novo', async () => {
    let convidados = 0
    let inativos = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => responder(init?.method === 'POST' ? { convidados, inativos } : EVENTO_PIOR_CASO))
    montar(tela())
    const botao = await screen.findByRole('button', { name: 'Atualizar convidados' })
    fireEvent.click(botao)
    expect(await screen.findByRole('status')).toHaveTextContent('Ninguém novo para convidar')
    convidados = 3
    inativos = 2
    await waitFor(() => expect(botao).toBeEnabled())
    fireEvent.click(botao)
    expect(await screen.findByText('3 convidados novos. 2 pessoas da lista ficaram de fora porque não estão mais ativas.')).toBeVisible()
  })

  it('fechado ou cancelado: não oferece inscrever, convidar nem confirmar', async () => {
    const cancelado: EventoComInscricoesDto = { ...EVENTO_PIOR_CASO, situacao: 'cancelado', inscricoesAbertas: false }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(cancelado))
    montar(tela())
    expect(await screen.findByText('Cancelado: ninguém mais pode ser confirmado.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /^(Inscrever|Confirmar|Atualizar)/ })).not.toBeInTheDocument()
  })

  it('CA4: a equipe só lê, sem botão nem valor', async () => {
    const daEquipe: EventoComInscricoesDto = {
      ...EVENTO_PIOR_CASO,
      ofertaTaxaId: undefined,
      painel: { convidados: 1, inscritos: 1, confirmados: 0, semAutorizacao: 1 },
      inscricoes: [{ ...EVENTO_PIOR_CASO.inscricoes[1]!, pendencias: ['autorizacao'] }],
    }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(responder(daEquipe))
    const { container } = montar(tela(EQUIPE))
    expect(await screen.findByText('1 convidado · 1 inscrito · 0 confirmados · 1 sem autorização')).toBeVisible()
    expect(screen.getByText('Você vê só quem é das turmas em que é titular.')).toBeVisible()
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(container.textContent).not.toMatch(/R\$|taxa|pagamento/i)
  })
})
