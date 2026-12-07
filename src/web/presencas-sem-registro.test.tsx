import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaCompromissosSemPresencaDto } from '@/lib/presencas'
import { BLOCOS } from '@/pacotes/tipos'
import { NOME_GRUPO_HOJE_LIMITE, NOME_LOCAL_HOJE_LIMITE } from '../../tests/fixtures/agenda-hoje.pior-caso'
import type { EspacoUsuario, RespostaEspacoAtivo } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ESPACO_DONO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000101',
  nome: 'Judô Exemplo',
  papel: 'dono',
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

function montarApp(opcoes?: {
  espaco?: EspacoUsuario
  resposta?: RespostaCompromissosSemPresencaDto
  status?: number
  pausa?: Promise<void>
}) {
  const espaco = opcoes?.espaco ?? ESPACO_DONO
  const chamadas: string[] = []
  const estado = {
    status: opcoes?.status ?? 200,
    resposta: opcoes?.resposta ?? {
      hojeLocal: '2026-12-01',
      total: 1,
      itens: [
        {
          id: '019a0000-0000-7000-8000-000000001410',
          grupoId: '019a0000-0000-7000-8000-000000000901',
          grupoNome: 'Infantil 6 a 9',
          localId: '019a0000-0000-7000-8000-000000000703',
          localNome: 'Colégio X',
          dia: '2026-11-28',
          horaInicio: '17:00',
          duracaoMin: 60,
        },
      ],
    },
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    chamadas.push(url)
    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: 'u-1', nome: 'Mestre Exemplo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco,
        membros: [{ nome: 'Mestre Exemplo', papel: espaco.papel }],
        demoBlocos: false,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/teste/papeis') {
      return json({ error: { code: 'NOT_FOUND' } }, 404)
    }
    if (url === '/api/presencas/sem-registro') {
      if (opcoes?.pausa) await opcoes.pausa
      if (estado.status !== 200) {
        return json({ error: { code: 'INTERNAL', message: 'Falha ao consultar pendências.' } }, estado.status)
      }
      return json(estado.resposta)
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = criarRoteador(createMemoryHistory({ initialEntries: ['/presencas/sem-registro'] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { chamadas, estado }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('tela /presencas/sem-registro (PRE.6)', () => {
  it('exibe os quatro estados (carregando, erro com recuperação, sucesso e vazio), singular/plural e nomes no limite', async () => {
    let liberar!: () => void
    const pausa = new Promise<void>((resolve) => {
      liberar = resolve
    })

    const { estado } = montarApp({
      status: 500,
      pausa,
      resposta: {
        hojeLocal: '2026-12-01',
        total: 1,
        itens: [
          {
            id: '019a0000-0000-7000-8000-000000001410',
            grupoId: '019a0000-0000-7000-8000-000000000901',
            grupoNome: NOME_GRUPO_HOJE_LIMITE,
            localId: '019a0000-0000-7000-8000-000000000703',
            localNome: NOME_LOCAL_HOJE_LIMITE,
            dia: '2026-11-28',
            horaInicio: '17:00',
            duracaoMin: 60,
          },
        ],
      },
    })

    // Estado carregando.
    expect(await screen.findByLabelText('Carregando aulas sem chamada')).toBeVisible()

    await act(async () => {
      liberar()
    })

    // Estado erro (nunca aparece como lista vazia).
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao consultar pendências.')
    expect(screen.queryByText('Nenhuma aula sem chamada')).not.toBeInTheDocument()

    // Recuperação -> estado sucesso com contagem singular e link para a chamada.
    estado.status = 200
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText('1 aula sem chamada após o prazo')).toBeVisible()
    expect(screen.getByText('28/11/2026 17:00')).toBeVisible()
    expect(screen.getByText(NOME_GRUPO_HOJE_LIMITE)).toBeVisible()
    expect(screen.getByText(NOME_LOCAL_HOJE_LIMITE)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Fazer chamada' })).toHaveAttribute(
      'href',
      '/compromissos/019a0000-0000-7000-8000-000000001410/chamada',
    )
  })

  it('exibe estado vazio e aplica dicionário personalizado', async () => {
    montarApp({
      espaco: {
        ...ESPACO_DONO,
        dicionario: {
          compromisso: { singular: 'treino', plural: 'treinos', genero: 'm' },
          presenca: { singular: 'lista', plural: 'listas', genero: 'f' },
        },
      },
      resposta: { hojeLocal: '2026-12-01', total: 0, itens: [] },
    })

    expect(await screen.findByRole('heading', { name: 'Treinos sem lista' })).toBeVisible()
    expect(screen.getByText('Nenhum treino sem lista')).toBeVisible()
    expect(screen.getAllByRole('link', { name: 'Voltar para Hoje' })[0]).toHaveAttribute('href', '/hoje')
  })

  it('bloqueia equipe e bloco desligado sem consultar /api/presencas/sem-registro', async () => {
    const { chamadas: chamadasEquipe } = montarApp({
      espaco: { ...ESPACO_DONO, papel: 'equipe' },
    })
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(chamadasEquipe.filter((u) => u.includes('/api/presencas/sem-registro'))).toEqual([])

    const { chamadas: chamadasDesligado } = montarApp({
      espaco: { ...ESPACO_DONO, blocosLigados: ['nucleo', 'agenda', 'pessoas'] },
    })
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(chamadasDesligado.filter((u) => u.includes('/api/presencas/sem-registro'))).toEqual([])
  })
})
