import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  deslocarDataIso,
  formatarCabecalhoDia,
  formatarDataCurta,
  MOTIVO_RECESSO,
  obterMotivosCancelamentoPacote,
  rotuloMotivoCancelamento,
  ROTULOS_SITUACAO_COMPROMISSO,
  type CompromissoDto,
  type MotivoCancelamento,
  type RespostaSemanaAgenda,
} from '@/lib/agenda'
import { flexaoGenero } from '@/lib/implantacao'
import { obterPacote } from '@/pacotes'
import type { GrupoDto } from '@/lib/grupos'
import type { EspacoUsuario } from './espacos-api'
import { useBloco } from './use-bloco'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
  }
}

interface ResumoDisparoAgendador {
  espacosAvaliados: number
  tarefasCriadas: number
  tarefasProcessadas: number
  feitas: number
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    return corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function buscarSemanaAgendaApi(
  inicio: string | null,
  grupoId: string,
  signal?: AbortSignal,
): Promise<RespostaSemanaAgenda> {
  const params = new URLSearchParams()
  if (inicio) params.set('inicio', inicio)
  if (grupoId) params.set('grupoId', grupoId)
  const query = params.toString()
  const url = query ? `/api/agenda/semana?${query}` : '/api/agenda/semana'
  const resposta = await fetch(url, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a agenda da semana.'))
  }
  return (await resposta.json()) as RespostaSemanaAgenda
}

async function listarGruposFiltroApi(signal?: AbortSignal): Promise<GrupoDto[]> {
  const resposta = await fetch('/api/grupos?incluirEncerrados=true', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista de filtros.'))
  }
  const dados = (await resposta.json()) as { grupos?: GrupoDto[] }
  return dados.grupos ?? []
}

async function dispararRotinaDiariaApi(): Promise<ResumoDisparoAgendador> {
  const resposta = await fetch('/api/admin/agendador/disparar', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gatilho: 'diaria' }),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível disparar a rotina diária.'))
  }
  const dados = (await resposta.json()) as { resultado: ResumoDisparoAgendador }
  return dados.resultado
}

async function enviarAcaoAgendaApi(caminho: string, corpo: Record<string, unknown>, padrao: string): Promise<void> {
  const resposta = await fetch(caminho, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, padrao))
}

