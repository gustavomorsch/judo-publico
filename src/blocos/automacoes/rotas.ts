import { Hono } from 'hono'
import type { ResumoEnvioFalhasRotinasDto } from '../../lib/automacoes.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  exigirPapel,
  type RotinaAgendada,
} from '../nucleo/index.ts'
import {
  listarRotinasEspaco,
  listarRotinasOperador,
  reenfileirarTarefaComoOperador,
} from './servico.ts'

export type VariaveisRotasAutomacoes = {
  contexto: ContextoSessao
}

export type VariaveisRotasRahzRotinas = {
  sessao: { usuario: { id: string } }
}

export type ExecutorTransacaoAutomacoesComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoUsuarioAutomacoesComEnv = <T>(
  env: Bindings | undefined,
  usuarioId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorResumoFalhasRotinasComEnv = (
  env: Bindings | undefined,
  opcoes: { agora: Date; simulacao?: boolean },
) => Promise<ResumoEnvioFalhasRotinasDto>

export function criarRotasAutomacoes(dependencias: {
  executarTransacaoLeitura: ExecutorTransacaoAutomacoesComEnv
  rotinas: ReadonlyArray<RotinaAgendada>
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }>()
  const agora = dependencias.agora ?? (() => new Date())

  // Papel mínimo: dono. Somente leitura das rotinas do espaço ativo (AUT.1).
  rotas.get('/rotinas', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await listarRotinasEspaco(executar, contexto, {
        rotinas: dependencias.rotinas,
        agora: agora(),
      })
      return c.json(resultado, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/automacoes/rotinas',
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as automações no momento.' } },
        500,
      )
    }
  })

  return rotas
}

export function criarRotasRahzRotinas(dependencias: {
  executarTransacaoUsuario: ExecutorTransacaoUsuarioAutomacoesComEnv
  executarResumoFalhasRotinas: ExecutorResumoFalhasRotinasComEnv
  rotinas: ReadonlyArray<RotinaAgendada>
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasRahzRotinas }>()
  const agora = dependencias.agora ?? (() => new Date())

  // Operador global da Rahz (autorizado pelo middleware criarAutorizarRota e conferido no banco por privado.e_operador_rahz()).
  rotas.get('/', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    try {
      const resultado = await listarRotinasOperador(
        (usuarioId, fn) => dependencias.executarTransacaoUsuario(c.env, usuarioId, fn),
        sessao.usuario.id,
        { rotinas: dependencias.rotinas, agora: agora() },
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/rahz/rotinas',
          usuarioId: sessao.usuario.id,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as rotinas no momento.' } },
        500,
      )
    }
  })

  rotas.post('/tarefas/:id/tentar-novamente', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')
    const tarefaId = c.req.param('id')

    try {
      const resultado = await reenfileirarTarefaComoOperador(
        (usuarioId, fn) => dependencias.executarTransacaoUsuario(c.env, usuarioId, fn),
        sessao.usuario.id,
        tarefaId,
        { agora: agora() },
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/rahz/rotinas/tarefas/:id/tentar-novamente',
          usuarioId: sessao.usuario.id,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível reenfileirar a tarefa no momento.' } },
        500,
      )
    }
  })

  rotas.post('/resumo-diario', async (c) => {
    c.header('Cache-Control', 'no-store')
    const sessao = c.get('sessao')

    try {
      const resumo = await dependencias.executarResumoFalhasRotinas(c.env, {
        agora: agora(),
        simulacao: c.env?.AMBIENTE !== 'producao',
      })
      return c.json({ resumo }, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/rahz/rotinas/resumo-diario',
          usuarioId: sessao.usuario.id,
          codigo,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível disparar o resumo diário no momento.' } },
        500,
      )
    }
  })

  return rotas
}
