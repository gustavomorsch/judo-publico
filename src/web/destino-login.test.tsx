import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS } from '../../scripts/seed-demo.ts'
import { BLOCOS } from '@/pacotes/tipos'
import { esquecerDestinoLogin, guardarDestinoLogin, lerDestinoLogin, usarDestinoLogin } from './destino-login'
import { fecharBancoLocal } from './fila/banco'
import { criarRoteador } from './rotas'

describe('destino depois do login (GES.6)', () => {
  afterEach(() => {
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })
  const guardarEm = (caminho: string) => {
    window.history.replaceState(null, '', caminho)
    guardarDestinoLogin()
    return lerDestinoLogin()
  }

  it('guarda o link do resumo da semana e esquece depois', () => {
    const link = '/resumo/semana/2026-S53?espaco=019a0000-0000-7000-8000-000000000001'
    expect(lerDestinoLogin()).toBeNull()
    expect(guardarEm(link)).toBe(link)
    // Passar por outra tela não troca o destino.
    expect(guardarEm('/clientes')).toBe(link)
    esquecerDestinoLogin()
    expect(lerDestinoLogin()).toBeNull()
  })

  it('vale para uma navegação só; depois volta o destino de sempre', () => {
    guardarEm('/resumo/semana/2026-S53')
    expect(usarDestinoLogin('/rahz/espacos')).toBe('/resumo/semana/2026-S53')
    expect(usarDestinoLogin('/rahz/espacos')).toBe('/rahz/espacos')
    expect(usarDestinoLogin()).toBe('/hoje')
  })

  it.each([
    '/clientes',
    '/resumo/semana/2026-S53?espaco=https://outro.example',
    '/resumo/semana/2026-S53?volta=//outro.example',
    '/resumo/semana/qualquer',
  ])('não guarda %s', (caminho) => {
    expect(guardarEm(caminho)).toBeNull()
  })

  it('ignora valor adulterado no navegador', () => {
    window.sessionStorage.setItem('rahz:destino-login', 'https://outro.example/resumo/semana/2026-S53')
    expect(lerDestinoLogin()).toBeNull()
  })
})

describe('destino depois do login, pelas telas (GES.6)', () => {
  const LINK = `/resumo/semana/2026-S46?espaco=${DEMO_IDS.espacoA}`
  afterEach(async () => {
    vi.restoreAllMocks()
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    await fecharBancoLocal()
  })

  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })

  function abrirLink(responder: (url: string, init?: RequestInit) => Response) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada, init) => responder(String(entrada), init))
    window.history.replaceState(null, '', LINK)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = criarRoteador(createMemoryHistory({ initialEntries: [LINK] }))
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    return { router, queryClient }
  }

  it('equipe que abriu o link vê que não tem acesso uma vez, e trocar de espaço volta a levar ao Hoje', async () => {
    const espaco = (id: string, nome: string) => ({
      id, nome, papel: 'equipe', pacoteId: 'artes-marciais', pacoteVersao: '1.0.0', blocosLigados: [...BLOCOS], dicionario: {},
    })
    const espacos = [espaco(DEMO_IDS.espacoA, 'Escola A'), espaco(DEMO_IDS.espacoB, 'Escola B')]
    let ativo = espacos[0]!
    let logado = false
    const { router, queryClient } = abrirLink((url, init) => {
      if (url === '/api/auth/sessao') {
        return logado
          ? json({ usuario: { id: DEMO_IDS.equipeA, nome: 'Equipe' } })
          : json({ error: { code: 'NAO_AUTENTICADO', message: 'Entre para continuar.' } }, 401)
      }
      if (url === '/api/espacos') return json({ espacos })
      if (url === '/api/espacos/ativo') {
        if (init?.method === 'POST') {
          ativo = espacos.find((e) => e.id === (JSON.parse(String(init.body)) as { espacoId: string }).espacoId)!
          return json({ espaco: ativo })
        }
        return json({ espaco: ativo, membros: [], demoBlocos: false })
      }
      return json({}, 404)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'))
    expect(lerDestinoLogin()).toBe(LINK)

    logado = true
    await queryClient.invalidateQueries()
    expect(await screen.findByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(router.state.location.href).toBe(LINK)
    expect(lerDestinoLogin()).toBeNull()

    await router.navigate({ to: '/espacos' })
    fireEvent.click(await screen.findByRole('button', { name: /Escola B/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/hoje'))
  })

  it('quem precisa configurar o segundo fator chega ao resumo depois dele', async () => {
    let ativado = false
    const { router } = abrirLink((url) => {
      const usuario = {
        id: DEMO_IDS.membroAmbos, nome: 'Operador', exigeSegundoFator: true, segundoFatorAtivo: ativado, segundoFatorVerificado: ativado,
      }
      if (url === '/api/auth/sessao') return json({ usuario })
      if (url === '/api/auth/segundo-fator/estado') {
        return json({ ativo: ativado, verificadoNestaSessao: ativado, obrigatorio: true, codigosRecuperacaoRestantes: 10 })
      }
      if (url === '/api/auth/segundo-fator/iniciar') {
        return json({ totpURI: 'otpauth://totp/teste', chaveManual: 'CHAVE', codigosRecuperacao: ['AAAAA-00000'] })
      }
      if (url === '/api/auth/segundo-fator/confirmar') {
        ativado = true
        return json({ ok: true, usuario: { ...usuario, segundoFatorAtivo: true, segundoFatorVerificado: true } })
      }
      return json({}, 404)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Configurar aplicativo autenticador' }))
    fireEvent.change(await screen.findByLabelText('2. Digite o código de 6 dígitos gerado pelo aplicativo'), {
      target: { value: '123456' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ativar segundo fator' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Já guardei os códigos, continuar' }))
    await waitFor(() => expect(router.state.location.href).toBe(LINK))
    expect(lerDestinoLogin()).toBeNull()
  })

  it('segundo fator já ativo: o botão leva ao resumo guardado', async () => {
    let verificado = false
    const { router } = abrirLink((url) => {
      if (url === '/api/auth/sessao') {
        return json({ usuario: { id: DEMO_IDS.membroAmbos, nome: 'Operador', exigeSegundoFator: true, segundoFatorAtivo: true, segundoFatorVerificado: verificado } })
      }
      if (url === '/api/auth/segundo-fator/estado') {
        verificado = true
        return json({ ativo: true, verificadoNestaSessao: true, obrigatorio: true, codigosRecuperacaoRestantes: 10 })
      }
      return json({}, 404)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Ir para o resumo da semana' }))
    await waitFor(() => expect(lerDestinoLogin()).toBeNull())
    expect(router.state.location.pathname).not.toBe('/rahz/espacos')
  })
})
