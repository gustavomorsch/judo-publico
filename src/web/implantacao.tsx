import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckCircle2, Circle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { RespostaImplantacao } from '@/lib/implantacao'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

async function consultarImplantacaoApi(signal?: AbortSignal): Promise<RespostaImplantacao> {
  let resposta: Response
  try {
    resposta = await fetch('/api/nucleo/implantacao', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }

  if (resposta.status === 401) {
    await limparContextoLocal()
    throw new ErroApiAuth(401, 'UNAUTHENTICATED', 'Sessão expirada.')
  }

  if (!resposta.ok) {
    throw new ErroApiAuth(
      resposta.status,
      'SERVICO_INDISPONIVEL',
      'Não foi possível carregar os passos da implantação.',
    )
  }

  return (await resposta.json()) as RespostaImplantacao
}

async function registrarConclusaoApi(): Promise<void> {
  const resposta = await fetch('/api/nucleo/implantacao/concluir', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
  if (!resposta.ok) {
    throw new ErroApiAuth(resposta.status, 'INTERNAL', 'Não foi possível registrar a conclusão.')
  }
}

export default function TelaImplantacao({
  espaco,
  demoBlocos,
}: {
  espaco: EspacoUsuario
  demoBlocos?: boolean
}) {
  const queryClient = useQueryClient()
  const conclusaoDisparadaRef = useRef<Set<string>>(new Set())

  const consulta = useQuery({
    queryKey: ['implantacao', espaco.id],
    queryFn: ({ signal }) => consultarImplantacaoApi(signal),
    retry: false,
    networkMode: 'always',
  })

  useEffect(() => {
    const dados = consulta.data
    if (!dados || !dados.concluida || dados.concluidaRegistrada) return
    if (conclusaoDisparadaRef.current.has(espaco.id)) return
    conclusaoDisparadaRef.current.add(espaco.id)

    void registrarConclusaoApi()
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] })
        void queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] })
      })
      .catch(() => {
        conclusaoDisparadaRef.current.delete(espaco.id)
      })
  }, [consulta.data, espaco.id, queryClient])

  if (consulta.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold">Implantação</h1>
        <Card aria-busy="true" aria-label="Carregando passos da implantação">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      </div>
    )
  }

  if (consulta.isError) {
    const semRede = consulta.error instanceof ErroSemRede
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold">Implantação</h1>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">
              {semRede ? 'Sem conexão no momento' : 'Não foi possível carregar a implantação'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {semRede
                ? 'Conecte-se à internet para verificar os passos da implantação.'
                : 'Ocorreu um problema no servidor. Tente novamente em instantes.'}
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
      </div>
    )
  }

  const dados = consulta.data
  const percentual = dados.total > 0 ? Math.round((dados.concluidos / dados.total) * 100) : 100

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">Implantação</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">{espaco.nome}</p>
      </div>

      {dados.total === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhum passo de implantação pendente para este espaço.
            </p>
            <div>
              <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4">
                Voltar para Hoje
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card className="min-w-0 wrap-anywhere">
            <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                <h2 className="min-w-0 text-base font-semibold text-foreground wrap-anywhere">
                  {dados.concluida
                    ? dados.rotuloConclusao
                    : `Implantação: ${dados.concluidos} de ${dados.total}`}
                </h2>
                <span className="shrink-0 text-sm text-muted-foreground">
                  {dados.concluidos} de {dados.total}
                </span>
              </div>

              <div
                role="progressbar"
                aria-label="Progresso da implantação"
                aria-valuemin={0}
                aria-valuemax={dados.total}
                aria-valuenow={dados.concluidos}
                className="h-2 w-full overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${percentual}%` }}
                />
              </div>

              {dados.concluida ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    Todos os passos foram concluídos e o cartão não aparece mais no Hoje.
                  </p>
                  <div>
                    <Link
                      to="/hoje"
                      className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
                    >
                      Voltar para Hoje
                    </Link>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Cada passo muda para concluído sozinho assim que o cadastro é feito.
                </p>
              )}
            </CardContent>
          </Card>

          <ol aria-label="Passos da implantação" className="flex min-w-0 flex-col gap-3">
            {dados.passos.map((passo) => {
              const destino =
                passo.link && (!passo.linkDemo || demoBlocos === true) ? passo.link : null

              return (
                <li key={passo.id} className="min-w-0">
                  <Card className="min-w-0 wrap-anywhere">
                    <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          {passo.concluido ? (
                            <CheckCircle2
                              aria-hidden="true"
                              className="mt-0.5 size-5 shrink-0 text-primary"
                            />
                          ) : (
                            <Circle
                              aria-hidden="true"
                              className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                            />
                          )}
                          <h3 className="min-w-0 flex-1 text-base font-medium text-foreground wrap-anywhere">
                            {passo.texto}
                          </h3>
                        </div>
                        <span
                          className={
                            passo.concluido
                              ? 'shrink-0 rounded bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary'
                              : 'shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground'
                          }
                        >
                          {passo.concluido ? 'Concluído' : 'Pendente'}
                        </span>
                      </div>

                      <p className="text-sm text-muted-foreground wrap-anywhere">{passo.motivo}</p>

                      {passo.orientacao ? (
                        <p className="rounded-md bg-secondary/60 px-3 py-2 text-sm text-foreground wrap-anywhere">
                          {passo.orientacao}
                        </p>
                      ) : null}

                      {destino ? (
                        <div className="pt-1">
                          <Link
                            to={destino}
                            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 wrap-anywhere"
                          >
                            {passo.concluido ? 'Ver cadastro' : 'Configurar agora'}
                          </Link>
                        </div>
                      ) : null}
                    </CardContent>
                  </Card>
                </li>
              )
            })}
          </ol>
        </>
      )}
    </div>
  )
}
