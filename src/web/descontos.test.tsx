import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DescontoDto } from '@/lib/dinheiro'
import type { BlocoId } from '@/pacotes/tipos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const DESCONTO_IRMAO: DescontoDto = {
  id: '019a0000-0000-7000-8000-000000001821',
  espacoId: 'espaco-pior-caso',
  nome: 'Irmão 10%',
  tipo: 'percentual',
  valor: 1000,
  motivo: 'irmao',
  ativo: true,
  criadoEm: '2026-12-05T12:00:00.000Z',
  atualizadoEm: '2026-12-05T12:00:00.000Z',
}

function dadosComPapel(papel: 'dono' | 'equipe', blocosLigados?: readonly BlocoId[]): RespostaEspacoAtivo {
  return {
    ...CENARIOS_BLOCOS.muitos,
    demoBlocos: false,
    espaco: {
      ...CENARIOS_BLOCOS.muitos.espaco,
      papel,
      ...(blocosLigados ? { blocosLigados } : {}),
    },
  }
}

function montarApp({
  papel = 'dono',
  blocosLigados,
  descontosIniciais = [DESCONTO_IRMAO],
  responderListar,
  responderCriar,
  responderAtualizar,
}: {
  papel?: 'dono' | 'equipe'
  blocosLigados?: readonly BlocoId[]
  descontosIniciais?: DescontoDto[]
  responderListar?: () => Promise<Response> | Response
  responderCriar?: (corpo: Record<string, unknown>) => Promise<Response> | Response
  responderAtualizar?: (id: string, corpo: Record<string, unknown>) => Promise<Response> | Response
} = {}) {
  let listaAtual = [...descontosIniciais]
  const criacoes: Record<string, unknown>[] = []
  const atualizacoes: Array<{ id: string; corpo: Record<string, unknown> }> = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u1', nome: 'Usuário Teste' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosComPapel(papel, blocosLigados)), { status: 200 })
    }
    if (url === '/api/hoje') {
      return new Response(
        JSON.stringify({ data: '2026-12-05', fuso: 'America/Sao_Paulo', espacoNome: 'Escola', cartoes: [] }),
        { status: 200 },
      )
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
    }
    if (url.startsWith('/api/descontos') && metodo === 'GET') {
      if (responderListar) return responderListar()
      return new Response(JSON.stringify({ descontos: listaAtual }), { status: 200 })
    }
    if (url === '/api/descontos' && metodo === 'POST') {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      criacoes.push(corpo)
      if (responderCriar) return responderCriar(corpo)
      const novo: DescontoDto = {
        id: `019a0000-0000-7000-8000-0000000099${String(criacoes.length).padStart(2, '0')}`,
        espacoId: 'espaco-pior-caso',
        nome: String(corpo.nome),
        tipo: corpo.tipo as DescontoDto['tipo'],
        valor: Number(corpo.valor),
        motivo: corpo.motivo as DescontoDto['motivo'],
        ativo: true,
        criadoEm: '2026-12-05T13:00:00.000Z',
        atualizadoEm: '2026-12-05T13:00:00.000Z',
      }
      listaAtual = [novo, ...listaAtual]
      return new Response(JSON.stringify({ desconto: novo }), { status: 201 })
    }
    if (url.startsWith('/api/descontos/') && metodo === 'PATCH') {
      const id = decodeURIComponent(url.replace('/api/descontos/', ''))
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      atualizacoes.push({ id, corpo })
      if (responderAtualizar) return responderAtualizar(id, corpo)
      const encontrado = listaAtual.find((d) => d.id === id)!
      const atualizado: DescontoDto = { ...encontrado, ativo: Boolean(corpo.ativo) }
      listaAtual = listaAtual.map((d) => (d.id === id ? atualizado : d))
      return new Response(JSON.stringify({ desconto: atualizado }), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={criarRoteador(createMemoryHistory({ initialEntries: ['/configuracoes/descontos'] }))}
      />
    </QueryClientProvider>,
  )
  return { criacoes, atualizacoes }
}

