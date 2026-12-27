import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { AVISO_EVENTOS_INDISPONIVEIS, diaNoFuso } from '@/lib/preparo-dia'
import { ConteudoHoje } from './hoje'
import { criarArmazenamentoFilaEmMemoriaParaTeste, definirArmazenamentoFilaParaTeste, fecharBancoLocal, salvarDiaLocal, salvarEspacoAtivoLocal } from './fila/banco'

const espaco = { id: 'e', nome: 'Espaço de teste', papel: 'equipe' as const, blocosLigados: ['presenca'] as const }
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await fecharBancoLocal(); definirArmazenamentoFilaParaTeste(null) })

it('não repete o preparo do dia enquanto o Hoje fica online e parado por 65 segundos', async () => {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador de teste' }, espaco)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T15:00:00Z'))
  const dia = diaNoFuso('America/Sao_Paulo')
  const rede = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (String(input) === '/api/presencas/preparo-dia') return new Response(JSON.stringify({ usuarioId: 'u', espacoId: 'e', dia, fuso: 'America/Sao_Paulo', listas: [] }))
    if (String(input) === '/api/hoje') return new Response(JSON.stringify({ data: dia, fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] }))
    throw new Error('Pedido inesperado no teste')
  })
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tela = render(<QueryClientProvider client={cliente}><ConteudoHoje espaco={espaco} modoSemRede={false} /></QueryClientProvider>)
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
    const contarPreparos = () => rede.mock.calls.filter(([url]) => String(url) === '/api/presencas/preparo-dia').length
    expect(contarPreparos()).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
    expect(contarPreparos()).toBe(1)
  } finally { tela.unmount(); cliente.clear() }
})

it.each([true, false])('EVT.4: avisa que os eventos de hoje não carregaram, com rede: %s', async conectado => {
  definirArmazenamentoFilaParaTeste(criarArmazenamentoFilaEmMemoriaParaTeste())
  const dono = { ...espaco, papel: 'dono' as const }
  await salvarEspacoAtivoLocal({ id: 'u', nome: 'Operador de teste' }, dono)
  const dia = diaNoFuso('America/Sao_Paulo')
  const preparo = { usuarioId: 'u', espacoId: 'e', dia, fuso: 'America/Sao_Paulo', listas: [], eventosIndisponiveis: true as const }
  await salvarDiaLocal('e', 'u', preparo)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(conectado)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => String(input) === '/api/hoje'
    ? Response.json({ data: dia, fuso: 'America/Sao_Paulo', espacoNome: espaco.nome, cartoes: [] })
    : Response.json(preparo))
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tela = render(<QueryClientProvider client={cliente}><ConteudoHoje espaco={dono} modoSemRede={!conectado} /></QueryClientProvider>)
  try { expect(await screen.findByRole('alert')).toHaveTextContent(AVISO_EVENTOS_INDISPONIVEIS) } finally { tela.unmount(); cliente.clear() }
})
