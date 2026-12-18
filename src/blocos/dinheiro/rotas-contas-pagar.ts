import { zValidator } from '@hono/zod-validator'
import { Hono, type MiddlewareHandler } from 'hono'
import { declararMiddleware } from '../../servidor/autorizacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import type { ExecutorTransacaoDinheiroComEnv, ExecutorTransacaoSistemaDinheiroComEnv, VariaveisRotasDinheiro } from './rotas.ts'
import { alterarRecorrenciaConta, criarContaPagar, esquemaCriarContaPagar, esquemaDemoContas, esquemaIdConta, esquemaListaContas, esquemaPagarConta, esquemaRecorrenciaConta, gerarContasPagarNoBanco, listarContasPagar, pagarConta } from './contas-pagar.ts'

type Ambiente = { Bindings: Bindings; Variables: VariaveisRotasDinheiro }
const somenteDono: MiddlewareHandler<Ambiente> = async (c, next) => {
  c.header('Cache-Control', 'no-store')
  return exigirPapel('dono')(c, next)
}
const invalidos = (r: { success: boolean }, c: import('hono').Context) => {
  if (!r.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Verifique os campos informados.' } }, 400)
}
type Deps = { executarTransacao: ExecutorTransacaoDinheiroComEnv; agora?: () => Date }
export function criarRotasContasPagar(deps: Deps) {
  const rotas = new Hono<Ambiente>()
  rotas.onError((_erro, c) => c.json({ error: { code: 'INTERNAL', message: 'Não foi possível concluir a operação.' } }, 500))
  const executar = (env: Bindings) => <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => deps.executarTransacao(env, ctx, fn)
  rotas.get('/', somenteDono, zValidator('query', esquemaListaContas, invalidos), async (c) => {
    const query = c.req.valid('query')
    return c.json(await listarContasPagar(executar(c.env), c.get('contexto'), {
      pagina: query.pagina,
      escopo: query.escopo,
      agora: deps.agora?.(),
    }))
  })
  rotas.post('/', somenteDono, zValidator('json', esquemaCriarContaPagar, invalidos), async (c) => {
    const r = await criarContaPagar(executar(c.env), c.get('contexto'), c.req.valid('json'))
    return r.ok ? c.json({ conta: r.dados }, 201) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  rotas.patch('/:id/recorrencia', somenteDono, zValidator('param', esquemaIdConta, invalidos), zValidator('json', esquemaRecorrenciaConta, invalidos), async (c) => {
    const r = await alterarRecorrenciaConta(executar(c.env), c.get('contexto'), c.req.valid('param').id, c.req.valid('json').recorrente)
    return r.ok ? c.json(r.dados) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  rotas.post('/:id/pagamentos', somenteDono, zValidator('param', esquemaIdConta, invalidos), zValidator('json', esquemaPagarConta, invalidos), async (c) => {
    const r = await pagarConta(executar(c.env), c.get('contexto'), c.req.valid('param').id, c.req.valid('json'))
    return r.ok ? c.json({ pagamento: r.dados }, 201) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  return rotas
}
export function criarRotasDemoContasPagar(deps: Deps & { executarTransacaoSistema: ExecutorTransacaoSistemaDinheiroComEnv; agora?: () => Date }) {
  const rotas = new Hono<Ambiente>()
  rotas.use('*', declararMiddleware<Ambiente>(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (!['desenvolvimento', 'teste'].includes(c.env?.AMBIENTE ?? '')) return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    return next()
  }))
  rotas.post('/gerar', somenteDono, zValidator('json', esquemaDemoContas, invalidos), async (c) => {
    const r = await deps.executarTransacaoSistema(c.env, c.get('contexto').espacoId, (tx) => gerarContasPagarNoBanco(tx, c.get('contexto').espacoId, { agora: deps.agora?.(), dataReferencia: c.req.valid('json').data }))
    return c.json(r)
  })
  rotas.route('/', criarRotasContasPagar(deps))
  return rotas
}
