import { useState } from 'react'
import { AlertTriangle, CheckCircle2, CloudUpload, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useFila } from './contexto-fila'

function formatarHoraEnvio(momentoMs: number): string {
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(momentoMs))
}

export function formatarTextoPrincipalFila(pendentesEspaco: number, ultimoEnvioEm: number | null): string {
  const sufixoHora = ultimoEnvioEm !== null ? ` · último envio ${formatarHoraEnvio(ultimoEnvioEm)}` : ''
  if (pendentesEspaco === 0) {
    return `Tudo enviado${sufixoHora}`
  }
  const rotulo = pendentesEspaco === 1 ? '1 item esperando envio' : `${pendentesEspaco} itens esperando envio`
  return `${rotulo}${sufixoHora}`
}

export function IndicadorFilaRodape({ ativo }: { ativo: boolean }) {
  const { resumo, itensEspaco, enviando, enviarAgora, descartarRecusados } = useFila()
  const [mostrarRecusados, setMostrarRecusados] = useState(false)

  if (!ativo) return null

  const textoPrincipal = formatarTextoPrincipalFila(resumo.pendentesEspaco, resumo.ultimoEnvioEm)
  const itensRecusados = itensEspaco.filter((item) => item.situacao === 'recusado')

  return (
    <footer
      aria-label="Situação da fila de envio"
      className="sticky bottom-0 z-20 mt-auto border-t border-border bg-background/95 py-3 backdrop-blur"
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            {resumo.pendentesEspaco > 0 ? (
              <CloudUpload aria-hidden="true" className="size-4 shrink-0 text-warning" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-success" />
            )}
            <span className="min-w-0 break-words font-medium text-foreground">{textoPrincipal}</span>
          </div>
          {resumo.pendentesEspaco > 0 ? (
            <Button
              variant="outline"
              className="min-h-11 shrink-0"
              disabled={enviando}
              onClick={() => void enviarAgora()}
            >
              <RefreshCw aria-hidden="true" className={enviando ? 'size-4 animate-spin' : 'size-4'} />
              {enviando ? 'Enviando...' : 'Enviar agora'}
            </Button>
          ) : null}
        </div>

        {resumo.temItemMaisDe24h ? (
          <p role="alert" className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-warning" />
            <span>Há item parado há mais de 24 horas sem envio.</span>
          </p>
        ) : null}

        {resumo.pendentesOutroEspaco > 0 ? (
          <p className="rounded-md bg-secondary px-3 py-2 text-xs text-secondary-foreground">
            {resumo.pendentesOutroEspaco === 1
              ? 'Há 1 item de outro espaço esperando envio. Troque de espaço para enviar.'
              : `Há ${resumo.pendentesOutroEspaco} itens de outro espaço esperando envio. Troque de espaço para enviar.`}
          </p>
        ) : null}

        {resumo.recusadosEspaco > 0 ? (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {resumo.recusadosEspaco === 1
                  ? '1 item recusado pelo servidor.'
                  : `${resumo.recusadosEspaco} itens recusados pelo servidor.`}
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setMostrarRecusados((v) => !v)}
                >
                  {mostrarRecusados ? 'Ocultar detalhes' : 'Ver detalhes'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 border-destructive/50 text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    setMostrarRecusados(false)
                    void descartarRecusados()
                  }}
                >
                  Descartar recusados
                </Button>
              </div>
            </div>
            {mostrarRecusados ? (
              <ul className="flex flex-col gap-1 border-t border-destructive/20 pt-2">
                {itensRecusados.map((item) => (
                  <li key={item.id} className="break-words">
                    {item.mensagemRecusa ?? 'Item não pôde ser registrado.'}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </footer>
  )
}
