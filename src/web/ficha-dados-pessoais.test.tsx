import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DADOS_TITULAR_PIOR_CASO } from '../../tests/fixtures/dados-titular.pior-caso'
import type { PreviaTitular } from '@/lib/dados-titular'
import { SecaoDadosPessoais } from './ficha-dados-pessoais'

const { navegar } = vi.hoisted(() => ({ navegar: vi.fn(async () => {}) }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navegar }))
const espaco = { id: 'espaco-a', nome: 'Demonstração', papel: 'dono' as const }
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); navegar.mockClear() })
function montar(previa: PreviaTitular = DADOS_TITULAR_PIOR_CASO.um!, opcoes: { erroLeitura?: boolean; erroExclusao?: boolean } = {}) {
  const envios: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada, init) => {
    const url = String(entrada)
    if (init?.method === 'POST') {
      envios.push(url)
      if (url.endsWith('/apagar') && opcoes.erroExclusao) return Response.json({ error: { message: 'Pedido recusado. Tente de novo.' } }, { status: 409 })
      return Response.json({ pedidoId: 'pedido-1', exportadoEm: '2026-11-30T15:00:00Z', blocos: { pessoas: { cadastro: [{ nome: previa.nome }] } } })
    }
    if (url.includes('/pedidos?')) return Response.json({ pedidos: [], proximaPagina: null, fuso: 'America/Sao_Paulo' })
    if (opcoes.erroLeitura) { opcoes.erroLeitura = false; return Response.json({ error: { message: 'Não foi possível carregar.' } }, { status: 503 }) }
    return Response.json(previa)
  })
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cliente}><SecaoDadosPessoais espaco={espaco} pessoaId="pessoa-a" /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Gerenciar dados pessoais' }))
  return { envios, cliente }
}
it.each(Object.entries(DADOS_TITULAR_PIOR_CASO))('confirma nome e contagens na fixture %s sem texto inválido', async (_nome, previa) => {
  montar(previa)
  expect(await screen.findByRole('heading', { name: previa.nome })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Apagar dados pessoais' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Nome para confirmar a exclusão'), { target: { value: previa.nome } })
  if (previa.impedimento) expect(screen.getByRole('button', { name: 'Apagar dados pessoais' })).toBeDisabled()
  else expect(screen.getByRole('button', { name: 'Apagar dados pessoais' })).toBeEnabled()
  const lista = screen.getByRole('list', { name: 'Registros afetados' })
  expect(lista.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
  if (previa.contagens.observacoes === 1284) expect(within(lista).getByText('Observações: 1.284')).toBeVisible()
})
it('distingue carregando e erro e permite tentar de novo; histórico tem vazio acionável', async () => {
  montar(undefined, { erroLeitura: true })
  expect(screen.getByLabelText('Carregando dados pessoais')).toHaveAttribute('aria-busy', 'true')
  expect(await screen.findByText('Não foi possível carregar.')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  await screen.findByRole('heading', { name: 'Lu' })
  fireEvent.click(screen.getByRole('button', { name: 'Ver registro de pedidos' }))
  expect(await screen.findByText('Nenhum pedido registrado. Use Exportar para registrar uma exportação.')).toBeVisible()
})
it('erro ao apagar mantém a confirmação e devolve foco, sem enviar duas vezes', async () => {
  const { envios } = montar(undefined, { erroExclusao: true })
  await screen.findByRole('heading', { name: 'Lu' })
  const campo = screen.getByLabelText('Nome para confirmar a exclusão')
  fireEvent.change(campo, { target: { value: 'Lu' } })
  const botao = screen.getByRole('button', { name: 'Apagar dados pessoais' })
  fireEvent.click(botao); fireEvent.click(botao)
  expect(await screen.findByText('Pedido recusado. Tente de novo.')).toBeVisible()
  expect(campo).toHaveValue('Lu')
  expect(campo).toHaveFocus()
  expect(envios).toHaveLength(1)
  expect(navegar).not.toHaveBeenCalled()
})
it('exportação baixa JSON e oferece CSV, enquanto exclusão limpa dados em cache antes de navegar', async () => {
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:teste'), revokeObjectURL: vi.fn() })
  const clicarLink = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const { cliente } = montar()
  cliente.setQueryData(['pessoas', espaco.id], [{ nome: 'Lu' }])
  await screen.findByRole('heading', { name: 'Lu' })
  fireEvent.click(screen.getByRole('button', { name: /^Exportar$/ }))
  expect(await screen.findByRole('button', { name: 'Baixar CSV' })).toBeVisible()
  expect(clicarLink).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Baixar CSV' }))
  expect(clicarLink).toHaveBeenCalledTimes(2)
  fireEvent.change(screen.getByLabelText('Nome para confirmar a exclusão'), { target: { value: 'Lu' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apagar dados pessoais' }))
  await waitFor(() => expect(navegar).toHaveBeenCalledWith({ to: '/clientes' }))
  expect(cliente.getQueryData(['pessoas', espaco.id])).toBeUndefined()
})
it('equipe e suporte não recebem a seção nem consultam a API', () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  for (const papel of ['equipe', 'rahz'] as const) render(<SecaoDadosPessoais espaco={{ ...espaco, papel }} pessoaId="pessoa-a" />)
  expect(screen.queryByRole('heading', { name: 'Dados pessoais' })).not.toBeInTheDocument()
  expect(fetch).not.toHaveBeenCalled()
})
