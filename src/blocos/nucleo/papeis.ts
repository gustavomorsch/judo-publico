import type { MiddlewareHandler } from 'hono'
import type { PapelMembro } from './esquema.ts'

import { papelAtendeMinimo } from '../../lib/papeis.ts'
export { papelAtendeMinimo } from '../../lib/papeis.ts'

// Só consome o vínculo já validado por obterContexto, sem I/O ou papel vindo do pedido.
export function exigirPapel(papelMinimo: PapelMembro): MiddlewareHandler {
  return async (c, next) => {
    const contexto = c.get('contexto') as { usuarioId?: string; espacoId?: string; papel?: unknown } | undefined
    if (!contexto?.usuarioId || !contexto.espacoId || !papelAtendeMinimo(contexto.papel, papelMinimo)) {
      return c.json({ error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } }, 403)
    }
    return next()
  }
}
