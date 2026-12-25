import { Hono } from 'hono'
import type { Indicador } from '../../indicadores/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { obterPainelClientes } from './painel-clientes.ts'
import { calcularIndicadores, obterPainelFinanceiro } from './servico.ts'

export type VariaveisRotasGestao = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoGestaoComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export function criarRotasGestao(dependencias: {
  executarTransacaoLeitura: ExecutorTransacaoGestaoComEnv
  indicadores: readonly Indicador[]
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasGestao }>()

  // Papel mínimo: equipe. Filtra por papelMinimo de cada indicador e pelos blocos ligados do espaço (GES.1).
  rotas.get('/', exigirPapel('equipe'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const periodo = c.req.query('periodo')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await calcularIndicadores(executar, contexto, {
        periodo,
        indicadores: dependencias.indicadores,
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
      return c.json(resultado.dados, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/indicadores',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível calcular os indicadores no momento.' } },
        500,
      )
    }
  })

  return rotas
}

export function criarRotasPainel(dependencias: {
  executarTransacaoLeitura: ExecutorTransacaoGestaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasGestao }>()

  // Papel mínimo: dono. Painel financeiro em visão caixa (GES.2, PR-07 e PR-11).
  rotas.get('/financeiro', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const periodo = c.req.query('periodo')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await obterPainelFinanceiro(executar, contexto, {
        periodo,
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
      return c.json(resultado.dados, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/painel/financeiro',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar o painel financeiro no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Painel de clientes, com sinais de afastamento e de pagamento (GES.3).
  rotas.get('/clientes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await obterPainelClientes(executar, contexto, { agora: dependencias.agora })
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/painel/clientes',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo: extrairCodigoErroBanco(erro),
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar o painel no momento.' } },
        500,
      )
    }
  })

  return rotas
}
