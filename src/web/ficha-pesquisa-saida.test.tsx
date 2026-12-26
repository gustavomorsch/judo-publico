import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FichaDto } from '@/lib/ficha'
import type { EspacoUsuario } from './espacos-api'
import { SecaoPesquisaSaida } from './ficha-pesquisa-saida'
import { criarRoteador } from './rotas'

const ESPACO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000001',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  blocosLigados: ['nucleo', 'pessoas'],
}

function renderizar(pessoaId = '019a0000-0000-7000-8000-000000000209') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <SecaoPesquisaSaida espaco={ESPACO} pessoaId={pessoaId} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SecaoPesquisaSaida na ficha (RET.3)', () => {
  it('exibe os quatro estados: carregando, erro com Tentar de novo, vazio e sucesso com os dois motivos e comentário seguro', async () => {
    let chamada = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      chamada += 1
      if (chamada === 1) {
        return new Response(JSON.stringify({ error: { message: 'Falha temporária' } }), { status: 503 })
      }
      if (chamada === 2) {
        return new Response(JSON.stringify({ fuso: 'America/Sao_Paulo', respostas: [] }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          fuso: 'America/Sao_Paulo',
          respostas: [
            {
              id: 'resp-1',
              vinculoId: 'vinc-1',
              grupoNome: 'Infantil 6 a 9',
              fimEm: '2026-12-25',
              motivoDono: 'horario',
              observacaoSaidaDono: null,
              motivoFamilia: 'financeiro',
              comentario: '<script>alert(1)</script> Gostamos muito, mas o valor pesou.',
              respondidoEm: '2026-12-27T17:30:00.000Z',
            },
          ],
        }),
        { status: 200 },
      )
    })

    // 1. Carregando
    renderizar()
    expect(screen.getByLabelText('Carregando pesquisa de saída')).toHaveAttribute('aria-busy', 'true')

    // 2. Erro + Tentar de novo
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    // 3. Vazio
    expect(await screen.findByText('Nenhuma resposta de pesquisa de saída registrada.')).toBeInTheDocument()

    // 4. Sucesso com os dois motivos e texto HTML literal sem execução
    renderizar('019a0000-0000-7000-8000-000000002601')
    expect(await screen.findByText('Infantil 6 a 9 · saiu em 25/12/2026')).toBeInTheDocument()
    expect(screen.getByText('Motivo informado pela família:')).toBeInTheDocument()
    expect(screen.getByText('Financeiro')).toBeInTheDocument()
    expect(screen.getByText('Motivo registrado ao encerrar:')).toBeInTheDocument()
    expect(screen.getByText('Horário')).toBeInTheDocument()
    expect(
      screen.getByText('<script>alert(1)</script> Gostamos muito, mas o valor pesou.'),
    ).toBeInTheDocument()
    expect(document.querySelector('script')).toBeNull()
  })

  it('esconde a seção na ficha quando o aluno está ativo e nunca teve saída encerrada', async () => {
    const pessoaAtivaId = '019a0000-0000-7000-8000-000000000201'
    const fichaAtiva: FichaDto = {
      pessoa: { id: pessoaAtivaId, nome: 'Lucas Exemplo', idade: 10, dataNascimento: '2016-05-10', telefone: null },
      situacao: { ativo: true, desde: '2026-01-10' },
      vinculos: [{ id: 'v1', grupoId: 'g1', grupoNome: 'Infantil 6 a 9', localNome: 'Sede', inicioEm: '2026-01-10' }],
      ultimoGrupoId: null,
      responsaveis: [],
      secoes: [],
      linhaDoTempo: [],
    }
    const urlsChamadas: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      urlsChamadas.push(url)
      if (url === '/api/auth/sessao') {
        return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Dono' } }), { status: 200 })
      }
      if (url === '/api/espacos/ativo') {
        return new Response(JSON.stringify({ espaco: ESPACO, totalEspacos: 1, demoBlocos: false }), { status: 200 })
      }
      if (url === '/api/teste/papeis') {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
      }
      if (url === `/api/pessoas/${pessoaAtivaId}/ficha`) {
        return new Response(JSON.stringify(fichaAtiva), { status: 200 })
      }
      if (url.includes('/observacoes')) {
        return Response.json({ observacoes: [], total: 0, restritas: 0, fuso: 'America/Sao_Paulo', proximaPagina: null })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider
          router={criarRoteador(createMemoryHistory({ initialEntries: [`/clientes/${pessoaAtivaId}`] }))}
        />
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('heading', { name: 'Lucas Exemplo' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Pesquisa de saída' })).not.toBeInTheDocument()
    expect(urlsChamadas.some((u) => u.includes('/respostas-saida'))).toBe(false)
  })
})
