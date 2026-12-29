import { Hono } from 'hono'
import { z } from 'zod'
import { exigirPapel, type EspacoDoUsuario } from '../blocos/nucleo/index.ts'
import {
  LIMITE_MAXIMO_PENDENTES,
  LIMITE_PADRAO_PENDENTES,
  PAGINA_MAXIMA_PENDENTES,
} from '../lib/pendentes.ts'
import { extrairCodigoErroBanco } from '../servidor/banco.ts'
import type { Bindings } from '../servidor/bindings.ts'
import type { ContextoErroWorker } from '../servidor/sentry-worker.ts'
import type { ContextoSessao, TransacaoNodePg } from '../servidor/transacao.ts'
import {
  FONTES_PENDENTES_PRODUCAO,
  listarPendentesAgregados,
  resolverPendenteAgregado,
  type FontePendentes,
} from './index.ts'

export type ExecutorTransacaoPendentesComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

type VariaveisRotasPendentes = {
  contexto: ContextoSessao
  espacoAtivo: EspacoDoUsuario
}

const esquemaQueryListarPendentes = z
  .object({
    pagina: z.coerce.number().int().min(0).max(PAGINA_MAXIMA_PENDENTES).default(0),
    limite: z.coerce
      .number()
      .int()
      .min(1)
      .max(LIMITE_MAXIMO_PENDENTES)
      .default(LIMITE_PADRAO_PENDENTES),
  })
  .strict()

const esquemaCorpoResolverPendente = z
  .object({
    vistoAte: z.iso.datetime('Data de referência inválida.'),
  })
  .strict()

const PADRAO_FONTE = /^[a-z0-9_-]{1,40}$/
const PADRAO_ITEM_ID = /^[A-Za-z0-9:_-]{1,120}$/

export function criarRotasPendentes(dependencias: {
  executarTransacao: ExecutorTransacaoPendentesComEnv
  executarTransacaoLeitura: ExecutorTransacaoPendentesComEnv
  fontes?: readonly FontePendentes[]
  agora?: () => Date
  capturarErro?: (erro: unknown, contexto: ContextoErroWorker) => void
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasPendentes }>()
  const fontes = dependencias.fontes ?? FONTES_PENDENTES_PRODUCAO
  const agora = dependencias.agora ?? (() => new Date())

  // Papel mínimo: dono (dono e rahz leem; equipe recebe 403).
  rotas.get('/', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')

    const queryBruta: Record<string, string> = {}
    for (const chave of ['pagina', 'limite'] as const) {
      const valor = c.req.query(chave)
      if (valor !== undefined) queryBruta[chave] = valor
    }

    const validado = esquemaQueryListarPendentes.safeParse(queryBruta)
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

    try {
      const resultado = await dependencias.executarTransacaoLeitura(c.env, contexto, (tx) =>
        listarPendentesAgregados({
          tx,
          contexto,
          espaco: espacoAtivo,
          agora: agora(),
          pagina: validado.data.pagina,
          limite: validado.data.limite,
          fontes,
          aoFalharFonte: (fonte, erro) => {
            const codigo = extrairCodigoErroBanco(erro)
            console.error(
              JSON.stringify({
                rota: '/api/pendentes',
                fonte: fonte.id,
                bloco: fonte.bloco,
                codigo,
                espacoId: contexto.espacoId,
                usuarioId: contexto.usuarioId,
              }),
            )
            dependencias.capturarErro?.(erro, {
              origem: 'http',
              codigo,
              rota: '/api/pendentes',
              espacoId: contexto.espacoId,
              usuarioId: contexto.usuarioId,
            })
          },
        }),
      )
      return c.json(resultado, 200)
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/pendentes',
          codigo,
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      dependencias.capturarErro?.(erro, {
        origem: 'http',
        codigo,
        rota: '/api/pendentes',
        espacoId: contexto.espacoId,
        usuarioId: contexto.usuarioId,
      })
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar os pendentes.' } },
        500,
      )
    }
  })

  // Somente o dono resolve pendentes; Rahz e equipe recebem 403. Telefone nunca entra na URL.
  rotas.post('/:fonte/:id/resolver', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const espacoAtivo = c.get('espacoAtivo')

    if (contexto.papel !== 'dono') {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Apenas o dono pode marcar um pendente como resolvido.' } },
        403,
      )
    }

    const fonteId = c.req.param('fonte')
    const itemId = c.req.param('id')
    if (!PADRAO_FONTE.test(fonteId) || !PADRAO_ITEM_ID.test(itemId)) {
      return c.json(
        { error: { code: 'NOT_FOUND', message: 'Item pendente não encontrado.' } },
        404,
      )
    }

    const corpoBruto = await c.req.json().catch(() => null)
    const validado = esquemaCorpoResolverPendente.safeParse(corpoBruto)
    if (!validado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: validado.error.issues[0]?.message || 'Informe a data de referência vista na tela.',
          },
        },
        400,
      )
    }

    try {
      const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) =>
        resolverPendenteAgregado({
          tx,
          contexto,
          espaco: espacoAtivo,
          agora: agora(),
          fontes,
          fonteId,
          itemId,
          vistoAte: new Date(validado.data.vistoAte),
        }),
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message } },
          resultado.status,
        )
      }
      return c.json(
        {
          resolvido: true as const,
          jaResolvido: resultado.jaResolvido,
          ...(resultado.temMaisRecente ? { temMaisRecente: true } : {}),
        },
        200,
      )
    } catch (erro) {
      const codigo = extrairCodigoErroBanco(erro)
      console.error(
        JSON.stringify({
          rota: '/api/pendentes/:fonte/:id/resolver',
          fonte: fonteId,
          codigo,
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
        }),
      )
      dependencias.capturarErro?.(erro, {
        origem: 'http',
        codigo,
        rota: '/api/pendentes/:fonte/:id/resolver',
        espacoId: contexto.espacoId,
        usuarioId: contexto.usuarioId,
      })
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível resolver este pendente agora.' } },
        500,
      )
    }
  })

  return rotas
}
