import { useState, useSyncExternalStore } from 'react'
import { Link } from '@tanstack/react-router'
import { CheckCircle2, Copy, Download, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  detectarPlataformaInstalacao,
  MENSAGEM_APP_JA_INSTALADO,
  MENSAGEM_IOS_OUTRO_NAVEGADOR,
} from '@/lib/instalar-app'
import type { EspacoUsuario } from './espacos-api'
import {
  IlustracaoAdicionarTelaInicialIos,
  IlustracaoCompartilharIos,
  IlustracaoConfirmarAdicionarIos,
} from './ilustracoes-instalar'
import {
  assinarEstadoInstalacaoPwa,
  consumirPromptInstalacaoPwa,
  obterEstadoInstalacaoPwa,
} from './instalacao-pwa'

async function copiarTextoSeguro(texto: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(texto)
      return true
    } catch {
      // Tenta alternativa abaixo quando o navegador bloqueia a API assíncrona.
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const campo = document.createElement('textarea')
    campo.value = texto
    campo.setAttribute('readonly', '')
    campo.style.position = 'fixed'
    campo.style.opacity = '0'
    document.body.appendChild(campo)
    campo.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(campo)
    return ok
  } catch {
    return false
  }
}

export default function TelaInstalarApp({ espaco }: { espaco: EspacoUsuario }) {
  const estadoPwa = useSyncExternalStore(
    assinarEstadoInstalacaoPwa,
    obterEstadoInstalacaoPwa,
    obterEstadoInstalacaoPwa,
  )

  const [instalando, setInstalando] = useState(false)
  const [resultadoPrompt, setResultadoPrompt] = useState<'aceito' | 'recusado' | 'erro' | null>(null)
  const [statusCopia, setStatusCopia] = useState<'copiado' | 'erro' | null>(null)

  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0
  const enderecoInstalacao =
    typeof window !== 'undefined' ? `${window.location.origin}/instalar` : '/instalar'

  const plataforma = detectarPlataformaInstalacao({
    userAgent,
    maxTouchPoints,
    standalone: estadoPwa.standalone,
    temPromptInstalacao: estadoPwa.temPromptInstalacao,
  })

  async function aoClicarInstalar() {
    const evento = consumirPromptInstalacaoPwa()
    if (!evento) {
      setResultadoPrompt('recusado')
      return
    }
    setInstalando(true)
    setResultadoPrompt(null)
    try {
      await evento.prompt()
      const escolha = await evento.userChoice
      setResultadoPrompt(escolha.outcome === 'accepted' ? 'aceito' : 'recusado')
    } catch {
      setResultadoPrompt('erro')
    } finally {
      setInstalando(false)
    }
  }

  async function aoCopiarEndereco() {
    const ok = await copiarTextoSeguro(enderecoInstalacao)
    setStatusCopia(ok ? 'copiado' : 'erro')
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">Instalar o app</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">{espaco.nome}</p>
      </div>

      {plataforma === 'standalone' ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex min-w-0 flex-col gap-3 pt-6">
            <div className="flex min-w-0 items-start gap-2">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
                {MENSAGEM_APP_JA_INSTALADO}
              </h2>
            </div>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Você já abriu o Rahz Escola pelo ícone da tela inicial em tela cheia.
            </p>
            <div>
              <Link
                to="/hoje"
                className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
              >
                Voltar para Hoje
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : plataforma === 'android-prompt' ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
            <div className="flex min-w-0 items-start gap-2">
              <Smartphone aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
                Coloque o app na tela inicial
              </h2>
            </div>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Toque no botão abaixo para instalar o Rahz Escola. Depois de instalar, abra pelo ícone na tela inicial para usar em tela cheia, mesmo sem sinal.
            </p>
            <div>
              <Button
                type="button"
                className="min-h-11 w-full sm:w-auto"
                disabled={instalando}
                onClick={() => void aoClicarInstalar()}
              >
                <Download aria-hidden="true" className="size-4" />
                {instalando ? 'Instalando...' : 'Instalar'}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : plataforma === 'ios-safari' ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
            <h2 className="text-base font-semibold text-foreground wrap-anywhere">
              Siga estes 3 passos no Safari
            </h2>
            <ol aria-label="Passos para instalar no Safari" className="flex min-w-0 flex-col gap-5">
              <li className="flex min-w-0 flex-col gap-2">
                <p className="text-sm font-medium text-foreground wrap-anywhere">
                  1. Toque em Compartilhar na barra inferior do Safari.
                </p>
                <IlustracaoCompartilharIos />
              </li>
              <li className="flex min-w-0 flex-col gap-2">
                <p className="text-sm font-medium text-foreground wrap-anywhere">
                  2. Role a lista e toque em &quot;Adicionar à Tela de Início&quot;.
                </p>
                <IlustracaoAdicionarTelaInicialIos />
              </li>
              <li className="flex min-w-0 flex-col gap-2">
                <p className="text-sm font-medium text-foreground wrap-anywhere">
                  3. Toque em &quot;Adicionar&quot; no canto superior direito e abra o app pelo novo ícone.
                </p>
                <IlustracaoConfirmarAdicionarIos />
              </li>
            </ol>
          </CardContent>
        </Card>
      ) : plataforma === 'ios-outro-navegador' ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
            <h2 className="text-base font-semibold text-foreground wrap-anywhere">
              {MENSAGEM_IOS_OUTRO_NAVEGADOR}
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              No iPhone, somente o Safari permite colocar o app na tela inicial. Copie o endereço abaixo e abra no Safari.
            </p>
            <div className="rounded-md border border-border bg-secondary/50 px-3 py-2 text-sm text-foreground break-all">
              {enderecoInstalacao}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void aoCopiarEndereco()}
              >
                <Copy aria-hidden="true" className="size-4" />
                Copiar endereço
              </Button>
            </div>
            {statusCopia === 'copiado' ? (
              <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
                Endereço copiado. Agora cole na barra do Safari.
              </p>
            ) : statusCopia === 'erro' ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                Não foi possível copiar automaticamente. Selecione o endereço acima para copiar.
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            {resultadoPrompt === 'aceito' || estadoPwa.instaladoNestaSessao ? (
              <div role="status" className="flex min-w-0 flex-col gap-2">
                <h2 className="text-base font-semibold text-foreground wrap-anywhere">
                  Instalação iniciada
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Quando terminar, feche o navegador e abra o Rahz Escola pelo ícone na tela inicial.
                </p>
              </div>
            ) : resultadoPrompt === 'erro' ? (
              <div role="alert" className="flex min-w-0 flex-col gap-2">
                <h2 className="text-base font-semibold text-destructive wrap-anywhere">
                  Não foi possível iniciar a instalação automática
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Abra o menu do navegador e toque em &quot;Instalar app&quot; ou &quot;Adicionar à tela inicial&quot;.
                </p>
              </div>
            ) : plataforma === 'android-sem-prompt' ? (
              <>
                <h2 className="text-base font-semibold text-foreground wrap-anywhere">
                  Instale pelo menu do navegador
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Toque no menu no canto superior direito do navegador e escolha &quot;Instalar app&quot; ou &quot;Adicionar à tela inicial&quot;. Se o app já estiver instalado, basta abrir pelo ícone na tela inicial.
                </p>
              </>
            ) : (
              <>
                <h2 className="text-base font-semibold text-foreground wrap-anywhere">
                  Abra no celular para instalar
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Acesse este endereço no Chrome (Android) ou no Safari (iPhone) para colocar o Rahz Escola na tela inicial, ou use a opção de instalar do seu navegador.
                </p>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {plataforma !== 'standalone' ? (
        <div>
          <Link
            to="/hoje"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Voltar para Hoje
          </Link>
        </div>
      ) : null}
    </div>
  )
}
