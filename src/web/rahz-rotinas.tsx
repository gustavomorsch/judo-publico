import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, Building2, CheckCircle2, Mail, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  formatarDataHoraLocalBr,
  formatarFalhasSemana,
  formatarUltimaExecucaoRotina,
  ROTULOS_FREQUENCIA_ROTINA,
  ROTULOS_SITUACAO_TAREFA,
  type RespostaReenfileirarTarefaDto,
  type RespostaRotinasOperadorDto,
  type ResumoEnvioFalhasRotinasDto,
} from '@/lib/automacoes'
import { ErroApiAuth, ErroSemRede } from './autenticacao'

export const CHAVE_RAHZ_ROTINAS = ['rahz-rotinas'] as const

async function lerErroRahzRotinas(resposta: Response, mensagemPadrao: string): Promise<ErroApiAuth> {
  try {
    const corpo = (await resposta.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, string[]> }
    }
    return new ErroApiAuth(
      resposta.status,
      corpo.error?.code ?? 'INTERNAL',
      corpo.error?.message ?? mensagemPadrao,
      corpo.error?.details,
    )
  } catch {
    return new ErroApiAuth(resposta.status, 'INTERNAL', mensagemPadrao)
  }
}

export async function listarRotinasRahzApi(
  signal?: AbortSignal,
): Promise<RespostaRotinasOperadorDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/rahz/rotinas', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahzRotinas(resposta, 'Não foi possível carregar as rotinas.')
  }

  return (await resposta.json()) as RespostaRotinasOperadorDto
}

export async function reenfileirarTarefaRahzApi(
  tarefaId: string,
): Promise<RespostaReenfileirarTarefaDto> {
  let resposta: Response
  try {
    resposta = await fetch(
      `/api/rahz/rotinas/tarefas/${encodeURIComponent(tarefaId)}/tentar-novamente`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      },
    )
  } catch {
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahzRotinas(resposta, 'Não foi possível reenfileirar a tarefa.')
  }

  return (await resposta.json()) as RespostaReenfileirarTarefaDto
}

