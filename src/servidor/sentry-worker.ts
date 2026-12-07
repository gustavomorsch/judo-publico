import * as Sentry from '@sentry/cloudflare'
import {
  CODIGO_ERRO_SANITIZADO,
  normalizarCaminhoRota,
  sanitizarEventoSentry,
  sanitizarTipoExcecao,
  sanitizarValorExcecao,
  type EventoSentryGenerico,
} from '../lib/sanitizar-sentry.ts'
import type { Bindings } from './bindings.ts'

export interface ContextoErroWorker {
  origem: 'http' | 'agendador' | 'monitoramento'
  codigo: string
  rota?: string
  espacoId?: string
  usuarioId?: string
  tarefaId?: string
  tipoTarefa?: string
  gatilho?: string
  medida?: string
  contaId?: string
  diaUtc?: string
}

const errosJaCapturados = new WeakSet<object>()

export function resolverAmbienteSentry(ambiente: string | undefined): string {
  const limpo = ambiente?.trim().toLowerCase()
  if (limpo === 'producao' || limpo === 'teste' || limpo === 'desenvolvimento') {
    return limpo
  }
  return 'desenvolvimento'
}

export function criarOpcoesSentryWorker(env: Bindings | undefined) {
  const dsn = env?.SENTRY_DSN?.trim()
  if (!dsn) return undefined

  return {
    dsn,
    release: __COMMIT__,
    environment: resolverAmbienteSentry(env?.AMBIENTE),
    sendDefaultPii: false,
    // Somente Error Monitoring: sem tracing, sem replay, sem breadcrumbs livres.
    beforeBreadcrumb: () => null,
    beforeSend: (evento: Sentry.ErrorEvent) =>
      sanitizarEventoSentry(evento as unknown as EventoSentryGenerico) as Sentry.ErrorEvent | null,
  }
}

export function marcarErroComoCapturado(erro: unknown): boolean {
  if (typeof erro === 'object' && erro !== null) {
    if (errosJaCapturados.has(erro)) return false
    errosJaCapturados.add(erro)
  }
  return true
}

export function criarErroSeguroParaSentry(erro: unknown, codigoFallback: string): Error {
  const mensagemOriginal = erro instanceof Error ? erro.message : undefined
  const mensagemPermitida =
    mensagemOriginal && sanitizarValorExcecao(mensagemOriginal) !== CODIGO_ERRO_SANITIZADO
      ? sanitizarValorExcecao(mensagemOriginal)
      : sanitizarValorExcecao(codigoFallback)

  const seguro = new Error(mensagemPermitida)
  if (erro instanceof Error) {
    seguro.name = sanitizarTipoExcecao(erro.name)
  }
  if (erro instanceof Error && erro.stack) {
    seguro.stack = erro.stack
  }
  return seguro
}

export function capturarErroWorker(
  erro: unknown,
  contexto: ContextoErroWorker,
  capturarPersonalizado?: (erroSeguro: Error, contexto: ContextoErroWorker) => void,
): boolean {
  if (!marcarErroComoCapturado(erro)) {
    return false
  }

  const erroSeguro = criarErroSeguroParaSentry(erro, contexto.codigo)
  if (capturarPersonalizado) {
    capturarPersonalizado(erroSeguro, contexto)
    return true
  }

  if (!Sentry.isEnabled()) {
    return false
  }

  Sentry.withScope((scope) => {
    scope.setTag('origem', contexto.origem)
    scope.setTag('codigo', sanitizarValorExcecao(contexto.codigo))
    if (contexto.rota) scope.setTag('rota', normalizarCaminhoRota(contexto.rota))
    if (contexto.espacoId) scope.setTag('espaco_id', contexto.espacoId)
    if (contexto.usuarioId) {
      scope.setTag('usuario_id', contexto.usuarioId)
      scope.setUser({ id: contexto.usuarioId })
    }
    if (contexto.tarefaId) scope.setTag('tarefa_id', contexto.tarefaId)
    if (contexto.tipoTarefa) scope.setTag('tipo_tarefa', contexto.tipoTarefa)
    if (contexto.gatilho) scope.setTag('gatilho', contexto.gatilho)
    if (contexto.medida) scope.setTag('medida', contexto.medida)
    if (contexto.contaId) scope.setTag('conta_id', contexto.contaId)
    if (contexto.diaUtc) scope.setTag('dia_utc', contexto.diaUtc)

    Sentry.captureException(erroSeguro)
  })
  return true
}
