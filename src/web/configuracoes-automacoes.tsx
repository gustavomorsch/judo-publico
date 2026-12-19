import { useQuery } from '@tanstack/react-query'
import { Clock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  formatarUltimaExecucaoRotina,
  ROTULOS_FREQUENCIA_ROTINA,
  type RespostaRotinasEspacoDto,
} from '@/lib/automacoes'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

export function chaveRotinasEspaco(espacoId: string) {
  return ['automacoes-rotinas', espacoId] as const
}

export async function consultarRotinasEspacoApi(
  signal?: AbortSignal,
): Promise<RespostaRotinasEspacoDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/automacoes/rotinas', {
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
      resposta.status === 403 ? 'FORBIDDEN' : 'SERVICO_INDISPONIVEL',
      resposta.status === 403
        ? 'Você não tem acesso a esta tela.'
        : 'Não foi possível carregar as automações.',
    )
  }

  return (await resposta.json()) as RespostaRotinasEspacoDto
}

export default function TelaConfiguracoesAutomacoes({ espaco }: { espaco: EspacoUsuario }) {
  const consulta = useQuery({
    queryKey: chaveRotinasEspaco(espaco.id),
    queryFn: ({ signal }) => consultarRotinasEspacoApi(signal),
    retry: false,
    networkMode: 'always',
  })

  if (consulta.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <Card aria-busy="true" aria-label="Carregando automações">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      </div>
    )
  }

  if (consulta.isError) {
    const semRede = consulta.error instanceof ErroSemRede
    const proibido = consulta.error instanceof ErroApiAuth && consulta.error.status === 403

    if (proibido) {
      return (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
          </CardContent>
        </Card>
      )
    }

    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">
              {semRede ? 'Sem conexão no momento' : 'Não foi possível carregar as automações'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {semRede
                ? 'Conecte-se à internet para consultar a última execução das rotinas.'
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
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Rotinas automáticas ativas em {espaco.nome} e quando cada uma rodou pela última vez.
        </p>
      </div>

      {dados.rotinas.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhuma rotina automática ativa neste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Lista de automações do espaço" className="flex min-w-0 flex-col gap-3">
          {dados.rotinas.map((rotina) => {
            const textoExecucao = formatarUltimaExecucaoRotina(
              rotina.ultimaExecucaoEm,
              dados.referenciaEm,
              dados.fuso,
            )
            return (
              <li key={rotina.tipo} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex min-w-0 flex-col gap-1.5 pt-6">
                    <div className="flex min-w-0 items-start gap-2">
                      <Clock
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-primary"
                      />
                      <p className="min-w-0 flex-1 text-base font-medium text-foreground wrap-anywhere">
                        {rotina.nome}: {textoExecucao}
                      </p>
                    </div>
                    <p className="pl-6 text-xs text-muted-foreground wrap-anywhere">
                      Frequência: {ROTULOS_FREQUENCIA_ROTINA[rotina.frequencia]}
                    </p>
                  </CardContent>
                </Card>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
