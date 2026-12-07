import * as Sentry from '@sentry/react'
import {
  normalizarCaminhoRota,
  sanitizarEventoSentry,
  sanitizarValorExcecao,
  type EventoSentryGenerico,
} from '@/lib/sanitizar-sentry'

export interface OpcoesSentryCliente {
  dsn: string
  release: string
  environment: string
}

export interface ContextoErroWeb {
  codigo?: string
  rota?: string
  espacoId?: string
  usuarioId?: string
}

let inicializado = false

export function inicializarSentryCliente(opcoes: OpcoesSentryCliente): void {
  if (inicializado || !opcoes.dsn.trim()) return

  Sentry.init({
    dsn: opcoes.dsn.trim(),
    release: opcoes.release,
    environment: opcoes.environment,
    // Somente Error Monitoring: sem tracing, sem replay, sem breadcrumbs de DOM/console/fetch e sem PII.
    defaultIntegrations: false,
    integrations: [
      Sentry.eventFiltersIntegration(),
      Sentry.functionToStringIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
    ],
    beforeBreadcrumb: () => null,
    beforeSend: (evento) => sanitizarEventoSentry(evento as unknown as EventoSentryGenerico) as typeof evento | null,
  })
  inicializado = true
}

export function capturarErroSentryCliente(erroSeguro: Error, contexto: ContextoErroWeb = {}): void {
  if (!inicializado) return

  Sentry.withScope((scope) => {
    scope.setTag('origem', 'web')
    if (contexto.codigo) scope.setTag('codigo', sanitizarValorExcecao(contexto.codigo))
    if (contexto.rota) scope.setTag('rota', normalizarCaminhoRota(contexto.rota))
    if (contexto.espacoId) scope.setTag('espaco_id', contexto.espacoId)
    if (contexto.usuarioId) {
      scope.setTag('usuario_id', contexto.usuarioId)
      scope.setUser({ id: contexto.usuarioId })
    }
    Sentry.captureException(erroSeguro)
  })
}
