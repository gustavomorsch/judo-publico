import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { ResumoLinkDemo } from '@/lib/links'
import type { EspacoUsuario } from './espacos-api'

interface RespostaListarDemo {
  pessoaDemo: { id: string; nome: string } | null
  responsavelDemo?: { id: string; nome: string } | null
  links: ResumoLinkDemo[]
}

interface RespostaGerarDemo {
  id: string
  url: string
  finalidade: string
  expiraEm: string | null
}

async function listarDemoLinksApi(signal?: AbortSignal): Promise<RespostaListarDemo> {
  const resposta = await fetch('/api/demo/links', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error('Não foi possível carregar os links de demonstração.')
  }
  return (await resposta.json()) as RespostaListarDemo
}

async function gerarDemoLinkApi(pessoaId?: string, finalidade = 'teste'): Promise<RespostaGerarDemo> {
  const resposta = await fetch('/api/demo/links', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pessoaId, finalidade }),
  })
  if (!resposta.ok) {
    throw new Error('Não foi possível gerar o link de demonstração.')
  }
  return (await resposta.json()) as RespostaGerarDemo
}

async function revogarDemoLinkApi(id: string): Promise<{ id: string; revogadoEm: string }> {
  const resposta = await fetch(`/api/demo/links/${encodeURIComponent(id)}/revogar`, {
    method: 'POST',
    credentials: 'same-origin',
  })
  if (!resposta.ok) {
    throw new Error('Não foi possível revogar o link.')
  }
  return (await resposta.json()) as { id: string; revogadoEm: string }
}

function formatarDataHora(iso: string | null): string {
  if (!iso) return 'Ainda não usado'
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return 'Data indisponível'
  return data.toLocaleString('pt-BR')
}

export function TelaDemoLinks({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const [finalidade, setFinalidade] = useState('teste')
  const [linkGerado, setLinkGerado] = useState<RespostaGerarDemo | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [revogandoId, setRevogandoId] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['demo-links', espaco.id],
    queryFn: ({ signal }) => listarDemoLinksApi(signal),
    retry: false,
  })

  const mutacaoGerar = useMutation({
    mutationFn: () => gerarDemoLinkApi(finalidade === 'pagina_responsavel' ? consulta.data?.responsavelDemo?.id : consulta.data?.pessoaDemo?.id, finalidade),
    onMutate: () => setErroAcao(null),
    onSuccess: async (dados) => {
      setLinkGerado(dados)
      await queryClient.invalidateQueries({ queryKey: ['demo-links', espaco.id] })
    },
    onError: (erro) => {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível gerar o link.')
    },
  })

  const mutacaoRevogar = useMutation({
    mutationFn: (id: string) => revogarDemoLinkApi(id),
    onMutate: (id) => {
      setRevogandoId(id)
      setErroAcao(null)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['demo-links', espaco.id] })
    },
    onError: (erro) => {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível revogar o link.')
    },
    onSettled: () => setRevogandoId(null),
  })

  const links = consulta.data?.links ?? []
  const pessoaDemo = (finalidade === 'pagina_responsavel' ? consulta.data?.responsavelDemo : consulta.data?.pessoaDemo) ?? null
  const urlCompleta =
    linkGerado && typeof window !== 'undefined'
      ? `${window.location.origin}${linkGerado.url}`
      : linkGerado?.url ?? ''

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
            Voltar para início
          </Link>
          <h1 className="text-2xl font-semibold">Links de demonstração</h1>
          <p className="text-sm text-muted-foreground">
            Teste de links pessoais sem senha em {espaco.nome} (apenas desenvolvimento e teste).
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <label htmlFor="demo-finalidade">Finalidade</label>
          <select id="demo-finalidade" className="min-h-11 max-w-full rounded-md border border-input bg-background p-2" value={finalidade} onChange={(event) => setFinalidade(event.target.value)}>
            <option value="teste">Teste</option>
            <option value="pagina_responsavel">Página do responsável</option>
          </select>
        </div>
        <Button
          type="button"
          className="min-h-11 shrink-0"
          disabled={mutacaoGerar.isPending || !(finalidade === 'pagina_responsavel' ? consulta.data?.responsavelDemo : pessoaDemo)}
          onClick={() => mutacaoGerar.mutate()}
        >
          {mutacaoGerar.isPending ? 'Gerando...' : 'Gerar link de demonstração'}
        </Button>
      </div>

      {pessoaDemo ? (
        <p className="text-sm text-muted-foreground">
          Pessoa de demonstração: <span className="font-medium text-foreground">{pessoaDemo.nome}</span>
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {erroAcao}
        </p>
      ) : null}

      {linkGerado ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex flex-col gap-3 pt-6">
            <h2 className="text-base font-semibold">Link gerado (exibido uma única vez)</h2>
            <p className="rounded bg-muted p-2 font-mono text-xs break-all text-foreground">
              {urlCompleta}
            </p>
            <div className="flex flex-wrap gap-2">
              <a
                href={linkGerado.url}
                rel="noreferrer"
                className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-primary underline"
              >
                Abrir link agora
              </a>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando links">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-14 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-destructive">Não foi possível carregar os links.</p>
            <div>
              <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : links.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">Nenhum link gerado neste espaço ainda.</p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Links recentes" className="flex min-w-0 flex-col gap-3">
          {links.map((item) => {
            const revogado = item.revogadoEm !== null
            const revogandoEste = revogandoId === item.id && mutacaoRevogar.isPending
            return (
              <li key={item.id} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex flex-col gap-2 pt-6 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">Finalidade: {item.finalidade}</span>
                      <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        {revogado ? 'Revogado' : 'Ativo'}
                      </span>
                    </div>
                    <p className="text-muted-foreground">Último uso: {formatarDataHora(item.ultimoUsoEm)}</p>
                    <p className="text-muted-foreground">Expira em: {item.expiraEm ? formatarDataHora(item.expiraEm) : 'Sem prazo, até revogação'}</p>
                    {!revogado ? (
                      <div className="pt-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          disabled={revogandoEste}
                          onClick={() => mutacaoRevogar.mutate(item.id)}
                        >
                          {revogandoEste ? 'Revogando...' : 'Revogar'}
                        </Button>
                      </div>
                    ) : null}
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

export default TelaDemoLinks
