import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Pencil, Plus, Target, TrendingDown, TrendingUp } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarDataIsoBr } from '@/lib/dinheiro'
import { obterUltimoDiaMesIso, type UnidadeIndicador } from '@/lib/indicadores'
import {
  converterTextoParaValorAlvoMeta,
  formatarResumoRitmoMeta,
  formatarValorIndicadorMeta,
  formatarValorParaInputMeta,
  mensagemPrazoFluxoMensal,
  ROTULOS_SITUACAO_META,
  ROTULOS_TIPO_RITMO,
  type IndicadorDisponivelMetaDto,
  type MetaCalculadaDto,
  type RespostaMetasDto,
  type SituacaoMeta,
} from '@/lib/metas'
import type { EspacoUsuario } from './espacos-api'

interface CorpoErroApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiMetas extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: Record<string, string[]>

  constructor(message: string, status: number, code?: string, details?: Record<string, string[]>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

async function consultarMetasApi(
  incluirInativas: boolean,
  signal?: AbortSignal,
): Promise<RespostaMetasDto> {
  const query = incluirInativas ? '?incluirInativas=true' : ''
  let resposta: Response
  try {
    resposta = await fetch(`/api/metas${query}`, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroApiMetas('Sem conexão com a internet. Tente novamente.', 0, 'OFFLINE')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as CorpoErroApi
    throw new ErroApiMetas(
      corpo.error?.message ?? 'Não foi possível carregar as metas.',
      resposta.status,
      corpo.error?.code,
      corpo.error?.details,
    )
  }

  return (await resposta.json()) as RespostaMetasDto
}

async function criarMetaApi(dados: {
  indicadorId: string
  valorAlvo: number
  fim: string
}): Promise<MetaCalculadaDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/metas', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(dados),
    })
  } catch {
    throw new ErroApiMetas('Sem conexão com a internet. Tente novamente.', 0, 'OFFLINE')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as CorpoErroApi
    throw new ErroApiMetas(
      corpo.error?.message ?? 'Não foi possível salvar a meta.',
      resposta.status,
      corpo.error?.code,
      corpo.error?.details,
    )
  }

  return (await resposta.json()) as MetaCalculadaDto
}

async function atualizarMetaApi(
  id: string,
  dados: { valorAlvo?: number; fim?: string; ativa?: boolean },
): Promise<MetaCalculadaDto> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/metas/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(dados),
    })
  } catch {
    throw new ErroApiMetas('Sem conexão com a internet. Tente novamente.', 0, 'OFFLINE')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as CorpoErroApi
    throw new ErroApiMetas(
      corpo.error?.message ?? 'Não foi possível atualizar a meta.',
      resposta.status,
      corpo.error?.code,
      corpo.error?.details,
    )
  }

  return (await resposta.json()) as MetaCalculadaDto
}

function classeBadgeSituacao(situacao: SituacaoMeta): string {
  if (situacao === 'atingida' || situacao === 'no_ritmo') {
    return 'border-success/30 bg-success/10 text-success'
  }
  if (situacao === 'abaixo_do_ritmo') {
    return 'border-warning/40 bg-warning/15 text-warning'
  }
  if (situacao === 'prazo_vencido') {
    return 'border-destructive/30 bg-destructive/10 text-destructive'
  }
  return 'border-border bg-muted text-muted-foreground'
}

function classeBarraProgresso(situacao: SituacaoMeta): string {
  if (situacao === 'atingida' || situacao === 'no_ritmo') return 'bg-success'
  if (situacao === 'abaixo_do_ritmo') return 'bg-warning'
  if (situacao === 'prazo_vencido') return 'bg-destructive'
  return 'bg-primary'
}

function rotuloCampoAlvo(unidade: UnidadeIndicador | undefined): string {
  if (unidade === 'centavos') return 'Alvo (em R$)'
  if (unidade === 'percentual') return 'Alvo (%)'
  return 'Alvo'
}

function placeholderCampoAlvo(unidade: UnidadeIndicador | undefined): string {
  if (unidade === 'centavos') return 'Ex.: 4500,00'
  if (unidade === 'percentual') return 'Ex.: 85'
  return 'Ex.: 220'
}

