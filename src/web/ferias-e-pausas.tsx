import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatarDataIsoBr,
  LIMITE_MAX_PERCENTUAL_REGRA_PERIODO,
  LIMITE_MIN_PERCENTUAL_REGRA_PERIODO,
  LIMITE_NOME_REGRA_PERIODO,
  ROTULOS_MOTIVO_PAUSA,
  ROTULOS_TIPO_REGRA_PERIODO,
  TIPOS_REGRA_PERIODO,
  type PausaResumoEspacoDto,
  type RegraPeriodoDto,
  type TipoRegraPeriodo,
} from '@/lib/dinheiro'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiFeriasPausas extends Error {
  readonly details?: Record<string, string[]>

  constructor(message: string, details?: Record<string, string[]>) {
    super(message)
    this.details = details
  }
}

interface LocalOpcao {
  id: string
  nome: string
  ativo: boolean
}

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiFeriasPausas> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiFeriasPausas(primeiroDetalhe || corpo.error?.message || padrao, details)
  } catch {
    return new ErroApiFeriasPausas(padrao)
  }
}

async function listarRegrasPeriodoApi(signal?: AbortSignal): Promise<RegraPeriodoDto[]> {
  const resposta = await fetch('/api/regras-periodo', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar as regras de período.')
  }
  const dados = (await resposta.json()) as { regras?: RegraPeriodoDto[] }
  return dados.regras ?? []
}

async function listarPausasApi(signal?: AbortSignal): Promise<PausaResumoEspacoDto[]> {
  const resposta = await fetch('/api/pausas', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar as pausas individuais.')
  }
  const dados = (await resposta.json()) as { pausas?: PausaResumoEspacoDto[] }
  return dados.pausas ?? []
}

async function listarLocaisApi(signal?: AbortSignal): Promise<LocalOpcao[]> {
  const resposta = await fetch('/api/locais', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os locais.')
  }
  const dados = (await resposta.json()) as { locais?: LocalOpcao[] }
  return (dados.locais ?? []).filter((l) => l.ativo)
}

async function criarRegraPeriodoApi(entrada: {
  nome: string
  inicio: string
  fim: string
  regra: TipoRegraPeriodo
  percentual: number | null
  localId: string | null
}): Promise<RegraPeriodoDto> {
  const resposta = await fetch('/api/regras-periodo', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível salvar a regra de período.')
  }
  const dados = (await resposta.json()) as { regra: RegraPeriodoDto }
  return dados.regra
}

async function encerrarRegraPeriodoApi(id: string): Promise<RegraPeriodoDto> {
  const resposta = await fetch(`/api/regras-periodo/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ativa: false }),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível encerrar a regra de período.')
  }
  const dados = (await resposta.json()) as { regra: RegraPeriodoDto }
  return dados.regra
}

async function encerrarPausaApi(id: string): Promise<void> {
  const resposta = await fetch(`/api/pausas/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ativa: false }),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível encerrar a pausa.')
  }
}

function descreverEfeitoRegra(regra: Pick<RegraPeriodoDto, 'regra' | 'percentual'>): string {
  if (regra.regra === 'desconto' && regra.percentual !== null) {
    return `Desconto de ${regra.percentual}%`
  }
  return ROTULOS_TIPO_REGRA_PERIODO[regra.regra]
}

