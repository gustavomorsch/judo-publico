import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  formatarValorCampoExtra,
  type CampoExtraDefinicao,
  type ValoresCamposExtras,
} from '@/lib/campos-extras'
import type { FichaDto } from '@/lib/ficha'
import {
  CamposExtrasInputs,
  inicializarRascunhoCamposExtras,
  montarPayloadCamposExtras,
} from './campos-extras-inputs'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'

interface ErroApiCamposExtras {
  error?: {
    message?: string
    details?: Record<string, string[]>
  }
}

export function SecaoCamposExtras({
  espaco,
  ficha,
  carregando = false,
}: {
  espaco: EspacoUsuario
  ficha: FichaDto
  carregando?: boolean
}) {
  const definicoes = ficha.camposExtras?.definicoes ?? []
  if (!carregando && definicoes.length === 0) return null

  return (
    <CamposExtrasConteudo
      key={`${espaco.id}:${ficha.pessoa.id}`}
      espaco={espaco}
      pessoaId={ficha.pessoa.id}
      definicoes={definicoes}
      valores={ficha.camposExtras?.valores ?? {}}
      carregando={carregando}
    />
  )
}

function CamposExtrasConteudo({
  espaco,
  pessoaId,
  definicoes,
  valores,
  carregando,
}: {
  espaco: EspacoUsuario
  pessoaId: string
  definicoes: readonly CampoExtraDefinicao[]
  valores: ValoresCamposExtras
  carregando: boolean
}) {
  const { pode } = usePapel(espaco)
  const podeEditar = pode('dono')
  const queryClient = useQueryClient()

  const [rascunho, setRascunho] = useState<Record<string, string>>(() =>
    inicializarRascunhoCamposExtras(definicoes, valores),
  )
  const [errosCampos, setErrosCampos] = useState<Record<string, string>>({})
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const [podeTentarDeNovo, setPodeTentarDeNovo] = useState(false)
  const [sucesso, setSucesso] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const enviandoRef = useRef(false)
  const refsCampos = useRef(new Map<string, HTMLElement | null>())
  const focoPendenteRef = useRef<string | null>(null)

  useEffect(() => {
    if (!enviando && focoPendenteRef.current) {
      const chave = focoPendenteRef.current
      focoPendenteRef.current = null
      refsCampos.current.get(chave)?.focus()
    }
  }, [enviando, errosCampos])

  function focarCampo(chave: string | undefined) {
    if (!chave) return
    focoPendenteRef.current = chave
    refsCampos.current.get(chave)?.focus()
  }

  function aoMudarCampo(chave: string, valor: string) {
    setRascunho((atual) => ({ ...atual, [chave]: valor }))
    setSucesso(false)
    if (errosCampos[chave]) {
      setErrosCampos((atual) => {
        const proximo = { ...atual }
        delete proximo[chave]
        return proximo
      })
    }
  }

  async function enviarAlteracoes() {
    if (enviandoRef.current) return
    setErrosCampos({})
    setErroGeral(null)
    setPodeTentarDeNovo(false)
    setSucesso(false)

    const convertido = montarPayloadCamposExtras(definicoes, rascunho, {
      incluirVaziosComoNull: true,
    })
    if (!convertido.ok) {
      setErrosCampos(convertido.erros)
      focarCampo(convertido.primeiraChave)
      return
    }

    enviandoRef.current = true
    setEnviando(true)
    try {
      const resposta = await fetch(`/api/pessoas/${encodeURIComponent(pessoaId)}/campos-extras`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ camposExtras: convertido.payload }),
      })

      if (!resposta.ok) {
        let mensagem = 'Não foi possível salvar as informações adicionais.'
        const novosErrosCampos: Record<string, string> = {}
        try {
          const corpo = (await resposta.json()) as ErroApiCamposExtras
          if (corpo.error?.message) mensagem = corpo.error.message
          if (corpo.error?.details) {
            for (const [chave, lista] of Object.entries(corpo.error.details)) {
              const texto = lista[0]
              if (texto && definicoes.some((d) => d.chave === chave)) {
                novosErrosCampos[chave] = texto
              }
            }
          }
        } catch {
          // Mantém mensagem padrão.
        }

        const primeiraChaveErro = Object.keys(novosErrosCampos)[0]
        if (primeiraChaveErro) {
          setErrosCampos(novosErrosCampos)
          focarCampo(primeiraChaveErro)
        } else {
          setErroGeral(mensagem)
          setPodeTentarDeNovo(resposta.status >= 500)
        }
        return
      }

      try {
        const salvo = (await resposta.json()) as { camposExtras?: ValoresCamposExtras }
        if (salvo.camposExtras) {
          setRascunho(inicializarRascunhoCamposExtras(definicoes, salvo.camposExtras))
        }
      } catch {
        // Mantém rascunho atual quando o corpo não vier preenchido.
      }
      setSucesso(true)
      await queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id, pessoaId] })
    } catch {
      setErroGeral('Sem conexão com o servidor. Confira o sinal e tente de novo; o que foi digitado continua aqui.')
      setPodeTentarDeNovo(true)
    } finally {
      enviandoRef.current = false
      setEnviando(false)
    }
  }

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    void enviarAlteracoes()
  }

  const nenhumPreenchido = definicoes.every((def) => valores[def.chave] === undefined)

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <h2 className="text-lg font-semibold">Informações adicionais</h2>

        {carregando ? (
          <div aria-busy="true" aria-label="Carregando informações adicionais" className="h-20 animate-pulse rounded bg-muted" />
        ) : !podeEditar ? (
          <div className="flex min-w-0 flex-col gap-2">
            {nenhumPreenchido ? (
              <p className="text-sm text-muted-foreground">Nenhuma informação adicional preenchida.</p>
            ) : null}
            <dl className="flex min-w-0 flex-col gap-2">
              {definicoes.map((def) => (
                <div key={def.chave} className="flex min-w-0 flex-col gap-0.5">
                  <dt className="text-sm font-medium text-foreground wrap-anywhere">{def.rotulo}</dt>
                  <dd className="text-sm text-muted-foreground wrap-anywhere">
                    {formatarValorCampoExtra(def, valores[def.chave])}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : (
          <form aria-label="Informações adicionais" className="flex min-w-0 flex-col gap-3" onSubmit={aoEnviar} noValidate>
            {nenhumPreenchido ? (
              <p className="text-sm text-muted-foreground">Nenhuma informação adicional preenchida.</p>
            ) : null}

            <CamposExtrasInputs
              definicoes={definicoes}
              valores={rascunho}
              erros={errosCampos}
              prefixoId="ficha-campo-extra"
              desabilitado={enviando}
              aoMudar={aoMudarCampo}
              aoRegistrarRef={(chave, el) => {
                refsCampos.current.set(chave, el)
              }}
            />

            {erroGeral ? (
              <div role="alert" className="flex min-w-0 flex-col items-start gap-2">
                <p className="text-sm text-destructive wrap-anywhere">{erroGeral}</p>
                {podeTentarDeNovo ? (
                  <Button type="button" variant="outline" className="min-h-11" disabled={enviando} onClick={() => void enviarAlteracoes()}>
                    Tentar de novo
                  </Button>
                ) : null}
              </div>
            ) : null}

            {sucesso ? (
              <p role="status" className="text-sm text-foreground">
                Informações salvas.
              </p>
            ) : null}

            <div>
              <Button type="submit" className="min-h-11" disabled={enviando}>
                {enviando ? 'Salvando...' : 'Salvar'}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
