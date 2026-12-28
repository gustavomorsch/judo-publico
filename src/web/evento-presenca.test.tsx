import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESENCA_PIOR_CASO } from '../../tests/fixtures/eventos.pior-caso'
import type { PresencaEventoDto } from '@/lib/eventos'
import { AVISO_BAIXAR_DIA, AVISO_EVENTOS_INDISPONIVEIS, diaNoFuso } from '@/lib/preparo-dia'
import type { EspacoUsuario } from './espacos-api'
import TelaEventoPresenca from './evento-presenca'
import {
  criarArmazenamentoFilaEmMemoriaParaTeste,
  definirArmazenamentoFilaParaTeste,
  limparContextoLocal,
  limparEspacoAtivoLocal,
  obterArmazenamentoFila,
  salvarDiaLocal,
  salvarEspacoAtivoLocal,
} from './fila/banco'
import { ProvedorFila, useFila } from './fila/contexto-fila'

const DONO: EspacoUsuario = { id: 'espaco-sintetico', nome: 'Exemplo', papel: 'dono', pacoteId: 'artes-marciais', blocosLigados: ['niveis', 'presenca'] }
const EVENTO = PRESENCA_PIOR_CASO.eventoId
const SEM_LIXO = /undefined|null|NaN|Invalid Date|\[object Object\]/
const FUSO = 'America/Sao_Paulo'

type ItemEnviado = { id: string; dados: Record<string, unknown> }
let conectado = true
let presenca: PresencaEventoDto
let enviados: ItemEnviado[][]
let responderFila: (itens: ItemEnviado[]) => unknown[]

beforeEach(async () => {
  conectado = true
  presenca = structuredClone(PRESENCA_PIOR_CASO)
  enviados = []
  responderFila = (itens) => itens.map(({ id }) => ({ id, situacao: 'aceito' }))
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador' }, { id: DONO.id, nome: DONO.nome, papel: 'dono' })
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => conectado)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (!conectado) throw new TypeError('Failed to fetch')
    if (String(url) === '/api/fila/evento-resultado') {
      const { itens } = JSON.parse(String(init!.body)) as { itens: ItemEnviado[] }
      enviados.push(itens)
      return Response.json({ resultados: responderFila(itens) })
    }
    expect(String(url)).toBe(`/api/eventos/${EVENTO}/presenca`)
    return Response.json(presenca)
  })
})
afterEach(() => { cleanup(); definirArmazenamentoFilaParaTeste(null); vi.restoreAllMocks() })

function ComFila() {
  return <TelaEventoPresenca espaco={DONO} id={EVENTO} fila={useFila()} />
}
function montar() {
  const raiz = createRootRoute()
  const inicio = createRoute({ getParentRoute: () => raiz, path: '/', component: ComFila })
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProvedorFila usuarioId="u" espacoId={DONO.id}>
        <RouterProvider router={createRouter({ routeTree: raiz.addChildren([inicio]), history: createMemoryHistory() }) as never} />
      </ProvedorFila>
    </QueryClientProvider>,
  )
}
const pessoa = (nome: string) => within(screen.getByRole('group', { name: nome }))
const marcada = (nome: string) => pessoa(nome).getAllByRole('button', { pressed: true }).map((botao) => botao.textContent)
const tocar = (nome: string, opcao: string) => fireEvent.click(pessoa(nome).getByRole('button', { name: opcao }))
const salvar = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
const guardarDia = () =>
  salvarDiaLocal(DONO.id, 'u', { usuarioId: 'u', espacoId: DONO.id, dia: diaNoFuso(FUSO), fuso: FUSO, listas: [], eventos: [presenca] })

