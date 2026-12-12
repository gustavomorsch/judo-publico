import { zValidator } from '@hono/zod-validator'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import type { ExecutorTransacaoDinheiroComEnv, VariaveisRotasDinheiro } from './rotas.ts'
import { alterarCategoria, criarCategoria, criarLancamento, esquemaAtivarCategoria, esquemaCriarCategoria, esquemaCriarLancamento, esquemaIdCategoria, esquemaMesLancamentos, obterHojeLancamentos, listarCategorias, listarMovimentos } from './lancamentos.ts'

const somenteDono: MiddlewareHandler<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }> = async (c, next) => {
  c.header('Cache-Control', 'no-store')
  return exigirPapel('dono')(c, next)
}

function base() {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDinheiro }>()
  rotas.onError((_erro, c) => c.json({ error: { code: 'INTERNAL', message: 'Não foi possível concluir a operação.' } }, 500))
  return rotas
}
const invalidos = (resultado: { success: boolean }, c: import('hono').Context) => {
  if (!resultado.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Verifique os campos informados.' } }, 400)
}
export function criarRotasCategorias(deps: { executarTransacao: ExecutorTransacaoDinheiroComEnv; agora?: () => Date }) {
  const rotas = base()
  const executar = (env: Bindings) => <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => deps.executarTransacao(env, ctx, fn)
  rotas.get('/', somenteDono, async (c) => c.json({ categorias: await listarCategorias(executar(c.env), c.get('contexto')), hoje: await obterHojeLancamentos(executar(c.env), c.get('contexto'), deps.agora?.() ?? new Date()) }))
  rotas.post('/', somenteDono, zValidator('json', esquemaCriarCategoria, invalidos), async (c) => {
    const r = await criarCategoria(executar(c.env), c.get('contexto'), c.req.valid('json'))
    return r.ok ? c.json({ categoria: r.dados }, 201) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  rotas.patch('/:id', somenteDono, zValidator('param', esquemaIdCategoria, invalidos), zValidator('json', esquemaAtivarCategoria, invalidos), async (c) => {
    const r = await alterarCategoria(executar(c.env), c.get('contexto'), c.req.valid('param').id, c.req.valid('json'))
    return r.ok ? c.json(r.dados) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  rotas.delete('/:id', somenteDono, zValidator('param', esquemaIdCategoria, invalidos), async (c) => {
    const r = await alterarCategoria(executar(c.env), c.get('contexto'), c.req.valid('param').id, 'excluir')
    return r.ok ? c.json(r.dados) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  return rotas
}
export function criarRotasLancamentos(deps: { executarTransacao: ExecutorTransacaoDinheiroComEnv }) {
  const rotas = base()
  const executar = (env: Bindings) => <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => deps.executarTransacao(env, ctx, fn)
  rotas.get('/', somenteDono, zValidator('query', esquemaMesLancamentos, invalidos), async (c) => {
    const { mes, pagina } = c.req.valid('query')
    return c.json(await listarMovimentos(executar(c.env), c.get('contexto'), mes, pagina))
  })
  rotas.post('/', somenteDono, zValidator('json', esquemaCriarLancamento, invalidos), async (c) => {
    const r = await criarLancamento(executar(c.env), c.get('contexto'), c.req.valid('json'))
    return r.ok ? c.json({ lancamento: r.dados }, 201) : c.json({ error: { code: r.code, message: r.message } }, r.status)
  })
  return rotas
}
