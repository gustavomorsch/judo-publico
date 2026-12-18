import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  adicionarMesesIso,
  cobrancaEhAvulsa,
  FILTROS_COBRANCA_MES,
  FORMAS_RECEBIMENTO,
  formatarCentavosParaInputReais,
  formatarDataIsoBr,
  formatarDiasAtrasoTexto,
  formatarMesAnoExtenso,
  formatarMoedaCentavos,
  formatarResumoTopoMes,
  formatarSituacaoCobrancaLinha,
  interpretarValorReaisParaCentavos,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  obterDiaIsoNoFuso,
  obterMesIso,
  ROTULOS_FILTRO_COBRANCA_MES,
  ROTULOS_FORMA_RECEBIMENTO,
  type CobrancaDetalhadaDto,
  type CobrancaMesDto,
  type FiltroCobrancaMes,
  type FormaRecebimento,
  type ListaCobrancasMesDto,
  type RecebimentoDto,
} from '@/lib/dinheiro'
import { FormularioCobrancaAvulsa } from './cobranca-avulsa-form'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiCobrancas extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: Record<string, string[]>

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: Record<string, string[]>,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

class ErroSemConexaoCobrancas extends Error {
  constructor() {
    super('Sem conexão com a internet. O pagamento não foi registrado.')
  }
}

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiCobrancas> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiCobrancas(
      primeiroDetalhe || corpo.error?.message || padrao,
      resposta.status,
      corpo.error?.code,
      details,
    )
  } catch {
    return new ErroApiCobrancas(padrao, resposta.status)
  }
}

async function fetchSeguro(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') {
      throw erro
    }
    throw new ErroSemConexaoCobrancas()
  }
}

