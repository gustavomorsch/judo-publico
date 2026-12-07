import { Hono, type MiddlewareHandler } from 'hono'
import { declararMiddleware } from './autorizacao.ts'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { EspacoDoUsuario } from '../blocos/nucleo/index.ts'
import { esquemaConfirmarExclusao } from '../lib/dados-titular.ts'
import { apagarTitular, ErroPedidoTitular, exportarTitular, listarPedidosTitular, previaTitular } from './dados-titular.ts'
import type { ExecutorTransacaoApp } from './app.ts'
import type { Bindings } from './bindings.ts'
import type { ContextoSessao } from './transacao.ts'

type AmbienteTitular = { Bindings: Bindings; Variables: { contexto: ContextoSessao; espacoAtivo: EspacoDoUsuario } }

// Tratar no próprio handler preserva a identidade dos middlewares declarados ao montar a subapp.
function tratarErroTitular(handler: MiddlewareHandler<AmbienteTitular>): MiddlewareHandler<AmbienteTitular> {
  return async (c, next) => {
    try { return await handler(c, next) } catch (erro) {
      if (erro instanceof ErroPedidoTitular) return c.json({ error: { code: erro.code, message: erro.message } }, erro.status)
      return c.json({ error: { code: 'SERVICO_INDISPONIVEL', message: 'Não foi possível concluir o pedido. Tente de novo.' } }, 503)
    }
  }
}

export function criarRotasDadosTitular({ executarTransacao }: { executarTransacao: ExecutorTransacaoApp }) {
  const app = new Hono<AmbienteTitular>()
  app.use('*', declararMiddleware<AmbienteTitular>(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.get('contexto').papel !== 'dono') return c.json({ error: { code: 'FORBIDDEN', message: 'Ação restrita ao dono.' } }, 403)
    await next()
  }))
  app.get('/pedidos', tratarErroTitular(async (c) => {
    const pagina = z.coerce.number().int().min(0).max(100000).safeParse(c.req.query('pagina') ?? 0)
    if (!pagina.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Página inválida.' } }, 400)
    const contexto = c.get('contexto')
    return c.json(await executarTransacao(c.env, contexto, (tx) => listarPedidosTitular(tx, contexto, pagina.data)))
  }))
  app.use('/:id/*', declararMiddleware<AmbienteTitular>(async (c, next) => {
    if (!z.uuid().safeParse(c.req.param('id')).success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Cadastro inválido.' } }, 400)
    await next()
  }))
  app.get('/:id', tratarErroTitular(async (c) => {
    if (!z.uuid().safeParse(c.req.param('id')).success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Cadastro inválido.' } }, 400)
    const contexto = c.get('contexto')
    return c.json(await executarTransacao(c.env, contexto, (tx) => previaTitular(tx, contexto, c.req.param('id')!)))
  }))
  app.post('/:id/exportar', tratarErroTitular(async (c) => {
    const contexto = c.get('contexto')
    return c.json(await executarTransacao(c.env, contexto, (tx) => exportarTitular(tx, contexto, c.req.param('id')!, c.get('espacoAtivo').blocosLigados ?? [])))
  }))
  app.post('/:id/apagar', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: { code: 'VALIDATION_FAILED', message: 'Confirmação inválida.' } }, 413) }), tratarErroTitular(async (c) => {
    const entrada = esquemaConfirmarExclusao.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Digite o nome exatamente como aparece no cadastro.' } }, 400)
    const contexto = c.get('contexto')
    return c.json(await executarTransacao(c.env, contexto, (tx) => apagarTitular(tx, contexto, c.req.param('id')!, entrada.data.nome)))
  }))
  return app
}
