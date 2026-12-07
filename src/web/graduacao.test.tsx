import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GRADUACAO_MUITOS, GRADUACAO_PIOR_CASO } from '../../tests/fixtures/graduacao.pior-caso'
import { FormularioGraduacao, PrepararGraduacao } from './graduacao'
import { SecaoNiveis } from './ficha-niveis'
import type { EspacoUsuario } from './espacos-api'
const espaco: EspacoUsuario = { id: 'espaco-sintetico', nome: 'Exemplo', papel: 'dono', pacoteId: 'artes-marciais', blocosLigados: ['niveis', 'pessoas'] }
function montar(elemento: React.ReactNode) { return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>{elemento}</QueryClientProvider>) }
afterEach(() => vi.restoreAllMocks())
it('pior caso: nome longo e cor ausente, mantém a seleção após falha e confirma o registro', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: { message: 'A data foi recusada.' } }, { status: 400 })).mockResolvedValueOnce(Response.json({ ids: ['novo-id'] }, { status: 201 }))
  montar(<FormularioGraduacao espaco={espaco} dados={GRADUACAO_PIOR_CASO} />)
  fireEvent.click(screen.getByRole('checkbox', { name: GRADUACAO_PIOR_CASO.candidatos[0]!.nome }))
  const seletor = screen.getByRole('combobox')
  expect(seletor).toHaveValue(GRADUACAO_PIOR_CASO.niveis[0]!.id)
  fireEvent.click(screen.getByRole('button', { name: 'Registrar graduação (1)' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('A data foi recusada.')
  expect(seletor).toHaveValue(GRADUACAO_PIOR_CASO.niveis[0]!.id)
  expect(screen.getByRole('checkbox')).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Registrar graduação (1)' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Graduação registrada')
  const corpo = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))
  expect(corpo.itens).toEqual([{ pessoaId: GRADUACAO_PIOR_CASO.candidatos[0]!.pessoaId, nivelId: GRADUACAO_PIOR_CASO.niveis[0]!.id, progressaoAtualId: null }])
  expect(screen.getByRole('checkbox')).not.toBeChecked()
})
it('carregamento, erro com tentativa e vazio são estados distintos', async () => {
  let resolver!: (r: Response) => void
  vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise((r) => { resolver = r })).mockResolvedValueOnce(Response.json({ ...GRADUACAO_PIOR_CASO, candidatos: [] }))
  montar(<PrepararGraduacao espaco={espaco} grupoId="grupo" />)
  expect(screen.getByLabelText('Carregando graduação')).toHaveAttribute('aria-busy', 'true')
  resolver(Response.json({ error: { message: 'Não foi possível carregar.' } }, { status: 500 }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar.')
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByText(/Nenhum .* ativo neste grupo/)).toBeVisible()
})
it('50 pessoas cabem na página, seleção é acessível e não há texto inválido', () => {
  const { container } = montar(<FormularioGraduacao espaco={espaco} dados={GRADUACAO_MUITOS} />)
  expect(screen.getAllByRole('checkbox')).toHaveLength(50)
  fireEvent.click(screen.getAllByRole('checkbox')[49]!)
  expect(screen.getByRole('button', { name: 'Registrar graduação (1)' })).toBeEnabled()
  expect(container.textContent).not.toMatch(/undefined|null|NaN|Invalid Date|\[object Object\]/)
})
it('ficha exibe meses, histórico e correção; equipe não vê gravação nem desfazer', async () => {
  const nivel = GRADUACAO_PIOR_CASO.niveis[1]!
  const historico = { hoje: '2026-11-30', atual: { nivel, concedidaEm: '2026-08-01', meses: 3 }, historico: [{ id: 'p1', nivel, concedidaEm: '2026-11-30', origem: 'correcao', podeDesfazer: false }], proximaPagina: null }
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(historico))
  montar(<SecaoNiveis espaco={{ ...espaco, papel: 'equipe' }} pessoaId="pessoa" />)
  expect(await screen.findByText('desde 08/2026 (3 meses)')).toBeVisible()
  expect(screen.getByText('30/11/2026 · Correção')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Registrar|Desfazer/ })).not.toBeInTheDocument()
})
it('desfazer chama a API e atualiza o histórico', async () => {
  const nivel = GRADUACAO_PIOR_CASO.niveis[0]!
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => init?.method === 'POST' ? Response.json({ id: 'correcao' }, { status: 201 }) : Response.json({ hoje: '2026-11-30', atual: { nivel, concedidaEm: '2026-11-30', meses: 0 }, historico: [{ id: 'p1', nivel, concedidaEm: '2026-11-30', origem: 'exame', podeDesfazer: true }], proximaPagina: null }))
  montar(<SecaoNiveis espaco={espaco} pessoaId="pessoa" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Desfazer graduação de hoje' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/niveis/progressoes/p1/desfazer', expect.objectContaining({ method: 'POST' })))
  expect(await screen.findByRole('status')).toHaveTextContent('correção foi registrada')
})
