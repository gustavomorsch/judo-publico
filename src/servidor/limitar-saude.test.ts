import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { describe, expect, it, vi } from 'vitest'
import app from './app'
import type { Bindings } from './bindings'
import { limitarSaude } from './limitar-saude'

function criarAppDeTeste() {
  const handler = vi.fn(() => new Response('handler de teste'))
  const teste = new Hono<{ Bindings: Bindings }>()
  teste.use('*', secureHeaders())
  teste.use('/api/saude/*', limitarSaude)
  // Subcaminhos fictícios, nunca montados no Worker publicado.
  teste.get('/api/saude', handler)
  teste.get('/api/saude/', handler)
  teste.get('/api/saude/prova', handler)
  teste.get('/api/saude/prova/detalhe', handler)
  teste.get('/api/fora', handler)
  return { teste, handler }
}

describe('limite do grupo de saúde', () => {
  it.each(['/api/saude', '/api/saude/', '/api/saude/prova', '/api/saude/prova/detalhe'])(
    'recusa %s antes do handler com 429 sem cache e orientação de espera', async (caminho) => {
      const { teste, handler } = criarAppDeTeste()
      const limit = vi.fn().mockResolvedValue({ success: false })
      const resposta = await teste.request(caminho, {}, { LIMITE_SAUDE: { limit } })

      expect(resposta.status).toBe(429)
      expect(await resposta.json()).toEqual({
        error: { code: 'RATE_LIMITED', message: 'Muitas chamadas. Tente novamente em instantes.' },
      })
      expect(resposta.headers.get('Retry-After')).toBe('60')
      expect(resposta.headers.get('Cache-Control')).toBe('no-store')
      expect(resposta.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(limit).toHaveBeenCalledTimes(1)
      expect(handler).not.toHaveBeenCalled()
    },
  )

  it.each(['sem ambiente', 'sem binding', 'erro síncrono', 'erro assíncrono'])(
    'falha fechada quando há %s, sem executar o handler ou expor detalhes', async (falha) => {
      const { teste, handler } = criarAppDeTeste()
      const limit = vi.fn(() => {
        if (falha === 'erro síncrono') throw new Error('Detalhe interno do provedor')
        return Promise.reject(new Error('Detalhe interno do provedor'))
      })
      const ambiente = falha === 'sem ambiente' ? undefined
        : falha === 'sem binding' ? {} : { LIMITE_SAUDE: { limit } }

      for (const caminho of ['/api/saude', '/api/saude/prova']) {
        const resposta = await teste.request(caminho, {}, ambiente)
        expect(resposta.status).toBe(503)
        expect(await resposta.json()).toEqual({
          error: { code: 'SERVICE_UNAVAILABLE', message: 'Verificação de saúde indisponível no momento.' },
        })
        expect(resposta.headers.get('Cache-Control')).toBe('no-store')
        expect(resposta.headers.get('Retry-After')).toBeNull()
        expect(resposta.headers.get('X-Content-Type-Options')).toBe('nosniff')
      }
      expect(handler).not.toHaveBeenCalled()
    },
  )

  it('espera a decisão assíncrona antes de executar um handler de subcaminho', async () => {
    const etapas: string[] = []
    const limit = vi.fn(async () => {
      await Promise.resolve()
      etapas.push('limite')
      return { success: true }
    })
    const teste = new Hono<{ Bindings: Bindings }>()
    teste.use('*', secureHeaders())
    teste.use('/api/saude/*', limitarSaude)
    teste.get('/api/saude/ordem', (c) => {
      etapas.push('handler')
      return c.text('pronto')
    })

    const resposta = await teste.request('/api/saude/ordem', {}, { LIMITE_SAUDE: { limit } })
    expect(resposta.status).toBe(200)
    expect(await resposta.text()).toBe('pronto')
    expect(etapas).toEqual(['limite', 'handler'])
  })

  it('separa IPs e compartilha a chave entre raiz, subcaminhos e query do mesmo IP', async () => {
    const { teste } = criarAppDeTeste()
    const limit = vi.fn().mockResolvedValue({ success: true })
    for (const [caminho, ip] of [
      ['/api/saude', '192.0.2.1'],
      ['/api/saude/prova', '192.0.2.1'],
      ['/api/saude/prova/detalhe?origem=monitor', '192.0.2.1'],
      ['/api/saude', '192.0.2.2'],
      ['/api/saude', '2001:db8::1'],
    ]) {
      const resposta = await teste.request(caminho, { headers: { 'CF-Connecting-IP': ip } }, { LIMITE_SAUDE: { limit } })
      expect(resposta.status).toBe(200)
    }
    expect(limit.mock.calls).toEqual([
      [{ key: 'saude:192.0.2.1' }],
      [{ key: 'saude:192.0.2.1' }],
      [{ key: 'saude:192.0.2.1' }],
      [{ key: 'saude:192.0.2.2' }],
      [{ key: 'saude:2001:db8::1' }],
    ])
  })

  it.each([undefined, '192.0.2.1'])('ignora X-Forwarded-For com IP Cloudflare %s', async (ip) => {
    const limit = vi.fn().mockResolvedValue({ success: true })
    for (const encaminhado of ['198.51.100.1', '198.51.100.2']) {
      const headers: Record<string, string> = { 'X-Forwarded-For': encaminhado }
      if (ip) headers['CF-Connecting-IP'] = ip
      expect((await app.request('/api/saude', { headers }, { LIMITE_SAUDE: { limit } })).status).toBe(200)
    }
    expect(limit.mock.calls).toEqual([
      [{ key: `saude:${ip ?? 'local'}` }],
      [{ key: `saude:${ip ?? 'local'}` }],
    ])
  })

  it('volta a permitir quando o binding permite, sem contador ou bloqueio próprio', async () => {
    const { teste, handler } = criarAppDeTeste()
    const limit = vi.fn().mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true })
    const ambiente = { LIMITE_SAUDE: { limit } }

    expect((await teste.request('/api/saude/prova', {}, ambiente)).status).toBe(429)
    expect(handler).not.toHaveBeenCalled()
    expect((await teste.request('/api/saude/prova', {}, ambiente)).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(limit).toHaveBeenCalledTimes(2)
    expect(limit.mock.calls[0]).toEqual(limit.mock.calls[1])
  })

  it.each(['ausente', 'recusando', 'com erro'])('preserva rotas fora da saúde com binding %s', async (estado) => {
    const { teste, handler } = criarAppDeTeste()
    const limit = vi.fn(() => { throw new Error('Não deveria chamar o binding') })
    const ambiente = estado === 'ausente' ? {}
      : { LIMITE_SAUDE: { limit: estado === 'recusando' ? vi.fn().mockResolvedValue({ success: false }) : limit } }

    const resposta = await teste.request('/api/fora', {}, ambiente)
    expect(resposta.status).toBe(200)
    expect(await resposta.text()).toBe('handler de teste')
    expect(handler).toHaveBeenCalledTimes(1)
    for (const caminho of ['/api/inexistente', '/api/saudefora']) {
      const inexistente = await app.request(caminho, {}, ambiente)
      expect(inexistente.status).toBe(401)
      expect(await inexistente.json()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' },
      })
      expect(inexistente.headers.get('Retry-After')).toBeNull()
    }
    expect(limit).not.toHaveBeenCalled()
    if (ambiente.LIMITE_SAUDE) expect(ambiente.LIMITE_SAUDE.limit).not.toHaveBeenCalled()
  })

  it.each(['POST', 'HEAD'])('também protege o método %s no grupo de saúde', async (method) => {
    const limit = vi.fn().mockResolvedValue({ success: false })
    const resposta = await app.request('/api/saude', { method }, { LIMITE_SAUDE: { limit } })
    expect(resposta.status).toBe(429)
    expect(resposta.headers.get('Retry-After')).toBe('60')
    expect(limit).toHaveBeenCalledTimes(1)
  })

  it('consulta o binding uma única vez antes de responder à saúde', async () => {
    const limit = vi.fn().mockResolvedValue({ success: true })
    const resposta = await app.request('/api/saude', {
      headers: { 'CF-Connecting-IP': '192.0.2.1' },
    }, { LIMITE_SAUDE: { limit } })

    expect(limit).toHaveBeenCalledExactlyOnceWith({ key: 'saude:192.0.2.1' })
    expect(resposta.status).toBe(200)
    expect(await resposta.json()).toMatchObject({ ok: true })
  })
})
