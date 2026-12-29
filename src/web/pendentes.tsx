import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  ehLinkConversaWhatsappSeguro,
  formatarTempoEspera,
  LIMITE_PADRAO_PENDENTES,
  rotuloContagemPendentes,
  type ItemPendenteDto,
  type RespostaListaPendentesDto,
  type RespostaResolverPendenteDto,
} from '@/lib/pendentes'
import type { EspacoUsuario } from './espacos-api'

class ErroPendentes extends Error {
  readonly status: number
  constructor(status: number, mensagem: string) {
    super(mensagem)
    this.status = status
  }
}

async function consultarPendentesApi(
  pagina: number,
  signal?: AbortSignal,
): Promise<RespostaListaPendentesDto> {
  let resposta: Response
  try {
    resposta = await fetch(
      `/api/pendentes?pagina=${pagina}&limite=${LIMITE_PADRAO_PENDENTES}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal,
      },
    )
  } catch (erro) {
    if (signal?.aborted) throw erro
    throw new ErroPendentes(0, 'Sem conexão com o servidor. Confira o sinal e tente de novo.')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as {
      error?: { message?: string }
    } | null
    throw new ErroPendentes(
      resposta.status,
      corpo?.error?.message ?? 'Não foi possível carregar os pendentes no momento.',
    )
  }

  return (await resposta.json()) as RespostaListaPendentesDto
}

async function resolverPendenteApi(item: ItemPendenteDto): Promise<RespostaResolverPendenteDto> {
  let resposta: Response
  try {
    resposta = await fetch(
      `/api/pendentes/${encodeURIComponent(item.fonte)}/${encodeURIComponent(item.id)}/resolver`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ vistoAte: item.vistoAte }),
      },
    )
  } catch {
    throw new ErroPendentes(0, 'Sem conexão com o servidor. Confira o sinal e tente de novo.')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as {
      error?: { message?: string }
    } | null
    throw new ErroPendentes(
      resposta.status,
      corpo?.error?.message ?? 'Não foi possível marcar este pendente como resolvido.',
    )
  }

  return (await resposta.json()) as RespostaResolverPendenteDto
}

function chaveItem(item: Pick<ItemPendenteDto, 'fonte' | 'id'>): string {
  return `${item.fonte}:${item.id}`
}

export default function TelaPendentes({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const [pagina, setPagina] = useState(0)
  const [avisoSucesso, setAvisoSucesso] = useState<string | null>(null)
  const [avisoErroAcao, setAvisoErroAcao] = useState<string | null>(null)
  const resolvendoRef = useRef<Set<string>>(new Set())

  const consulta = useQuery({
    queryKey: ['pendentes', espaco.id, pagina],
    queryFn: ({ signal }) => consultarPendentesApi(pagina, signal),
    retry: false,
  })

  const mutacaoResolver = useMutation({
    mutationFn: resolverPendenteApi,
    onMutate: () => {
      setAvisoSucesso(null)
      setAvisoErroAcao(null)
    },
    onSuccess: (dados) => {
      setAvisoSucesso(
        dados.temMaisRecente
          ? 'Os contatos anteriores foram resolvidos, mas chegou uma nova mensagem.'
          : 'Contato marcado como resolvido.',
      )
      void queryClient.invalidateQueries({ queryKey: ['pendentes', espaco.id] })
      void queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] })
    },
    onError: (erro) => {
      const mensagem =
        erro instanceof Error
          ? erro.message
          : 'Não foi possível marcar este pendente como resolvido.'
      setAvisoErroAcao(mensagem)
      if (erro instanceof ErroPendentes && erro.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ['pendentes', espaco.id] })
        void queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] })
      }
    },
    onSettled: (_dados, _erro, item) => {
      if (item) resolvendoRef.current.delete(chaveItem(item))
    },
  })

  function aoClicarResolver(item: ItemPendenteDto) {
    const chave = chaveItem(item)
    if (resolvendoRef.current.has(chave)) return
    resolvendoRef.current.add(chave)
    mutacaoResolver.mutate(item)
  }

  const chaveResolvendo = mutacaoResolver.isPending && mutacaoResolver.variables
    ? chaveItem(mutacaoResolver.variables)
    : null

  const dados = consulta.data
  const fontesComFalha = dados?.fontesComFalha ?? []
  const erroTotal =
    consulta.isError || (dados !== undefined && fontesComFalha.length > 0 && dados.itens.length === 0)
  const erroParcial = dados !== undefined && fontesComFalha.length > 0 && dados.itens.length > 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold text-foreground">Pendentes</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Contatos aguardando resposta humana, dos mais antigos para os mais recentes.
        </p>
      </div>

      {avisoSucesso ? (
        <div
          role="status"
          className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-secondary-foreground wrap-anywhere"
        >
          {avisoSucesso}
        </div>
      ) : null}

      {avisoErroAcao ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere"
        >
          {avisoErroAcao}
        </div>
      ) : null}

      {erroParcial ? (
        <Card role="alert" className="min-w-0 border-destructive/40 bg-destructive/5 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm font-medium text-destructive">
              Uma parte dos pendentes não carregou. Os itens abaixo continuam disponíveis.
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando pendentes">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : erroTotal ? (
        <Card role="alert" className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold text-foreground">
              Não foi possível carregar os pendentes
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consulta.isError && consulta.error instanceof Error
                ? consulta.error.message
                : 'Uma parte dos pendentes não carregou no servidor. Tente novamente em instantes.'}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : dados && dados.itens.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm font-medium text-foreground">Nenhum pendente no momento.</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Quando alguém escrever sem resposta humana, o contato aparece aqui.
            </p>
            {pagina > 0 ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setPagina(0)}
                >
                  Voltar para o início
                </Button>
              </div>
            ) : (
              <div>
                <Link
                  to="/hoje"
                  className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
                >
                  Voltar para o Hoje
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      ) : dados ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{rotuloContagemPendentes(dados.total)}</span>
            {!dados.podeResolver ? (
              <span role="status" className="wrap-anywhere">
                Somente leitura: apenas o dono pode resolver.
              </span>
            ) : null}
          </div>

          <ul aria-label="Lista de pendentes" className="flex min-w-0 flex-col gap-3">
            {dados.itens.map((item) => {
              const chave = chaveItem(item)
              const tempoEspera = formatarTempoEspera(item.esperandoDesde, dados.agora)
              const estaResolvendo = chaveResolvendo === chave

              return (
                <li key={chave} className="min-w-0">
                  <Card className="min-w-0 wrap-anywhere">
                    <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                        <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
                          {item.titulo}
                        </h2>
                        {tempoEspera ? (
                          <span className="shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                            {tempoEspera}
                          </span>
                        ) : null}
                      </div>

                      <p className="text-sm text-muted-foreground wrap-anywhere">{item.tipo}</p>

                      <div className="flex min-w-0 flex-wrap items-center gap-2 pt-1">
                        {ehLinkConversaWhatsappSeguro(item.linkConversa) ? (
                          <a
                            href={item.linkConversa}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Abrir conversa com ${item.titulo}`}
                            className="inline-flex min-h-11 max-w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          >
                            Abrir conversa
                          </a>
                        ) : null}

                        {dados.podeResolver ? (
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11"
                            disabled={estaResolvendo}
                            aria-label={`Marcar ${item.titulo} como resolvido`}
                            onClick={() => aoClicarResolver(item)}
                          >
                            {estaResolvendo ? 'Salvando...' : 'Resolvido'}
                          </Button>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              )
            })}
          </ul>

          {pagina > 0 || dados.proximaPagina !== null ? (
            <nav
              aria-label="Paginação de pendentes"
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 pt-2"
            >
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={pagina === 0 || consulta.isFetching}
                onClick={() => setPagina((atual) => Math.max(0, atual - 1))}
              >
                Anterior
              </Button>
              <span className="text-sm text-muted-foreground">Página {pagina + 1}</span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={dados.proximaPagina === null || consulta.isFetching}
                onClick={() => {
                  if (dados.proximaPagina !== null) setPagina(dados.proximaPagina)
                }}
              >
                Próxima
              </Button>
            </nav>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
