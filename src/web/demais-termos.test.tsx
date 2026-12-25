import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LINK_DOC4, TERMO_LONGO_DOC4 } from '../../tests/fixtures/documentos.pior-caso'
import { TelaAceiteLink } from './aceite-link'
import type { EspacoUsuario } from './espacos-api'
import TelaTermos from './termos'

const ESPACO: EspacoUsuario = { id: 'e1', nome: 'Escola', papel: 'dono', pacoteId: 'artes-marciais', dicionario: {}, blocosLigados: ['documentos'] }
afterEach(() => { vi.restoreAllMocks() })
function montar() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><TelaTermos espaco={ESPACO} /></QueryClientProvider>)
}

it('CA3: formulário publica versão 1 obrigatória por padrão, mantém campos no erro e permite termo opcional', async () => {
  const corpos: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    if (init?.method !== 'POST') return Response.json({ termos: [] })
    const corpo = JSON.parse(String(init.body))
    corpos.push(corpo)
    if (corpos.length === 1) return Response.json({ error: { message: 'Verifique o título.', details: { titulo: ['Título indisponível.'] } } }, { status: 400 })
    return Response.json({ termo: { ...TERMO_LONGO_DOC4, titulo: corpo.titulo, obrigatorio: corpo.obrigatorio } }, { status: 201 })
  })
  montar()
  expect(await screen.findByText('Nenhum termo cadastrado')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Criar termo' }))
  fireEvent.change(screen.getByLabelText('Título do termo'), { target: { value: 'Regulamento da escola' } })
  fireEvent.change(screen.getByLabelText('Texto da versão 1'), { target: { value: 'Regras da escola.' } })
  expect(screen.getByRole('checkbox', { name: 'Obrigatório para todas as famílias' })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Criar e publicar versão 1' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Verifique o título.')
  expect(screen.getByRole('alert')).toHaveFocus()
  expect(screen.getByLabelText('Título do termo')).toHaveValue('Regulamento da escola')
  expect(screen.getByLabelText('Título do termo')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Título indisponível.')).toBeVisible()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Obrigatório para todas as famílias' }))
  fireEvent.click(screen.getByRole('button', { name: 'Criar e publicar versão 1' }))
  expect(await screen.findByRole('heading', { name: 'Regulamento da escola' })).toBeVisible()
  expect(corpos).toEqual([
    { titulo: 'Regulamento da escola', texto: 'Regras da escola.', obrigatorio: true },
    { titulo: 'Regulamento da escola', texto: 'Regras da escola.', obrigatorio: false },
  ])
})

it('mensagens são pessoais e opcionais, viagem fica fora do link e não impede a conclusão, e títulos e textos longos são preservados', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ aceitoEm: '2026-12-24T15:30:00Z' }))
  const { container } = render(<TelaAceiteLink token="token-de-teste" conteudo={LINK_DOC4} aoLinkInvalido={vi.fn()} />)
  const pessoal = screen.getByRole('region', { name: 'Para você' })
  fireEvent.click(within(pessoal).getByRole('button', { name: /Li e aceito:.*para mim/ }))
  expect(await screen.findByText('Aceite registrado em 24/12/2026 12:30')).toBeVisible()
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ token: 'token-de-teste', criancaId: 'c1', termoVersaoId: 'pessoal' })
  expect(screen.queryByRole('button', { name: /Li e aceito: Viagem/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Viagem' })).not.toBeInTheDocument()
  expect(screen.queryByText(/Exige confirmação/)).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: TERMO_LONGO_DOC4.titulo })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /Li e aceito:/ }))
  expect(await screen.findByText('Obrigado. Todos os termos deste link estão aceitos.')).toBeVisible()
  expect(container.textContent).not.toMatch(/undefined|NaN|Invalid Date/)
})
