import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { BLOCOS } from '../pacotes/tipos.ts'
import { criarRoteador } from './rotas'

function jsonResposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderizarEm(rotaInicial: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const history = createMemoryHistory({ initialEntries: [rotaInicial] })
  const router = criarRoteador(history)
  const resultado = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...resultado, router }
}

function espacoExemplo(papel: 'dono' | 'equipe' | 'rahz') {
  return {
    id: DEMO_IDS.espacoA,
    nome: 'Judô Exemplo',
    papel,
    fuso: 'America/Sao_Paulo',
    pacoteId: 'artes-marciais',
    pacoteVersao: '1.0.0',
    blocosLigados: [...BLOCOS],
    dicionario: {},
    marca: { corPrincipal: '#1D4ED8' },
  }
}

describe('telas do segundo fator (NUC.15)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('CA1: operador sem 2FA ao abrir /rahz/espacos é redirecionado para /seguranca/segundo-fator, vê QR code, chave em texto e 10 códigos uma única vez', async () => {
    const chaveTeste = 'JBSWY3DPEHPK3PXP'
    const codigosTeste = Array.from({ length: 10 }, (_, idx) => `AAAAA-0000${idx}`)
    let ativado = false

    const fetchMock = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({
          usuario: {
            id: DEMO_IDS.membroAmbos,
            nome: 'Operador Rahz',
            segundoFatorAtivo: ativado,
            segundoFatorVerificado: ativado,
            exigeSegundoFator: true,
          },
        })
      }
      if (url === '/api/auth/segundo-fator/estado') {
        return jsonResposta({
          ativo: ativado,
          verificadoNestaSessao: ativado,
          obrigatorio: true,
          codigosRecuperacaoRestantes: ativado ? 10 : 0,
        })
      }
      if (url === '/api/auth/segundo-fator/iniciar' && init?.method === 'POST') {
        return jsonResposta({
          totpURI: `otpauth://totp/Rahz%20Escola:operador%40demo.example?secret=${chaveTeste}&issuer=Rahz%20Escola`,
          chaveManual: chaveTeste,
          codigosRecuperacao: codigosTeste,
        })
      }
      if (url === '/api/auth/segundo-fator/confirmar' && init?.method === 'POST') {
        ativado = true
        return jsonResposta({
          ok: true,
          usuario: {
            id: DEMO_IDS.membroAmbos,
            nome: 'Operador Rahz',
            segundoFatorAtivo: true,
            segundoFatorVerificado: true,
            exigeSegundoFator: true,
          },
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/rahz/espacos')

    // Redirecionado antes de chamar /api/rahz/espacos.
    expect(await screen.findByRole('heading', { name: 'Configurar segundo fator' })).toBeVisible()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/rahz/espacos'))).toBe(false)

    // Inicia configuração -> exibe QR code SVG e chave manual.
    fireEvent.click(screen.getByRole('button', { name: 'Configurar aplicativo autenticador' }))
    expect(await screen.findByRole('img', { name: 'QR code para o aplicativo autenticador' })).toBeVisible()
    expect(screen.getByText(chaveTeste)).toBeVisible()

    // Valida código vazio antes de chamar API.
    fireEvent.click(screen.getByRole('button', { name: 'Ativar segundo fator' }))
    expect(await screen.findByText('Informe o código de 6 dígitos do aplicativo.')).toBeVisible()

    // Envia código de 6 dígitos -> mostra os 10 códigos de recuperação com aviso de exibição única.
    fireEvent.change(screen.getByLabelText('2. Digite o código de 6 dígitos gerado pelo aplicativo'), {
      target: { value: '123456' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ativar segundo fator' }))

    expect(await screen.findByText('Guarde estes 10 códigos de recuperação agora.')).toBeVisible()
    expect(screen.getByText('AAAAA-00000')).toBeVisible()
    expect(screen.getByText('AAAAA-00009')).toBeVisible()
  })

  it('CA2: TelaEntrar pede código de 6 dígitos do aplicativo após o código do e-mail e alterna para código de recuperação', async () => {
    let payloadEnviado: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ error: { code: 'UNAUTHENTICATED', message: 'Sem sessão' } }, 401)
      }
      if (url === '/api/auth/pedir-codigo' && init?.method === 'POST') {
        return jsonResposta({ ok: true, mensagem: 'Se este e-mail tiver acesso, enviamos um código' })
      }
      if (url === '/api/auth/verificar-codigo' && init?.method === 'POST') {
        return jsonResposta({ segundoFatorPendente: true })
      }
      if (url === '/api/auth/segundo-fator/verificar' && init?.method === 'POST') {
        payloadEnviado = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        return jsonResposta({
          usuario: {
            id: DEMO_IDS.membroAmbos,
            nome: 'Operador Rahz',
            segundoFatorAtivo: true,
            segundoFatorVerificado: true,
            exigeSegundoFator: true,
          },
        })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: espacoExemplo('rahz'), membros: [] })
      }
      if (url === '/api/hoje') {
        return jsonResposta({
          espacoNome: 'Judô Exemplo',
          fuso: 'America/Sao_Paulo',
          dataLocal: '2026-11-28',
          cartoes: [],
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/entrar')

    fireEvent.change(await screen.findByLabelText('E-mail'), { target: { value: 'operador@demo.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))

    fireEvent.change(await screen.findByLabelText('Código de 6 dígitos'), { target: { value: '654321' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByLabelText('Código do aplicativo')).toBeVisible()

    // Alterna para código de recuperação e volta para código do aplicativo.
    fireEvent.click(screen.getByRole('button', { name: 'Usar código de recuperação' }))
    expect(screen.getByLabelText('Código de recuperação')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Usar código do aplicativo' }))

    fireEvent.change(screen.getByLabelText('Código do aplicativo'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar código' }))

    await waitFor(() => {
      expect(payloadEnviado).toEqual({ tipo: 'totp', codigo: '123456' })
    })
  })

  it('CA4: /configuracoes/seguranca cobre erro com retentativa, estado inativo/ativo do dono e bloqueia equipe', async () => {
    let etapa: 'erro' | 'inativo' | 'ativo' = 'erro'
    const fetchMock = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({
          usuario: {
            id: DEMO_IDS.donoA,
            nome: 'Mestre Exemplo',
            segundoFatorAtivo: etapa === 'ativo',
            segundoFatorVerificado: etapa === 'ativo',
            exigeSegundoFator: false,
          },
        })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: espacoExemplo('dono'), membros: [] })
      }
      if (url === '/api/espacos') {
        return jsonResposta({ espacos: [espacoExemplo('dono')] })
      }
      if (url === '/api/auth/segundo-fator/estado') {
        if (etapa === 'erro') {
          return jsonResposta({ error: { code: 'INTERNAL', message: 'Falha' } }, 500)
        }
        return jsonResposta({
          ativo: etapa === 'ativo',
          verificadoNestaSessao: etapa === 'ativo',
          obrigatorio: false,
          codigosRecuperacaoRestantes: etapa === 'ativo' ? 10 : 0,
        })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderizarEm('/configuracoes/seguranca')
    expect(await screen.findByText('Não foi possível carregar as configurações de segurança')).toBeVisible()

    etapa = 'inativo'
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(
      await screen.findByRole('button', { name: 'Configurar aplicativo autenticador' }),
    ).toBeVisible()

    cleanup()
    etapa = 'ativo'
    renderizarEm('/configuracoes/seguranca')
    expect(await screen.findByText(/Segundo fator ativo nesta conta/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Gerar novos códigos' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Desativar segundo fator' })).toBeVisible()

    // Equipe é bloqueada sem consultar /api/auth/segundo-fator/estado.
    cleanup()
    const fetchEquipe = vi.fn(async (entrada: RequestInfo | URL) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.pathname : entrada.url
      if (url === '/api/auth/sessao') {
        return jsonResposta({ usuario: { id: DEMO_IDS.equipeA, nome: 'Rodolfo' } })
      }
      if (url === '/api/espacos/ativo') {
        return jsonResposta({ espaco: espacoExemplo('equipe'), membros: [] })
      }
      if (url === '/api/espacos') {
        return jsonResposta({ espacos: [espacoExemplo('equipe')] })
      }
      return jsonResposta({}, 404)
    })
    vi.stubGlobal('fetch', fetchEquipe)

    renderizarEm('/configuracoes/seguranca')
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(
      fetchEquipe.mock.calls.some(([u]) => String(u).includes('/api/auth/segundo-fator/estado')),
    ).toBe(false)
  })
})
