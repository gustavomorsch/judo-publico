import { zValidator } from '@hono/zod-validator'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { esquemaCriarObservacao, esquemaPaginaObservacoes } from '../../lib/observacoes.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { criarObservacao, listarObservacoes } from './observacoes.ts'
import type { ExecutorTransacaoComEnv, VariaveisRotasPessoas } from './rotas.ts'

const parametro = z.object({ id: z.uuid() })
const parametroItem = parametro.extend({ observacaoId: z.uuid() })
const semCache: MiddlewareHandler = async (c, next) => { c.header('Cache-Control', 'no-store'); await next() }

function validarEntrada(resultado: { success: true } | { success: false; error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; code: string; message: string }> } }, c: Context) {
  if (resultado.success) return undefined
  const details: Record<string, string[]> = {}
  const mensagens: Record<string, string> = {
    texto: 'Escreva a observação.', saude: 'Informe se a observação é sobre saúde.',
    pagina: 'Informe uma página válida.', corpo: 'Envie somente os campos previstos.',
  }
  for (const issue of resultado.error.issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const mensagem = campo === 'texto' && issue.code !== 'invalid_type'
      ? issue.message : mensagens[campo] ?? 'Informe um identificador válido.'
    details[campo] = [...(details[campo] ?? []), mensagem]
  }
  return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Verifique os dados informados.', details } }, 400)
}

export function criarRotasObservacoes(executarTransacao: ExecutorTransacaoComEnv) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPessoas }>()
  rotas.get('/:id/observacoes', semCache, exigirPapel('equipe'), zValidator('param', parametro, validarEntrada), zValidator('query', esquemaPaginaObservacoes, validarEntrada), async (c) => {
    const contexto = c.get('contexto')
    try {
      const resultado = await listarObservacoes((ctx, fn) => executarTransacao(c.env, ctx, fn), contexto, c.req.valid('param').id, c.req.valid('query').pagina)
      if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      return c.json(resultado.dados)
    } catch (erro) {
      console.error(JSON.stringify({ codigo: extrairCodigoErroBanco(erro), espacoId: contexto.espacoId, usuarioId: contexto.usuarioId }))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar as observações. Tente de novo.' } }, 500)
    }
  })
  rotas.post('/:id/observacoes', semCache, exigirPapel('equipe'), zValidator('param', parametro, validarEntrada), zValidator('json', esquemaCriarObservacao, validarEntrada), async (c) => {
    const contexto = c.get('contexto')
    try {
      const resultado = await criarObservacao((ctx, fn) => executarTransacao(c.env, ctx, fn), contexto, c.req.valid('param').id, c.req.valid('json'))
      if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message, details: resultado.details } }, resultado.status)
      return c.json(resultado.dados, 201)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      if (codigo === '23503') return c.json({ error: { code: 'NOT_FOUND', message: 'Cadastro ou compromisso não encontrado neste espaço.' } }, 404)
      console.error(JSON.stringify({ codigo, espacoId: contexto.espacoId, usuarioId: contexto.usuarioId }))
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar a observação. Tente de novo.' } }, 500)
    }
  })
  rotas.on(['PATCH', 'PUT', 'DELETE'], '/:id/observacoes/:observacaoId', semCache, exigirPapel('equipe'), zValidator('param', parametroItem, validarEntrada), (c) => {
    c.header('Allow', 'GET, POST')
    return c.json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Observações não podem ser editadas ou apagadas. Escreva uma correção.' } }, 405)
  })
  return rotas
}
