import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { criarTradutorDoEspaco } from '@/lib/dicionario'
import {
  LIMITE_COMENTARIO_AVALIACAO,
  MENSAGEM_AVALIACAO_JA_REGISTRADA,
  NOTA_MAXIMA_AVALIACAO,
  NOTA_MINIMA_AVALIACAO,
  sanitizarCorMarcaPublica,
  sanitizarLogoMarcaPublica,
  type ConteudoAvaliacaoPublicaDto,
  type RespostaEnvioAvaliacaoDto,
} from '@/lib/reputacao'

const NOTAS = [1, 2, 3, 4, 5] as const

type EstadoAvaliacao =
  | { tipo: 'formulario' }
  | { tipo: 'enviando' }
  | { tipo: 'enviada'; urlGoogle: string | null; cliqueToken: string | null }
  | { tipo: 'ja_registrada' }

interface ErroApiAvaliacao {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

const CLASSE_TEXTAREA =
  'min-h-28 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

const CLASSE_LINK_GOOGLE =
  'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-auto'

function CabecalhoMarca({ conteudo }: { conteudo: ConteudoAvaliacaoPublicaDto }) {
  const corMarca = sanitizarCorMarcaPublica(conteudo.marca.corPrincipal)
  const logoSeguro = sanitizarLogoMarcaPublica(conteudo.marca.logo)
  const [logoFalhou, setLogoFalhou] = useState(false)
  const inicial = conteudo.escola.trim().slice(0, 1).toUpperCase() || 'A'

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        aria-hidden="true"
        className={`h-1.5 w-full rounded-full ${corMarca ? '' : 'bg-primary'}`}
        style={corMarca ? { backgroundColor: corMarca } : undefined}
      />
      <div className="flex min-w-0 items-center gap-3">
        {logoSeguro && !logoFalhou ? (
          <img
            src={logoSeguro}
            alt={`Marca de ${conteudo.escola}`}
            className="h-10 w-10 shrink-0 rounded-md border border-border bg-background object-contain p-1"
            onError={() => setLogoFalhou(true)}
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-sm font-semibold text-foreground"
            style={corMarca ? { borderColor: corMarca } : undefined}
          >
            {inicial}
          </span>
        )}
        <p className="min-w-0 text-base font-semibold text-foreground wrap-anywhere">
          {conteudo.escola}
        </p>
      </div>
    </div>
  )
}

export type PropsTelaAvaliacaoPublica =
  | {
      modo: 'pessoal'
      token: string
      conteudo: ConteudoAvaliacaoPublicaDto
      aoIndisponivel: () => void
    }
  | {
      modo: 'geral'
      apelido: string
      conteudo: ConteudoAvaliacaoPublicaDto
      aoIndisponivel: () => void
    }

