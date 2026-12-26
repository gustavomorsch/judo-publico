import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { obterResumoCampanhaAvaliacoesNoBanco } from './campanha.ts'
import {
  criarPedidoAvaliacao,
  definirConfiguracaoReputacao,
  listarAvaliacoesNoBanco,
  obterConfiguracaoReputacaoNoBanco,
} from './servico.ts'

export type VariaveisRotasReputacao = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoReputacaoComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export function criarRotasReputacao(dependencias: {
  executarTransacao: ExecutorTransacaoReputacaoComEnv
  executarTransacaoLeitura: ExecutorTransacaoReputacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasReputacao }>()

  // Papel mínimo: dono (dono e rahz). Equipe recebe 403 e RLS devolve zero linhas.
  rotas.get('/avaliacoes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const dados = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
        listarAvaliacoesNoBanco(tx, contexto),
      )
      return c.json(dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/reputacao/avaliacoes',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as avaliações no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono (dono e rahz). Resumo da campanha de avaliações (REP.4).
  rotas.get('/campanha', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const dados = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
        obterResumoCampanhaAvaliacoesNoBanco(tx, contexto),
      )
      return c.json(dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/reputacao/campanha',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a campanha de avaliações no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono (dono e rahz). Gera pedido e link pessoal (finalidade 'avaliacao').
  rotas.post('/pedidos', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const corpo = await c.req.json().catch(() => null)
    if (!corpo || typeof corpo !== 'object') {
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Corpo da requisição inválido.' } },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await criarPedidoAvaliacao(executar, contexto, corpo, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json(
          {
            error: {
              code: resultado.code,
              message: resultado.message,
              ...(resultado.details ? { details: resultado.details } : {}),
            },
          },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 201)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/reputacao/pedidos',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível criar o pedido de avaliação no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono (dono e rahz). Mostra apelido e endereço do Google configurados.
  rotas.get('/configuracao', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const dados = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
        obterConfiguracaoReputacaoNoBanco(tx, contexto.espacoId),
      )
      return c.json(dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/reputacao/configuracao',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar a configuração no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: rahz. Revalidado novamente na função SQL privado.definir_config_reputacao_espaco.
  rotas.patch('/configuracao', exigirPapel('rahz'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const corpo = await c.req.json().catch(() => null)
    if (!corpo || typeof corpo !== 'object') {
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Corpo da requisição inválido.' } },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)

    try {
      const resultado = await definirConfiguracaoReputacao(executar, contexto, corpo)
      if (!resultado.ok) {
        return c.json(
          {
            error: {
              code: resultado.code,
              message: resultado.message,
              ...(resultado.details ? { details: resultado.details } : {}),
            },
          },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/reputacao/configuracao',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível atualizar a configuração no momento.' } },
        500,
      )
    }
  })

  return rotas
}
