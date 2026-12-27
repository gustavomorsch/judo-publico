import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AprovacoesDto, ResultadoAprovacoesDto } from '@/lib/aprovacoes'
import TelaAprovar, { chaveAprovacoes } from './aprovar'

const ids = ['019a0000-0000-7000-8000-000000000001', '019a0000-0000-7000-8000-000000000002']
const espaco = { id: 'espaco-a', nome: 'Exemplo', papel: 'dono' as const }
const previa = (quantidade: number): AprovacoesDto => ({ haMais: false, grupos: [{ chave: 'retencao.cuidado', nome: 'Cuidado depois de faltas',
  execucoes: ids.slice(0, quantidade).map(id => ({ id, previa: { destinatario: 'Contato de teste', texto: 'Mensagem de teste' }, revisao: 'a'.repeat(64), expiraEm: '2026-12-28T12:00:00Z' })),
}] })
const resultadoPendente = { preparadas: 0, falhas: 0, ignoradas: 0, canceladas: 0, pendentes: 1, aguardandoAprovacao: 0 }
const caches: QueryClient[] = []
const avancar = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-26T13:05:00Z')); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { cleanup(); for (const cache of caches.splice(0)) cache.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function montar(consultar: () => Response, quantidade = 1, voltaParaAprovacao = false) {
  let leituras = 0
  const momentos: number[] = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/resultado')) { momentos.push(Date.now()); return consultar() }
    if (init?.method === 'POST') return Response.json({ aceitas: quantidade, falhas: 0, itens: ids.slice(0, quantidade).map(id => ({ id, resultado: 'APROVADA' })) })
    leituras++
    return Response.json(leituras === 1 || (voltaParaAprovacao && leituras > 2) ? previa(quantidade) : { grupos: [], haMais: false })
  })
  vi.stubGlobal('fetch', fetch)
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  caches.push(cache)
  const invalidar = vi.spyOn(cache, 'invalidateQueries')
  render(<QueryClientProvider client={cache}><TelaAprovar espaco={espaco} /></QueryClientProvider>)
  await avancar(50)
  fireEvent.click(screen.getByRole('button', { name: 'Aprovar todas' }))
  await avancar(50)
  const contar = () => fetch.mock.calls.filter(([url]) => url.endsWith('/resultado')).length
  return { contar, invalidar, momentos, cache }
}

describe('AUT.4: acompanhamento limitado da fila', () => {
  it.each(['pendente', 'erro'])('para exatamente em cinco minutos com %s e permite consulta manual sem reabrir o acompanhamento', async (situacao) => {
    let falhar = false
    const tela = await montar(() => falhar ? Response.json({}, { status: 500 }) : Response.json(resultadoPendente))
    expect(tela.contar()).toBe(1)
    expect(screen.getByText(/Aguardando: 1/)).toBeVisible()
    falhar = situacao === 'erro'
    await avancar(290_000)
    expect(tela.contar()).toBeGreaterThan(1)
    const antes = tela.contar()
    await avancar(10_000)
    expect(screen.getByText(/Acompanhamento automático encerrado após 5 minutos/)).toBeVisible()
    const noLimite = tela.contar()
    expect(noLimite).toBeLessThanOrEqual(100)
    expect(tela.momentos.every(momento => momento < tela.momentos[0]! + 300_000)).toBe(true)
    expect(noLimite).toBeGreaterThanOrEqual(antes)
    expect(screen.getByText(/Aguardando: 1/)).toBeVisible() // Preserva o último resultado inclusive sob erro.
    if (falhar) expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível consultar o resultado da fila')
    await avancar(60 * 60_000)
    expect(tela.contar()).toBe(noLimite)
    fireEvent.click(screen.getByRole('button', { name: 'Consultar resultado de novo' }))
    await avancar(50)
    expect(tela.contar()).toBe(noLimite + 1)
    await avancar(60_000)
    expect(tela.contar()).toBe(noLimite + 1)
    expect(screen.getByText(/A preparação não é imediata/)).toHaveTextContent(/6h.*7h.*22h.*Brasília/)
  })

  it('falhas desde a primeira consulta também não prolongam o prazo', async () => {
    const tela = await montar(() => Response.json({}, { status: 500 }))
    await avancar(300_000)
    expect(screen.getByText(/Acompanhamento automático encerrado após 5 minutos/)).toBeVisible()
    const contagem = tela.contar()
    await avancar(60_000)
    expect(tela.contar()).toBe(contagem)
    fireEvent.click(screen.getByRole('button', { name: 'Consultar resultado de novo' }))
    await avancar(50)
    expect(tela.contar()).toBe(contagem + 1)
  })

  it.each([1, 2])('avisa que %i voltou à aprovação, recarrega prévias e Hoje uma vez e para sem agendadas', async quantidade => {
    const resultado: ResultadoAprovacoesDto = { ...resultadoPendente, pendentes: 0, aguardandoAprovacao: quantidade }
    const tela = await montar(() => Response.json(resultado), quantidade, true)
    await avancar(50)
    expect(screen.getByText(quantidade === 1 ? '1 mensagem mudou e precisa de nova aprovação.' : '2 mensagens mudaram e precisam de nova aprovação.')).toBeVisible()
    expect(screen.getByRole('list', { name: 'Prévias de Cuidado depois de faltas' }).children).toHaveLength(quantidade)
    expect(screen.queryByText(/Nenhuma mensagem para aprovar/)).not.toBeInTheDocument()
    const contarRecargas = (chave: readonly string[]) => tela.invalidar.mock.calls.filter(([filtro]) => JSON.stringify(filtro?.queryKey) === JSON.stringify(chave)).length
    expect(contarRecargas(chaveAprovacoes(espaco.id))).toBe(2) // Decisão e detecção de nova aprovação.
    expect(contarRecargas(['hoje'])).toBe(2)
    expect(tela.contar()).toBe(1)
    await avancar(60_000)
    expect(tela.contar()).toBe(1)
    expect(screen.queryByRole('button', { name: 'Consultar resultado de novo' })).not.toBeInTheDocument()
    await act(async () => { await tela.cache.refetchQueries({ queryKey: ['automacoes-resultado-aprovacoes', espaco.id] }) })
    await avancar(50)
    expect(tela.contar()).toBe(2)
    expect(contarRecargas(chaveAprovacoes(espaco.id))).toBe(2)
    expect(contarRecargas(['hoje'])).toBe(2)
  })
  it('esconde a consulta manual sem agendadas, mas permite tentar de novo em erro mesmo com resultado final em cache', async () => {
    let falhar = false
    const tela = await montar(() => falhar ? Response.json({}, { status: 500 }) : Response.json({ ...resultadoPendente, preparadas: 1, pendentes: 0 }))
    expect(screen.getByText(/Mensagens preparadas: 1/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Consultar resultado de novo' })).not.toBeInTheDocument()
    falhar = true
    await act(async () => { await tela.cache.refetchQueries({ queryKey: ['automacoes-resultado-aprovacoes', espaco.id] }) })
    await avancar(50)
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível consultar o resultado da fila')
    expect(screen.getByText(/Mensagens preparadas: 1/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Consultar resultado de novo' })).toBeEnabled()
    const antes = tela.contar()
    falhar = false
    fireEvent.click(screen.getByRole('button', { name: 'Consultar resultado de novo' }))
    await avancar(50)
    expect(tela.contar()).toBe(antes + 1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Consultar resultado de novo' })).not.toBeInTheDocument()
  })

})
