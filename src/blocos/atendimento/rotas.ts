import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { listarContatosRecebidos } from './servico.ts'
import { esquemaListarContatosRecebidos } from './validacao.ts'

export type ExecutorTransacaoAtendimentoComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

type VariaveisRotasAtendimento = {
  contexto: ContextoSessao
}

export function criarRotasAtendimento(dependencias: {
  executarTransacaoLeitura: ExecutorTransacaoAtendimentoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAtendimento }>()

  // Papel mínimo: dono (dono e rahz). Consulta paginada para conferir contatos recebidos pelo WhatsApp (ATD.1).
  rotas.get('/contatos', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')

    const queryBruta: Record<string, string> = {}
    for (const chave of ['pagina', 'limite', 'situacao', 'tipo'] as const) {
      const valor = c.req.query(chave)
      if (valor !== undefined) queryBruta[chave] = valor
    }

    const validado = esquemaListarContatosRecebidos.safeParse(queryBruta)
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: validado.error.issues[0]?.message || 'Parâmetros de consulta inválidos.',
          },
        },
        400,
      )
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacaoLeitura(c.env, ctx, fn)

    try {
      const resultado = await listarContatosRecebidos(executar, contexto, validado.data, {
        agora: dependencias.agora,
      })
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      console.error(
        JSON.stringify({
          rota: '/api/atendimento/contatos',
          codigo: extrairCodigoErroBanco(erro),
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar os contatos recebidos.' } },
        500,
      )
    }
  })

  return rotas
}