async function listarCobrancasMesApi(
  params: { mes?: string; filtro: FiltroCobrancaMes },
  signal?: AbortSignal,
): Promise<ListaCobrancasMesDto> {
  const busca = new URLSearchParams()
  if (params.mes) busca.set('mes', params.mes)
  if (params.filtro !== 'todos') busca.set('filtro', params.filtro)
  const query = busca.toString()
  const resposta = await fetchSeguro(`/api/cobrancas${query ? `?${query}` : ''}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar a lista do mês.')
  }
  return (await resposta.json()) as ListaCobrancasMesDto
}

async function registrarRecebimentoApi(
  cobrancaId: string,
  entrada: { valorCentavos: number; forma: FormaRecebimento },
): Promise<{ recebimento: RecebimentoDto; cobranca: CobrancaDetalhadaDto }> {
  const resposta = await fetchSeguro(`/api/cobrancas/${encodeURIComponent(cobrancaId)}/recebimentos`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível registrar o pagamento.')
  }
  return (await resposta.json()) as { recebimento: RecebimentoDto; cobranca: CobrancaDetalhadaDto }
}

async function desfazerRecebimentoApi(
  cobrancaId: string,
  recebimentoId: string,
): Promise<{ recebimento: RecebimentoDto; cobranca: CobrancaDetalhadaDto }> {
  const resposta = await fetchSeguro(
    `/api/cobrancas/${encodeURIComponent(cobrancaId)}/recebimentos/${encodeURIComponent(recebimentoId)}/desfazer`,
    {
      method: 'POST',
      credentials: 'same-origin',
    },
  )
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível desfazer o pagamento.')
  }
  return (await resposta.json()) as { recebimento: RecebimentoDto; cobranca: CobrancaDetalhadaDto }
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

interface ErrosBaixa {
  valor?: string
  forma?: string
  geral?: string
}

function FormularioBaixaRapida({
  cobranca,
  enviando,
  aoConfirmar,
  aoCancelar,
}: {
  cobranca: CobrancaMesDto
  enviando: boolean
  aoConfirmar: (
    payload: { cobrancaId: string; valorCentavos: number; forma: FormaRecebimento },
    aoErro: (erro: unknown) => void,
  ) => void
  aoCancelar: () => void
}) {
  const [valorTexto, setValorTexto] = useState(() => formatarCentavosParaInputReais(cobranca.saldoCentavos))
  const [forma, setForma] = useState<FormaRecebimento>('pix')
  const [erros, setErros] = useState<ErrosBaixa>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refValor = useRef<HTMLInputElement>(null)
  const refForma = useRef<HTMLSelectElement>(null)
  const refConfirmar = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    refConfirmar.current?.focus()
  }, [])

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.valor) refValor.current?.focus()
    else if (erros.forma) refForma.current?.focus()
  }, [enviando, focoPendente, erros])

  function mapearErroServidor(falha: unknown) {
    if (falha instanceof ErroApiCobrancas) {
      const novos: ErrosBaixa = {}
      if (falha.details) {
        novos.valor = falha.details.valorCentavos?.[0]
        novos.forma = falha.details.forma?.[0]
      }
      if (!novos.valor && !novos.forma) {
        novos.geral = falha.message
      }
      setErros(novos)
      setFocoPendente((n) => n + 1)
      return
    }
    if (falha instanceof ErroSemConexaoCobrancas) {
      setErros({ geral: falha.message })
      return
    }
    setErros({ geral: 'Não foi possível registrar o pagamento. Tente novamente.' })
  }

  function aoSubmeter(evento: FormEvent) {
    evento.preventDefault()
    if (enviando) return

    const centavos = interpretarValorReaisParaCentavos(
      valorTexto,
      LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
    )
    if (centavos === null || centavos < 1) {
      setErros({ valor: 'Informe um valor válido maior que zero (ex.: 162,00).' })
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    aoConfirmar(
      {
        cobrancaId: cobranca.id,
        valorCentavos: centavos,
        forma,
      },
      mapearErroServidor,
    )
  }

  const idValor = `baixa-valor-${cobranca.id}`
  const idValorErro = `baixa-valor-erro-${cobranca.id}`
  const idForma = `baixa-forma-${cobranca.id}`
  const idFormaErro = `baixa-forma-erro-${cobranca.id}`

  return (
    <form
      onSubmit={aoSubmeter}
      noValidate
      aria-label="Confirmar pagamento"
      className="mt-3 flex flex-col gap-3 rounded-md border border-border bg-secondary/40 p-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idValor}>Valor recebido (R$)</Label>
        <Input
          ref={refValor}
          id={idValor}
          type="text"
          inputMode="decimal"
          value={valorTexto}
          onChange={(e) => setValorTexto(e.target.value)}
          disabled={enviando}
          aria-invalid={Boolean(erros.valor)}
          aria-describedby={erros.valor ? idValorErro : undefined}
          className="h-11"
        />
        {erros.valor ? (
          <p id={idValorErro} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.valor}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idForma}>Forma de pagamento</Label>
        <select
          ref={refForma}
          id={idForma}
          value={forma}
          onChange={(e) => setForma(e.target.value as FormaRecebimento)}
          disabled={enviando}
          aria-invalid={Boolean(erros.forma)}
          aria-describedby={erros.forma ? idFormaErro : undefined}
          className={CLASSE_SELECT}
        >
          {FORMAS_RECEBIMENTO.map((opcao) => (
            <option key={opcao} value={opcao}>
              {ROTULOS_FORMA_RECEBIMENTO[opcao]}
            </option>
          ))}
        </select>
        {erros.forma ? (
          <p id={idFormaErro} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.forma}
          </p>
        ) : null}
      </div>

      {erros.geral ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere">
          {erros.geral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button ref={refConfirmar} type="submit" disabled={enviando} className="min-h-11">
          {enviando ? 'Salvando...' : 'Confirmar'}
        </Button>
        <Button type="button" variant="outline" disabled={enviando} onClick={aoCancelar} className="min-h-11">
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function classeSituacao(situacao: CobrancaMesDto['situacao']): string {
  if (situacao === 'paga') return 'text-success font-medium'
  if (situacao === 'parcial') return 'text-warning font-medium'
  return 'text-foreground font-medium'
}

function LinhaCobranca({
  cobranca,
  fuso,
  baixaAberta,
  recebimentoDesfazerAbertoId,
  salvandoBaixa,
  salvandoDesfazer,
  erroDesfazer,
  aoAbrirBaixa,
  aoFecharBaixa,
  aoConfirmarBaixa,
  aoAbrirDesfazer,
  aoFecharDesfazer,
  aoConfirmarDesfazer,
}: {
  cobranca: CobrancaMesDto
  fuso: string
  baixaAberta: boolean
  recebimentoDesfazerAbertoId: string | null
  salvandoBaixa: boolean
  salvandoDesfazer: boolean
  erroDesfazer: string | null
  aoAbrirBaixa: () => void
  aoFecharBaixa: () => void
  aoConfirmarBaixa: (
    payload: { cobrancaId: string; valorCentavos: number; forma: FormaRecebimento },
    aoErro: (erro: unknown) => void,
  ) => void
  aoAbrirDesfazer: (recebimentoId: string) => void
  aoFecharDesfazer: () => void
  aoConfirmarDesfazer: (cobrancaId: string, recebimentoId: string) => void
}) {
  const textoSituacao = formatarSituacaoCobrancaLinha(cobranca)
  const textoAtraso = formatarDiasAtrasoTexto(cobranca.diasAtraso)
  const recebimentosAtivos = cobranca.recebimentos.filter((r) => r.desfeitoEm === null)
  const nomesClientes = cobranca.clientes.map((c) => c.nome).join(', ')
  const descricoesItens = cobranca.itens.map((i) => i.descricao).join(', ')
  const podeReceber = cobranca.situacao === 'aberta' || cobranca.situacao === 'parcial'
  const ehAvulsa = cobrancaEhAvulsa(cobranca)

  return (
    <li>
      <Card>
        <CardContent className="flex flex-col gap-2 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="font-semibold text-foreground wrap-anywhere">
                  {cobranca.pagadorNome ?? 'Responsável removido'}
                </p>
                {ehAvulsa ? (
                  <span className="inline-flex shrink-0 items-center rounded-md border border-border bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                    Avulsa
                  </span>
                ) : null}
              </div>
              {nomesClientes ? (
                <p className="text-sm text-muted-foreground wrap-anywhere">{nomesClientes}</p>
              ) : descricoesItens ? (
                <p className="text-sm text-muted-foreground wrap-anywhere">{descricoesItens}</p>
              ) : null}
            </div>
            <div className="shrink-0 text-right">
              <p className="font-semibold text-foreground">
                {formatarMoedaCentavos(cobranca.valorTotalCentavos)}
              </p>
              <p className="text-xs text-muted-foreground">
                Vence em {formatarDataIsoBr(cobranca.vencimento)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex min-w-0 flex-col gap-0.5 text-sm">
              <span className={`${classeSituacao(cobranca.situacao)} wrap-anywhere`}>{textoSituacao}</span>
              {textoAtraso ? (
                <span className="text-xs font-medium text-destructive">{textoAtraso}</span>
              ) : null}
            </div>

            {podeReceber && !baixaAberta ? (
              <Button
                type="button"
                onClick={aoAbrirBaixa}
                disabled={salvandoBaixa || salvandoDesfazer}
                className="min-h-11 shrink-0"
              >
                Pago
              </Button>
            ) : null}
          </div>

          {baixaAberta ? (
            <FormularioBaixaRapida
              cobranca={cobranca}
              enviando={salvandoBaixa}
              aoConfirmar={aoConfirmarBaixa}
              aoCancelar={aoFecharBaixa}
            />
          ) : null}

          {recebimentosAtivos.length > 0 ? (
            <div className="mt-1 flex flex-col gap-2 border-t border-border pt-2">
              {recebimentosAtivos.map((rec) => {
                const confirmandoEste = recebimentoDesfazerAbertoId === rec.id
                const diaRecebimento = formatarDataIsoBr(obterDiaIsoNoFuso(rec.recebidoEm, fuso))
                return (
                  <div key={rec.id} className="flex flex-col gap-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 flex-1 text-muted-foreground wrap-anywhere">
                        Recebido {formatarMoedaCentavos(rec.valorCentavos)} ·{' '}
                        {ROTULOS_FORMA_RECEBIMENTO[rec.forma]} · {diaRecebimento}
                      </span>
                      {rec.podeDesfazer && !confirmandoEste ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={salvandoBaixa || salvandoDesfazer}
                          onClick={() => aoAbrirDesfazer(rec.id)}
                          className="min-h-11 shrink-0"
                        >
                          Desfazer
                        </Button>
                      ) : null}
                    </div>

                    {confirmandoEste ? (
                      <div
                        role="region"
                        aria-label="Confirmar desfazer pagamento"
                        className="flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3"
                      >
                        <p className="text-sm text-foreground wrap-anywhere">
                          Desfazer este pagamento de {formatarMoedaCentavos(rec.valorCentavos)}?
                        </p>
                        {erroDesfazer ? (
                          <p role="alert" className="text-sm text-destructive wrap-anywhere">
                            {erroDesfazer}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            disabled={salvandoDesfazer}
                            onClick={() => aoConfirmarDesfazer(cobranca.id, rec.id)}
                            className="min-h-11"
                          >
                            {salvandoDesfazer ? 'Desfazendo...' : 'Confirmar desfazer'}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={salvandoDesfazer}
                            onClick={aoFecharDesfazer}
                            className="min-h-11"
                          >
                            Cancelar
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </li>
  )
}

export default function TelaCobrancas({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)

  const titulo = t('cobranca', { plural: true, maiuscula: true })
  const termoSingular = t('cobranca')

  const [mesSelecionado, setMesSelecionado] = useState<string | null>(null)
  const [filtro, setFiltro] = useState<FiltroCobrancaMes>('todos')
  const [baixaAbertaId, setBaixaAbertaId] = useState<string | null>(null)
  const [desfazerAberto, setDesfazerAberto] = useState<{
    cobrancaId: string
    recebimentoId: string
  } | null>(null)
  const [erroDesfazer, setErroDesfazer] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [novaAvulsaAberta, setNovaAvulsaAberta] = useState(false)

  const consulta = useQuery({
    queryKey: ['cobrancas-mes', espaco.id, mesSelecionado ?? 'atual', filtro],
    queryFn: ({ signal }) =>
      listarCobrancasMesApi({ mes: mesSelecionado ?? undefined, filtro }, signal),
    retry: false,
    networkMode: 'always',
  })

  const mutacaoRecebimento = useMutation({
    mutationFn: (payload: { cobrancaId: string; valorCentavos: number; forma: FormaRecebimento }) =>
      registrarRecebimentoApi(payload.cobrancaId, {
        valorCentavos: payload.valorCentavos,
        forma: payload.forma,
      }),
    onSuccess: async (dados) => {
      setBaixaAbertaId(null)
      setMensagemStatus(
        dados.cobranca.situacao === 'paga'
          ? 'Pagamento registrado.'
          : `Pagamento parcial registrado. Faltam ${formatarMoedaCentavos(dados.cobranca.saldoCentavos)}.`,
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] }),
      ])
    },
  })

  const mutacaoDesfazer = useMutation({
    mutationFn: (payload: { cobrancaId: string; recebimentoId: string }) =>
      desfazerRecebimentoApi(payload.cobrancaId, payload.recebimentoId),
    onSuccess: async () => {
      setDesfazerAberto(null)
      setErroDesfazer(null)
      setMensagemStatus('Pagamento desfeito.')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] }),
      ])
    },
    onError: (erro) => {
      if (erro instanceof ErroApiCobrancas || erro instanceof ErroSemConexaoCobrancas) {
        setErroDesfazer(erro.message)
      } else {
        setErroDesfazer('Não foi possível desfazer o pagamento. Tente novamente.')
      }
    },
  })

  const dados = consulta.data
  const mesAtivo = mesSelecionado ?? dados?.mes ?? null
  const mesHoje = dados ? obterMesIso(dados.dataReferencia) : null
  const estaNoMesAtual = !mesAtivo || !mesHoje || mesAtivo === mesHoje

  function navegarMes(delta: number) {
    if (!mesAtivo) return
    setBaixaAbertaId(null)
    setDesfazerAberto(null)
    setErroDesfazer(null)
    setMensagemStatus(null)
    setMesSelecionado(adicionarMesesIso(mesAtivo, delta))
  }

  function voltarMesAtual() {
    setBaixaAbertaId(null)
    setDesfazerAberto(null)
    setErroDesfazer(null)
    setMensagemStatus(null)
    setMesSelecionado(null)
  }

  function trocarFiltro(novo: FiltroCobrancaMes) {
    setBaixaAbertaId(null)
    setDesfazerAberto(null)
    setErroDesfazer(null)
    setFiltro(novo)
  }

  function aoConfirmarBaixa(
    payload: { cobrancaId: string; valorCentavos: number; forma: FormaRecebimento },
    aoErro: (erro: unknown) => void,
  ) {
    if (mutacaoRecebimento.isPending) return
    setMensagemStatus(null)
    mutacaoRecebimento.mutate(payload, { onError: aoErro })
  }

  function aoConfirmarDesfazer(cobrancaId: string, recebimentoId: string) {
    if (mutacaoDesfazer.isPending) return
    setErroDesfazer(null)
    setMensagemStatus(null)
    mutacaoDesfazer.mutate({ cobrancaId, recebimentoId })
  }

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="titulo-cobrancas">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 id="titulo-cobrancas" className="text-2xl font-semibold text-foreground wrap-anywhere">
          {titulo}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {!novaAvulsaAberta && dados ? (
            <Button
              type="button"
              onClick={() => {
                setBaixaAbertaId(null)
                setDesfazerAberto(null)
                setErroDesfazer(null)
                setMensagemStatus(null)
                setNovaAvulsaAberta(true)
              }}
              className="min-h-11"
            >
              Nova cobrança avulsa
            </Button>
          ) : null}
          <Link
            to="/cobrancas/lembretes"
            className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground underline-offset-4 hover:bg-accent hover:text-accent-foreground"
          >
            Lembretes de hoje
          </Link>
          <Link
            to="/cobrancas/atrasos"
            className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground underline-offset-4 hover:bg-accent hover:text-accent-foreground"
          >
            Ver atrasos
          </Link>
          {!estaNoMesAtual ? (
            <Button type="button" variant="outline" onClick={voltarMesAtual} className="min-h-11">
              Mês atual
            </Button>
          ) : null}
        </div>
      </div>

      {novaAvulsaAberta && dados ? (
        <FormularioCobrancaAvulsa
          espaco={espaco}
          dataPadrao={dados.dataReferencia}
          prefixoId="cobrancas-avulsa"
          aoCancelar={() => setNovaAvulsaAberta(false)}
          aoSucesso={async (criada) => {
            setNovaAvulsaAberta(false)
            setMensagemStatus('Cobrança avulsa criada.')
            const mesCriada = obterMesIso(criada.vencimento)
            if (mesHoje && mesCriada === mesHoje) {
              setMesSelecionado(null)
            } else if (mesAtivo !== mesCriada) {
              setMesSelecionado(mesCriada)
            }
            if (filtro === 'pagos') {
              setFiltro('todos')
            }
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
              queryClient.invalidateQueries({ queryKey: ['atrasos', espaco.id] }),
            ])
          }}
        />
      ) : null}

      {mesAtivo ? (
        <div
          aria-label="Selecionar mês"
          className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2 py-1"
        >
          <Button
            type="button"
            variant="ghost"
            aria-label="Mês anterior"
            onClick={() => navegarMes(-1)}
            disabled={consulta.isFetching}
            className="min-h-11 min-w-11 px-2"
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Button>
          <span className="min-w-0 text-center text-base font-medium text-foreground wrap-anywhere">
            {formatarMesAnoExtenso(mesAtivo)}
          </span>
          <Button
            type="button"
            variant="ghost"
            aria-label="Próximo mês"
            onClick={() => navegarMes(1)}
            disabled={consulta.isFetching}
            className="min-h-11 min-w-11 px-2"
          >
            <ChevronRight aria-hidden="true" className="size-5" />
          </Button>
        </div>
      ) : null}

      {mensagemStatus ? (
        <p
          role="status"
          className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          {mensagemStatus}
        </p>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${titulo.toLowerCase()}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-full animate-pulse rounded bg-muted" />
            <div className="h-11 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card role="alert">
          <CardContent className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold text-foreground">
              Não foi possível carregar {titulo.toLowerCase()}
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.'}
            </p>
            <div>
              <Button type="button" onClick={() => void consulta.refetch()} className="min-h-11">
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : !dados ? null : (
        <>
          <Card aria-label="Resumo do mês">
            <CardContent className="pt-4">
              <p className="text-sm font-medium text-foreground wrap-anywhere">
                {formatarResumoTopoMes(dados.resumo)}
              </p>
            </CardContent>
          </Card>

          <div role="group" aria-label="Filtrar por situação" className="flex flex-wrap gap-2">
            {FILTROS_COBRANCA_MES.map((opcao) => {
              const ativo = filtro === opcao
              const contagem =
                opcao === 'todos'
                  ? dados.resumo.quantidadeTotal
                  : opcao === 'em_aberto'
                    ? dados.resumo.quantidadeEmAberto
                    : dados.resumo.quantidadePagas
              return (
                <Button
                  key={opcao}
                  type="button"
                  variant={ativo ? 'default' : 'outline'}
                  aria-pressed={ativo}
                  onClick={() => trocarFiltro(opcao)}
                  className="min-h-11"
                >
                  {ROTULOS_FILTRO_COBRANCA_MES[opcao]} ({contagem})
                </Button>
              )
            })}
          </div>

          {dados.truncado ? (
            <p
              role="status"
              className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
            >
              Mostrando as primeiras {dados.limite} linhas deste mês. Use os filtros para refinar a lista.
            </p>
          ) : null}

          {dados.cobrancas.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col gap-3 pt-6">
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {filtro !== 'todos' && dados.resumo.quantidadeTotal > 0
                    ? `Nenhuma ${termoSingular} neste filtro em ${formatarMesAnoExtenso(dados.mes)}.`
                    : `Nenhuma ${termoSingular} para ${formatarMesAnoExtenso(dados.mes)}.`}
                </p>
                {filtro !== 'todos' && dados.resumo.quantidadeTotal > 0 ? (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => trocarFiltro('todos')}
                      className="min-h-11"
                    >
                      Ver todas
                    </Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ) : (
            <ul className="flex flex-col gap-3">
              {dados.cobrancas.map((cobranca) => (
                <LinhaCobranca
                  key={cobranca.id}
                  cobranca={cobranca}
                  fuso={dados.fuso}
                  baixaAberta={baixaAbertaId === cobranca.id}
                  recebimentoDesfazerAbertoId={
                    desfazerAberto?.cobrancaId === cobranca.id ? desfazerAberto.recebimentoId : null
                  }
                  salvandoBaixa={mutacaoRecebimento.isPending}
                  salvandoDesfazer={mutacaoDesfazer.isPending}
                  erroDesfazer={
                    desfazerAberto?.cobrancaId === cobranca.id ? erroDesfazer : null
                  }
                  aoAbrirBaixa={() => {
                    setDesfazerAberto(null)
                    setErroDesfazer(null)
                    setMensagemStatus(null)
                    setBaixaAbertaId(cobranca.id)
                  }}
                  aoFecharBaixa={() => setBaixaAbertaId(null)}
                  aoConfirmarBaixa={aoConfirmarBaixa}
                  aoAbrirDesfazer={(recebimentoId) => {
                    setBaixaAbertaId(null)
                    setErroDesfazer(null)
                    setMensagemStatus(null)
                    setDesfazerAberto({ cobrancaId: cobranca.id, recebimentoId })
                  }}
                  aoFecharDesfazer={() => {
                    setDesfazerAberto(null)
                    setErroDesfazer(null)
                  }}
                  aoConfirmarDesfazer={aoConfirmarDesfazer}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