interface ErrosFormularioRegra {
  nome?: string
  inicio?: string
  fim?: string
  percentual?: string
  localId?: string
  geral?: string
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export default function TelaFeriasEPausas({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)

  const chaveRegras = ['dinheiro', 'regras-periodo', espaco.id] as const
  const chavePausas = ['dinheiro', 'pausas', espaco.id] as const

  const [formularioAberto, setFormularioAberto] = useState(false)
  const [nome, setNome] = useState('')
  const [inicio, setInicio] = useState('')
  const [fim, setFim] = useState('')
  const [regra, setRegra] = useState<TipoRegraPeriodo>('desconto')
  const [percentualTexto, setPercentualTexto] = useState('50')
  const [localId, setLocalId] = useState('')
  const [erros, setErros] = useState<ErrosFormularioRegra>({})
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [idEncerrandoRegra, setIdEncerrandoRegra] = useState<string | null>(null)
  const [idEncerrandoPausa, setIdEncerrandoPausa] = useState<string | null>(null)

  const refNome = useRef<HTMLInputElement>(null)
  const refInicio = useRef<HTMLInputElement>(null)
  const refFim = useRef<HTMLInputElement>(null)
  const refPercentual = useRef<HTMLInputElement>(null)

  const consultaRegras = useQuery({
    queryKey: chaveRegras,
    queryFn: ({ signal }) => listarRegrasPeriodoApi(signal),
    retry: false,
  })

  const consultaPausas = useQuery({
    queryKey: chavePausas,
    queryFn: ({ signal }) => listarPausasApi(signal),
    retry: false,
  })

  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, 'ativos-ferias'],
    queryFn: ({ signal }) => listarLocaisApi(signal),
    enabled: formularioAberto,
    retry: false,
  })

  const mutacaoCriarRegra = useMutation({
    mutationFn: criarRegraPeriodoApi,
    onMutate: () => {
      setErros({})
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (criada) => {
      setNome('')
      setInicio('')
      setFim('')
      setRegra('desconto')
      setPercentualTexto('50')
      setLocalId('')
      setErros({})
      setFormularioAberto(false)
      setMensagemStatus(`Regra "${criada.nome}" criada.`)
      await queryClient.invalidateQueries({ queryKey: chaveRegras })
    },
    onError: (falha) => {
      if (falha instanceof ErroApiFeriasPausas && falha.details) {
        const novos: ErrosFormularioRegra = {
          nome: falha.details.nome?.[0],
          inicio: falha.details.inicio?.[0],
          fim: falha.details.fim?.[0],
          percentual: falha.details.percentual?.[0],
          localId: falha.details.localId?.[0],
        }
        if (!novos.nome && !novos.inicio && !novos.fim && !novos.percentual && !novos.localId) {
          novos.geral = falha.message
        }
        setErros(novos)
        if (novos.nome) refNome.current?.focus()
        else if (novos.inicio) refInicio.current?.focus()
        else if (novos.fim) refFim.current?.focus()
        else if (novos.percentual) refPercentual.current?.focus()
        return
      }
      setErros({
        geral:
          falha instanceof Error ? falha.message : 'Não foi possível salvar a regra de período.',
      })
    },
  })

  const mutacaoEncerrarRegra = useMutation({
    mutationFn: encerrarRegraPeriodoApi,
    onMutate: (id) => {
      setIdEncerrandoRegra(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (encerrada) => {
      setMensagemStatus(`Regra "${encerrada.nome}" encerrada.`)
      await queryClient.invalidateQueries({ queryKey: chaveRegras })
    },
    onError: (falha) => {
      setErroAcao(
        falha instanceof Error ? falha.message : 'Não foi possível encerrar a regra de período.',
      )
    },
    onSettled: () => {
      setIdEncerrandoRegra(null)
    },
  })

  const mutacaoEncerrarPausa = useMutation({
    mutationFn: encerrarPausaApi,
    onMutate: (id) => {
      setIdEncerrandoPausa(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async () => {
      setMensagemStatus('Pausa encerrada.')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: chavePausas }),
        queryClient.invalidateQueries({ queryKey: ['plano-ficha', espaco.id] }),
      ])
    },
    onError: (falha) => {
      setErroAcao(falha instanceof Error ? falha.message : 'Não foi possível encerrar a pausa.')
    },
    onSettled: () => {
      setIdEncerrandoPausa(null)
    },
  })

  function abrirFormulario() {
    setErros({})
    setErroAcao(null)
    setMensagemStatus(null)
    setFormularioAberto(true)
  }

  function aoSubmeterRegra(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (mutacaoCriarRegra.isPending) return

    const novosErros: ErrosFormularioRegra = {}
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      novosErros.nome = 'Informe o nome da regra.'
    } else if (nomeLimpo.length > LIMITE_NOME_REGRA_PERIODO) {
      novosErros.nome = `Use no máximo ${LIMITE_NOME_REGRA_PERIODO} caracteres.`
    }

    if (!inicio) {
      novosErros.inicio = 'Informe a data de início.'
    }
    if (!fim) {
      novosErros.fim = 'Informe a data final.'
    } else if (inicio && fim < inicio) {
      novosErros.fim = 'A data final não pode ser anterior à data de início.'
    }

    let percentualNumero: number | null = null
    if (regra === 'desconto') {
      const limpo = percentualTexto.trim()
      const parsed = /^\d+$/.test(limpo) ? Number(limpo) : Number.NaN
      if (
        Number.isNaN(parsed) ||
        parsed < LIMITE_MIN_PERCENTUAL_REGRA_PERIODO ||
        parsed > LIMITE_MAX_PERCENTUAL_REGRA_PERIODO
      ) {
        novosErros.percentual = `Informe um percentual inteiro entre ${LIMITE_MIN_PERCENTUAL_REGRA_PERIODO} e ${LIMITE_MAX_PERCENTUAL_REGRA_PERIODO}.`
      } else {
        percentualNumero = parsed
      }
    }

    if (novosErros.nome || novosErros.inicio || novosErros.fim || novosErros.percentual) {
      setErros(novosErros)
      if (novosErros.nome) refNome.current?.focus()
      else if (novosErros.inicio) refInicio.current?.focus()
      else if (novosErros.fim) refFim.current?.focus()
      else if (novosErros.percentual) refPercentual.current?.focus()
      return
    }

    setErros({})
    mutacaoCriarRegra.mutate({
      nome: nomeLimpo,
      inicio,
      fim,
      regra,
      percentual: percentualNumero,
      localId: localId || null,
    })
  }

  const ocupado =
    mutacaoCriarRegra.isPending ||
    mutacaoEncerrarRegra.isPending ||
    mutacaoEncerrarPausa.isPending

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">Férias e pausas</h1>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Regras de período e pausas individuais criadas após uma cobrança já gerada não alteram essa cobrança.
          </p>
        </div>
        {!formularioAberto ? (
          <Button type="button" className="min-h-11 shrink-0" onClick={abrirFormulario}>
            Nova regra
          </Button>
        ) : null}
      </div>

      {mensagemStatus ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagemStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erroAcao}
        </p>
      ) : null}

      {formularioAberto ? (
        <Card className="min-w-0">
          <CardContent className="pt-6">
            <form className="flex min-w-0 flex-col gap-4" noValidate onSubmit={aoSubmeterRegra}>
              <h2 className="text-lg font-semibold wrap-anywhere">Nova regra de período</h2>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="regra-nome">Nome</Label>
                <Input
                  ref={refNome}
                  id="regra-nome"
                  type="text"
                  maxLength={LIMITE_NOME_REGRA_PERIODO}
                  placeholder="Ex.: Recesso de inverno"
                  value={nome}
                  disabled={mutacaoCriarRegra.isPending}
                  aria-invalid={erros.nome ? 'true' : undefined}
                  aria-describedby={erros.nome ? 'regra-nome-erro' : undefined}
                  onChange={(e) => {
                    setNome(e.target.value)
                    if (erros.nome) setErros((atual) => ({ ...atual, nome: undefined }))
                  }}
                />
                {erros.nome ? (
                  <p id="regra-nome-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.nome}
                  </p>
                ) : null}
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="regra-inicio">Início</Label>
                  <Input
                    ref={refInicio}
                    id="regra-inicio"
                    type="date"
                    value={inicio}
                    disabled={mutacaoCriarRegra.isPending}
                    aria-invalid={erros.inicio ? 'true' : undefined}
                    aria-describedby={erros.inicio ? 'regra-inicio-erro' : undefined}
                    onChange={(e) => {
                      setInicio(e.target.value)
                      if (erros.inicio) setErros((atual) => ({ ...atual, inicio: undefined }))
                    }}
                  />
                  {erros.inicio ? (
                    <p id="regra-inicio-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                      {erros.inicio}
                    </p>
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="regra-fim">Fim</Label>
                  <Input
                    ref={refFim}
                    id="regra-fim"
                    type="date"
                    value={fim}
                    disabled={mutacaoCriarRegra.isPending}
                    aria-invalid={erros.fim ? 'true' : undefined}
                    aria-describedby={erros.fim ? 'regra-fim-erro' : undefined}
                    onChange={(e) => {
                      setFim(e.target.value)
                      if (erros.fim) setErros((atual) => ({ ...atual, fim: undefined }))
                    }}
                  />
                  {erros.fim ? (
                    <p id="regra-fim-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                      {erros.fim}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="regra-tipo">Tipo de regra</Label>
                <select
                  id="regra-tipo"
                  className={CLASSE_SELECT}
                  value={regra}
                  disabled={mutacaoCriarRegra.isPending}
                  onChange={(e) => {
                    const proximo = e.target.value as TipoRegraPeriodo
                    setRegra(proximo)
                    setErros((atual) => ({ ...atual, percentual: undefined }))
                  }}
                >
                  {TIPOS_REGRA_PERIODO.map((tipo) => (
                    <option key={tipo} value={tipo}>
                      {ROTULOS_TIPO_REGRA_PERIODO[tipo]}
                    </option>
                  ))}
                </select>
              </div>

              {regra === 'desconto' ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="regra-percentual">Percentual de desconto (%)</Label>
                  <Input
                    ref={refPercentual}
                    id="regra-percentual"
                    type="number"
                    inputMode="numeric"
                    min={LIMITE_MIN_PERCENTUAL_REGRA_PERIODO}
                    max={LIMITE_MAX_PERCENTUAL_REGRA_PERIODO}
                    value={percentualTexto}
                    disabled={mutacaoCriarRegra.isPending}
                    aria-invalid={erros.percentual ? 'true' : undefined}
                    aria-describedby={erros.percentual ? 'regra-percentual-erro' : undefined}
                    onChange={(e) => {
                      setPercentualTexto(e.target.value)
                      if (erros.percentual) {
                        setErros((atual) => ({ ...atual, percentual: undefined }))
                      }
                    }}
                  />
                  {erros.percentual ? (
                    <p
                      id="regra-percentual-erro"
                      role="alert"
                      className="text-sm text-destructive wrap-anywhere"
                    >
                      {erros.percentual}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="regra-local">Local (opcional)</Label>
                <select
                  id="regra-local"
                  className={CLASSE_SELECT}
                  value={localId}
                  disabled={mutacaoCriarRegra.isPending || consultaLocais.isPending}
                  onChange={(e) => setLocalId(e.target.value)}
                >
                  <option value="">Todos os locais (regra geral)</option>
                  {(consultaLocais.data ?? []).map((local) => (
                    <option key={local.id} value={local.id}>
                      {local.nome}
                    </option>
                  ))}
                </select>
              </div>

              {erros.geral ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.geral}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={mutacaoCriarRegra.isPending}>
                  {mutacaoCriarRegra.isPending ? 'Salvando...' : 'Salvar regra'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={mutacaoCriarRegra.isPending}
                  onClick={() => {
                    setErros({})
                    setFormularioAberto(false)
                  }}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="titulo-regras-periodo" className="flex min-w-0 flex-col gap-3">
        <h2 id="titulo-regras-periodo" className="text-lg font-semibold wrap-anywhere">
          Regras de período
        </h2>

        {consultaRegras.isPending ? (
          <Card aria-busy="true" aria-label="Carregando regras de período">
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="h-6 w-44 max-w-full animate-pulse rounded bg-muted" />
              <div className="h-16 w-full animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        ) : consultaRegras.isError ? (
          <Card>
            <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
              <p className="text-sm text-destructive wrap-anywhere">
                {consultaRegras.error instanceof Error
                  ? consultaRegras.error.message
                  : 'Não foi possível carregar as regras de período.'}
              </p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void consultaRegras.refetch()}
                >
                  Tentar de novo
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : consultaRegras.data.length === 0 ? (
          <Card>
            <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
              <p className="text-base font-semibold wrap-anywhere">Nenhuma regra ativa ou futura</p>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Cadastre regras de férias ou recessos para aplicar descontos ou pausar cobranças automaticamente.
              </p>
              {!formularioAberto ? (
                <div>
                  <Button type="button" className="min-h-11" onClick={abrirFormulario}>
                    Criar primeira regra
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ) : (
          <Card className="min-w-0">
            <CardContent className="flex min-w-0 flex-col pt-6">
              <ul
                aria-label="Lista de regras de período"
                className="flex min-w-0 flex-col divide-y divide-border"
              >
                {consultaRegras.data.map((item) => {
                  const encerrando = idEncerrandoRegra === item.id
                  return (
                    <li
                      key={item.id}
                      className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 flex-1 text-base font-medium text-foreground wrap-anywhere">
                          {item.nome}
                        </span>
                        <span className="shrink-0 text-sm font-semibold text-foreground">
                          {descreverEfeitoRegra(item)}
                        </span>
                      </div>

                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="wrap-anywhere">
                            {formatarDataIsoBr(item.inicio)} a {formatarDataIsoBr(item.fim)}
                          </span>
                          <span className="rounded-md border border-border px-2 py-0.5 wrap-anywhere">
                            {item.localNome ? item.localNome : 'Todos os locais'}
                          </span>
                        </div>

                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 shrink-0"
                          aria-label={`Encerrar regra ${item.nome}`}
                          disabled={ocupado}
                          onClick={() => mutacaoEncerrarRegra.mutate(item.id)}
                        >
                          {encerrando ? 'Encerrando...' : 'Encerrar'}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>

      <section aria-labelledby="titulo-pausas-individuais" className="flex min-w-0 flex-col gap-3">
        <h2 id="titulo-pausas-individuais" className="text-lg font-semibold wrap-anywhere">
          Pausas individuais
        </h2>

        {consultaPausas.isPending ? (
          <Card aria-busy="true" aria-label="Carregando pausas individuais">
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="h-6 w-44 max-w-full animate-pulse rounded bg-muted" />
              <div className="h-16 w-full animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        ) : consultaPausas.isError ? (
          <Card>
            <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
              <p className="text-sm text-destructive wrap-anywhere">
                {consultaPausas.error instanceof Error
                  ? consultaPausas.error.message
                  : 'Não foi possível carregar as pausas individuais.'}
              </p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void consultaPausas.refetch()}
                >
                  Tentar de novo
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : consultaPausas.data.length === 0 ? (
          <Card>
            <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
              <p className="text-base font-semibold wrap-anywhere">Nenhuma pausa ativa ou futura</p>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Para pausar {t('oferta', { artigo: true })}, abra a ficha de {t('cliente', { artigo: true })}.
              </p>
            </CardContent>
          </Card>
        ) : (
          <Card className="min-w-0">
            <CardContent className="flex min-w-0 flex-col pt-6">
              <ul
                aria-label="Lista de pausas individuais"
                className="flex min-w-0 flex-col divide-y divide-border"
              >
                {consultaPausas.data.map((pausa) => {
                  const encerrando = idEncerrandoPausa === pausa.id
                  const tituloPessoa = pausa.pessoaNome ?? t('cliente', { maiuscula: true })
                  return (
                    <li
                      key={pausa.id}
                      className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                        {pausa.pessoaId ? (
                          <Link
                            to="/clientes/$id"
                            params={{ id: pausa.pessoaId }}
                            className="min-w-0 flex-1 text-base font-medium text-primary underline-offset-4 hover:underline wrap-anywhere"
                          >
                            {tituloPessoa}
                          </Link>
                        ) : (
                          <span className="min-w-0 flex-1 text-base font-medium text-foreground wrap-anywhere">
                            {tituloPessoa}
                          </span>
                        )}
                        <span className="shrink-0 text-sm text-foreground">
                          {formatarDataIsoBr(pausa.inicio)} a {formatarDataIsoBr(pausa.fim)}
                        </span>
                      </div>

                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {pausa.ofertaNome ? (
                            <span className="wrap-anywhere">{pausa.ofertaNome}</span>
                          ) : null}
                          {pausa.localNome ? (
                            <span className="rounded-md border border-border px-2 py-0.5 wrap-anywhere">
                              {pausa.localNome}
                            </span>
                          ) : null}
                          {pausa.motivo ? (
                            <span className="rounded-md border border-border px-2 py-0.5 wrap-anywhere">
                              {ROTULOS_MOTIVO_PAUSA[pausa.motivo]}
                            </span>
                          ) : null}
                        </div>

                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 shrink-0"
                          aria-label={`Encerrar pausa de ${tituloPessoa}`}
                          disabled={ocupado}
                          onClick={() => mutacaoEncerrarPausa.mutate(pausa.id)}
                        >
                          {encerrando ? 'Encerrando...' : 'Encerrar'}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>
    </div>
  )
}
