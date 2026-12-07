import type { MiddlewareHandler } from 'hono'
import type { BlocoId } from '../../pacotes/tipos.ts'
import { blocoLigado } from '../../lib/blocos.ts'
export { blocoLigado } from '../../lib/blocos.ts'

export function exigirBloco(bloco: BlocoId): MiddlewareHandler {
  return async (c, next) => {
    if (!blocoLigado(c.get('espacoAtivo'), bloco)) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    return next()
  }
}
