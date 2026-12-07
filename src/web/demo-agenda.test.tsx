import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaSemanaAgenda } from '@/lib/agenda'
import type { GrupoDto } from '@/lib/grupos'
import { CENARIOS_BLOCOS } from '../../tests/fixtures/blocos.pior-caso'
import type { RespostaEspacoAtivo } from './espacos-api'
import { criarRoteador } from './rotas'

const GRUPO_DEMO: GrupoDto = {
  id: '019a0000-0000-7000-8000-000000000901',
  espacoId: CENARIOS_BLOCOS.muitos.espaco.id,
  localId: '019a0000-0000-7000-8000-000000000703',
  localNome: 'Colégio X',
  nome: 'Infantil 6 a 9',
  diasSemana: [2, 4],
  horaInicio: '17:00',
  duracaoMin: 60,
  idadeMin: 6,
  idadeMax: 9,
  capacidade: 20,
  inicioEm: '2026-01-01',
  fimEm: null,
  ativa: true,
  criadoEm: '2026-11-28T10:00:00.000Z',
  atualizadoEm: '2026-11-28T10:00:00.000Z',
}

const SEMANA_INICIAL: RespostaSemanaAgenda = {
  semana: {
    inicio: '2026-11-30',
    fim: '2026-12-06',
    hoje: '2026-11-30',
    fuso: 'America/Sao_Paulo',
  },
  compromissos: [
    {
      id: '019a0000-0000-7000-8000-000000001001',
      grupoId: GRUPO_DEMO.id,
      grupoNome: 'Infantil 6 a 9',
      localId: GRUPO_DEMO.localId,
      localNome: 'Colégio X',
      dia: '2026-12-01',
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'grupo',
      origemId: null,
      motivoCancelamento: null,
      remarcadaPara: null,
    },
  ],
}

function montarDemoAgenda({
  dadosEspaco,
  semana = SEMANA_INICIAL,
}: {
  dadosEspaco: RespostaEspacoAtivo
  semana?: RespostaSemanaAgenda
}) {
  const chamadasSemana: string[] = []
  let disparou = 0

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()

    if (url === '/api/auth/sessao') {
      return new Response(JSON.stringify({ usuario: { id: 'u-1', nome: 'Operador Rahz' } }), { status: 200 })
    }
    if (url === '/api/espacos/ativo') {
      return new Response(JSON.stringify(dadosEspaco), { status: 200 })
    }
    if (url === '/api/teste/papeis') {
      return new Response(JSON.stringify({ disponivel: false }), { status: 404 })
    }
    if (url.startsWith('/api/grupos')) {
      return new Response(JSON.stringify({ grupos: [GRUPO_DEMO] }), { status: 200 })
    }
    if (url.startsWith('/api/agenda/semana') && metodo === 'GET') {
      chamadasSemana.push(url)
      return new Response(JSON.stringify(semana), { status: 200 })
    }
    if (url === '/api/admin/agendador/disparar' && metodo === 'POST') {
      disparou += 1
      return new Response(
        JSON.stringify({
          resultado: { espacosAvaliados: 2, tarefasCriadas: 1, tarefasProcessadas: 1, feitas: 1 },
        }),
        { status: 200 },
      )
    }

    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não encontrado.' } }), {
      status: 404,
    })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const history = createMemoryHistory({ initialEntries: ['/demo/agenda'] })
  const router = criarRoteador(history)

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return {
    fetchMock,
    chamadasSemana,
    obterDisparos: () => disparou,
  }
}

describe('TelaDemoAgenda (/demo/agenda)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mostra a semana, permite filtrar por turma e exibe o disparo diário para rahz', async () => {
    const dadosRahz: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: true,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'rahz' },
    }
    const { chamadasSemana, obterDisparos } = montarDemoAgenda({ dadosEspaco: dadosRahz })

    expect(await screen.findByRole('heading', { name: /Agenda da semana/i })).toBeInTheDocument()
    expect(await screen.findByText('Semana de 30/11 a 06/12')).toBeInTheDocument()
    expect(screen.getByText('Ter, 01/12')).toBeInTheDocument()
    expect(screen.getAllByText('Infantil 6 a 9').length).toBeGreaterThan(0)
    expect(screen.getByText('Colégio X')).toBeInTheDocument()

    const botaoDisparar = screen.getByRole('button', { name: 'Disparar rotina diária' })
    fireEvent.click(botaoDisparar)
    expect(await screen.findByRole('status')).toHaveTextContent('Rotina diária executada')
    expect(obterDisparos()).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Próxima semana' }))
    await screen.findByText('Semana de 30/11 a 06/12')
    expect(chamadasSemana.some((u) => u.includes('inicio=2026-12-07'))).toBe(true)
  })

  it('oculta o botão de disparar rotina para papel equipe e bloqueia fora de desenvolvimento/teste', async () => {
    const dadosEquipe: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: true,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'equipe' },
    }
    montarDemoAgenda({ dadosEspaco: dadosEquipe })

    expect(await screen.findByRole('heading', { name: /Agenda da semana/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Disparar rotina diária' })).not.toBeInTheDocument()
  })

  it('devolve Página não encontrada quando demoBlocos está desligado (produção)', async () => {
    const dadosProducao: RespostaEspacoAtivo = {
      ...CENARIOS_BLOCOS.muitos,
      demoBlocos: false,
      espaco: { ...CENARIOS_BLOCOS.muitos.espaco, papel: 'rahz' },
    }
    montarDemoAgenda({ dadosEspaco: dadosProducao })

    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument()
  })
})
