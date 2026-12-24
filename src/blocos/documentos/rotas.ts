import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import {
  criarTermo,
  gerarLinkAceite,
  listarFamiliasPendentes,
  listarTermos,
  publicarVersao,
  situacaoAceitesComFuso,
} from './servico.ts'
import type { EntradaGerarLinkAceite } from './validacao.ts'

export type VariaveisRotasDocumentos = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoDocumentosComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

function registrarErroSemDadoPessoal(rota: string, erro: unknown, contexto: ContextoSessao, registroId?: string): void {
  const registro: Record<string, string> = {
    rota,
    codigo: extrairCodigoErroBanco(erro),
    espacoId: contexto.espacoId,
    usuarioId: contexto.usuarioId,
  }
  if (registroId) registro.registroId = registroId
  console.error(JSON.stringify(registro))
}

export function criarRotasDocumentos(dependencias: {
  executarTransacao: ExecutorTransacaoDocumentosComEnv
  executarTransacaoLeitura?: ExecutorTransacaoDocumentosComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasDocumentos }>()
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
  const obterAgora = dependencias.agora ?? (() => new Date())

  // Papel mínimo: equipe. Termos do espaço ativo com a versão vigente de cada um.
  rotas.get('/termos', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await listarTermos(executar, contexto)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ termos: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/termos', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar os termos no momento.' } }, 500)
    }
  })

  rotas.post('/termos', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    let corpo: unknown
    try { corpo = await c.req.json() } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    try {
      const resultado = await criarTermo((ctx, fn) => dependencias.executarTransacao(c.env, ctx, fn), contexto,
        corpo as Parameters<typeof criarTermo>[2])
      if (!resultado.ok) return c.json({ error: { code: resultado.code, message: resultado.message, details: resultado.details } }, resultado.status)
      return c.json({ termo: resultado.dados }, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/termos', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível criar o termo no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. Publica a próxima versão do termo; quem aceitou só a anterior volta a ficar pendente.
  rotas.post('/termos/:id/versoes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const id = c.req.param('id')
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await publicarVersao(executar, contexto, id, corpo as { texto: string })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ versao: resultado.dados }, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/termos/:id/versoes', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível publicar a versão no momento.' } }, 500)
    }
  })

  // Papel mínimo: equipe. Situação dos termos obrigatórios de uma pessoa (pendente ou aceito na versão vigente).
  rotas.get('/pessoas/:pessoaId/situacao', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await situacaoAceitesComFuso(executar, contexto, c.req.param('pessoaId'))
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ termos: resultado.dados.termos, fuso: resultado.dados.fuso }, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/pessoas/:pessoaId/situacao', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível consultar os termos no momento.' } }, 500)
    }
  })

  // Papel mínimo: dono. Famílias com termos obrigatórios pendentes entre clientes ativos hoje (DOC.3).
  rotas.get('/pendentes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await listarFamiliasPendentes(executar, contexto, { agora: obterAgora(), termoId: c.req.query('termoId') })
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/pendentes', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as pendências no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Gera link pessoal de aceite (30 dias) para o responsável verificado da criança (DOC.3).
  rotas.post('/links-aceite', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const origem = new URL(c.req.url).origin
      const resultado = await gerarLinkAceite(executar, contexto, corpo as EntradaGerarLinkAceite, {
        origem,
        agora: obterAgora(),
      })
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ link: resultado.dados }, 201)
    } catch (erro) {
      registrarErroSemDadoPessoal('/api/documentos/links-aceite', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível gerar o link de aceite no momento.' } },
        500,
      )
    }
  })

  return rotas
}
