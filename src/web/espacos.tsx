import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Building2, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ROTULOS_PAPEL } from '@/lib/validacao-espaco'
import { ErroApiAuth } from './autenticacao'
import { usarDestinoLogin } from './destino-login'
import {
  CHAVE_ESPACOS,
  limparCacheDeEspacos,
  listarEspacosApi,
  selecionarEspacoAtivoApi,
  type EspacoUsuario,
} from './espacos-api'

export interface TelaEspacosProps {
  aoSelecionarEspaco: (espaco: EspacoUsuario) => void
  aoIniciarTroca?: () => void
}

export function TelaEspacos({ aoSelecionarEspaco, aoIniciarTroca }: TelaEspacosProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [selecionandoId, setSelecionandoId] = useState<string | null>(null)
  const [erroSelecao, setErroSelecao] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: CHAVE_ESPACOS,
    queryFn: listarEspacosApi,
    retry: false,
  })

  const mutacaoSelecionar = useMutation({
    mutationFn: (espacoId: string) => selecionarEspacoAtivoApi(espacoId),
    onMutate: async (espacoId) => {
      aoIniciarTroca?.()
      await queryClient.cancelQueries({ predicate: (query) => query.queryKey[0] !== CHAVE_ESPACOS[0] })
      setSelecionandoId(espacoId)
      setErroSelecao(null)
    },
    onSuccess: async (espaco) => {
      await limparCacheDeEspacos(queryClient)
      aoSelecionarEspaco(espaco)
      void navigate({ href: usarDestinoLogin(), replace: true })
    },
    onError: (erro) => {
      setSelecionandoId(null)
      if (erro instanceof ErroApiAuth) {
        setErroSelecao(erro.message)
        return
      }
      setErroSelecao('Não foi possível abrir esse espaço agora. Tente novamente.')
    },
  })

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando espaços">
        <CardHeader>
          <div className="h-7 w-44 animate-pulse rounded bg-muted" />
          <div className="h-4 w-64 animate-pulse rounded bg-muted" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="h-14 w-full animate-pulse rounded-md bg-muted" />
          <div className="h-14 w-full animate-pulse rounded-md bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl font-semibold">Não foi possível carregar seus espaços</h1>
          </CardTitle>
          <CardDescription>
            Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => void consulta.refetch()}>Tentar de novo</Button>
        </CardContent>
      </Card>
    )
  }

  const espacos = consulta.data ?? []

  if (espacos.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl font-semibold">Nenhum espaço disponível</h1>
          </CardTitle>
          <CardDescription>
            Sua conta ainda não tem acesso a nenhum espaço. Peça ao administrador para liberar seu vínculo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={() => void consulta.refetch()}>
            Atualizar lista
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-2xl font-semibold">Escolher espaço</h1>
        </CardTitle>
        <CardDescription>
          Selecione o espaço em que você vai trabalhar agora.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {erroSelecao ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {erroSelecao}
          </p>
        ) : null}

        <ul className="flex flex-col gap-2">
          {espacos.map((espaco) => {
            const enviandoEste = mutacaoSelecionar.isPending && selecionandoId === espaco.id
            return (
              <li key={espaco.id}>
                <button
                  type="button"
                  disabled={mutacaoSelecionar.isPending}
                  onClick={() => mutacaoSelecionar.mutate(espaco.id)}
                  className="flex min-h-14 w-full items-center justify-between gap-3 rounded-md border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
                >
                  <span className="flex min-w-0 items-start gap-3">
                    <Building2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words font-medium text-foreground">{espaco.nome}</span>
                      <span className="text-sm text-muted-foreground">
                        {enviandoEste ? 'Abrindo...' : ROTULOS_PAPEL[espaco.papel]}
                      </span>
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}
