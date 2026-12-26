import { Hono, type MiddlewareHandler } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { ajustarReceitaPacoteNoBanco, listarReceitasPacoteNoBanco } from './receitas-pacote.ts'
import type { ExecutorTransacaoAutomacoesComEnv, VariaveisRotasAutomacoes } from './rotas.ts'

export function criarRotasReceitas(dependencias: { executarTransacao: ExecutorTransacaoAutomacoesComEnv }) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }>()
  const semCache: MiddlewareHandler<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }> = async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  }
  rotas.onError((erro, c) => {
    console.error(JSON.stringify({ rota: '/api/automacoes/receitas', codigo: extrairCodigoErroBanco(erro), espacoId: c.get('contexto')?.espacoId }))
    return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar ou salvar as receitas no momento.' } }, 500)
  })
  rotas.get('/receitas', semCache, exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) => listarReceitasPacoteNoBanco(tx, contexto))
    if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
    return c.json(resultado.dados)
  })
  rotas.patch('/receitas/:chave', semCache, exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const entrada: unknown = await c.req.json().catch(() => null)
    const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) =>
      ajustarReceitaPacoteNoBanco(tx, contexto, c.req.param('chave'), entrada))
    if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message, campos: resultado.campos } }, resultado.status)
    return c.json(resultado.dados)
  })
  return rotas
}