describe('Presença e resultado no dia do evento (EVT.4)', () => {
  it('CA1: mostra cada confirmado com o que a aprovação faz, em todos os estados', async () => {
    const { container } = montar()
    expect(await screen.findByRole('heading', { name: 'Presença e resultado' })).toBeVisible()
    expect(screen.getByText('3 de 8 marcados')).toBeVisible()
    expect(screen.getByText('1.003 inscrições ainda não estão confirmadas e ficam fora desta lista.')).toBeVisible()
    expect(pessoa('Ana Exemplo').getByText('Se for aprovado, faixa nova: Amarela')).toBeVisible()
    expect(pessoa('Bruno Exemplo').getByText('Não há faixa acima: a ficha não muda.')).toBeVisible()
    expect(pessoa('Carla Exemplo').getByText('Sem faixa nova definida. Se for aprovado, registre na ficha.')).toBeVisible()
    expect(pessoa('Davi Exemplo').getByText('Na ficha: faixa Amarela')).toBeVisible()
    expect(pessoa('Eva Exemplo').getByText('Este resultado não tem faixa na ficha. Se precisar, registre lá.')).toBeVisible()
    expect(screen.getByText('Já tem a faixa Amarela, ou acima: a ficha não muda.')).toBeVisible()
    expect(marcada('Davi Exemplo')).toEqual(['Aprovado'])
    expect(marcada('Fábio Exemplo')).toEqual(['Não veio'])
    expect(within(screen.getByRole('group', { name: 'Ana Exemplo' })).queryAllByRole('button', { pressed: true })).toEqual([])
    expect(container.textContent).not.toMatch(SEM_LIXO)
  })

  it('salva num lote só o que mudou, com horário depois da última marcação conhecida', async () => {
    // Última marcação "no futuro": como se o relógio deste celular estivesse atrasado.
    presenca.inscritos[5]!.marcadoEm = '2099-01-01T00:00:00.000Z'
    montar()
    await screen.findByText('3 de 8 marcados')
    salvar()
    expect(await screen.findByText('Nenhuma alteração para salvar.')).toBeVisible()
    tocar('Ana Exemplo', 'Aprovado')
    tocar('Bruno Exemplo', 'Não veio')
    tocar('Carla Exemplo', 'Veio, sem resultado')
    tocar('Davi Exemplo', 'Não aprovado')
    expect(pessoa('Davi Exemplo').getByText(/a faixa volta ao que era, com a correção no histórico/)).toBeVisible()
    expect(screen.getByText('6 de 8 marcados')).toBeVisible()
    expect(screen.getByText('4 marcações para salvar.')).toBeVisible()
    salvar()
    expect(await screen.findByText('4 marcações salvas.')).toBeVisible()
    expect(enviados).toHaveLength(1)
    const marcadoEm = '2099-01-01T00:00:00.001Z'
    expect(enviados[0]!.map((item) => item.dados)).toEqual([
      { inscricaoId: presenca.inscritos[0]!.inscricaoId, situacao: 'compareceu', resultado: 'aprovado', marcadoEm },
      { inscricaoId: presenca.inscritos[3]!.inscricaoId, situacao: 'ausente', resultado: null, marcadoEm },
      { inscricaoId: presenca.inscritos[4]!.inscricaoId, situacao: 'compareceu', resultado: null, marcadoEm },
      { inscricaoId: presenca.inscritos[5]!.inscricaoId, situacao: 'compareceu', resultado: 'nao_aprovado', marcadoEm },
    ])
  })

  it('CA3: sem rede, abre a lista guardada, mantém a marcação na fila ao reabrir e envia quando a rede volta', async () => {
    await guardarDia()
    conectado = false
    const primeira = montar()
    await screen.findByText('3 de 8 marcados')
    tocar('Ana Exemplo', 'Aprovado')
    salvar()
    expect(await screen.findByText(/^1 marcação guardada na fila, aguardando envio/)).toBeVisible()
    expect(marcada('Ana Exemplo')).toEqual(['Aprovado'])
    const [guardado] = await obterArmazenamentoFila().listarTodosItens()
    expect(Object.keys(guardado!.dados).sort()).toEqual(['inscricaoId', 'marcadoEm', 'resultado', 'situacao'])

    primeira.unmount()
    montar()
    await screen.findByText('4 de 8 marcados')
    expect(marcada('Ana Exemplo')).toEqual(['Aprovado'])
    expect(enviados).toEqual([])

    conectado = true
    presenca.inscritos[0] = { ...presenca.inscritos[0]!, situacao: 'compareceu', resultado: 'aprovado', marcadoEm: String(guardado!.dados.marcadoEm) }
    window.dispatchEvent(new Event('online'))
    await waitFor(async () => expect(await obterArmazenamentoFila().listarTodosItens()).toEqual([]))
    expect(enviados.flat().map((item) => item.id)).toEqual([guardado!.id])
  })

  it('depois de enviar, se o sinal cair de novo, a marcação continua na lista guardada', async () => {
    await guardarDia()
    const primeira = montar()
    await screen.findByText('3 de 8 marcados')
    tocar('Ana Exemplo', 'Aprovado')
    // O sinal cai logo depois do envio: a releitura com rede não chega a acontecer.
    responderFila = (itens) => { conectado = false; return itens.map(({ id }) => ({ id, situacao: 'aceito' })) }
    salvar()
    expect(await screen.findByText('1 marcação salva.')).toBeVisible()
    expect(await obterArmazenamentoFila().listarTodosItens()).toEqual([])
    expect(await screen.findByText('4 de 8 marcados')).toBeVisible()
    primeira.unmount()
    montar()
    await screen.findByText('4 de 8 marcados')
    expect(marcada('Ana Exemplo')).toEqual(['Aprovado'])
  })

  it('a leitura com rede atualiza a lista guardada, sem guardar evento que não estava nela', async () => {
    await guardarDia()
    presenca.inscritos[0] = { ...presenca.inscritos[0]!, situacao: 'ausente', marcadoEm: '2026-12-15T13:30:00.000Z' }
    montar()
    await screen.findByText('4 de 8 marcados')
    const guardado = async () => (await obterArmazenamentoFila().lerDia('u', DONO.id))!.eventos!
    expect((await guardado())[0]!.inscritos[0]).toMatchObject({ situacao: 'ausente' })
    cleanup()
    await salvarDiaLocal(DONO.id, 'u', { usuarioId: 'u', espacoId: DONO.id, dia: diaNoFuso(FUSO), fuso: FUSO, listas: [], eventos: [] })
    montar()
    await screen.findByText('4 de 8 marcados')
    expect(await guardado()).toEqual([])
  })

  it('sem rede, diz quando foram os eventos que não carregaram', async () => {
    await salvarDiaLocal(DONO.id, 'u', { usuarioId: 'u', espacoId: DONO.id, dia: diaNoFuso(FUSO), fuso: FUSO, listas: [], eventosIndisponiveis: true })
    conectado = false
    montar()
    expect(await screen.findByRole('alert')).toHaveTextContent(AVISO_EVENTOS_INDISPONIVEIS)
  })

  it('sem rede e sem lista guardada, orienta a baixar; sair ou trocar de espaço apaga a lista', async () => {
    for (const limpar of [limparContextoLocal, limparEspacoAtivoLocal]) {
      await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador' }, { id: DONO.id, nome: DONO.nome, papel: 'dono' })
      await guardarDia()
      expect(await obterArmazenamentoFila().lerDia('u', DONO.id)).not.toBeNull()
      await limpar()
      expect(await obterArmazenamentoFila().lerDia('u', DONO.id)).toBeNull()
    }
    conectado = false
    montar()
    expect(await screen.findByRole('alert')).toHaveTextContent(AVISO_BAIXAR_DIA)
    expect(screen.queryByText('Ninguém confirmado')).not.toBeInTheDocument()
  })

  it('mostra de quem é a marcação recusada, volta ao que está salvo e deixa descartar', async () => {
    responderFila = (itens) => itens.map(({ id }) => ({ id, situacao: 'recusado', codigo: 'INSCRICAO_CANCELADA', mensagem: 'A inscrição foi cancelada.' }))
    montar()
    await screen.findByText('3 de 8 marcados')
    tocar('Ana Exemplo', 'Aprovado')
    presenca.inscritos.shift()
    salvar()
    const alerta = await screen.findByRole('alert')
    expect(alerta).toHaveTextContent('1 marcação não foi aceita:')
    expect(alerta).toHaveTextContent('Ana Exemplo: A inscrição foi cancelada.')
    expect(await screen.findByText('3 de 7 marcados')).toBeVisible()
    fireEvent.click(within(alerta).getByRole('button', { name: 'Descartar recusados' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('distingue carregando, erro e vazio', async () => {
    let resolver!: (resposta: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve }))
    presenca.inscritos = []
    montar()
    expect(await screen.findByLabelText('Carregando a lista')).toHaveAttribute('aria-busy', 'true')
    resolver(Response.json({ error: { message: 'Não foi possível concluir no momento.' } }, { status: 500 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir no momento.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Ninguém confirmado')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument()
  })

  it('antes do dia e com o evento cancelado, mostra a lista sem deixar marcar', async () => {
    presenca.chegouODia = false
    const antes = montar()
    expect(await screen.findByText('Dá para marcar a partir de 15/12/2026.')).toBeVisible()
    expect(pessoa('Ana Exemplo').getByRole('button', { name: 'Aprovado' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument()
    antes.unmount()
    Object.assign(presenca, { chegouODia: true, cancelado: true })
    montar()
    expect(await screen.findByText('Cancelado: não dá para marcar.')).toBeVisible()
    expect(pessoa('Ana Exemplo').getByRole('button', { name: 'Aprovado' })).toBeDisabled()
  })

  it('evento sem resultado oferece só presença', async () => {
    presenca.temResultado = false
    presenca.inscritos = [{ ...presenca.inscritos[0]!, nivel: null }]
    montar()
    expect(await screen.findByRole('heading', { name: 'Presença' })).toBeVisible()
    expect(pessoa('Ana Exemplo').getAllByRole('button').map((botao) => botao.textContent)).toEqual(['Veio', 'Não veio'])
  })
})
