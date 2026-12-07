import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FichaDto } from '@/lib/ficha'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const PESSOA_ID = '019b0000-0000-7000-8000-000000100003'
const GRUPO_ATUAL = '019b0000-0000-7000-8000-000000000301'
const GRUPO_NOVO = '019b0000-0000-7000-8000-000000000302'

function ficha(parcial: Partial<FichaDto> = {}): FichaDto {
  return {
    pessoa: { id: PESSOA_ID, nome: 'Ana Souza', idade: 8, dataNascimento: '2018-05-10', telefone: null },
    situacao: { ativo: true, desde: '2024-03-10' },
    vinculos: [{ id: 'v1', grupoId: GRUPO_ATUAL, grupoNome: 'Infantil 6 a 9', localNome: 'Sede', inicioEm: '2024-03-10' }],
    ultimoGrupoId: null,
    responsaveis: [],
    secoes: [],
    linhaDoTempo: [],
    ...parcial,
  }
}

function montar({ papel, fichaInicial }: { papel: 'dono' | 'equipe'; fichaInicial: FichaDto }) {
  const envios: Array<{ url: string; corpo: unknown }> = []
  let atual = fichaInicial
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Mestre' } }), { status: 200 })
    if (url === '/api/espacos/ativo') {
      const dados: RespostaEspacoAtivo = {
        ...CENARIOS_BLOCOS.muitos,
        demoBlocos: false,
        espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel },
      }
      return new Response(JSON.stringify(dados), { status: 200 })
    }
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === `/api/pessoas/${PESSOA_ID}/ficha`) return new Response(JSON.stringify(atual), { status: 200 })
    if (url.startsWith('/api/niveis/pessoas/')) return Response.json({ hoje: '2026-11-30', atual: null, historico: [], proximaPagina: null })
    if (url.includes('/observacoes')) return Response.json({ observacoes: [], total: 0, restritas: 0, fuso: 'America/Sao_Paulo', proximaPagina: null })
    if (url === '/api/grupos') {
      return new Response(
        JSON.stringify({
          grupos: [
            { id: GRUPO_ATUAL, nome: 'Infantil 6 a 9', localNome: 'Sede' },
            { id: GRUPO_NOVO, nome: 'Infantil', localNome: 'Colégio X' },
          ],
        }),
        { status: 200 },
      )
    }
    if (metodo === 'POST' && url.startsWith(`/api/pessoas/${PESSOA_ID}/vinculos`)) {
      envios.push({ url, corpo: JSON.parse(String(init?.body)) })
      if (url.endsWith('/trocar-grupo')) {
        atual = ficha({ vinculos: [{ id: 'v2', grupoId: GRUPO_NOVO, grupoNome: 'Infantil', localNome: 'Colégio X', inicioEm: '2026-12-01' }] })
      }
      if (url.endsWith('/encerrar')) {
        atual = ficha({ vinculos: [], situacao: { ativo: false, saiuEm: '2026-11-30' }, ultimoGrupoId: GRUPO_ATUAL })
      }
      return new Response(JSON.stringify({}), { status: url.endsWith('/reabrir') ? 201 : 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [`/clientes/${PESSOA_ID}`] }))} />
    </QueryClientProvider>,
  )
  return { envios }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('seção Matrícula da ficha (PES.8)', () => {
  it('dono troca de turma escolhendo a turma e a data, sem oferecer a turma atual', async () => {
    const { envios } = montar({ papel: 'dono', fichaInicial: ficha() })
    expect(await screen.findByRole('heading', { name: 'Matrícula' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar de turma: Infantil 6 a 9' }))

    const form = screen.getByRole('form', { name: 'Trocar de turma' })
    const select = within(form).getByLabelText('Turma') as HTMLSelectElement
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2))
    expect(within(select).queryByRole('option', { name: 'Infantil 6 a 9 (Sede)' })).not.toBeInTheDocument()
    fireEvent.change(select, { target: { value: GRUPO_NOVO } })
    fireEvent.change(within(form).getByLabelText('A partir de'), { target: { value: '2026-12-01' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Mudou de turma.')
    expect(envios).toEqual([
      { url: `/api/pessoas/${PESSOA_ID}/vinculos/v1/trocar-grupo`, corpo: { novoGrupoId: GRUPO_NOVO, data: '2026-12-01' } },
    ])
    expect(await screen.findByText('Infantil (Colégio X)', { selector: 'span' })).toBeInTheDocument()
  })

  it('dono encerra pedindo o motivo e depois reabre na última turma sugerida', async () => {
    const { envios } = montar({ papel: 'dono', fichaInicial: ficha() })
    fireEvent.click(await screen.findByRole('button', { name: 'Encerrar matrícula: Infantil 6 a 9' }))
    const form = screen.getByRole('form', { name: 'Encerrar matrícula' })
    // A troca de turma não é motivo de saída escolhível.
    expect(within(form).queryByRole('option', { name: 'Troca de turma' })).not.toBeInTheDocument()
    fireEvent.click(within(form).getByRole('button', { name: 'Confirmar saída' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('Escolha o motivo da saída.')
    expect(envios).toEqual([])

    fireEvent.change(within(form).getByLabelText('Motivo da saída'), { target: { value: 'mudou_de_cidade' } })
    fireEvent.change(within(form).getByLabelText('Data de saída'), { target: { value: '2026-11-30' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Confirmar saída' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Matrícula encerrada.')
    expect(envios[0]).toEqual({
      url: `/api/pessoas/${PESSOA_ID}/vinculos/v1/encerrar`,
      corpo: { motivoSaida: 'mudou_de_cidade', fimEm: '2026-11-30' },
    })

    expect(await screen.findByText('Inativo desde 11/2026.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir matrícula' }))
    const reabrir = screen.getByRole('form', { name: 'Reabrir matrícula' })
    const select = within(reabrir).getByLabelText('Turma') as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe(GRUPO_ATUAL))
    fireEvent.change(within(reabrir).getByLabelText('A partir de'), { target: { value: '2026-12-05' } })
    fireEvent.click(within(reabrir).getByRole('button', { name: 'Salvar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Matrícula reaberta.')
    expect(envios[1]).toEqual({ url: `/api/pessoas/${PESSOA_ID}/vinculos/reabrir`, corpo: { grupoId: GRUPO_ATUAL, inicioEm: '2026-12-05' } })
  })

  it('a equipe vê a matrícula sem os botões de trocar, encerrar e reabrir', async () => {
    montar({ papel: 'equipe', fichaInicial: ficha() })
    expect(await screen.findByRole('heading', { name: 'Matrícula' })).toBeInTheDocument()
    expect(screen.getByText('Desde 03/2024')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Trocar de turma|Encerrar|Reabrir/ })).not.toBeInTheDocument()
  })

  it('a equipe também não vê "Reabrir matrícula" para quem está inativo', async () => {
    montar({ papel: 'equipe', fichaInicial: ficha({ vinculos: [], situacao: { ativo: false, saiuEm: '2026-10-01' }, ultimoGrupoId: GRUPO_ATUAL }) })
    expect(await screen.findByText('Inativo desde 10/2026.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reabrir matrícula' })).not.toBeInTheDocument()
  })
})
