import { Hono } from 'hono'
import type { Bindings } from '../../servidor/bindings.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { listarRegistroNoBanco } from './registro.ts'
import type { ExecutorTransacaoAutomacoesComEnv, VariaveisRotasAutomacoes } from './rotas.ts'

export function criarRotasRegistroAutomacoes(dependencias: {
  executarTransacao: ExecutorTransacaoAutomacoesComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }>()
  rotas.get('/registro', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  }, exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    try {
      const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) =>
        listarRegistroNoBanco(tx, contexto, c.req.query(), { ambiente: c.env?.AMBIENTE, agora: dependencias.agora?.() }))
      if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      return c.json(resultado.dados)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/automacoes/registro', codigo: extrairCodigoErroBanco(erro), espacoId: contexto.espacoId }))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar o registro de automações.' } }, 500)
    }
  })
  return rotas
}
