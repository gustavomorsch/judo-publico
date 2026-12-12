import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TelaCategorias from './categorias'
import type { CategoriaDto } from '@/lib/lancamentos'
afterEach(() => { vi.unstubAllGlobals() })
function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={cliente}><TelaCategorias espaco={{ id: 'espaco-a', nome: 'Exemplo', papel: 'dono' }} /></QueryClientProvider>)
}
it('mostra erro de consulta sem apresentar lista vazia e permite tentar de novo', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 500 })).mockResolvedValue(new Response(JSON.stringify({ categorias: [], hoje: '2026-06-15' })))
  vi.stubGlobal('fetch', fetch)
  montar()
  expect(await screen.findByText('Não foi possível carregar as categorias.')).toBeVisible()
  expect(screen.queryByText('Nenhuma categoria cadastrada.')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByText('Nenhuma categoria cadastrada.')).toBeVisible()
})
it('usa calendário do espaço, separa receitas/despesas e não oferece excluir categoria com histórico', async () => {
  const categorias: CategoriaDto[] = [
    { id: 'material', nome: 'Material', tipo: 'despesa', ativa: true, podeExcluir: false },
    { id: 'receita', nome: 'Receita especial', tipo: 'receita', ativa: true, podeExcluir: true },
  ]
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.startsWith('/api/categorias') ? { categorias, hoje: '2026-06-15' } : { movimentos: [], proximaPagina: null }))))
  montar()
  expect(await screen.findByRole('button', { name: 'Desativar Material' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Excluir Material' })).not.toBeInTheDocument()
  expect(within(screen.getByRole('region', { name: 'Receitas' })).getByText('Receita especial')).toBeVisible()
  expect(await screen.findByText('Nenhum lançamento neste mês.')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '+ Lançamento' }))
  expect(screen.getByLabelText('Data')).toHaveValue('2026-06-15')
  expect(screen.getByLabelText('Mês')).toHaveValue('2026-06')
  expect(screen.getByRole('option', { name: 'Material' })).toBeInTheDocument()
})
it('mostra carregamento enquanto a rede não responde', () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  montar()
  expect(screen.getByText('Carregando categorias...')).toBeVisible()
  expect(screen.queryByText('Nenhuma categoria cadastrada.')).not.toBeInTheDocument()
})
