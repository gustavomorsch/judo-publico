import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { GravacaoImportacao } from './gravacao'
import { IMPORTACAO_MUITOS } from '../../../tests/fixtures/importacao'
import type { EntradaGravarImportacao } from '@/lib/importacao'
afterEach(() => vi.unstubAllGlobals())
it('envia 50 por pedido, preserva o ID no erro, mostra progresso e Continuar conclui com resumo', async () => {
  const chamadas: EntradaGravarImportacao[] = []
  let falhou = false
  vi.stubGlobal('fetch', vi.fn(async (_url, opcoes) => {
    const entrada = JSON.parse(opcoes.body) as EntradaGravarImportacao
    chamadas.push(entrada)
    if (entrada.inicio === 50 && !falhou) { falhou = true; throw new Error('resposta perdida') }
    const processadas = entrada.inicio + entrada.linhas.length
    return new Response(JSON.stringify({ id: entrada.id, concluida: processadas === entrada.total, resumo: { total: entrada.total, processadas, clientes: processadas, responsaveis: processadas, matriculas: processadas } }))
  }))
  const iniciar = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><GravacaoImportacao linhas={IMPORTACAO_MUITOS.slice(0, 51)} decisoes={{}} bloqueada={false} arquivo="pior-caso.xlsx" aoIniciar={iniciar} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Gravar' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Continuar')
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '50')
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Importação concluída')).toBeInTheDocument()
  expect(screen.getByText('51 alunos, 51 responsáveis, 51 matrículas')).toBeInTheDocument()
  expect(chamadas.map((c) => c.inicio)).toEqual([0, 50, 50])
  expect(new Set(chamadas.map((c) => c.id)).size).toBe(1)
  expect(chamadas.every((c) => c.linhas.length <= 50)).toBe(true)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Continuar' })).not.toBeInTheDocument())
})
it('bloqueia pendências e vazio antes de enviar dados', () => {
  const buscar = vi.fn(); vi.stubGlobal('fetch', buscar)
  render(<QueryClientProvider client={new QueryClient()}><GravacaoImportacao linhas={[]} decisoes={{}} bloqueada={true} arquivo="vazio.xlsx" aoIniciar={() => undefined} /></QueryClientProvider>)
  expect(screen.getByRole('button', { name: 'Gravar' })).toBeDisabled()
  expect(buscar).not.toHaveBeenCalled()
})
it('libera a data e as decisões quando o primeiro lote é recusado antes de gravar', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })))
  const iniciar = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><GravacaoImportacao linhas={IMPORTACAO_MUITOS.slice(0, 1)} decisoes={{}} bloqueada={false} arquivo="recusada.xlsx" aoIniciar={iniciar} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Gravar' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('O primeiro lote foi recusado')
  expect(screen.getByLabelText('Início das matrículas (opcional)', { exact: false })).toBeEnabled()
  expect(iniciar).toHaveBeenLastCalledWith(false)
  expect(screen.getByRole('button', { name: 'Gravar' })).toBeEnabled()
})