type AcaoAberta = { id: string; tipo: 'cancelar' | 'remarcar' } | null

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function TelaDemoAgenda({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { ligado } = useBloco(espaco)
  const { pode } = usePapel(espaco)
  const { t, dicionario } = useTermos(espaco)
  const presencaLigada = ligado('presenca')
  const termoPresenca = t('presenca')
  const rotuloChamadaFeita = `${t('presenca', { maiuscula: true })} ${flexaoGenero(t, 'presenca', 'feito', 'feita')}`
  const motivosPacote = obterMotivosCancelamentoPacote(obterPacote(espaco.pacoteId))
  const femininoCompromisso = dicionario.compromisso.genero === 'f'
  const rotuloMotivo = (motivo: MotivoCancelamento) =>
    rotuloMotivoCancelamento(motivo, t, dicionario.organizacao.genero)

  const [acaoAberta, setAcaoAberta] = useState<AcaoAberta>(null)
  const [motivoEscolhido, setMotivoEscolhido] = useState<MotivoCancelamento>(motivosPacote[0] ?? 'outro')
  const [novoDia, setNovoDia] = useState('')
  const [novaHora, setNovaHora] = useState('')
  const [extraAberta, setExtraAberta] = useState(false)
  const [extraGrupoId, setExtraGrupoId] = useState('')
  const [extraDia, setExtraDia] = useState('')
  const [extraHora, setExtraHora] = useState('17:00')
  const [erroAcao, setErroAcao] = useState<string | null>(null)

  const [inicioSemana, setInicioSemana] = useState<string | null>(null)
  const [grupoId, setGrupoId] = useState('')
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [erroDisparo, setErroDisparo] = useState<string | null>(null)

  const consultaSemana = useQuery({
    queryKey: ['agenda-semana', espaco.id, inicioSemana ?? 'atual', grupoId || 'todos'],
    queryFn: ({ signal }) => buscarSemanaAgendaApi(inicioSemana, grupoId, signal),
    retry: false,
  })

  const consultaGrupos = useQuery({
    queryKey: ['grupos', espaco.id, true],
    queryFn: ({ signal }) => listarGruposFiltroApi(signal),
    retry: false,
  })

  const mutacaoDisparar = useMutation({
    mutationFn: dispararRotinaDiariaApi,
    onMutate: () => {
      setErroDisparo(null)
      setMensagemStatus(null)
    },
    onSuccess: async (resumo) => {
      setMensagemStatus(
        `Rotina diária executada (${resumo.tarefasCriadas} tarefa(s) criada(s), ${resumo.feitas} concluída(s)).`,
      )
      await queryClient.invalidateQueries({ queryKey: ['agenda-semana', espaco.id] })
    },
    onError: (erro) => {
      setErroDisparo(erro instanceof Error ? erro.message : 'Não foi possível disparar a rotina diária.')
    },
  })

  const mutacaoAcao = useMutation({
    mutationFn: (pedido: { caminho: string; corpo: Record<string, unknown>; padrao: string; sucesso: string }) =>
      enviarAcaoAgendaApi(pedido.caminho, pedido.corpo, pedido.padrao),
    onMutate: () => {
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (_dados, pedido) => {
      setAcaoAberta(null)
      setExtraAberta(false)
      setMensagemStatus(pedido.sucesso)
      await queryClient.invalidateQueries({ queryKey: ['agenda-semana', espaco.id] })
    },
    onError: (erro) => setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível salvar.'),
  })

  function abrirAcao(item: CompromissoDto, tipo: 'cancelar' | 'remarcar') {
    setErroAcao(null)
    setAcaoAberta({ id: item.id, tipo })
    setMotivoEscolhido(motivosPacote[0] ?? 'outro')
    setNovoDia(item.dia)
    setNovaHora(item.horaInicio)
  }

  const termoCompromisso = t('compromisso')
  const termoCompromissoMaiusculo = t('compromisso', { maiuscula: true })
  const rotuloCancelada = femininoCompromisso ? 'Cancelada' : 'Cancelado'
  const rotuloRemarcada = femininoCompromisso ? 'Remarcada' : 'Remarcado'

  const semana = consultaSemana.data?.semana
  const grupos = consultaGrupos.data ?? []

  const porDia = useMemo(() => {
    const itens = consultaSemana.data?.compromissos ?? []
    const mapa = new Map<string, CompromissoDto[]>()
    for (const item of itens) {
      const lista = mapa.get(item.dia) ?? []
      lista.push(item)
      mapa.set(item.dia, lista)
    }
    return Array.from(mapa.entries())
  }, [consultaSemana.data?.compromissos])

  const termoGrupoSingular = t('grupo', { maiuscula: true })
  const termoGrupoPlural = t('grupo', { plural: true })

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
            Voltar para início
          </Link>
          {pode('dono') ? (
            <Link to="/demo/grupos" className="inline-flex min-h-11 items-center text-sm text-primary underline">
              Abrir {termoGrupoPlural} (demonstração)
            </Link>
          ) : null}
        </div>
        <h1 className="text-2xl font-semibold wrap-anywhere">Agenda da semana (demonstração)</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Aulas geradas automaticamente em {espaco.nome} (apenas desenvolvimento e teste).
        </p>
      </div>

      {mensagemStatus ? (
        <p
          role="status"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          {mensagemStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere">
          {erroAcao}
        </p>
      ) : null}

      {erroDisparo ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere"
        >
          {erroDisparo}
        </p>
      ) : null}

      <Card className="min-w-0">
        <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground wrap-anywhere">
                {semana
                  ? `Semana de ${formatarDataCurta(semana.inicio)} a ${formatarDataCurta(semana.fim)}`
                  : 'Semana atual'}
              </p>
              {semana ? (
                <span className="text-xs text-muted-foreground wrap-anywhere">
                  Hoje no espaço: {formatarDataCurta(semana.hoje)} ({semana.fuso})
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-w-full whitespace-normal"
                disabled={!semana}
                onClick={() => {
                  if (semana) setInicioSemana(deslocarDataIso(semana.inicio, -7))
                }}
              >
                Semana anterior
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-w-full whitespace-normal"
                onClick={() => setInicioSemana(null)}
              >
                Esta semana
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-w-full whitespace-normal"
                disabled={!semana}
                onClick={() => {
                  if (semana) setInicioSemana(deslocarDataIso(semana.inicio, 7))
                }}
              >
                Próxima semana
              </Button>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="demo-agenda-grupo">{termoGrupoSingular}</Label>
            <select
              id="demo-agenda-grupo"
              className={CLASSE_SELECT}
              value={grupoId}
              onChange={(e) => setGrupoId(e.target.value)}
            >
              <option value="">Todas ({termoGrupoPlural})</option>
              {grupos.map((grupo) => (
                <option key={grupo.id} value={grupo.id}>
                  {grupo.nome}
                  {!grupo.ativa ? ' (encerrada)' : ''}
                </option>
              ))}
            </select>
          </div>

          {pode('dono') || grupos.some(g => g.podeGerir) ? (
            <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-3">
              {!extraAberta ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 max-w-full whitespace-normal"
                    onClick={() => {
                      setErroAcao(null)
                      setExtraAberta(true)
                      setExtraGrupoId(grupos.find((g) => g.ativa && (pode('dono') || g.podeGerir))?.id ?? '')
                      setExtraDia(semana?.hoje ?? '')
                    }}
                  >
                    {termoCompromissoMaiusculo} extra
                  </Button>
                </div>
              ) : (
                <form
                  aria-label={`${termoCompromissoMaiusculo} extra`}
                  className="flex min-w-0 flex-col gap-3"
                  onSubmit={(evento) => {
                    evento.preventDefault()
                    mutacaoAcao.mutate({
                      caminho: '/api/agenda/compromissos',
                      corpo: { grupoId: extraGrupoId, dia: extraDia, horaInicio: extraHora },
                      padrao: 'Não foi possível salvar.',
                      sucesso: `${termoCompromissoMaiusculo} extra ${femininoCompromisso ? 'criada' : 'criado'}.`,
                    })
                  }}
                >
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor="agenda-extra-grupo">{termoGrupoSingular}</Label>
                    <select
                      id="agenda-extra-grupo"
                      className={CLASSE_SELECT}
                      value={extraGrupoId}
                      onChange={(e) => setExtraGrupoId(e.target.value)}
                    >
                      {grupos
                        .filter((grupo) => grupo.ativa && (pode('dono') || grupo.podeGerir))
                        .map((grupo) => (
                          <option key={grupo.id} value={grupo.id}>
                            {grupo.nome}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label htmlFor="agenda-extra-dia">Dia</Label>
                      <Input id="agenda-extra-dia" type="date" value={extraDia} onChange={(e) => setExtraDia(e.target.value)} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label htmlFor="agenda-extra-hora">Horário</Label>
                      <Input id="agenda-extra-hora" type="time" value={extraHora} onChange={(e) => setExtraHora(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" className="min-h-11" disabled={mutacaoAcao.isPending || !extraGrupoId}>
                      Salvar
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => setExtraAberta(false)}>
                      Voltar
                    </Button>
                  </div>
                </form>
              )}
            </div>
          ) : null}

          {pode('rahz') ? (
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
              <Button
                type="button"
                className="min-h-11 max-w-full whitespace-normal"
                disabled={mutacaoDisparar.isPending}
                onClick={() => mutacaoDisparar.mutate()}
              >
                {mutacaoDisparar.isPending ? 'Disparando rotina...' : 'Disparar rotina diária'}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {consultaSemana.isPending ? (
        <Card aria-busy="true" aria-label="Carregando agenda da semana">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consultaSemana.isError ? (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <h2 className="text-lg font-semibold">Não foi possível carregar a agenda</h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consultaSemana.error instanceof Error
                ? consultaSemana.error.message
                : 'Ocorreu um problema ao consultar o servidor.'}
            </p>
            <div>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => void consultaSemana.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : porDia.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhuma aula programada nesta semana para este filtro.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {porDia.map(([dia, itens]) => (
            <section key={dia} aria-label={formatarCabecalhoDia(dia)} className="flex min-w-0 flex-col gap-2">
              <h2 className="text-base font-semibold text-foreground wrap-anywhere">
                {formatarCabecalhoDia(dia)}
              </h2>
              <ul className="flex min-w-0 flex-col gap-2">
                {itens.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <Card className="min-w-0 wrap-anywhere">
                      <CardContent className="flex min-w-0 flex-col gap-1.5 pt-4 pb-4">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {item.horaInicio}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {item.duracaoMin} min
                          </span>
                          <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            {item.situacao === 'realizada' && presencaLigada
                              ? rotuloChamadaFeita
                              : ROTULOS_SITUACAO_COMPROMISSO[item.situacao]}
                          </span>
                          {item.tipo === 'extra' ? (
                            <span className="rounded border border-border px-2 py-0.5 text-xs text-muted-foreground">
                              {termoCompromissoMaiusculo} extra
                            </span>
                          ) : null}
                        </div>
                        <p
                          className={`text-base font-medium wrap-anywhere ${item.situacao === 'cancelada' ? 'text-muted-foreground line-through' : 'text-foreground'}`}
                        >
                          {item.grupoNome ?? 'Compromisso avulso'}
                        </p>
                        <p className="text-sm text-muted-foreground wrap-anywhere">
                          {item.localNome}
                        </p>
                        {item.situacao === 'cancelada' && item.motivoCancelamento ? (
                          <p className="text-sm font-medium text-foreground wrap-anywhere">
                            {item.motivoCancelamento === 'remarcada' && item.remarcadaPara
                              ? `${rotuloRemarcada} para ${formatarDataCurta(item.remarcadaPara)}`
                              : item.motivoCancelamento === MOTIVO_RECESSO && item.motivoDetalhe
                                ? `${rotuloMotivo(MOTIVO_RECESSO)}: ${item.motivoDetalhe}`
                                : `${rotuloCancelada}: ${rotuloMotivo(item.motivoCancelamento as MotivoCancelamento).toLowerCase()}`}
                          </p>
                        ) : null}
                        {(() => {
                          const podeAbrirChamada =
                            presencaLigada &&
                            (item.situacao === 'prevista' || item.situacao === 'realizada') &&
                            Boolean(semana && item.dia <= semana.hoje)
                          const mostrarAcoesDono =
                            (pode('dono') || item.podeGerir) && item.situacao === 'prevista' && acaoAberta?.id !== item.id
                          if (!podeAbrirChamada && !mostrarAcoesDono) return null
                          return (
                            <div className="flex flex-wrap gap-2 pt-1">
                              {podeAbrirChamada ? (
                                <Link
                                  to="/compromissos/$id/chamada"
                                  params={{ id: item.id }}
                                  aria-label={`Fazer ${termoPresenca} de ${item.grupoNome ?? termoCompromisso} às ${item.horaInicio}`}
                                  className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                >
                                  Fazer {termoPresenca}
                                </Link>
                              ) : null}
                              {mostrarAcoesDono ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11"
                                    aria-label={`Cancelar ${termoCompromisso} de ${item.horaInicio}`}
                                    onClick={() => abrirAcao(item, 'cancelar')}
                                  >
                                    Cancelar
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11"
                                    aria-label={`Remarcar ${termoCompromisso} de ${item.horaInicio}`}
                                    onClick={() => abrirAcao(item, 'remarcar')}
                                  >
                                    Remarcar
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          )
                        })()}
                        {acaoAberta?.id === item.id && acaoAberta.tipo === 'cancelar' ? (
                          <form
                            aria-label={`Cancelar ${termoCompromisso}`}
                            className="flex min-w-0 flex-col gap-2 pt-1"
                            onSubmit={(evento) => {
                              evento.preventDefault()
                              mutacaoAcao.mutate({
                                caminho: `/api/agenda/compromissos/${encodeURIComponent(item.id)}/cancelar`,
                                corpo: { motivo: motivoEscolhido },
                                padrao: 'Não foi possível cancelar.',
                                sucesso: `${termoCompromissoMaiusculo} ${rotuloCancelada.toLowerCase()}.`,
                              })
                            }}
                          >
                            <Label htmlFor={`motivo-${item.id}`}>Motivo</Label>
                            <select
                              id={`motivo-${item.id}`}
                              className={CLASSE_SELECT}
                              value={motivoEscolhido}
                              onChange={(e) => setMotivoEscolhido(e.target.value as MotivoCancelamento)}
                            >
                              {motivosPacote.map((motivo) => (
                                <option key={motivo} value={motivo}>
                                  {rotuloMotivo(motivo)}
                                </option>
                              ))}
                            </select>
                            <div className="flex flex-wrap gap-2">
                              <Button type="submit" className="min-h-11" disabled={mutacaoAcao.isPending}>
                                Confirmar cancelamento
                              </Button>
                              <Button type="button" variant="outline" className="min-h-11" onClick={() => setAcaoAberta(null)}>
                                Voltar
                              </Button>
                            </div>
                          </form>
                        ) : null}
                        {acaoAberta?.id === item.id && acaoAberta.tipo === 'remarcar' ? (
                          <form
                            aria-label={`Remarcar ${termoCompromisso}`}
                            className="flex min-w-0 flex-col gap-2 pt-1"
                            onSubmit={(evento) => {
                              evento.preventDefault()
                              mutacaoAcao.mutate({
                                caminho: `/api/agenda/compromissos/${encodeURIComponent(item.id)}/remarcar`,
                                corpo: { dia: novoDia, horaInicio: novaHora },
                                padrao: 'Não foi possível remarcar.',
                                sucesso: `${termoCompromissoMaiusculo} ${rotuloRemarcada.toLowerCase()} para ${formatarDataCurta(novoDia)}.`,
                              })
                            }}
                          >
                            <div className="grid grid-cols-2 gap-3">
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor={`novo-dia-${item.id}`}>Novo dia</Label>
                                <Input id={`novo-dia-${item.id}`} type="date" value={novoDia} onChange={(e) => setNovoDia(e.target.value)} />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor={`nova-hora-${item.id}`}>Horário</Label>
                                <Input id={`nova-hora-${item.id}`} type="time" value={novaHora} onChange={(e) => setNovaHora(e.target.value)} />
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button type="submit" className="min-h-11" disabled={mutacaoAcao.isPending}>
                                Confirmar remarcação
                              </Button>
                              <Button type="button" variant="outline" className="min-h-11" onClick={() => setAcaoAberta(null)}>
                                Voltar
                              </Button>
                            </div>
                          </form>
                        ) : null}
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

export default TelaDemoAgenda
