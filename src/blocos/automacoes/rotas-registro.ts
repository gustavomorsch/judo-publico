import { sql } from 'drizzle-orm'
import { bodyLimit } from 'hono/body-limit'
import { esquemaReprocessamento, textoImpedimento } from '../../lib/registro-automacoes.ts'
import { Hono } from 'hono'
import type { Bindings } from '../../servidor/bindings.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { listarRegistroNoBanco } from './registro.ts'
import type { ExecutorTransacaoAutomacoesComEnv, VariaveisRotasAutomacoes } from './rotas.ts'

export function criarRotasRegistroAutomacoes(dependencias: {
  executarTransacao: ExecutorTransacaoAutomacoesComEnv
  gravar?: ExecutorTransacaoAutomacoesComEnv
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
  rotas.post('/registro/reprocessar', exigirPapel('dono'), bodyLimit({ maxSize: 512 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    const entrada = esquemaReprocessamento.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Escolha uma falha do registro.' } }, 400)
    const contexto = c.get('contexto')
    try {
      const { id, versao } = entrada.data
      const gravar = dependencias.gravar ?? dependencias.executarTransacao
      const { rows } = await gravar(c.env, contexto, (tx) =>
        tx.execute<{ resposta: string }>(sql`select privado.reprocessar_automacao(${id}::uuid, ${versao}) as resposta`))
      const situacao = rows[0]?.resposta
      if (situacao !== 'AGENDADA') return c.json({ error: { code: 'CONFLICT', message: textoImpedimento(situacao ?? '') } }, 409)
      return c.json({ mensagem: 'A automação voltou para a fila. Vamos conferir as condições antes de continuar.' }, 202)
    } catch (erro) {
      console.error(JSON.stringify({ rota: '/api/automacoes/registro/reprocessar', codigo: extrairCodigoErroBanco(erro), espacoId: contexto.espacoId }))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível reprocessar a automação.' } }, 500)
    }
  })
  return rotas
}
