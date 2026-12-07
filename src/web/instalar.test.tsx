import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MENSAGEM_APP_JA_INSTALADO,
  MENSAGEM_IOS_OUTRO_NAVEGADOR,
} from '@/lib/instalar-app'
import { BLOCOS } from '@/pacotes/tipos'
import { ROTAS_BLOCOS } from './blocos'
import type { EspacoUsuario } from './espacos-api'
import { fecharBancoLocal } from './fila/banco'
import {
  iniciarCapturaInstalacaoPwa,
  resetarEstadoInstalacaoPwa,
  type EventoInstalacaoPwa,
} from './instalacao-pwa'
import { criarRoteador, NOMES_TELAS_POR_ROTA } from './rotas'

const ESPACO_DEMO: EspacoUsuario = {
  id: '019a0000-0000-7000-8000-000000000101',
  nome: 'Judô Exemplo',
  papel: 'equipe',
  pacoteId: 'artes-marciais',
  pacoteVersao: '1.0.0',
  blocosLigados: [...BLOCOS],
  dicionario: {},
}

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function definirUserAgent(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  })
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  })
}

function definirStandalone(ativo: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    value: (consulta: string) => ({
      matches: ativo && consulta === '(display-mode: standalone)',
      media: consulta,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
    configurable: true,
  })
  Object.defineProperty(window.navigator, 'standalone', {
    value: ativo,
    configurable: true,
  })
}

function criarEventoPrompt(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const prompt = vi.fn(async () => undefined)
  const evento = new Event('beforeinstallprompt', { cancelable: true }) as EventoInstalacaoPwa
  evento.prompt = prompt
  evento.userChoice = Promise.resolve({ outcome, platform: 'web' })
  return { evento, prompt }
}

function montarTelaInstalar() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/auth/sessao') {
      return json({
        usuario: {
          id: '019a0000-0000-7000-8000-000000000012',
          nome: 'Professora Exemplo',
        },
      })
    }
    if (url === '/api/espacos/ativo') {
      return json({
        espaco: ESPACO_DEMO,
        membros: [{ nome: 'Professora Exemplo', papel: 'equipe' }],
        demoBlocos: false,
      })
    }
    if (url === '/api/nucleo/app-instalado') {
      return json({ registrado: true })
    }
    return json({ error: { code: 'NOT_FOUND' } }, 404)
  })

  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const historico = createMemoryHistory({ initialEntries: ['/instalar'] })
  const roteador = criarRoteador(historico)
  render(
    <QueryClientProvider client={cliente}>
      <RouterProvider router={roteador} />
    </QueryClientProvider>,
  )
}

const UA_ORIGINAL = window.navigator.userAgent

afterEach(async () => {
  resetarEstadoInstalacaoPwa()
  definirUserAgent(UA_ORIGINAL, 0)
  definirStandalone(false)
  window.sessionStorage.clear()
  vi.restoreAllMocks()
  await fecharBancoLocal()
})

describe('Tela /instalar e registro de rota fixa (NUC.16)', () => {
  it('registra /instalar em NOMES_TELAS_POR_ROTA fora do menu Funções do espaço', () => {
    expect(NOMES_TELAS_POR_ROTA['/instalar']).toEqual({ label: 'Instalar o app' })
    expect(ROTAS_BLOCOS.some((rota) => (rota.caminho as string) === '/instalar')).toBe(false)
  })

  it('Android com beforeinstallprompt mostra botão Instalar, aciona prompt() e trata aceitação', async () => {
    definirUserAgent(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    )
    definirStandalone(false)
    iniciarCapturaInstalacaoPwa()
    const { evento, prompt } = criarEventoPrompt('accepted')
    window.dispatchEvent(evento)

    montarTelaInstalar()

    const botao = await screen.findByRole('button', { name: 'Instalar' })
    expect(botao).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Instalar o app' })).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(botao)
    })

    expect(prompt).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Instalação iniciada')).toBeVisible()
  })

  it('Android sem beforeinstallprompt mostra orientação curta pelo menu do navegador', async () => {
    definirUserAgent(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    )
    definirStandalone(false)
    montarTelaInstalar()

    expect(await screen.findByText('Instale pelo menu do navegador')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Instalar' })).not.toBeInTheDocument()
  })

  it('Safari do iPhone mostra os 3 passos e as ilustrações próprias em SVG', async () => {
    definirUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    )
    definirStandalone(false)
    montarTelaInstalar()

    expect(await screen.findByText('Siga estes 3 passos no Safari')).toBeVisible()
    expect(screen.getByText(/Toque em Compartilhar/i)).toBeVisible()
    expect(screen.getByText(/Role a lista e toque em "Adicionar à Tela de Início"/)).toBeVisible()
    expect(screen.getByText(/Toque em "Adicionar"/)).toBeVisible()

    const imagens = screen.getAllByRole('img')
    expect(imagens).toHaveLength(3)
    expect(imagens[0]).toHaveAttribute('aria-label', expect.stringContaining('Compartilhar'))
    expect(imagens[1]).toHaveAttribute(
      'aria-label',
      expect.stringContaining('Adicionar à Tela de Início'),
    )
  })

  it('Chrome do iPhone (CriOS) mostra orientação para abrir no Safari e botão Copiar endereço', async () => {
    definirUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.108 Mobile/15E148 Safari/604.1',
    )
    definirStandalone(false)
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    montarTelaInstalar()

    expect(await screen.findByText(MENSAGEM_IOS_OUTRO_NAVEGADOR)).toBeVisible()
    const botaoCopiar = screen.getByRole('button', { name: 'Copiar endereço' })
    await act(async () => {
      fireEvent.click(botaoCopiar)
    })

    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/instalar$/))
    expect(await screen.findByRole('status')).toHaveTextContent('Endereço copiado')
  })

  it('modo standalone mostra que o app já está instalado neste aparelho', async () => {
    definirUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    )
    definirStandalone(true)
    montarTelaInstalar()

    expect(await screen.findByText(MENSAGEM_APP_JA_INSTALADO)).toBeVisible()
  })
})