export async function dispararResumoDiarioRahzApi(): Promise<{
  resumo: ResumoEnvioFalhasRotinasDto
}> {
  let resposta: Response
  try {
    resposta = await fetch('/api/rahz/rotinas/resumo-diario', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahzRotinas(resposta, 'Não foi possível enviar o resumo diário.')
  }

  return (await resposta.json()) as { resumo: ResumoEnvioFalhasRotinasDto }
}

function descreverResumoDisparo(resumo: ResumoEnvioFalhasRotinasDto): string {
  if (resumo.alertaEnviado) {
    return `Resumo diário enviado (${resumo.tarefasDesistidas} ${resumo.tarefasDesistidas === 1 ? 'tarefa desistiu' : 'tarefas desistiram'}).`
  }
  if (resumo.motivo === 'SEM_FALHAS') {
    return 'Nenhuma tarefa em "desistiu" para enviar no resumo diário.'
  }
  if (resumo.motivo === 'JA_ENVIADO_HOJE') {
    return 'O resumo diário de hoje já foi enviado.'
  }
  if (resumo.motivo === 'CONFIGURACAO_AUSENTE') {
    return 'Envio de e-mail operacional não configurado neste ambiente.'
  }
  return 'O envio do resumo diário falhou e será tentado novamente pelo agendador.'
}

export default function TelaRotinasRahz() {
  const queryClient = useQueryClient()
  const [tarefaEmEnvioId, setTarefaEmEnvioId] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [mensagemErro, setMensagemErro] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: CHAVE_RAHZ_ROTINAS,
    queryFn: ({ signal }) => listarRotinasRahzApi(signal),
    retry: false,
  })

  const mutacaoTentarNovamente = useMutation({
    mutationFn: reenfileirarTarefaRahzApi,
    onMutate: (tarefaId) => {
      setTarefaEmEnvioId(tarefaId)
      setMensagemErro(null)
      setMensagemStatus(null)
    },
    onSuccess: async () => {
      setMensagemStatus('Tarefa reenfileirada como pendente.')
      await queryClient.invalidateQueries({ queryKey: CHAVE_RAHZ_ROTINAS })
    },
    onError: (erro) => {
      if (erro instanceof ErroSemRede) {
        setMensagemErro('Sem conexão com a internet no momento. Tente novamente.')
        return
      }
      setMensagemErro(
        erro instanceof Error ? erro.message : 'Não foi possível reenfileirar a tarefa.',
      )
    },
    onSettled: () => {
      setTarefaEmEnvioId(null)
    },
  })

  const mutacaoResumoDiario = useMutation({
    mutationFn: dispararResumoDiarioRahzApi,
    onMutate: () => {
      setMensagemErro(null)
      setMensagemStatus(null)
    },
    onSuccess: ({ resumo }) => {
      setMensagemStatus(descreverResumoDisparo(resumo))
    },
    onError: (erro) => {
      if (erro instanceof ErroSemRede) {
        setMensagemErro('Sem conexão com a internet no momento. Tente novamente.')
        return
      }
      setMensagemErro(
        erro instanceof Error ? erro.message : 'Não foi possível disparar o resumo diário.',
      )
    },
  })

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando rotinas da Rahz">
        <CardHeader>
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-64 max-w-full animate-pulse rounded bg-muted" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="h-24 w-full animate-pulse rounded-md bg-muted" />
          <div className="h-24 w-full animate-pulse rounded-md bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    if (consulta.error instanceof ErroApiAuth && consulta.error.status === 403) {
      return (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
            <Link to="/hoje" className="inline-flex min-h-11 items-center text-primary underline">
              Voltar para Hoje
            </Link>
          </CardContent>
        </Card>
      )
    }

    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl font-semibold">Não foi possível carregar as rotinas</h1>
          </CardTitle>
          <CardDescription>
            {consulta.error instanceof ErroSemRede
              ? 'Sem conexão com a internet no momento.'
              : 'Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
            Tentar de novo
          </Button>
        </CardContent>
      </Card>
    )
  }

  const dados = consulta.data

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="min-w-0 wrap-anywhere">
        <CardHeader className="flex flex-col gap-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle>
                <h1 className="text-2xl font-semibold wrap-anywhere">Rotinas da Rahz</h1>
              </CardTitle>
              <CardDescription className="wrap-anywhere">
                Acompanhe por espaço a última execução, as falhas da semana e reenfileire tarefas que falharam.
              </CardDescription>
            </div>
            <Link
              to="/rahz/espacos"
              className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
            >
              Voltar para espaços
            </Link>
          </div>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 max-w-full wrap-anywhere"
              disabled={mutacaoResumoDiario.isPending}
              onClick={() => mutacaoResumoDiario.mutate()}
            >
              <Mail aria-hidden="true" className="size-4 shrink-0" />
              <span>
                {mutacaoResumoDiario.isPending
                  ? 'Enviando resumo diário...'
                  : 'Enviar resumo diário'}
              </span>
            </Button>
          </div>
        </CardHeader>

        {mensagemStatus || mensagemErro ? (
          <CardContent className="flex flex-col gap-2 pt-0">
            {mensagemStatus ? (
              <p
                role="status"
                className="rounded-md border border-success/40 bg-success/10 p-3 text-sm text-foreground wrap-anywhere"
              >
                {mensagemStatus}
              </p>
            ) : null}
            {mensagemErro ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
              >
                {mensagemErro}
              </p>
            ) : null}
          </CardContent>
        ) : null}
      </Card>

      {dados.espacos.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">Nenhum espaço criado ainda.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {dados.espacos.map((espaco) => (
            <section
              key={espaco.id}
              aria-label={`Rotinas de ${espaco.nome}`}
              className="min-w-0"
            >
              <Card className="min-w-0 wrap-anywhere">
                <CardHeader className="pb-3">
                  <div className="flex min-w-0 items-start gap-2">
                    <Building2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1">
                      <CardTitle>
                        <h2 className="text-lg font-semibold wrap-anywhere">{espaco.nome}</h2>
                      </CardTitle>
                      <CardDescription className="wrap-anywhere">
                        Fuso: {espaco.fuso}
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="flex min-w-0 flex-col gap-3">
                  {espaco.rotinas.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Nenhuma rotina cadastrada para este espaço.
                    </p>
                  ) : (
                    <ul className="flex min-w-0 flex-col gap-3">
                      {espaco.rotinas.map((rotina) => {
                        const textoUltima = formatarUltimaExecucaoRotina(
                          rotina.ultimaExecucaoEm,
                          dados.referenciaEm,
                          espaco.fuso,
                        )
                        const textoFalhas = formatarFalhasSemana(rotina.falhasSemana)
                        const temFalhasSemana = rotina.falhasSemana > 0

                        return (
                          <li
                            key={`${espaco.id}:${rotina.tipo}`}
                            className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-3"
                          >
                            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="font-medium text-foreground wrap-anywhere">
                                  {rotina.nome}
                                </p>
                                <p className="text-xs text-muted-foreground wrap-anywhere">
                                  {rotina.tipo}
                                  {rotina.frequencia
                                    ? ` · ${ROTULOS_FREQUENCIA_ROTINA[rotina.frequencia]}`
                                    : ''}
                                </p>
                              </div>
                              <span
                                className={
                                  temFalhasSemana
                                    ? 'inline-flex shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive'
                                    : 'inline-flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success'
                                }
                              >
                                {temFalhasSemana ? (
                                  <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                                ) : (
                                  <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />
                                )}
                                <span>{textoFalhas}</span>
                              </span>
                            </div>

                            <p className="text-sm text-muted-foreground wrap-anywhere">
                              Última execução: {textoUltima}
                              {rotina.ultimaSituacao
                                ? ` (${ROTULOS_SITUACAO_TAREFA[rotina.ultimaSituacao]})`
                                : ''}
                            </p>

                            {rotina.tarefasParaTentarNovamente.length > 0 ? (
                              <ul
                                aria-label={`Tarefas com falha de ${rotina.nome}`}
                                className="flex min-w-0 flex-col gap-2 border-t border-border pt-2"
                              >
                                {rotina.tarefasParaTentarNovamente.map((tarefa) => {
                                  const emEnvio =
                                    mutacaoTentarNovamente.isPending &&
                                    tarefaEmEnvioId === tarefa.id
                                  return (
                                    <li
                                      key={tarefa.id}
                                      className="flex min-w-0 flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-sm"
                                    >
                                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                        <span className="font-medium text-destructive">
                                          {ROTULOS_SITUACAO_TAREFA[tarefa.situacao]} ({tarefa.tentativas}{' '}
                                          {tarefa.tentativas === 1 ? 'tentativa' : 'tentativas'})
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                          {formatarDataHoraLocalBr(
                                            tarefa.concluidaEm ?? tarefa.atualizadoEm,
                                            espaco.fuso,
                                          )}
                                        </span>
                                      </div>
                                      <p className="text-xs text-foreground wrap-anywhere">
                                        Erro: {tarefa.ultimoErro ?? 'ERRO_DESCONHECIDO'}
                                      </p>
                                      <div className="flex min-w-0 flex-wrap gap-2">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          className="min-h-11 max-w-full wrap-anywhere"
                                          disabled={mutacaoTentarNovamente.isPending}
                                          onClick={() => mutacaoTentarNovamente.mutate(tarefa.id)}
                                        >
                                          <RotateCcw
                                            aria-hidden="true"
                                            className="size-4 shrink-0"
                                          />
                                          <span>
                                            {emEnvio ? 'Reenfileirando...' : 'Tentar de novo'}
                                          </span>
                                        </Button>
                                      </div>
                                    </li>
                                  )
                                })}
                              </ul>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
