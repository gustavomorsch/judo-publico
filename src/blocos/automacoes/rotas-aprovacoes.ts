import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { esquemaDecisaoAprovacoes, esquemaResultadoAprovacoes } from '../../lib/aprovacoes.ts'
import { receitasDoAmbiente } from '../../receitas/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { decidirAprovacoes, listarAprovacoesNoBanco, resultadoAprovacoesNoBanco } from './aprovacoes.ts'
import type { ExecutorTransacaoAutomacoesComEnv, VariaveisRotasAutomacoes } from './rotas.ts'

export function criarRotasAprovacoes(dependencias: {
  executarTransacao: ExecutorTransacaoAutomacoesComEnv
  executarTransacaoLeitura: ExecutorTransacaoAutomacoesComEnv
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }>()
  const semCache: MiddlewareHandler<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }> = async (c, next) => { c.header('Cache-Control', 'no-store'); await next() }
  const limite = bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Escolha até 20 mensagens.' } }, 413) })
  rotas.onError((erro, c) => {
    console.error(JSON.stringify({ rota: '/api/automacoes/aprovacoes', codigo: extrairCodigoErroBanco(erro), espacoId: c.get('contexto')?.espacoId }))
    return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível consultar ou decidir as aprovações.' } }, 500)
  })
  rotas.get('/aprovacoes', semCache, exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    return c.json(await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
      listarAprovacoesNoBanco(tx, contexto, receitasDoAmbiente(c.env?.AMBIENTE))))
  })
  rotas.post('/aprovacoes', semCache, exigirPapel('dono'), limite, async (c) => {
    const entrada = esquemaDecisaoAprovacoes.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Escolha até 20 mensagens vistas na tela. Atualize as prévias antes de aprovar.' } }, 400)
    const contexto = c.get('contexto')
    return c.json(await decidirAprovacoes((fn) => dependencias.executarTransacao(c.env, contexto, fn), entrada.data, contexto))
  })
  rotas.post('/aprovacoes/resultado', semCache, exigirPapel('dono'), limite, async (c) => {
    const entrada = esquemaResultadoAprovacoes.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Escolha até 20 mensagens.' } }, 400)
    const contexto = c.get('contexto')
    return c.json(await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) => resultadoAprovacoesNoBanco(tx, contexto, entrada.data.ids)))
  })
  return rotas
}
