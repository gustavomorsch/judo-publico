import { Hono } from 'hono'
import { z } from 'zod'
import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  listarRespostasSaidaPessoaNoBanco,
  prepararPesquisasSaidaNoBanco,
} from './pesquisa-saida.ts'

export type ExecutorTransacaoRetencao = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ExecutorTransacaoSistemaRetencao = <T>(
  env: Bindings | undefined,
  espacoId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

interface DependenciasRotasRetencao {
  executarTransacaoLeitura: ExecutorTransacaoRetencao
  agora?: () => Date
}

interface DependenciasRotasDemoRetencao {
  executarTransacaoSistema: ExecutorTransacaoSistemaRetencao
  agora?: () => Date
}

type VariaveisRetencao = {
  contexto: ContextoSessao
}

const esquemaPreparoDemoPesquisas = z
  .object({
    data: z
      .string()
      .trim()
      .refine((v) => ehDataIsoValida(v), 'Informe uma data válida no formato AAAA-MM-DD.')
      .optional(),
  })
  .strict()

export function criarRotasRetencao(dependencias: DependenciasRotasRetencao) {
  const agora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRetencao }>()

  // Papel mínimo: dono (CLASSIFICACAO_ROTAS + RLS de respostas_saida).
  rotas.get('/pessoas/:pessoaId/respostas-saida', async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const pessoaId = c.req.param('pessoaId')
    try {
      const resultado = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
        listarRespostasSaidaPessoaNoBanco(tx, contexto, pessoaId, { agora }),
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
          rota: '/api/retencao/pessoas/:pessoaId/respostas-saida',
          codigo,
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as respostas de saída.' } },
        500,
      )
    }
  })

  return rotas
}

export function criarRotasDemoRetencao(dependencias: DependenciasRotasDemoRetencao) {
  const agora = dependencias.agora ?? (() => new Date())
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRetencao }>()

  // Papel mínimo: dono, somente desenvolvimento e teste.
  rotas.post('/pesquisas-saida', async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const corpoBruto = await c.req.json().catch(() => ({}))
    const validado = esquemaPreparoDemoPesquisas.safeParse(corpoBruto ?? {})
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
          },
        },
        400,
      )
    }

    try {
      const origemUrl = new URL(c.req.url).origin
      const resumo = await dependencias.executarTransacaoSistema(c.env, contexto.espacoId, (tx) =>
        prepararPesquisasSaidaNoBanco(tx, contexto.espacoId, {
          agora: agora(),
          dataReferencia: validado.data.data,
          origemUrl,
        }),
      )
      return c.json({ pesquisas: resumo }, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/demo/retencao/pesquisas-saida',
          codigo,
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível preparar as pesquisas de saída.' } },
        500,
      )
    }
  })

  return rotas
}
