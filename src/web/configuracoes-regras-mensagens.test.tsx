import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfiguracoesRegrasMensagens } from './configuracoes-regras-mensagens'

const regras = { silencioInicio: 1260, silencioFim: 480, limiteSemanalMensagens: 3 }
function montar() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfiguracoesRegrasMensagens espacoId="espaco-a" />
  </QueryClientProvider>)
}
afterEach(() => vi.restoreAllMocks())
it('carrega, edita silêncio e limite, mostra sucesso e envia valores em minutos', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => new Response(JSON.stringify({ regras: init?.body ? JSON.parse(String(init.body)) : regras })))
  montar()
  expect(screen.getByText('Carregando regras...')).toBeInTheDocument()
  const inicio = await screen.findByLabelText('Início do silêncio')
  expect(inicio).toHaveValue('21:00')
  fireEvent.change(inicio, { target: { value: '20:00' } })
  fireEvent.change(screen.getByLabelText('Limite semanal por pessoa'), { target: { value: '4' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar regras de envio' }))
  expect(await screen.findByText('Regras de envio salvas.')).toBeInTheDocument()
  expect(fetch).toHaveBeenLastCalledWith('/api/comunicacao/regras-envio', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...regras, silencioInicio: 1200, limiteSemanalMensagens: 4 }) }))
})
it('erro de leitura fica visível e pode tentar novamente; vazio é um estado diferente', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Leitura indisponível.' } }), { status: 503 }))
    .mockResolvedValue(new Response(JSON.stringify({ regras: null })))
  montar()
  expect(await screen.findByRole('alert')).toHaveTextContent('Leitura indisponível.')
  fireEvent.click(screen.getByRole('button', { name: 'Tentar carregar regras novamente' }))
  expect(await screen.findByText('Nenhuma regra disponível para este espaço.')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(2)
})
it('erro ao salvar mantém o formulário e não anuncia sucesso', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ regras })))
    .mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Gravação indisponível.' } }), { status: 503 }))
  montar()
  await screen.findByLabelText('Início do silêncio')
  fireEvent.click(screen.getByRole('button', { name: 'Salvar regras de envio' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Gravação indisponível.'))
  expect(screen.getByLabelText('Início do silêncio')).toHaveValue('21:00')
  expect(screen.queryByText('Regras de envio salvas.')).not.toBeInTheDocument()
})
