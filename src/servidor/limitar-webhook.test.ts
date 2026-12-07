import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import type { Bindings } from './bindings.ts'
import { limitarWebhook } from './limitar-webhook.ts'

function criarAppComLimite(handler: () => Response | Promise<Response>) {
  const app = new Hono<{ Bindings: Bindings }>()
  app.use('/webhooks/*', limitarWebhook)
  app.post('/webhooks/:origem', () => handler())
  return app
}

describe('middleware limitarWebhook (FUN.9)', () => {
  it('permite 60 chamadas do mesmo IP e recusa a 61a com 429, Retry-After: 60 e sem chamar o handler', async () => {
    const contagens = new Map<string, number>()
    const limit = vi.fn(async ({ key }: { key: string }) => {
      const proximo = (contagens.get(key) ?? 0) + 1
      contagens.set(key, proximo)
      return { success: proximo <= 60 }
    })
    const handler = vi.fn(() => Response.json({ ok: true }, { status: 200 }))
    const app = criarAppComLimite(handler)
    const env: Bindings = { AMBIENTE: 'producao', LIMITE_WEBHOOK: { limit } }

    for (let i = 1; i <= 60; i += 1) {
      const resp = await app.request(
        '/webhooks/teste',
        { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.10' } },
        env,
      )
      expect(resp.status).toBe(200)
    }

    const resp61 = await app.request(
      '/webhooks/teste',
      { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.10' } },
      env,
    )
    expect(resp61.status).toBe(429)
    expect(resp61.headers.get('retry-after')).toBe('60')
    expect(resp61.headers.get('cache-control')).toBe('no-store')
    expect(await resp61.json()).toEqual({
      error: { code: 'RATE_LIMITED', message: 'Muitas chamadas. Tente novamente em instantes.' },
    })
    expect(handler).toHaveBeenCalledTimes(60)

    // Outro IP continua liberado e X-Forwarded-For não substitui CF-Connecting-IP.
    const outroIp = await app.request(
      '/webhooks/teste',
      {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.11',
          'X-Forwarded-For': '198.51.100.10',
        },
      },
      env,
    )
    expect(outroIp.status).toBe(200)
    expect(limit).toHaveBeenLastCalledWith({ key: 'webhook:198.51.100.11' })
  })

  it('sem CF-Connecting-IP usa local apenas em desenvolvimento/teste e recusa 400 em produção ou sem AMBIENTE', async () => {
    const limit = vi.fn(async () => ({ success: true }))
    const handler = vi.fn(() => Response.json({ ok: true }, { status: 200 }))
    const app = criarAppComLimite(handler)

    for (const ambiente of ['desenvolvimento', 'teste']) {
      const resp = await app.request(
        '/webhooks/teste',
        { method: 'POST' },
        { AMBIENTE: ambiente, LIMITE_WEBHOOK: { limit } },
      )
      expect(resp.status).toBe(200)
      expect(limit).toHaveBeenLastCalledWith({ key: 'webhook:local' })
    }

    for (const ambiente of ['producao', undefined, '']) {
      const resp = await app.request(
        '/webhooks/teste',
        { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.99' } },
        { AMBIENTE: ambiente, LIMITE_WEBHOOK: { limit } },
      )
      expect(resp.status).toBe(400)
      expect(resp.headers.get('cache-control')).toBe('no-store')
    }
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('falha fechada com 503 quando LIMITE_WEBHOOK está ausente ou lança erro, sem chamar o handler', async () => {
    const handler = vi.fn(() => Response.json({ ok: true }, { status: 200 }))
    const app = criarAppComLimite(handler)

    const semBinding = await app.request(
      '/webhooks/teste',
      { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      { AMBIENTE: 'teste' },
    )
    expect(semBinding.status).toBe(503)
    expect(semBinding.headers.get('cache-control')).toBe('no-store')

    const comErro = await app.request(
      '/webhooks/teste',
      { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      {
        AMBIENTE: 'teste',
        LIMITE_WEBHOOK: {
          limit: async () => {
            throw new Error('falha simulada')
          },
        },
      },
    )
    expect(comErro.status).toBe(503)
    expect(handler).not.toHaveBeenCalled()
  })
})
