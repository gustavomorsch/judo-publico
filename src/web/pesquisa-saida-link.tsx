import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  LIMITE_COMENTARIO_PESQUISA_SAIDA,
  MENSAGEM_PESQUISA_JA_RESPONDIDA,
  type ConteudoPesquisaSaidaLinkDto,
  type MotivoPesquisaSaida,
} from '@/lib/pesquisa-saida'

type EstadoEnvio =
  | { tipo: 'formulario' }
  | { tipo: 'enviando' }
  | { tipo: 'enviada' }
  | { tipo: 'ja_respondida' }

interface ErroApiPesquisa {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

const CLASSE_TEXTAREA =
  'min-h-28 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function TelaPesquisaSaidaLink({
  token,
  conteudo,
  aoLinkInvalido,
}: {
  token: string
  conteudo: ConteudoPesquisaSaidaLinkDto
  aoLinkInvalido: () => void
}) {
  const [estado, setEstado] = useState<EstadoEnvio>(() =>
    conteudo.jaRespondida ? { tipo: 'ja_respondida' } : { tipo: 'formulario' },
  )
  const [motivoSelecionado, setMotivoSelecionado] = useState<MotivoPesquisaSaida | ''>('')
  const [comentario, setComentario] = useState('')
  const [erroMotivo, setErroMotivo] = useState<string | null>(null)
  const [erroComentario, setErroComentario] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)

  const primeiroMotivoRef = useRef<HTMLInputElement | null>(null)
  const comentarioRef = useRef<HTMLTextAreaElement | null>(null)
  const focoPendenteRef = useRef<'motivo' | 'comentario' | null>(null)

  useEffect(() => {
    if (estado.tipo !== 'formulario' || !focoPendenteRef.current) return
    const alvo = focoPendenteRef.current
    focoPendenteRef.current = null
    if (alvo === 'motivo') {
      primeiroMotivoRef.current?.focus()
    } else {
      comentarioRef.current?.focus()
    }
  }, [estado.tipo])

  if (estado.tipo === 'ja_respondida') {
    return (
      <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
        <p className="text-sm font-medium text-muted-foreground">{conteudo.escola}</p>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex min-w-0 flex-col gap-2 pt-6">
            <h1 className="text-2xl font-semibold text-foreground">
              {MENSAGEM_PESQUISA_JA_RESPONDIDA}
            </h1>
            <p className="text-sm text-muted-foreground">
              Agradecemos por compartilhar seu retorno com a {conteudo.escola}.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (estado.tipo === 'enviada') {
    return (
      <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
        <p className="text-sm font-medium text-muted-foreground">{conteudo.escola}</p>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex min-w-0 flex-col gap-2 pt-6">
            <h1 className="text-2xl font-semibold text-foreground">
              Obrigado pela sua resposta
            </h1>
            <p className="text-sm text-muted-foreground">
              Seu retorno foi registrado e ajuda a {conteudo.escola} a melhorar cada vez mais.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (conteudo.motivos.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
        <p className="text-sm font-medium text-muted-foreground">{conteudo.escola}</p>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <h1 className="text-2xl font-semibold text-foreground">
              Por que {conteudo.primeiroNome} saiu?
            </h1>
            <p className="text-sm text-muted-foreground">
              Nenhuma opção de resposta disponível no momento.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (estado.tipo === 'enviando') return

    setErroMotivo(null)
    setErroComentario(null)
    setErroGeral(null)

    if (!motivoSelecionado) {
      setErroMotivo('Escolha o motivo da saída.')
      primeiroMotivoRef.current?.focus()
      return
    }

    const comentarioLimpo = comentario.trim()
    if (comentarioLimpo.length > LIMITE_COMENTARIO_PESQUISA_SAIDA) {
      setErroComentario(
        `O comentário pode ter no máximo ${LIMITE_COMENTARIO_PESQUISA_SAIDA} caracteres.`,
      )
      comentarioRef.current?.focus()
      return
    }

    setEstado({ tipo: 'enviando' })
    try {
      const resposta = await fetch('/api/publico/pesquisa-saida', {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          motivo: motivoSelecionado,
          ...(comentarioLimpo ? { comentario: comentarioLimpo } : {}),
        }),
      })

      if (resposta.status === 404) {
        aoLinkInvalido()
        return
      }
      if (resposta.status === 409) {
        setEstado({ tipo: 'ja_respondida' })
        return
      }
      if (resposta.status === 429) {
        setErroGeral('Muitas tentativas. Aguarde um minuto e tente novamente.')
        setEstado({ tipo: 'formulario' })
        return
      }
      if (resposta.status === 400) {
        let corpo: ErroApiPesquisa | null = null
        try {
          corpo = (await resposta.json()) as ErroApiPesquisa
        } catch {
          corpo = null
        }
        const detalheMotivo = corpo?.error?.details?.motivo?.[0] ?? null
        const detalheComentario = corpo?.error?.details?.comentario?.[0] ?? null
        if (detalheMotivo) {
          setErroMotivo(detalheMotivo)
          focoPendenteRef.current = 'motivo'
        } else if (detalheComentario) {
          setErroComentario(detalheComentario)
          focoPendenteRef.current = 'comentario'
        } else {
          setErroGeral(corpo?.error?.message || 'Verifique os dados informados.')
        }
        setEstado({ tipo: 'formulario' })
        return
      }
      if (!resposta.ok) {
        setErroGeral('Não foi possível registrar sua resposta agora. Tente de novo.')
        setEstado({ tipo: 'formulario' })
        return
      }

      setEstado({ tipo: 'enviada' })
    } catch {
      setErroGeral('Sem conexão. Confira o sinal e tente novamente.')
      setEstado({ tipo: 'formulario' })
    }
  }

  const enviando = estado.tipo === 'enviando'

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-muted-foreground">{conteudo.escola}</p>
        <h1 className="text-2xl font-semibold text-foreground">
          Por que {conteudo.primeiroNome} saiu?
        </h1>
        <p className="text-sm text-muted-foreground">
          Sua resposta leva menos de um minuto e ajuda a melhorar o acompanhamento das famílias.
        </p>
      </div>

      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="pt-6">
          <form
            aria-label="Pesquisa de saída"
            className="flex min-w-0 flex-col gap-5"
            onSubmit={aoEnviar}
            noValidate
          >
            <fieldset className="flex min-w-0 flex-col gap-2" disabled={enviando}>
              <legend className="mb-1 text-sm font-semibold text-foreground">
                Escolha o principal motivo
              </legend>
              {conteudo.motivos.map((opcao, indice) => {
                const selecionada = motivoSelecionado === opcao.chave
                return (
                  <label
                    key={opcao.chave}
                    className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-md border px-3 py-2.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring ${
                      selecionada
                        ? 'border-primary bg-primary/5 font-medium text-foreground'
                        : 'border-border bg-background text-foreground hover:bg-muted/40'
                    }`}
                  >
                    <input
                      ref={indice === 0 ? primeiroMotivoRef : undefined}
                      type="radio"
                      name="motivo"
                      value={opcao.chave}
                      checked={selecionada}
                      onChange={() => {
                        setMotivoSelecionado(opcao.chave)
                        setErroMotivo(null)
                      }}
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 wrap-anywhere">{opcao.rotulo}</span>
                  </label>
                )
              })}
              {erroMotivo ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erroMotivo}
                </p>
              ) : null}
            </fieldset>

            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Label htmlFor="pesquisa-saida-comentario">Comentário (opcional)</Label>
                <span className="text-xs text-muted-foreground">
                  {comentario.length}/{LIMITE_COMENTARIO_PESQUISA_SAIDA}
                </span>
              </div>
              <textarea
                ref={comentarioRef}
                id="pesquisa-saida-comentario"
                className={CLASSE_TEXTAREA}
                maxLength={LIMITE_COMENTARIO_PESQUISA_SAIDA}
                disabled={enviando}
                value={comentario}
                onChange={(e) => {
                  setComentario(e.target.value)
                  if (erroComentario) setErroComentario(null)
                }}
                placeholder="Se quiser, conte um pouco mais sobre sua experiência."
              />
              {erroComentario ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erroComentario}
                </p>
              ) : null}
            </div>

            {erroGeral ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erroGeral}
              </p>
            ) : null}

            <div>
              <Button type="submit" className="min-h-11 w-full sm:w-auto" disabled={enviando}>
                {enviando ? 'Enviando...' : 'Enviar resposta'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
