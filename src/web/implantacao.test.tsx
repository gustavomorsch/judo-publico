import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RespostaHoje } from '@/lib/hoje'
import type { RespostaImplantacao } from '@/lib/implantacao'
import { BLOCOS } from '@/pacotes/tipos'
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

const IMPLANTACAO_PARCIAL: RespostaImplantacao = {
  concluidos: 1,
  total: 4,
  concluida: false,
  concluidaRegistrada: false,
  concluidaEm: null,
  rotuloConclusao: 'Implantação concluída',
  passos: [
    {
      id: 'agenda.locais',
      bloco: 'agenda',
      texto: 'Cadastrar locais de aula',
      motivo: 'Sem locais de aula, não dá para organizar onde acontecem as aulas',
      concluido: true,
      link: '/locais',
    },
    {
      id: 'agenda.grupos',
      bloco: 'agenda',
      texto: 'Cadastrar turmas',
      motivo: 'Sem turmas cadastradas, não dá para fazer a chamada',
      concluido: false,
      link: '/demo/grupos',
      linkDemo: true,
    },
    {
      id: 'pessoas.clientes_com_responsaveis',
      bloco: 'pessoas',
      texto: 'Cadastrar alunos com responsáveis',
      motivo: 'Sem alunos com responsáveis e telefone, não dá para enviar avisos para a família',
      concluido: false,
      link: null,
    },
    {
      id: 'nucleo.app_instalado',
      bloco: 'nucleo',
      texto: 'Instalar o app no celular',
      motivo: 'Com o app na tela inicial, abrir a chamada leva um toque e funciona mesmo sem sinal',
      concluido: false,
      link: null,
      orientacao:
        'No navegador do celular, toque em Compartilhar ou no menu e escolha Adicionar à tela inicial.',
    },
  ],
}

function montarApp(opcoes?: {
  caminho?: string
  espaco?: EspacoUsuario
  demoBlocos?: boolean
  respostaImplantacao?: RespostaImplantacao
  statusImplantacao?: number
  pausaImplantacao?: Promise<void>
  respostaHoje?: RespostaHoje
}) {
  const espaco = opcoes?.espaco ?? ESPACO_DONO
  const chamadas: Array<{ metodo: string; url: string }> = []
  const estado = {
    statusImplantacao: opcoes?.statusImplantacao ?? 200,
    respostaImplantacao: opcoes?.respostaImplantacao ?? IMPLANTACAO_PARCIAL,
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const metodo = (init?.method ?? 'GET').toUpperCase()
    chamadas.push({ metodo, url })

    if (url === '/api/auth/sessao') {
      return json({ usuario: { id: '019a0000-0000-7000-8000-000000000011', nome: 'Mestre Exemplo' } })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco,
        membros: [{ nome: 'Mestre Exemplo', papel: espaco.papel }],
        demoBlocos: opcoes?.demoBlocos ?? true,
      } satisfies RespostaEspacoAtivo)
    }
    if (url === '/api/teste/papeis') {
      return json({ error: { code: 'NOT_FOUND' } }, 404)
    }
    if (url === '/api/nucleo/implantacao') {
      if (opcoes?.pausaImplantacao) await opcoes.pausaImplantacao
      if (estado.statusImplantacao !== 200) {
        return json({ error: { code: 'INTERNAL', message: 'Erro.' } }, estado.statusImplantacao)
      }
      return json(estado.respostaImplantacao)
    }
    if (url === '/api/nucleo/implantacao/concluir' && metodo === 'POST') {
      estado.respostaImplantacao = {
        ...estado.respostaImplantacao,
        concluidaRegistrada: true,
        concluidaEm: '2026-11-28T15:00:00.000000Z',
      }
      return json({ concluida: true, registradaAgora: true, jaExistia: false })
    }
    if (url === '/api/nucleo/app-instalado' && metodo === 'POST') {
      return json({ registrado: true })
    }
    if (url === '/api/hoje') {
      return json(
        opcoes?.respostaHoje ?? {
          data: '2026-11-28',
          fuso: 'America/Sao_Paulo',
          espacoNome: espaco.nome,
          cartoes: [],
        },
      )
    }
    return json({}, 404)
  })

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = criarRoteador(
    createMemoryHistory({ initialEntries: [opcoes?.caminho ?? '/implantacao'] }),
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  return { chamadas, estado }
}

afterEach(async () => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  await fecharBancoLocal()
})

describe('tela /implantacao e detecção standalone (NUC.7)', () => {
  it('exibe carregando, lista de passos com motivos, respeita demoBlocos nos links e recupera de erro', async () => {
    let liberar!: () => void
    const pausaImplantacao = new Promise<void>((resolve) => {
      liberar = resolve
    })

    const { estado } = montarApp({
      caminho: '/implantacao',
      demoBlocos: false,
      statusImplantacao: 500,
      pausaImplantacao,
    })

    expect(await screen.findByLabelText('Carregando passos da implantação')).toBeVisible()

    await act(async () => {
      liberar()
    })

    expect(await screen.findByText('Não foi possível carregar a implantação')).toBeVisible()

    estado.statusImplantacao = 200
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText('Implantação: 1 de 4')).toBeVisible()
    expect(screen.getByText('Sem turmas cadastradas, não dá para fazer a chamada')).toBeVisible()
    expect(
      screen.getByText(/No navegador do celular, toque em Compartilhar/),
    ).toBeVisible()

    // Com demoBlocos: false, apenas /locais aparece como link (nunca /demo/grupos).
    const linksAcao = screen.getAllByRole('link', { name: /Ver cadastro|Configurar agora/ })
    expect(linksAcao).toHaveLength(1)
    expect(linksAcao[0]).toHaveAttribute('href', '/locais')
  })

  it('quando todos os passos estão concluídos, exibe "Implantação concluída" e chama POST /api/nucleo/implantacao/concluir', async () => {
    const concluida: RespostaImplantacao = {
      ...IMPLANTACAO_PARCIAL,
      concluidos: 4,
      concluida: true,
      concluidaRegistrada: false,
      passos: IMPLANTACAO_PARCIAL.passos.map((p) => ({ ...p, concluido: true })),
    }

    const { chamadas } = montarApp({
      caminho: '/implantacao',
      respostaImplantacao: concluida,
    })

    expect(await screen.findByText('Implantação concluída')).toBeVisible()
    await waitFor(() => {
      expect(
        chamadas.filter((c) => c.metodo === 'POST' && c.url === '/api/nucleo/implantacao/concluir'),
      ).toHaveLength(1)
    })
  })

  it('equipe vê acesso restrito em /implantacao sem consultar /api/nucleo/implantacao', async () => {
    const { chamadas } = montarApp({
      caminho: '/implantacao',
      espaco: { ...ESPACO_DONO, papel: 'equipe' },
    })

    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(chamadas.filter((c) => c.url.includes('/api/nucleo/implantacao'))).toEqual([])
  })

  it('em modo standalone da PWA chama POST /api/nucleo/app-instalado uma única vez na sessão', async () => {
    const matchMediaOriginal = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((consulta: string) => ({
        matches: consulta === '(display-mode: standalone)',
        media: consulta,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    })

    try {
      const { chamadas } = montarApp({ caminho: '/hoje' })
      await waitFor(() => {
        expect(
          chamadas.filter((c) => c.metodo === 'POST' && c.url === '/api/nucleo/app-instalado'),
        ).toHaveLength(1)
      })
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: matchMediaOriginal,
      })
    }
  })
})
