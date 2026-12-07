import * as Sentry from '@sentry/cloudflare'
import { executarDisparoAgendado, resolverGatilhoDoCron } from './agendador.ts'
import app from './app.ts'
import type { Bindings } from './bindings.ts'
import { capturarErroWorker, criarOpcoesSentryWorker } from './sentry-worker.ts'

export interface ControladorAgendado {
  cron: string
  scheduledTime: number
}

export interface ContextoExecucaoWorker {
  waitUntil(promessa: Promise<unknown>): void
  passThroughOnException?: () => void
}

export function ehRotaSaudeSemSentry(request: Request): boolean {
  if (request.method.toUpperCase() !== 'GET') return false
  try {
    return new URL(request.url).pathname === '/api/saude'
  } catch {
    return false
  }
}

interface HandlerWorkerCompat {
  fetch(request: Request, env: Bindings, ctx?: ContextoExecucaoWorker): Response | Promise<Response>
  scheduled(controller: ControladorAgendado, env: Bindings, ctx: ContextoExecucaoWorker): void
}

const handlerBase: HandlerWorkerCompat = {
  fetch(request: Request, env: Bindings, ctx?: ContextoExecucaoWorker): Response | Promise<Response> {
    return app.fetch(request, env, ctx as Parameters<typeof app.fetch>[2])
  },
  scheduled(controller: ControladorAgendado, env: Bindings, ctx: ContextoExecucaoWorker): void {
    const gatilho = resolverGatilhoDoCron(controller.cron)
    const agora =
      Number.isFinite(controller.scheduledTime) && controller.scheduledTime > 0
        ? new Date(controller.scheduledTime)
        : new Date()

    ctx.waitUntil(
      executarDisparoAgendado(env, {
        gatilho,
        agora,
        reportarErro: (erro, contexto) => {
          capturarErroWorker(erro, contexto)
        },
      }).catch((erro) => {
        console.error(JSON.stringify({ rota: 'agendador', codigo: 'FALHA_DISPARO' }))
        capturarErroWorker(erro, {
          origem: 'agendador',
          codigo: 'FALHA_DISPARO',
          gatilho,
        })
      }),
    )
  },
}

const handlerComSentry = Sentry.withSentry<Bindings>(
  (env) => criarOpcoesSentryWorker(env),
  handlerBase as unknown as Parameters<typeof Sentry.withSentry<Bindings>>[1],
) as unknown as HandlerWorkerCompat

export default {
  fetch(request: Request, env: Bindings, ctx?: ContextoExecucaoWorker): Response | Promise<Response> {
    // /api/saude responde sem banco e sem chamada síncrona ao Sentry (critério 3 da FUN.11).
    if (ehRotaSaudeSemSentry(request) || !env?.SENTRY_DSN?.trim()) {
      return handlerBase.fetch(request, env, ctx)
    }
    return handlerComSentry.fetch(request, env, ctx)
  },
  scheduled(controller: ControladorAgendado, env: Bindings, ctx: ContextoExecucaoWorker): void {
    if (!env?.SENTRY_DSN?.trim()) {
      handlerBase.scheduled(controller, env, ctx)
      return
    }
    handlerComSentry.scheduled(controller, env, ctx)
  },
}