export function TelaAvaliacaoPublica(props: PropsTelaAvaliacaoPublica) {
  const { conteudo, aoIndisponivel } = props
  const [estado, setEstado] = useState<EstadoAvaliacao>(() =>
    conteudo.jaRespondida ? { tipo: 'ja_registrada' } : { tipo: 'formulario' },
  )
  const [notaSelecionada, setNotaSelecionada] = useState<number | null>(null)
  const [comentario, setComentario] = useState('')
  const [erroNota, setErroNota] = useState<string | null>(null)
  const [erroComentario, setErroComentario] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)

  const primeiraNotaRef = useRef<HTMLInputElement | null>(null)
  const comentarioRef = useRef<HTMLTextAreaElement | null>(null)
  const focoPendenteRef = useRef<'nota' | 'comentario' | null>(null)
  const cliqueGoogleRegistradoRef = useRef(false)
  const cliqueGoogleEmAndamentoRef = useRef(false)

  const t = useMemo(
    () =>
      criarTradutorDoEspaco({
        pacoteId: conteudo.pacoteId,
        dicionario: conteudo.dicionario,
      }),
    [conteudo.pacoteId, conteudo.dicionario],
  )
  const espacoComArtigo = t('espaco', { artigo: true })

  useEffect(() => {
    if (estado.tipo !== 'formulario' || !focoPendenteRef.current) return
    const alvo = focoPendenteRef.current
    focoPendenteRef.current = null
    if (alvo === 'nota') {
      primeiraNotaRef.current?.focus()
    } else {
      comentarioRef.current?.focus()
    }
  }, [estado.tipo])

  function aoClicarGoogle(cliqueToken: string | null) {
    if (!cliqueToken || cliqueGoogleRegistradoRef.current || cliqueGoogleEmAndamentoRef.current) {
      return
    }
    cliqueGoogleEmAndamentoRef.current = true
    void fetch('/api/publico/avaliacao/clique-google', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cliqueToken }),
    })
      .then((resposta) => {
        if (resposta.ok) {
          cliqueGoogleRegistradoRef.current = true
        }
      })
      .catch(() => {
        // Permite nova tentativa em outro clique, sem atrapalhar a ida do cliente ao Google.
      })
      .finally(() => {
        cliqueGoogleEmAndamentoRef.current = false
      })
  }

  if (estado.tipo === 'ja_registrada') {
    const urlGoogleReabertura =
      typeof conteudo.urlGoogle === 'string' && conteudo.urlGoogle ? conteudo.urlGoogle : null
    return (
      <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
        <CabecalhoMarca conteudo={conteudo} />
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex min-w-0 flex-col gap-4 pt-6">
            <div className="flex min-w-0 flex-col gap-2">
              <h1 className="text-2xl font-semibold text-foreground">
                {MENSAGEM_AVALIACAO_JA_REGISTRADA}
              </h1>
              <p className="text-sm text-muted-foreground">
                Agradecemos por compartilhar sua experiência com {espacoComArtigo} {conteudo.escola}.
              </p>
            </div>
            {urlGoogleReabertura ? (
              <div className="flex min-w-0 flex-col gap-2 pt-1">
                <p className="text-sm text-foreground">
                  Se puder, conte também como foi sua experiência no Google.
                </p>
                <div>
                  <a
                    href={urlGoogleReabertura}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={CLASSE_LINK_GOOGLE}
                  >
                    <span>Avaliar no Google</span>
                    <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" />
                  </a>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    )
  }

  if (estado.tipo === 'enviada') {
    // PR-22: texto, aparência e convite para o Google são idênticos para qualquer nota (1 a 5).
    return (
      <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
        <CabecalhoMarca conteudo={conteudo} />
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex min-w-0 flex-col gap-4 pt-6">
            <div className="flex min-w-0 flex-col gap-2">
              <h1 className="text-2xl font-semibold text-foreground">
                Obrigado pela sua avaliação
              </h1>
              <p className="text-sm text-muted-foreground">
                Seu retorno foi registrado e ajuda {espacoComArtigo} {conteudo.escola} a melhorar cada vez mais.
              </p>
            </div>
            {estado.urlGoogle ? (
              <div className="flex min-w-0 flex-col gap-2 pt-1">
                <p className="text-sm text-foreground">
                  Se puder, conte também como foi sua experiência no Google.
                </p>
                <div>
                  <a
                    href={estado.urlGoogle}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={CLASSE_LINK_GOOGLE}
                    onClick={() => aoClicarGoogle(estado.cliqueToken)}
                  >
                    <span>Avaliar no Google</span>
                    <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" />
                  </a>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    )
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (estado.tipo === 'enviando') return

    setErroNota(null)
    setErroComentario(null)
    setErroGeral(null)

    if (
      notaSelecionada === null ||
      notaSelecionada < NOTA_MINIMA_AVALIACAO ||
      notaSelecionada > NOTA_MAXIMA_AVALIACAO
    ) {
      setErroNota('Escolha uma nota de 1 a 5.')
      primeiraNotaRef.current?.focus()
      return
    }

    const comentarioLimpo = comentario.trim()
    if (comentarioLimpo.length > LIMITE_COMENTARIO_AVALIACAO) {
      setErroComentario(
        `O comentário pode ter no máximo ${LIMITE_COMENTARIO_AVALIACAO} caracteres.`,
      )
      comentarioRef.current?.focus()
      return
    }

    setEstado({ tipo: 'enviando' })
    try {
      const endpoint =
        props.modo === 'pessoal' ? '/api/publico/avaliacao' : '/api/publico/avaliacao/geral'
      const carga =
        props.modo === 'pessoal'
          ? {
              token: props.token,
              nota: notaSelecionada,
              ...(comentarioLimpo ? { comentario: comentarioLimpo } : {}),
            }
          : {
              apelido: props.apelido,
              nota: notaSelecionada,
              ...(comentarioLimpo ? { comentario: comentarioLimpo } : {}),
            }

      const resposta = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(carga),
      })

      if (resposta.status === 404) {
        aoIndisponivel()
        return
      }
      if (resposta.status === 409) {
        setEstado({ tipo: 'ja_registrada' })
        return
      }
      if (resposta.status === 429) {
        setErroGeral('Muitas tentativas. Aguarde um minuto e tente novamente.')
        setEstado({ tipo: 'formulario' })
        return
      }
      if (resposta.status === 400) {
        let corpo: ErroApiAvaliacao | null = null
        try {
          corpo = (await resposta.json()) as ErroApiAvaliacao
        } catch {
          corpo = null
        }
        const detalheNota = corpo?.error?.details?.nota?.[0] ?? null
        const detalheComentario = corpo?.error?.details?.comentario?.[0] ?? null
        if (detalheNota) {
          setErroNota(detalheNota)
          focoPendenteRef.current = 'nota'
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
        setErroGeral('Não foi possível registrar sua avaliação agora. Tente de novo.')
        setEstado({ tipo: 'formulario' })
        return
      }

      const dados = (await resposta.json()) as Partial<RespostaEnvioAvaliacaoDto>
      cliqueGoogleRegistradoRef.current = false
      setEstado({
        tipo: 'enviada',
        urlGoogle: typeof dados.urlGoogle === 'string' && dados.urlGoogle ? dados.urlGoogle : null,
        cliqueToken:
          typeof dados.cliqueToken === 'string' && dados.cliqueToken ? dados.cliqueToken : null,
      })
    } catch {
      setErroGeral('Sem conexão. Confira o sinal e tente novamente.')
      setEstado({ tipo: 'formulario' })
    }
  }

  const enviando = estado.tipo === 'enviando'

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      <CabecalhoMarca conteudo={conteudo} />

      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold text-foreground">Como foi a sua experiência?</h1>
        <p className="text-sm text-muted-foreground">
          Escolha uma nota de 1 a 5 e, se quiser, deixe um comentário para {espacoComArtigo}{' '}
          {conteudo.escola}.
        </p>
      </div>

      <Card className="min-w-0 wrap-anywhere">
        <CardContent className="pt-6">
          <form
            aria-label="Avaliação de experiência"
            className="flex min-w-0 flex-col gap-5"
            onSubmit={aoEnviar}
            noValidate
          >
            <fieldset className="flex min-w-0 flex-col gap-2" disabled={enviando}>
              <legend className="mb-1 text-sm font-semibold text-foreground">
                Nota de 1 a 5
              </legend>
              <div className="grid min-w-0 grid-cols-5 gap-1.5 sm:gap-2">
                {NOTAS.map((valor, indice) => {
                  const selecionada = notaSelecionada === valor
                  const preenchida = notaSelecionada !== null && valor <= notaSelecionada
                  return (
                    <label
                      key={valor}
                      className={`flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border px-1 py-2 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-ring ${
                        selecionada
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-background text-foreground hover:bg-muted/40'
                      }`}
                    >
                      <input
                        ref={indice === 0 ? primeiraNotaRef : undefined}
                        type="radio"
                        name="nota"
                        value={valor}
                        checked={selecionada}
                        aria-label={`Nota ${valor} de 5`}
                        onChange={() => {
                          setNotaSelecionada(valor)
                          setErroNota(null)
                        }}
                        className="sr-only"
                      />
                      <Star
                        aria-hidden="true"
                        className={`h-4 w-4 shrink-0 ${
                          preenchida ? 'fill-primary text-primary' : 'text-muted-foreground'
                        }`}
                      />
                      <span>{valor}</span>
                    </label>
                  )
                })}
              </div>
              {erroNota ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erroNota}
                </p>
              ) : null}
            </fieldset>

            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Label htmlFor="avaliacao-comentario">Comentário (opcional)</Label>
                <span className="text-xs text-muted-foreground">
                  {comentario.length}/{LIMITE_COMENTARIO_AVALIACAO}
                </span>
              </div>
              <textarea
                ref={comentarioRef}
                id="avaliacao-comentario"
                className={CLASSE_TEXTAREA}
                maxLength={LIMITE_COMENTARIO_AVALIACAO}
                disabled={enviando}
                value={comentario}
                onChange={(e) => {
                  setComentario(e.target.value)
                  if (erroComentario) setErroComentario(null)
                }}
                placeholder="Conte em poucas palavras como foi sua experiência."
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
                {enviando ? 'Enviando...' : 'Enviar avaliação'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

export default TelaAvaliacaoPublica