function CartaoMeta({
  meta,
  hoje,
  onAtualizada,
}: {
  meta: MetaCalculadaDto
  hoje: string
  onAtualizada: (mensagem: string) => void
}) {
  const [editando, setEditando] = useState(false)
  const [confirmandoEncerrar, setConfirmandoEncerrar] = useState(false)
  const [valorAlvoTexto, setValorAlvoTexto] = useState('')
  const [fimTexto, setFimTexto] = useState(meta.fim)
  const [erroCampoAlvo, setErroCampoAlvo] = useState<string | null>(null)
  const [erroCampoFim, setErroCampoFim] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const refAlvo = useRef<HTMLInputElement>(null)
  const refFim = useRef<HTMLInputElement>(null)

  const mutacaoEditar = useMutation({
    mutationFn: (payload: { valorAlvo?: number; fim?: string; ativa?: boolean }) =>
      atualizarMetaApi(meta.id, payload),
    onSuccess: (_dados, variaveis) => {
      setErroGeral(null)
      setErroCampoAlvo(null)
      setErroCampoFim(null)
      setEditando(false)
      setConfirmandoEncerrar(false)
      onAtualizada(
        variaveis.ativa === false ? 'Meta encerrada.' : 'Meta atualizada com sucesso.',
      )
    },
    onError: (erro) => {
      if (erro instanceof ErroApiMetas) {
        const erroAlvo = erro.details?.valorAlvo?.[0] ?? null
        const erroFim = erro.details?.fim?.[0] ?? null
        setErroCampoAlvo(erroAlvo)
        setErroCampoFim(erroFim)
        setErroGeral(erroAlvo || erroFim ? null : erro.message)
        if (erroAlvo) refAlvo.current?.focus()
        else if (erroFim) refFim.current?.focus()
      } else {
        setErroGeral('Não foi possível atualizar a meta.')
      }
    },
  })

  function abrirEdicao() {
    setConfirmandoEncerrar(false)
    setErroGeral(null)
    setErroCampoAlvo(null)
    setErroCampoFim(null)
    setValorAlvoTexto(
      meta.unidade ? formatarValorParaInputMeta(meta.valorAlvo, meta.unidade) : String(meta.valorAlvo),
    )
    setFimTexto(meta.fim)
    setEditando(true)
  }

  function aoSalvarEdicao(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (mutacaoEditar.isPending) return
    setErroGeral(null)
    setErroCampoAlvo(null)
    setErroCampoFim(null)

    const unidadeEfetiva: UnidadeIndicador = meta.unidade ?? 'numero'
    const convertido = converterTextoParaValorAlvoMeta(valorAlvoTexto, unidadeEfetiva)
    if (!convertido.ok) {
      setErroCampoAlvo(convertido.message)
      refAlvo.current?.focus()
      return
    }
    if (!fimTexto.trim()) {
      setErroCampoFim('Informe o prazo da meta.')
      refFim.current?.focus()
      return
    }
    if (fimTexto < meta.inicio) {
      setErroCampoFim('O prazo final precisa ser igual ou posterior à data inicial da meta.')
      refFim.current?.focus()
      return
    }
    if (meta.tipoRitmo === 'fluxo_mensal' && fimTexto.slice(0, 7) !== meta.inicio.slice(0, 7)) {
      setErroCampoFim(mensagemPrazoFluxoMensal(meta.indicadorNome))
      refFim.current?.focus()
      return
    }

    mutacaoEditar.mutate({ valorAlvo: convertido.valor, fim: fimTexto })
  }

  const resumo = formatarResumoRitmoMeta(meta)
  const percentualBarra =
    meta.percentualConcluido !== null ? Math.min(100, Math.max(0, meta.percentualConcluido)) : null

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-4 pt-5 pb-5">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="text-base font-semibold wrap-anywhere">{meta.indicadorNome}</h2>
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {meta.ativa ? `Prazo até ${formatarDataIsoBr(meta.fim)}` : `Encerrada · prazo ${formatarDataIsoBr(meta.fim)}`}
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${classeBadgeSituacao(meta.situacao)}`}
          >
            {meta.situacao === 'atingida' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : meta.situacao === 'no_ritmo' ? (
              <TrendingUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : meta.situacao === 'abaixo_do_ritmo' ? (
              <TrendingDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : null}
            <span>{ROTULOS_SITUACAO_META[meta.situacao]}</span>
          </span>
        </div>

        <p className="text-sm font-medium text-foreground wrap-anywhere">{resumo}</p>

        {percentualBarra !== null ? (
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Progresso</span>
              <span>{percentualBarra}%</span>
            </div>
            <div
              className="h-2.5 w-full overflow-hidden rounded-full bg-muted"
              aria-hidden="true"
            >
              <div
                className={`h-full rounded-full transition-[width] ${classeBarraProgresso(meta.situacao)} ${percentualBarra > 0 ? 'min-w-1' : ''}`}
                style={{ width: `${percentualBarra}%` }}
              />
            </div>
          </div>
        ) : null}

        <dl className="grid min-w-0 grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="min-w-0 rounded-md border border-border p-2.5">
            <dt className="text-muted-foreground">Atual</dt>
            <dd className="mt-0.5 text-sm font-semibold wrap-anywhere">
              {formatarValorIndicadorMeta(meta.valorAtual, meta.unidade)}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border p-2.5">
            <dt className="text-muted-foreground">Alvo</dt>
            <dd className="mt-0.5 text-sm font-semibold wrap-anywhere">
              {formatarValorIndicadorMeta(meta.valorAlvo, meta.unidade)}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border p-2.5">
            <dt className="text-muted-foreground">Início ({formatarDataIsoBr(meta.inicio)})</dt>
            <dd className="mt-0.5 text-sm font-semibold wrap-anywhere">
              {formatarValorIndicadorMeta(meta.valorInicial, meta.unidade)}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border p-2.5">
            <dt className="text-muted-foreground">Prazo</dt>
            <dd className="mt-0.5 text-sm font-semibold wrap-anywhere">
              {formatarDataIsoBr(meta.fim)}
            </dd>
          </div>
        </dl>

        {erroGeral ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {erroGeral}
          </p>
        ) : null}

        {editando ? (
          <form
            onSubmit={aoSalvarEdicao}
            noValidate
            className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-secondary/30 p-3"
          >
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor={`editar-alvo-${meta.id}`}>
                  {rotuloCampoAlvo(meta.unidade ?? undefined)}
                </Label>
                <Input
                  ref={refAlvo}
                  id={`editar-alvo-${meta.id}`}
                  type="text"
                  inputMode={meta.unidade === 'centavos' ? 'decimal' : 'numeric'}
                  value={valorAlvoTexto}
                  onChange={(e) => setValorAlvoTexto(e.target.value)}
                  aria-invalid={erroCampoAlvo ? true : undefined}
                  aria-describedby={erroCampoAlvo ? `erro-editar-alvo-${meta.id}` : undefined}
                  className="min-h-11"
                />
                {erroCampoAlvo ? (
                  <p id={`erro-editar-alvo-${meta.id}`} role="alert" className="text-xs text-destructive">
                    {erroCampoAlvo}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor={`editar-fim-${meta.id}`}>Prazo</Label>
                <Input
                  ref={refFim}
                  id={`editar-fim-${meta.id}`}
                  type="date"
                  min={meta.inicio}
                  max={
                    meta.tipoRitmo === 'fluxo_mensal'
                      ? obterUltimoDiaMesIso(meta.inicio.slice(0, 7))
                      : undefined
                  }
                  value={fimTexto}
                  onChange={(e) => setFimTexto(e.target.value)}
                  aria-invalid={erroCampoFim ? true : undefined}
                  aria-describedby={erroCampoFim ? `erro-editar-fim-${meta.id}` : undefined}
                  className="min-h-11"
                />
                {erroCampoFim ? (
                  <p id={`erro-editar-fim-${meta.id}`} role="alert" className="text-xs text-destructive">
                    {erroCampoFim}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                type="submit"
                className="min-h-11"
                disabled={mutacaoEditar.isPending}
              >
                {mutacaoEditar.isPending ? 'Salvando...' : 'Salvar alterações'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={mutacaoEditar.isPending}
                onClick={() => setEditando(false)}
              >
                Cancelar
              </Button>
            </div>
          </form>
        ) : confirmandoEncerrar ? (
          <div className="flex min-w-0 flex-col gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            <p className="text-foreground">
              Encerrar esta meta agora? Você poderá criar uma nova meta para este indicador depois.
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 border-destructive/50 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                disabled={mutacaoEditar.isPending}
                onClick={() => mutacaoEditar.mutate({ ativa: false })}
              >
                {mutacaoEditar.isPending ? 'Encerrando...' : 'Confirmar encerramento'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={mutacaoEditar.isPending}
                onClick={() => setConfirmandoEncerrar(false)}
              >
                Voltar
              </Button>
            </div>
          </div>
        ) : meta.ativa ? (
          <div className="flex min-w-0 flex-wrap gap-2">
            {meta.disponibilidade !== 'fora_do_catalogo' ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={abrirEdicao}
              >
                <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
                Editar
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setConfirmandoEncerrar(true)}
            >
              Encerrar
            </Button>
            {meta.fim < hoje ? (
              <span className="inline-flex min-h-11 items-center text-xs text-muted-foreground">
                Edite o prazo ou encerre para abrir outra.
              </span>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default function TelaMetas({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const [incluirInativas, setIncluirInativas] = useState(false)
  const [mostrarFormulario, setMostrarFormulario] = useState(false)
  const [indicadorId, setIndicadorId] = useState('')
  const [valorAlvoTexto, setValorAlvoTexto] = useState('')
  const [fimTexto, setFimTexto] = useState('')
  const [erroIndicador, setErroIndicador] = useState<string | null>(null)
  const [erroAlvo, setErroAlvo] = useState<string | null>(null)
  const [erroFim, setErroFim] = useState<string | null>(null)
  const [erroFormulario, setErroFormulario] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)

  const refIndicador = useRef<HTMLSelectElement>(null)
  const refAlvo = useRef<HTMLInputElement>(null)
  const refFim = useRef<HTMLInputElement>(null)

  const consulta = useQuery({
    queryKey: ['metas', espaco.id, incluirInativas ? 'todas' : 'ativas'],
    queryFn: ({ signal }) => consultarMetasApi(incluirInativas, signal),
    retry: false,
  })

  const mutacaoCriar = useMutation({
    mutationFn: criarMetaApi,
    onSuccess: () => {
      setErroIndicador(null)
      setErroAlvo(null)
      setErroFim(null)
      setErroFormulario(null)
      setIndicadorId('')
      setValorAlvoTexto('')
      setFimTexto('')
      setMostrarFormulario(false)
      setMensagemStatus('Meta criada com sucesso.')
      void queryClient.invalidateQueries({ queryKey: ['metas', espaco.id] })
    },
    onError: (erro) => {
      if (erro instanceof ErroApiMetas) {
        const errInd = erro.details?.indicadorId?.[0] ?? null
        const errAlvo = erro.details?.valorAlvo?.[0] ?? null
        const errFim = erro.details?.fim?.[0] ?? null
        setErroIndicador(errInd)
        setErroAlvo(errAlvo)
        setErroFim(errFim)
        setErroFormulario(errInd || errAlvo || errFim ? null : erro.message)
        if (errInd) refIndicador.current?.focus()
        else if (errAlvo) refAlvo.current?.focus()
        else if (errFim) refFim.current?.focus()
      } else {
        setErroFormulario('Não foi possível criar a meta agora.')
      }
    },
  })

  if (consulta.isPending) {
    return (
      <section aria-busy="true" aria-label="Carregando metas" className="flex min-w-0 flex-col gap-4">
        <div className="h-8 w-44 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-44 w-full animate-pulse rounded-lg bg-muted" />
        <div className="h-44 w-full animate-pulse rounded-lg bg-muted" />
      </section>
    )
  }

  if (consulta.isError) {
    const mensagem =
      consulta.error instanceof Error
        ? consulta.error.message
        : 'Ocorreu um erro ao carregar as metas.'
    return (
      <Card className="min-w-0">
        <CardContent role="alert" className="flex min-w-0 flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível carregar as metas</h1>
          <p className="text-sm text-destructive wrap-anywhere">{mensagem}</p>
          <div>
            <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  const dados = consulta.data
  const indicadoresSemMetaAtiva = dados.indicadoresDisponiveis.filter((i) => !i.temMetaAtiva)
  const indicadorSelecionado: IndicadorDisponivelMetaDto | undefined =
    dados.indicadoresDisponiveis.find((i) => i.id === indicadorId) ??
    indicadoresSemMetaAtiva[0]

  const indicadorIdEfetivo = indicadorId || indicadorSelecionado?.id || ''

  function aoEnviarNovaMeta(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (mutacaoCriar.isPending) return
    setErroIndicador(null)
    setErroAlvo(null)
    setErroFim(null)
    setErroFormulario(null)
    setMensagemStatus(null)

    const escolhido = dados.indicadoresDisponiveis.find((i) => i.id === indicadorIdEfetivo)
    if (!escolhido) {
      setErroIndicador('Escolha um indicador disponível.')
      refIndicador.current?.focus()
      return
    }
    if (escolhido.temMetaAtiva) {
      setErroIndicador('Este indicador já tem uma meta ativa.')
      refIndicador.current?.focus()
      return
    }

    const convertido = converterTextoParaValorAlvoMeta(valorAlvoTexto, escolhido.unidade)
    if (!convertido.ok) {
      setErroAlvo(convertido.message)
      refAlvo.current?.focus()
      return
    }

    if (!fimTexto.trim()) {
      setErroFim('Informe o prazo da meta.')
      refFim.current?.focus()
      return
    }
    if (fimTexto < dados.hoje) {
      setErroFim('O prazo final precisa ser igual ou posterior a hoje.')
      refFim.current?.focus()
      return
    }
    if (
      escolhido.tipoRitmo === 'fluxo_mensal' &&
      fimTexto.slice(0, 7) !== dados.hoje.slice(0, 7)
    ) {
      setErroFim(mensagemPrazoFluxoMensal(escolhido.nome))
      refFim.current?.focus()
      return
    }

    mutacaoCriar.mutate({
      indicadorId: escolhido.id,
      valorAlvo: convertido.valor,
      fim: fimTexto,
    })
  }

  const formularioVisivel = mostrarFormulario || dados.metas.length === 0

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Metas</h1>
          <p className="text-sm text-muted-foreground">
            Defina aonde quer chegar e acompanhe o ritmo necessário por mês ou semana.
          </p>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {dados.metas.length > 0 && indicadoresSemMetaAtiva.length > 0 ? (
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                setMensagemStatus(null)
                setMostrarFormulario((anterior) => !anterior)
              }}
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              {mostrarFormulario ? 'Fechar formulário' : 'Nova meta'}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setIncluirInativas((anterior) => !anterior)}
          >
            {incluirInativas ? 'Mostrar só ativas' : 'Ver encerradas'}
          </Button>
        </div>
      </header>

      {mensagemStatus ? (
        <p
          role="status"
          className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success wrap-anywhere"
        >
          {mensagemStatus}
        </p>
      ) : null}

      {dados.metas.length === 0 ? (
        <Card className="min-w-0">
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6 pb-5">
            <div className="flex items-center gap-2">
              <Target className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <h2 className="text-lg font-semibold">Nenhuma meta cadastrada</h2>
            </div>
            <p className="text-sm text-muted-foreground">
              Escolha um indicador do catálogo abaixo, defina o alvo e o prazo para acompanhar se está no ritmo.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {formularioVisivel && indicadoresSemMetaAtiva.length > 0 ? (
        <Card className="min-w-0 border-primary/20">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-5 pb-5">
            <h2 className="text-lg font-semibold">Nova meta</h2>

            <form onSubmit={aoEnviarNovaMeta} noValidate className="flex min-w-0 flex-col gap-4">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="meta-indicador">Indicador</Label>
                <select
                  ref={refIndicador}
                  id="meta-indicador"
                  value={indicadorIdEfetivo}
                  onChange={(e) => {
                    setIndicadorId(e.target.value)
                    setErroIndicador(null)
                    setErroAlvo(null)
                  }}
                  aria-invalid={erroIndicador ? true : undefined}
                  aria-describedby={erroIndicador ? 'erro-meta-indicador' : 'dica-meta-indicador'}
                  className="min-h-11 w-full max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {dados.indicadoresDisponiveis.map((ind) => (
                    <option key={ind.id} value={ind.id} disabled={ind.temMetaAtiva}>
                      {ind.nome}
                      {ind.temMetaAtiva ? ' (já tem meta ativa)' : ''}
                    </option>
                  ))}
                </select>
                {indicadorSelecionado ? (
                  <p id="dica-meta-indicador" className="text-xs text-muted-foreground wrap-anywhere">
                    Valor atual: {formatarValorIndicadorMeta(indicadorSelecionado.valorAtual, indicadorSelecionado.unidade)} ·{' '}
                    {ROTULOS_TIPO_RITMO[indicadorSelecionado.tipoRitmo]} ·{' '}
                    {indicadorSelecionado.sentidoBom === 'descer' ? 'quanto menor, melhor' : 'quanto maior, melhor'}
                  </p>
                ) : null}
                {erroIndicador ? (
                  <p id="erro-meta-indicador" role="alert" className="text-xs text-destructive">
                    {erroIndicador}
                  </p>
                ) : null}
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="meta-alvo">
                    {rotuloCampoAlvo(indicadorSelecionado?.unidade)}
                  </Label>
                  <Input
                    ref={refAlvo}
                    id="meta-alvo"
                    type="text"
                    inputMode={indicadorSelecionado?.unidade === 'centavos' ? 'decimal' : 'numeric'}
                    placeholder={placeholderCampoAlvo(indicadorSelecionado?.unidade)}
                    value={valorAlvoTexto}
                    onChange={(e) => setValorAlvoTexto(e.target.value)}
                    aria-invalid={erroAlvo ? true : undefined}
                    aria-describedby={erroAlvo ? 'erro-meta-alvo' : undefined}
                    className="min-h-11"
                  />
                  {erroAlvo ? (
                    <p id="erro-meta-alvo" role="alert" className="text-xs text-destructive">
                      {erroAlvo}
                    </p>
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="meta-fim">Prazo</Label>
                  <Input
                    ref={refFim}
                    id="meta-fim"
                    type="date"
                    min={dados.hoje}
                    max={
                      indicadorSelecionado?.tipoRitmo === 'fluxo_mensal'
                        ? obterUltimoDiaMesIso(dados.hoje.slice(0, 7))
                        : undefined
                    }
                    value={fimTexto}
                    onChange={(e) => setFimTexto(e.target.value)}
                    aria-invalid={erroFim ? true : undefined}
                    aria-describedby={erroFim ? 'erro-meta-fim' : undefined}
                    className="min-h-11"
                  />
                  {erroFim ? (
                    <p id="erro-meta-fim" role="alert" className="text-xs text-destructive">
                      {erroFim}
                    </p>
                  ) : null}
                </div>
              </div>

              {erroFormulario ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erroFormulario}
                </p>
              ) : null}

              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  type="submit"
                  className="min-h-11"
                  disabled={mutacaoCriar.isPending}
                >
                  {mutacaoCriar.isPending ? 'Salvando...' : 'Salvar meta'}
                </Button>
                {dados.metas.length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={mutacaoCriar.isPending}
                    onClick={() => setMostrarFormulario(false)}
                  >
                    Cancelar
                  </Button>
                ) : null}
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {dados.metas.length > 0 ? (
        <section aria-label="Lista de metas" className="flex min-w-0 flex-col gap-4">
          {dados.metas.map((meta) => (
            <CartaoMeta
              key={meta.id}
              meta={meta}
              hoje={dados.hoje}
              onAtualizada={(msg) => {
                setMensagemStatus(msg)
                void queryClient.invalidateQueries({ queryKey: ['metas', espaco.id] })
              }}
            />
          ))}
        </section>
      ) : null}
    </div>
  )
}
