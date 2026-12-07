import { Component, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  CODIGO_ERRO_SANITIZADO,
  normalizarCaminhoRota,
  sanitizarTipoExcecao,
  sanitizarValorExcecao,
} from '@/lib/sanitizar-sentry'
import type { ContextoErroWeb } from './sentry-cliente'

const LIMITE_FILA_INICIAL = 10

interface ItemFilaErro {
  erro: Error
  contexto: ContextoErroWeb
}

type CapturadorAtivo = (erro: Error, contexto: ContextoErroWeb) => void

let capturadorAtivo: CapturadorAtivo | null = null
let ouvintesRegistrados = false
const filaInicial: ItemFilaErro[] = []
const errosWebCapturados = new WeakSet<object>()

export function resolverAmbienteWeb(env?: { VITE_AMBIENTE?: string; MODE?: string }): string {
  const fonte = env ?? (import.meta.env as { VITE_AMBIENTE?: string; MODE?: string })
  const explicito = fonte.VITE_AMBIENTE?.trim().toLowerCase()
  if (explicito === 'producao' || explicito === 'teste' || explicito === 'desenvolvimento') {
    return explicito
  }
  return fonte.MODE === 'production' ? 'producao' : 'desenvolvimento'
}

export function criarErroWebSeguro(erro: unknown, codigoFallback = CODIGO_ERRO_SANITIZADO): Error {
  const mensagemOriginal = erro instanceof Error ? erro.message : undefined
  const valorPermitido =
    mensagemOriginal && sanitizarValorExcecao(mensagemOriginal) !== CODIGO_ERRO_SANITIZADO
      ? sanitizarValorExcecao(mensagemOriginal)
      : sanitizarValorExcecao(codigoFallback)

  const seguro = new Error(valorPermitido)
  if (erro instanceof Error) {
    seguro.name = sanitizarTipoExcecao(erro.name)
  }
  if (erro instanceof Error && erro.stack) {
    seguro.stack = erro.stack
  }
  return seguro
}

export function definirCapturadorWebParaTeste(capturador: CapturadorAtivo | null): void {
  capturadorAtivo = capturador
  filaInicial.length = 0
}

export function capturarErroWeb(erro: unknown, contexto: ContextoErroWeb = {}): boolean {
  if (typeof erro === 'object' && erro !== null) {
    if (errosWebCapturados.has(erro)) return false
    errosWebCapturados.add(erro)
  }

  const rotaAtual =
    contexto.rota ??
    (typeof window !== 'undefined' ? normalizarCaminhoRota(window.location.pathname) : '/')
  const contextoLimpo: ContextoErroWeb = {
    ...contexto,
    rota: normalizarCaminhoRota(rotaAtual),
  }
  const erroSeguro = criarErroWebSeguro(erro, contexto.codigo)

  if (capturadorAtivo) {
    capturadorAtivo(erroSeguro, contextoLimpo)
    return true
  }

  if (filaInicial.length < LIMITE_FILA_INICIAL) {
    filaInicial.push({ erro: erroSeguro, contexto: contextoLimpo })
  }
  return true
}

function drenarFilaInicial(): void {
  if (!capturadorAtivo) return
  while (filaInicial.length > 0) {
    const item = filaInicial.shift()
    if (item) capturadorAtivo(item.erro, item.contexto)
  }
}

export function iniciarMonitoramentoWeb(opcoes?: {
  dsn?: string
  environment?: string
  release?: string
}): boolean {
  const env = import.meta.env as { VITE_SENTRY_DSN?: string; VITE_AMBIENTE?: string; MODE?: string }
  const dsn = (opcoes?.dsn ?? env.VITE_SENTRY_DSN ?? '').trim()
  if (!dsn) return false

  if (typeof window !== 'undefined' && !ouvintesRegistrados) {
    ouvintesRegistrados = true
    window.addEventListener('error', (evento) => {
      capturarErroWeb(evento.error ?? new Error(CODIGO_ERRO_SANITIZADO), {
        codigo: 'ERRO_NAO_TRATADO_WEB',
      })
    })
    window.addEventListener('unhandledrejection', (evento) => {
      capturarErroWeb(evento.reason ?? new Error(CODIGO_ERRO_SANITIZADO), {
        codigo: 'PROMESSA_REJEITADA_WEB',
      })
    })
  }

  const environment = opcoes?.environment ?? resolverAmbienteWeb(env)
  const release = opcoes?.release ?? __COMMIT__

  // Carregamento assíncrono em chunk separado para preservar o teto inicial de 200 KB gzip;
  // erros ocorridos antes do carregamento ficam na fila inicial e são enviados logo após o init.
  void import('./sentry-cliente')
    .then((modulo) => {
      modulo.inicializarSentryCliente({ dsn, release, environment })
      capturadorAtivo = modulo.capturarErroSentryCliente
      drenarFilaInicial()
    })
    .catch(() => {
      // Ausência de rede ou falha ao carregar monitoramento nunca derruba o app.
    })

  return true
}

interface PropsBarreiraErro {
  children: ReactNode
}

interface EstadoBarreiraErro {
  comErro: boolean
}

export class BarreiraErroWeb extends Component<PropsBarreiraErro, EstadoBarreiraErro> {
  override state: EstadoBarreiraErro = { comErro: false }

  static getDerivedStateFromError(): EstadoBarreiraErro {
    return { comErro: true }
  }

  override componentDidCatch(erro: Error): void {
    capturarErroWeb(erro, { codigo: 'ERRO_RENDERIZACAO_WEB' })
  }

  override render(): ReactNode {
    if (!this.state.comErro) {
      return this.props.children
    }

    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl items-center p-4">
        <Card className="w-full">
          <CardContent className="flex flex-col gap-3 pt-6">
            <h1 className="text-xl font-semibold">Algo deu errado</h1>
            <p className="text-sm text-muted-foreground">
              Ocorreu um erro inesperado nesta tela. Você pode recarregar para continuar.
            </p>
            <div>
              <Button
                type="button"
                onClick={() => {
                  if (typeof window !== 'undefined') window.location.reload()
                }}
              >
                Recarregar
              </Button>
            </div>
          </CardContent>
        </Card>
      </main>
    )
  }
}
