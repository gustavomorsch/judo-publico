import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { NivelDto } from '@/lib/niveis'
import type { EspacoUsuario } from './espacos-api'
import { chaveCriterios, CriterioDoNivel, listarCriteriosApi } from './niveis-criterios'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: { message?: string; details?: Record<string, string[]> }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const detalhe = corpo.error?.details ? Object.values(corpo.error.details).flat()[0] : undefined
    return detalhe || corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarNiveisApi(signal?: AbortSignal): Promise<NivelDto[]> {
  const resposta = await fetch('/api/niveis?incluirInativos=true', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'))
  const dados = (await resposta.json()) as { niveis?: NivelDto[] }
  return dados.niveis ?? []
}

async function alterarAtivoApi(id: string, ativo: boolean): Promise<NivelDto> {
  const resposta = await fetch(`/api/niveis/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ativo }),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível salvar a alteração.'))
  return ((await resposta.json()) as { nivel: NivelDto }).nivel
}

async function reordenarApi(escala: string, ids: string[]): Promise<NivelDto[]> {
  const resposta = await fetch('/api/niveis/ordem', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ escala, ids }),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível salvar a ordem.'))
  return ((await resposta.json()) as { niveis: NivelDto[] }).niveis
}

function agruparPorEscala(lista: NivelDto[]): Array<{ escala: string; niveis: NivelDto[] }> {
  const grupos = new Map<string, NivelDto[]>()
  for (const nivel of lista) {
    const atual = grupos.get(nivel.escala) ?? []
    atual.push(nivel)
    grupos.set(nivel.escala, atual)
  }
  return [...grupos.entries()].map(([escala, niveis]) => ({
    escala,
    niveis: [...niveis].sort((a, b) => a.ordem - b.ordem),
  }))
}

export default function TelaNiveis({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t, dicionario } = useTermos(espaco)
  const feminino = dicionario.nivel.genero === 'f'
  const termo = t('nivel')
  const termoPlural = t('nivel', { plural: true })
  const chave = ['niveis', espaco.id, 'todos'] as const

  const [mensagem, setMensagem] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => listarNiveisApi(signal),
  })

  // Consulta própria: se os critérios falharem, a escala continua utilizável e o erro aparece como erro.
  const criterios = useQuery({
    queryKey: chaveCriterios(espaco.id),
    queryFn: ({ signal }) => listarCriteriosApi(signal),
    enabled: consulta.isSuccess && consulta.data.length > 0,
  })

  function trocarNaLista(atualizados: NivelDto[]) {
    queryClient.setQueryData<NivelDto[]>(chave, (anterior) => {
      if (!anterior) return atualizados
      const porId = new Map(atualizados.map((nivel) => [nivel.id, nivel]))
      return anterior.map((nivel) => porId.get(nivel.id) ?? nivel)
    })
  }

  const ativo = useMutation({
    mutationFn: ({ nivel, ativo: novo }: { nivel: NivelDto; ativo: boolean }) => alterarAtivoApi(nivel.id, novo),
    onMutate: () => {
      setErroAcao(null)
      setMensagem(null)
    },
    onSuccess: (atualizado) => {
      trocarNaLista([atualizado])
      const estado = atualizado.ativo ? (feminino ? 'reativada' : 'reativado') : feminino ? 'desativada' : 'desativado'
      setMensagem(`${atualizado.nome} ${estado}.`)
    },
    onError: (erro) => setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível salvar a alteração.'),
  })

  const ordem = useMutation({
    mutationFn: ({ escala, ids }: { escala: string; ids: string[] }) => reordenarApi(escala, ids),
    onMutate: () => {
      setErroAcao(null)
      setMensagem(null)
    },
    onSuccess: (atualizados) => {
      trocarNaLista(atualizados)
      setMensagem('Ordem salva.')
    },
    onError: (erro) => {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível salvar a ordem.')
      void queryClient.invalidateQueries({ queryKey: chave })
    },
  })

  const ocupado = ativo.isPending || ordem.isPending
  const criterioDe = (nivelId: string) => criterios.data?.find((item) => item.nivelId === nivelId)

  function mover(escala: string, lista: NivelDto[], indice: number, deslocamento: -1 | 1) {
    const destino = indice + deslocamento
    if (destino < 0 || destino >= lista.length) return
    const ids = lista.map((nivel) => nivel.id)
    const [movido] = ids.splice(indice, 1)
    ids.splice(destino, 0, movido!)
    ordem.mutate({ escala, ids })
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{t('nivel', { plural: true, maiuscula: true })}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          A ordem vale para as próximas graduações. Desativar tira {feminino ? 'a' : 'o'} {termo} das novas
          graduações e mantém o histórico de quem já {feminino ? 'a' : 'o'} teve.
        </p>
      </div>

      {mensagem ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagem}
        </p>
      ) : null}
      {erroAcao ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erroAcao}
        </p>
      ) : null}

      {criterios.isError ? (
        <div role="alert" className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-destructive wrap-anywhere">
            Não foi possível carregar os critérios de {t('avaliacao_progressao')}.
          </p>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void criterios.refetch()}>
              Carregar critérios de novo
            </Button>
          </div>
        </div>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${termoPlural}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error ? consulta.error.message : 'Não foi possível carregar a lista.'}
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : consulta.data.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {feminino ? 'Nenhuma' : 'Nenhum'} {termo} {feminino ? 'cadastrada' : 'cadastrado'}
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              A escala vem do pacote na criação do espaço. Fale com a Rahz para carregar a escala neste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        agruparPorEscala(consulta.data).map((grupo) => (
          <Card key={grupo.escala} className="min-w-0">
            <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
              <ol aria-label={`Ordem ${feminino ? 'das' : 'dos'} ${termoPlural}`} className="flex min-w-0 flex-col divide-y divide-border">
                {grupo.niveis.map((nivel, indice) => (
                  <li key={nivel.id} className="flex min-w-0 flex-col gap-2 py-3">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="w-6 shrink-0 text-sm text-muted-foreground">{indice + 1}.</span>
                      <span
                        className={`min-w-0 flex-1 text-base wrap-anywhere ${nivel.ativo ? 'text-foreground' : 'text-muted-foreground line-through'}`}
                      >
                        {nivel.nome}
                      </span>
                      {!nivel.ativo ? (
                        <span className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
                          {feminino ? 'Desativada' : 'Desativado'}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2 pl-8">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        aria-label={`Subir ${nivel.nome}`}
                        disabled={ocupado || indice === 0}
                        onClick={() => mover(grupo.escala, grupo.niveis, indice, -1)}
                      >
                        Subir
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        aria-label={`Descer ${nivel.nome}`}
                        disabled={ocupado || indice === grupo.niveis.length - 1}
                        onClick={() => mover(grupo.escala, grupo.niveis, indice, 1)}
                      >
                        Descer
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        aria-label={`${nivel.ativo ? 'Desativar' : 'Reativar'} ${nivel.nome}`}
                        disabled={ocupado}
                        onClick={() => ativo.mutate({ nivel, ativo: !nivel.ativo })}
                      >
                        {nivel.ativo ? 'Desativar' : 'Reativar'}
                      </Button>
                    </div>
                    {/* O último nível ativo não tem avaliação seguinte, então não tem critério. */}
                    {criterioDe(nivel.id) && grupo.niveis.slice(indice + 1).some((seguinte) => seguinte.ativo) ? (
                      <div className="min-w-0">
                        <CriterioDoNivel
                          espaco={espaco}
                          nivel={nivel}
                          criterio={criterioDe(nivel.id)!}
                          aoSalvar={(texto) => {
                            setErroAcao(null)
                            setMensagem(texto)
                          }}
                        />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  )
}
