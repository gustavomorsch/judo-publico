import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FichaDto } from '@/lib/ficha'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const PESSOA_ID = '019b0000-0000-7000-8000-000000100003'

const FICHA: FichaDto = {
  pessoa: { id: PESSOA_ID, nome: 'Ana Souza', idade: 8, dataNascimento: '2018-05-10', telefone: null },
  situacao: { ativo: true, desde: '2024-03-10' },
  vinculos: [{ id: 'v1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', localNome: 'Colégio X', inicioEm: '2025-06-01' }],
  ultimoGrupoId: null,
  responsaveis: [
    { pessoaId: 'r1', nome: 'Carla Souza', tipo: 'mae', telefone: '+5521998887777', contatoPrincipal: true },
    { pessoaId: 'r2', nome: 'Paulo Souza', tipo: 'pai', telefone: null, contatoPrincipal: false },
  ],
  secoes: [
    {
      id: 'erro:teste',
      encaixeId: 'teste',
      bloco: 'niveis',
      prioridade: 10,
      titulo: 'Parte indisponível',
      conteudo: { tipo: 'erro', mensagem: 'Não foi possível carregar esta parte' },
      erro: true,
    },
  ],
  linhaDoTempo: [
    { id: 'e2', ocorridoEm: '2026-11-25T14:00:00.000Z', frase: 'Faixa Amarela', autor: 'Mestre Exemplo' },
    {
      id: 'e1',
      ocorridoEm: '2025-06-01T13:00:00.000Z',
      frase: 'Mudou de turma: Infantil 6 a 9 (Sede) para Infantil 6 a 9 (Colégio X)',
      autor: null,
    },
  ],
}

function dadosEspaco(): RespostaEspacoAtivo {
  return { ...CENARIOS_BLOCOS.muitos, demoBlocos: false, espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe' } }
}

function montarApp(responder: () => Response) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Rodolfo' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') return new Response(JSON.stringify(dadosEspaco()), { status: 200 })
    if (url === '/api/teste/papeis') return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    if (url === `/api/pessoas/${PESSOA_ID}/ficha`) return responder()
    if (url.startsWith('/api/niveis/pessoas/')) return Response.json({ hoje: '2026-11-30', atual: null, historico: [], proximaPagina: null })
    if (url.startsWith('/api/presencas/pessoas/')) {
      return Response.json({
        pessoaId: PESSOA_ID,
        periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
        presencas: 7,
        realizadas: 8,
        justificadas: 1,
        faltas: 0,
        percentual: 88,
        ausenciasSeguidas: 0,
        mediaTresMesesAnteriores: {
          inicio: '2026-08-01',
          fim: '2026-10-31',
          presencas: 20,
          realizadas: 24,
          justificadas: 0,
          faltas: 4,
          percentual: 83,
        },
      })
    }
    if (url.includes('/observacoes')) return Response.json({ observacoes: [], total: 0, restritas: 0, fuso: 'America/Sao_Paulo', proximaPagina: null })
    if (url.includes('/api/documentos/pessoas/')) return Response.json({ termos: [], fuso: 'America/Sao_Paulo' })
    return new Response(JSON.stringify({}), { status: 200 })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={criarRoteador(createMemoryHistory({ initialEntries: [`/clientes/${PESSOA_ID}`] }))} />
    </QueryClientProvider>,
  )
}

describe('TelaFicha (/clientes/:id, PES.6)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mostra cabeçalho, responsáveis com WhatsApp e Ligar, a parte que falhou e a linha do tempo em ordem', async () => {
    montarApp(() => new Response(JSON.stringify(FICHA), { status: 200 }))

    expect(await screen.findByRole('heading', { name: 'Ana Souza' })).toBeInTheDocument()
    expect(screen.getByText('8 anos · Ativo desde 03/2024')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Matrículas' })).getByText('Infantil 6 a 9 (Colégio X)')).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Responsáveis' })).toBeInTheDocument()
    expect(screen.getByText('Mãe')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'WhatsApp de Carla Souza' })).toHaveAttribute('href', 'https://wa.me/5521998887777')
    expect(screen.getByRole('link', { name: 'Ligar para Carla Souza' })).toHaveAttribute('href', 'tel:+5521998887777')
    expect(screen.getByText('(21) 99888-7777')).toBeInTheDocument()
    expect(screen.getByText('Sem telefone')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'WhatsApp de Paulo Souza' })).not.toBeInTheDocument()

    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível carregar esta parte')

    const linha = within(screen.getByRole('list', { name: 'Linha do tempo' })).getAllByRole('listitem')
    expect(linha.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Faixa Amarela25\/11\/2026 \d{2}:\d{2} · Mestre Exemplo$/),
      expect.stringMatching(/^Mudou de turma: Infantil 6 a 9 \(Sede\) para Infantil 6 a 9 \(Colégio X\)01\/06\/2025 \d{2}:\d{2}$/),
    ])
    expect(screen.getByRole('link', { name: 'Voltar para alunos' })).toHaveAttribute('href', '/clientes')
  })

  it('pessoa de outro espaço mostra "não encontrado" sem tentar de novo', async () => {
    montarApp(() => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Pessoa não encontrada.' } }), { status: 404 }))
    expect(await screen.findByText('Aluno não encontrado neste espaço')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).not.toBeInTheDocument()
  })

  it('falha geral mostra a mensagem com Tentar de novo', async () => {
    montarApp(() => new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Não foi possível carregar a ficha no momento.' } }), { status: 500 }))
    expect(await screen.findByText('Não foi possível carregar a ficha no momento.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument()
  })
})
