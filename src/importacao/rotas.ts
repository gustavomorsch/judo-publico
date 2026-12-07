import { gravarImportacao, ErroGravacaoImportacao } from './gravar.ts'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { listarGruposImportacao } from '../blocos/agenda/index.ts'
import { listarNiveisImportacao } from '../blocos/niveis/index.ts'
import { exigirPapel } from '../blocos/nucleo/index.ts'
import { consultarContatosImportacao } from '../blocos/pessoas/index.ts'
import { esquemaGravarImportacao, esquemaLoteImportacao } from '../lib/importacao.ts'
import { normalizarTelefoneE164 } from '../lib/telefone.ts'
import type { Bindings } from '../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'

export function criarRotasImportacao(dependencias: {
  executarTransacao: <T>(env: Bindings | undefined, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => Promise<T>
}) {
  const app = new Hono<{ Bindings: Bindings; Variables: { contexto: ContextoSessao } }>()
  const referencias = async (tx: TransacaoNodePg, espacoId: string) => ({
    grupos: await listarGruposImportacao(tx, espacoId), niveis: await listarNiveisImportacao(tx, espacoId),
  })
  // Papel mínimo dono, incluindo Rahz no suporte já validado por obterContexto.
  app.get('/referencias', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    return c.json(await dependencias.executarTransacao(c.env, contexto, (tx) => referencias(tx, contexto.espacoId)))
  })
  // O arquivo nunca chega ao Worker. Cada pedido revalida até 10 linhas, sem persistir a prévia.
  app.post('/previa', exigirPapel('dono'), bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ error: { code: 'VALIDATION_FAILED', message: 'Envie até 10 linhas por consulta, no máximo 128 KiB.' } }, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store')
    const entrada = esquemaLoteImportacao.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Dados de importação inválidos. Confira as colunas e os limites do arquivo.' } }, 400)
    const contexto = c.get('contexto')
    const linhas = entrada.data.linhas
    const telefones = [...new Set(linhas.flatMap((l) => { const t = normalizarTelefoneE164(l.telefone); return t ? [t] : [] }))]
    const existentes = await dependencias.executarTransacao(c.env, contexto, (tx) => consultarContatosImportacao(tx, contexto.espacoId, telefones))
    return c.json({ existentes })
  })
  app.post('/gravar', exigirPapel('dono'), bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: { code: 'VALIDATION_FAILED', message: 'Envie até 50 linhas por lote.' } }, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store')
    const entrada = esquemaGravarImportacao.safeParse(await c.req.json().catch(() => null))
    if (!entrada.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Confira os campos e envie até 50 linhas por lote.' } }, 400)
    const contexto = c.get('contexto')
    if (entrada.data.espacoId !== contexto.espacoId) return c.json({ error: { code: 'ESPACO_DIVERGENTE', message: 'Volte ao espaço em que iniciou a importação.' } }, 409)
    try {
      return c.json(await dependencias.executarTransacao(c.env, contexto, (tx) => gravarImportacao(tx, contexto, entrada.data)))
    } catch (erro) {
      if (erro instanceof ErroGravacaoImportacao) return c.json({ error: { code: 'IMPORTACAO_RECUSADA', message: erro.message } }, erro.status)
      return c.json({ error: { code: 'IMPORTACAO_FALHOU', message: 'Não foi possível gravar este lote. Continue para tentar novamente.' } }, 500)
    }
  })
  return app
}
