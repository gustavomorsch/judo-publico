import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { RespostaAcessosSuporte } from '@/lib/suporte'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

async function consultarAcessosSuporteApi(signal?: AbortSignal): Promise<RespostaAcessosSuporte> {
  let resposta: Response
  try {
    resposta = await fetch('/api/nucleo/acessos-suporte', {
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
      'Não foi possível carregar os acessos da Rahz.',
    )
  }

  return (await resposta.json()) as RespostaAcessosSuporte
}

function formatarDataHoraLocal(iso: string, fuso: string): string {
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return iso
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: fuso,
    })
      .format(data)
      .replace(',', '')
  } catch {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    })
      .format(data)
      .replace(',', '')
  }
}

export default function TelaAcessosRahz({ espaco }: { espaco: EspacoUsuario }) {
  const consulta = useQuery({
    queryKey: ['acessos-suporte', espaco.id],
    queryFn: ({ signal }) => consultarAcessosSuporteApi(signal),
    retry: false,
    networkMode: 'always',
  })

  if (consulta.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Acessos da Rahz</h1>
        <Card aria-busy="true" aria-label="Carregando acessos da Rahz">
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
        <h1 className="text-2xl font-semibold wrap-anywhere">Acessos da Rahz</h1>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">
              {semRede ? 'Sem conexão no momento' : 'Não foi possível carregar os acessos da Rahz'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {semRede
                ? 'Conecte-se à internet para consultar o histórico de acessos de suporte.'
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Acessos da Rahz</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Registro de cada acesso de suporte da equipe da Rahz em {espaco.nome}.
        </p>
      </div>

      {dados.acessos.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhum acesso de suporte registrado neste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ol aria-label="Lista de acessos da Rahz" className="flex min-w-0 flex-col gap-3">
          {dados.acessos.map((acesso) => (
            <li key={acesso.id} className="min-w-0">
              <Card className="min-w-0 wrap-anywhere">
                <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
                  <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                    <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
                      {acesso.operadorNome}
                    </h2>
                    {acesso.vigente ? (
                      <span className="shrink-0 rounded bg-warning/20 px-2 py-0.5 text-xs font-medium text-foreground">
                        Em andamento
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {formatarDataHoraLocal(acesso.inicioEm, dados.fuso)}
                  </p>
                  <p className="text-sm text-foreground wrap-anywhere">{acesso.motivo}</p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