describe('TelaDescontos (/configuracoes/descontos, DIN.2)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CA3: dono cria "Bolsa 50%" com motivo "Bolsa" e ela aparece na lista', async () => {
    const { criacoes } = montarApp()

    expect(await screen.findByRole('heading', { name: 'Descontos' })).toBeInTheDocument()
    expect(await screen.findByText('Irmão 10%')).toBeInTheDocument()
    expect(screen.getByText('10%')).toBeInTheDocument()
    expect(screen.getByText('Irmão')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Novo desconto' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bolsa 50%' } })
    fireEvent.change(screen.getByLabelText('Percentual (%)'), { target: { value: '50' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'bolsa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar desconto' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Desconto "Bolsa 50%" criado.')
    expect(criacoes).toEqual([
      {
        nome: 'Bolsa 50%',
        tipo: 'percentual',
        valor: 5000,
        motivo: 'bolsa',
      },
    ])

    const lista = screen.getByRole('list', { name: 'Lista de descontos' })
    expect(within(lista).getByText('Bolsa 50%')).toBeInTheDocument()
    expect(within(lista).getByText('50%')).toBeInTheDocument()
    expect(within(lista).getByText('Bolsa')).toBeInTheDocument()
  })

  it('cria desconto em valor fixo formatado em reais (R$ 4.500,00) e permite desativar e reativar', async () => {
    const { criacoes, atualizacoes } = montarApp()

    expect(await screen.findByText('Irmão 10%')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Novo desconto' }))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Combinado Anual' } })
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'valor_fixo' } })
    fireEvent.change(screen.getByLabelText('Valor (R$)'), { target: { value: '4.500,00' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'combinado' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar desconto' }))

    expect(await screen.findByText('Combinado Anual')).toBeInTheDocument()
    expect(screen.getByText('R$ 4.500,00')).toBeInTheDocument()
    expect(screen.getByText('Combinado')).toBeInTheDocument()
    expect(criacoes).toEqual([
      { nome: 'Combinado Anual', tipo: 'valor_fixo', valor: 450_000, motivo: 'combinado' },
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Desativar Irmão 10%' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Desconto "Irmão 10%" desativado.')
    expect(screen.getByText('Desativado')).toBeInTheDocument()
    expect(atualizacoes).toEqual([{ id: DESCONTO_IRMAO.id, corpo: { ativo: false } }])

    fireEvent.click(screen.getByRole('button', { name: 'Reativar Irmão 10%' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Desconto "Irmão 10%" reativado.')
  })

  it('exibe os estados carregando, erro com tentar de novo e lista vazia', async () => {
    let resolverLista: ((resposta: Response) => void) | undefined
    let tentativa = 0
    montarApp({
      responderListar: () => {
        tentativa += 1
        if (tentativa === 1) {
          return new Promise<Response>((resolver) => {
            resolverLista = resolver
          })
        }
        return new Response(JSON.stringify({ descontos: [] }), { status: 200 })
      },
    })

    expect(await screen.findByLabelText('Carregando os descontos')).toHaveAttribute('aria-busy', 'true')
    resolverLista?.(
      new Response(JSON.stringify({ error: { message: 'Falha temporária no servidor.' } }), {
        status: 500,
      }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária no servidor.')
    expect(screen.queryByText('Nenhum desconto cadastrado')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Nenhum desconto cadastrado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar primeiro desconto' })).toBeInTheDocument()
  })

  it('mostra erro por campo, foca primeiro campo inválido, mantém o digitado no erro do servidor e bloqueia clique duplo', async () => {
    let resolverCriar: ((resposta: Response) => void) | undefined
    const { criacoes } = montarApp({
      responderCriar: () =>
        new Promise<Response>((resolver) => {
          resolverCriar = resolver
        }),
    })

    expect(await screen.findByText('Irmão 10%')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Novo desconto' }))

    // Envio vazio valida no cliente e foca o campo Nome.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar desconto' }))
    expect(screen.getByText('Informe o nome do desconto.')).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByLabelText('Nome'))
    expect(criacoes).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bolsa Especial' } })
    fireEvent.change(screen.getByLabelText('Percentual (%)'), { target: { value: '25' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'bolsa' } })

    // Clique duplo dispara apenas um POST e desabilita o botão.
    const botaoSalvar = screen.getByRole('button', { name: 'Salvar desconto' })
    fireEvent.click(botaoSalvar)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Salvando...' })).toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Salvando...' }))
    expect(criacoes).toHaveLength(1)

    // Erro do servidor preserva os valores digitados.
    resolverCriar?.(
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Verifique os dados informados.',
            details: { valor: ['O percentual deve ficar entre 0% e 100%.'] },
          },
        }),
        { status: 400 },
      ),
    )

    expect(await screen.findByText('O percentual deve ficar entre 0% e 100%.')).toBeInTheDocument()
    expect((screen.getByLabelText('Nome') as HTMLInputElement).value).toBe('Bolsa Especial')
    expect((screen.getByLabelText('Percentual (%)') as HTMLInputElement).value).toBe('25')
  })

  it('pior caso: suporta nome de 120 caracteres sem espaço, valor grande e sem texto quebrado', async () => {
    const nomeLongo = 'DescontoPromocionalParaFamiliasComMultiplosIrmaosEmTurmasEspeciaisSemEspaco'.padEnd(
      120,
      'X',
    )
    montarApp({
      descontosIniciais: [
        {
          id: '019a0000-0000-7000-8000-000000009901',
          espacoId: 'espaco-pior-caso',
          nome: nomeLongo,
          tipo: 'valor_fixo',
          valor: 99_999_999,
          motivo: 'pagamento_antecipado',
          ativo: true,
          criadoEm: '2026-12-05T12:00:00.000Z',
          atualizadoEm: '2026-12-05T12:00:00.000Z',
        },
      ],
    })

    expect(await screen.findByText(nomeLongo)).toBeInTheDocument()
    expect(screen.getByText('R$ 999.999,99')).toBeInTheDocument()
    expect(screen.getByText('Pagamento antecipado')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]|Invalid Date/)
  })

  it('bloqueia acesso da equipe e devolve 404 visual quando o bloco dinheiro está desligado', async () => {
    const primeira = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <div />
      </QueryClientProvider>,
    )
    primeira.unmount()

    montarApp({ papel: 'equipe' })
    expect(await screen.findByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeInTheDocument()
  })

  it('devolve Página não encontrada quando o bloco dinheiro está desligado', async () => {
    montarApp({ papel: 'dono', blocosLigados: ['nucleo'] })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument()
  })
})
