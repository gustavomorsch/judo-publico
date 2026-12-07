import { createMiddleware } from 'hono/factory'
import type { Bindings } from './bindings'

export const limitarSaude = createMiddleware<{ Bindings: Bindings }>(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  const ip = c.req.header('CF-Connecting-IP') || 'local'
  let permitido: boolean | undefined
  try {
    permitido = (await c.env?.LIMITE_SAUDE?.limit({ key: `saude:${ip}` }))?.success
  } catch {
    // Falha fechada, sem registrar IP nem detalhes internos do provedor.
    permitido = undefined
  }
  if (permitido === undefined) {
    return c.json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Verificação de saúde indisponível no momento.' } }, 503)
  }
  if (!permitido) {
    c.header('Retry-After', '60')
    return c.json({ error: { code: 'RATE_LIMITED', message: 'Muitas chamadas. Tente novamente em instantes.' } }, 429)
  }
  await next()
})
