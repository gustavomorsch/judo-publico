import { createMiddleware } from 'hono/factory'
import type { Bindings } from './bindings.ts'

function ehAmbienteLocalOuTeste(ambiente: string | undefined): boolean {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
}

export function resolverIpLinkPublico(headers: Headers, ambiente: string | undefined): string | null {
  const ip = headers.get('CF-Connecting-IP')?.trim()
  if (ip && ip.length <= 128) return ip
  if (ehAmbienteLocalOuTeste(ambiente)) return 'local'
  return null
}

// Limite aplicado antes do SHA-256 e antes do banco: 30 tentativas por minuto por IP (fail closed).
export const limitarLinkPublico = createMiddleware<{ Bindings: Bindings }>(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')

  const ip = resolverIpLinkPublico(c.req.raw.headers, c.env?.AMBIENTE)
  if (!ip) {
    return c.json(
      { error: { code: 'VALIDATION_FAILED', message: 'Não foi possível identificar a origem do pedido.' } },
      400,
    )
  }

  let permitido: boolean | undefined
  try {
    permitido = (await c.env?.LIMITE_LINK_PUBLICO?.limit({ key: ip }))?.success
  } catch {
    // Falha fechada, sem registrar IP nem detalhes internos do provedor.
    permitido = undefined
  }

  if (permitido === undefined) {
    return c.json(
      { error: { code: 'SERVICE_UNAVAILABLE', message: 'Acesso por link indisponível no momento.' } },
      503,
    )
  }

  if (!permitido) {
    c.header('Retry-After', '60')
    return c.json(
      { error: { code: 'RATE_LIMITED', message: 'Muitas tentativas. Tente novamente em instantes.' } },
      429,
    )
  }

  await next()
})
