import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DIAS_SEMANA,
  formatarDiasSemana,
  formatarHoraCurta,
  ROTULOS_CURTOS_DIA_SEMANA,
  type DiaSemana,
  type GrupoDto,
} from '@/lib/grupos'
import type { LocalDto } from '@/lib/locais'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    return corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarGruposApi(incluirEncerrados: boolean, signal?: AbortSignal): Promise<GrupoDto[]> {
  const url = incluirEncerrados ? '/api/grupos?incluirEncerrados=true' : '/api/grupos'
  const resposta = await fetch(url, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os registros.'))
  }
  const dados = (await resposta.json()) as { grupos?: GrupoDto[] }
  return dados.grupos ?? []
}

async function listarLocaisAtivosApi(signal?: AbortSignal): Promise<LocalDto[]> {
  const resposta = await fetch('/api/locais', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os locais.'))
  }
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

async function criarGrupoApi(entrada: {
  localId: string
  nome: string
  diasSemana: number[]
  horaInicio: string
  duracaoMin: number
  idadeMin: number | null
  idadeMax: number | null
  capacidade: number | null
}): Promise<GrupoDto> {
  const resposta = await fetch('/api/grupos', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível criar o registro.'))
  }
  const dados = (await resposta.json()) as { grupo: GrupoDto }
  return dados.grupo
}

async function encerrarGrupoApi(id: string): Promise<GrupoDto> {
  const resposta = await fetch(`/api/grupos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ encerrar: true }),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível encerrar o registro.'))
  }
  const dados = (await resposta.json()) as { grupo: GrupoDto }
  return dados.grupo
}

const CLASSE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function lerInteiroOpcional(texto: string): number | null {
  const limpo = texto.trim()
  if (!limpo) return null
  const numero = Number(limpo)
  return Number.isInteger(numero) ? numero : Number.NaN
}

export function TelaDemoGrupos({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)

  const [incluirEncerrados, setIncluirEncerrados] = useState(false)
  const [localId, setLocalId] = useState('')
  const [nome, setNome] = useState('')
  const [diasSemana, setDiasSemana] = useState<number[]>([2, 4])
  const [horaInicio, setHoraInicio] = useState('17:00')
  const [duracaoMin, setDuracaoMin] = useState('60')
  const [idadeMin, setIdadeMin] = useState('')
  const [idadeMax, setIdadeMax] = useState('')
  const [capacidade, setCapacidade] = useState('')
  const [erroForm, setErroForm] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [encerrandoId, setEncerrandoId] = useState<string | null>(null)

  const consultaGrupos = useQuery({
    queryKey: ['grupos', espaco.id, incluirEncerrados],
    queryFn: ({ signal }) => listarGruposApi(incluirEncerrados, signal),
    retry: false,
  })

  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, false],
    queryFn: ({ signal }) => listarLocaisAtivosApi(signal),
    retry: false,
  })

  const locaisAtivos = consultaLocais.data ?? []
  const localSelecionado = localId || locaisAtivos[0]?.id || ''

  const mutacaoCriar = useMutation({
    mutationFn: criarGrupoApi,
    onSuccess: async () => {
      setErroForm(null)
      setErroAcao(null)
      setNome('')
      setIdadeMin('')
      setIdadeMax('')
      setCapacidade('')
      setMensagemStatus(`${t('grupo', { maiuscula: true })} cadastrada com sucesso.`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['grupos', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['locais', espaco.id] }),
      ])
    },
    onError: (erro) => {
      setErroForm(erro instanceof Error ? erro.message : 'Não foi possível salvar.')
    },
  })

  const mutacaoEncerrar = useMutation({
    mutationFn: encerrarGrupoApi,
    onMutate: (id) => {
      setEncerrandoId(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async () => {
      setMensagemStatus(`${t('grupo', { maiuscula: true })} encerrada.`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['grupos', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['locais', espaco.id] }),
      ])
    },
    onError: (erro) => {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível encerrar.')
    },
    onSettled: () => {
      setEncerrandoId(null)
    },
  })

  function alternarDia(dia: DiaSemana) {
    setDiasSemana((atuais) =>
      atuais.includes(dia) ? atuais.filter((item) => item !== dia) : [...atuais, dia].sort((a, b) => a - b),
    )
  }

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroForm(null)
    setMensagemStatus(null)

    if (!localSelecionado) {
      setErroForm('Selecione um local ativo.')
      return
    }
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      setErroForm('Informe o nome.')
      return
    }
    if (diasSemana.length === 0) {
      setErroForm('Escolha pelo menos um dia')
      return
    }
    const duracao = Number(duracaoMin)
    const minIdade = lerInteiroOpcional(idadeMin)
    const maxIdade = lerInteiroOpcional(idadeMax)
    const cap = lerInteiroOpcional(capacidade)

    if (!Number.isInteger(duracao)) {
      setErroForm('Informe a duração em minutos inteiros.')
      return
    }
    if (Number.isNaN(minIdade) || Number.isNaN(maxIdade) || Number.isNaN(cap)) {
      setErroForm('Informe números inteiros nos campos numéricos opcionais.')
      return
    }

    mutacaoCriar.mutate({
      localId: localSelecionado,
      nome: nomeLimpo,
      diasSemana,
      horaInicio,
      duracaoMin: duracao,
      idadeMin: minIdade,
      idadeMax: maxIdade,
      capacidade: cap,
    })
  }

  const tituloPlural = t('grupo', { plural: true, maiuscula: true })
  const termoSingular = t('grupo')
  const grupos = consultaGrupos.data ?? []

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="min-w-0">
        <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
          Voltar para início
        </Link>
        <h1 className="text-2xl font-semibold">{tituloPlural} (demonstração)</h1>
        <p className="text-sm text-muted-foreground">
          Prova técnica das rotas de {t('grupo', { plural: true })} em {espaco.nome} (apenas desenvolvimento e teste).
        </p>
      </div>

      {mensagemStatus ? (
        <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
          {mensagemStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {erroAcao}
        </p>
      ) : null}

      <Card className="min-w-0">
        <CardContent className="pt-6">
          <form className="flex min-w-0 flex-col gap-4" onSubmit={aoEnviar} noValidate>
            <h2 className="text-lg font-semibold">Nova {termoSingular}</h2>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="demo-grupo-local">Local</Label>
              <select
                id="demo-grupo-local"
                className={CLASSE_SELECT}
                value={localSelecionado}
                onChange={(e) => setLocalId(e.target.value)}
                disabled={consultaLocais.isPending || locaisAtivos.length === 0}
              >
                {locaisAtivos.length === 0 ? (
                  <option value="">Nenhum local ativo</option>
                ) : (
                  locaisAtivos.map((local) => (
                    <option key={local.id} value={local.id}>
                      {local.nome}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="demo-grupo-nome">Nome</Label>
              <Input
                id="demo-grupo-nome"
                type="text"
                maxLength={120}
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder="Ex.: Infantil 6 a 9"
              />
            </div>

            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium text-foreground">Dias da semana</legend>
              <div className="flex flex-wrap gap-2">
                {DIAS_SEMANA.map((dia) => {
                  const marcado = diasSemana.includes(dia)
                  return (
                    <label
                      key={dia}
                      className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={marcado}
                        onChange={() => alternarDia(dia)}
                      />
                      <span>{ROTULOS_CURTOS_DIA_SEMANA[dia]}</span>
                    </label>
                  )
                })}
              </div>
            </fieldset>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="demo-grupo-hora">Horário</Label>
                <Input
                  id="demo-grupo-hora"
                  type="time"
                  value={horaInicio}
                  onChange={(e) => setHoraInicio(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="demo-grupo-duracao">Duração (min)</Label>
                <Input
                  id="demo-grupo-duracao"
                  type="number"
                  min={15}
                  max={480}
                  value={duracaoMin}
                  onChange={(e) => setDuracaoMin(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="demo-grupo-idade-min">Idade mín.</Label>
                <Input
                  id="demo-grupo-idade-min"
                  type="number"
                  min={0}
                  max={120}
                  value={idadeMin}
                  onChange={(e) => setIdadeMin(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="demo-grupo-idade-max">Idade máx.</Label>
                <Input
                  id="demo-grupo-idade-max"
                  type="number"
                  min={0}
                  max={120}
                  value={idadeMax}
                  onChange={(e) => setIdadeMax(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="demo-grupo-capacidade">Capacidade</Label>
                <Input
                  id="demo-grupo-capacidade"
                  type="number"
                  min={1}
                  max={500}
                  value={capacidade}
                  onChange={(e) => setCapacidade(e.target.value)}
                />
              </div>
            </div>

            {erroForm ? (
              <p role="alert" className="text-sm text-destructive">
                {erroForm}
              </p>
            ) : null}

            <div>
              <Button type="submit" className="min-h-11" disabled={mutacaoCriar.isPending}>
                {mutacaoCriar.isPending ? 'Salvando...' : `Criar ${termoSingular}`}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <div className="flex min-w-0 items-center justify-between gap-2">
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={incluirEncerrados}
            onChange={(e) => setIncluirEncerrados(e.target.checked)}
          />
          <span>Mostrar encerradas</span>
        </label>
      </div>

      {consultaGrupos.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${t('grupo', { plural: true })}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-14 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consultaGrupos.isError ? (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <h2 className="text-lg font-semibold">Não foi possível carregar {t('grupo', { plural: true, artigo: true })}</h2>
            <p className="text-sm text-muted-foreground">
              {consultaGrupos.error instanceof Error
                ? consultaGrupos.error.message
                : 'Ocorreu um problema ao consultar o servidor.'}
            </p>
            <div>
              <Button type="button" className="min-h-11" onClick={() => void consultaGrupos.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : grupos.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhuma {termoSingular} encontrada neste filtro.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label={`${tituloPlural} cadastradas`} className="flex min-w-0 flex-col gap-3">
          {grupos.map((grupo) => {
            const encerrandoEste = encerrandoId === grupo.id && mutacaoEncerrar.isPending
            return (
              <li key={grupo.id} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-foreground wrap-anywhere">
                          {grupo.nome}
                        </h3>
                        {!grupo.ativa ? (
                          <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            Encerrada
                          </span>
                        ) : null}
                      </div>
                      <p className="text-sm text-muted-foreground wrap-anywhere">
                        {grupo.localNome} · {formatarDiasSemana(grupo.diasSemana)} · {formatarHoraCurta(grupo.horaInicio)} ({grupo.duracaoMin} min)
                      </p>
                      {grupo.idadeMin !== null || grupo.idadeMax !== null || grupo.capacidade !== null ? (
                        <p className="text-xs text-muted-foreground">
                          {[
                            grupo.idadeMin !== null && grupo.idadeMax !== null
                              ? `${grupo.idadeMin} a ${grupo.idadeMax} anos`
                              : grupo.idadeMin !== null
                                ? `A partir de ${grupo.idadeMin} anos`
                                : grupo.idadeMax !== null
                                  ? `Até ${grupo.idadeMax} anos`
                                  : null,
                            grupo.capacidade !== null ? `Capacidade ${grupo.capacidade}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                      {grupo.fimEm ? (
                        <p className="text-xs text-muted-foreground">Fim em: {grupo.fimEm}</p>
                      ) : null}
                    </div>

                    {grupo.ativa ? (
                      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          disabled={encerrandoEste}
                          aria-label={`Encerrar ${grupo.nome}`}
                          onClick={() => mutacaoEncerrar.mutate(grupo.id)}
                        >
                          {encerrandoEste ? 'Encerrando...' : 'Encerrar'}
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

export default TelaDemoGrupos
