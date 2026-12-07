import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ehDataIsoValida,
  formatarCentavosParaInputReais,
  formatarPrecoVigenteOferta,
  interpretarValorReaisParaCentavos,
  LIMITE_DESCRICAO_COBRANCA_AVULSA,
  LIMITE_MAX_VALOR_CENTAVOS,
  MENSAGEM_VALOR_OBRIGATORIO_AVULSA,
  resolverSugestaoOfertaAvulsa,
  type CobrancaDetalhadaDto,
  type OfertaComPrecoDto,
  type PagadorOpcaoFichaDto,
} from '@/lib/dinheiro'
import type { ItemListaPessoasDto, RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import { ROTULOS_TIPO_RELACAO } from '@/lib/relacoes'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiAvulsa extends Error {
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

class ErroSemConexaoAvulsa extends Error {
  constructor() {
    super('Sem conexão com a internet. A cobrança não foi salva.')
  }
}

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiAvulsa> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiAvulsa(
      primeiroDetalhe || corpo.error?.message || padrao,
      resposta.status,
      corpo.error?.code,
      details,
    )
  } catch {
    return new ErroApiAvulsa(padrao, resposta.status)
  }
}

async function fetchSeguro(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') {
      throw erro
    }
    throw new ErroSemConexaoAvulsa()
  }
}

async function listarOfertasParaAvulsaApi(
  data?: string,
  signal?: AbortSignal,
): Promise<OfertaComPrecoDto[]> {
  const query = data && ehDataIsoValida(data) ? `?data=${encodeURIComponent(data)}` : ''
  const resposta = await fetchSeguro(`/api/ofertas${query}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar as opções avulsas.')
  }
  const dados = (await resposta.json()) as { ofertas?: OfertaComPrecoDto[] }
  return dados.ofertas ?? []
}

async function listarPessoasPagadorasApi(
  busca: string,
  signal?: AbortSignal,
): Promise<ItemListaPessoasDto[]> {
  const params = new URLSearchParams({
    situacao: 'todos',
    limite: '50',
  })
  if (busca.trim()) {
    params.set('busca', busca.trim())
  }
  const resposta = await fetchSeguro(`/api/pessoas/lista?${params.toString()}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os pagadores.')
  }
  const corpo = (await resposta.json()) as RespostaListaPessoasDto
  return corpo.itens ?? []
}

interface PayloadCriarCobrancaAvulsa {
  pagadorId: string
  descricao: string
  valorCentavos: number
  vencimento: string
  ofertaId: string | null
}

async function criarCobrancaAvulsaApi(
  payload: PayloadCriarCobrancaAvulsa,
): Promise<CobrancaDetalhadaDto> {
  const resposta = await fetchSeguro('/api/cobrancas/avulsas', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível criar a cobrança avulsa.')
  }
  const dados = (await resposta.json()) as { cobranca: CobrancaDetalhadaDto }
  return dados.cobranca
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

interface ErrosFormularioAvulsa {
  pagadorId?: string
  ofertaId?: string
  descricao?: string
  valorCentavos?: string
  vencimento?: string
  geral?: string
}

export interface FormularioCobrancaAvulsaProps {
  espaco: EspacoUsuario
  dataPadrao: string
  pagadoresFicha?: readonly PagadorOpcaoFichaDto[]
  pagadorInicialId?: string
  prefixoId?: string
  aoSucesso: (cobranca: CobrancaDetalhadaDto) => void | Promise<void>
  aoCancelar: () => void
}

export function FormularioCobrancaAvulsa({
  espaco,
  dataPadrao,
  pagadoresFicha,
  pagadorInicialId = '',
  prefixoId = 'cobranca-avulsa',
  aoSucesso,
  aoCancelar,
}: FormularioCobrancaAvulsaProps) {
  const { t, dicionario } = useTermos(espaco)
  const clienteMasculino = dicionario.cliente.genero === 'm'
  const modoFicha = pagadoresFicha !== undefined

  const [buscaPagador, setBuscaPagador] = useState('')
  const [pagadorId, setPagadorId] = useState(pagadorInicialId)
  const [ofertaId, setOfertaId] = useState('')
  const [descricao, setDescricao] = useState('')
  const [valorTexto, setValorTexto] = useState('')
  const [vencimento, setVencimento] = useState(dataPadrao)
  const [valorEditadoManualmente, setValorEditadoManualmente] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erros, setErros] = useState<ErrosFormularioAvulsa>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refPagador = useRef<HTMLSelectElement>(null)
  const refOferta = useRef<HTMLSelectElement>(null)
  const refDescricao = useRef<HTMLInputElement>(null)
  const refValor = useRef<HTMLInputElement>(null)
  const refVencimento = useRef<HTMLInputElement>(null)

  const dataConsultaOfertas = ehDataIsoValida(vencimento) ? vencimento : dataPadrao

  const consultaOfertas = useQuery({
    queryKey: ['ofertas', espaco.id, 'avulsas', dataConsultaOfertas],
    queryFn: ({ signal }) => listarOfertasParaAvulsaApi(dataConsultaOfertas, signal),
    retry: false,
    networkMode: 'always',
  })

  const consultaPessoas = useQuery({
    queryKey: ['pessoas-pagadoras', espaco.id, buscaPagador.trim()],
    queryFn: ({ signal }) => listarPessoasPagadorasApi(buscaPagador, signal),
    enabled: !modoFicha,
    retry: false,
    networkMode: 'always',
  })

  const ofertasAvulsas = useMemo(
    () =>
      (consultaOfertas.data ?? [])
        .filter((o) => o.ativa && o.tipo === 'avulsa')
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [consultaOfertas.data],
  )

  const ofertaSelecionada = useMemo(
    () => ofertasAvulsas.find((o) => o.id === ofertaId) ?? null,
    [ofertasAvulsas, ofertaId],
  )

  const pessoasPagadoras = useMemo(() => {
    const itens = consultaPessoas.data ?? []
    return [...itens].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  }, [consultaPessoas.data])

  const sugestaoOfertaAtual = useMemo(
    () =>
      ofertaSelecionada
        ? resolverSugestaoOfertaAvulsa(ofertaSelecionada, dataConsultaOfertas)
        : null,
    [ofertaSelecionada, dataConsultaOfertas],
  )

  const valorTextoEfetivo =
    sugestaoOfertaAtual && !valorEditadoManualmente
      ? sugestaoOfertaAtual.valorCentavos !== null
        ? formatarCentavosParaInputReais(sugestaoOfertaAtual.valorCentavos)
        : ''
      : valorTexto

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.pagadorId) refPagador.current?.focus()
    else if (erros.ofertaId) refOferta.current?.focus()
    else if (erros.descricao) refDescricao.current?.focus()
    else if (erros.valorCentavos) refValor.current?.focus()
    else if (erros.vencimento) refVencimento.current?.focus()
  }, [enviando, focoPendente, erros])

  function aoSelecionarOferta(novoOfertaId: string) {
    setOfertaId(novoOfertaId)
    setValorEditadoManualmente(false)
    if (erros.ofertaId) setErros((atual) => ({ ...atual, ofertaId: undefined }))

    if (!novoOfertaId) {
      setValorTexto(valorTextoEfetivo)
      return
    }
    const encontrada = ofertasAvulsas.find((o) => o.id === novoOfertaId)
    if (!encontrada) return

    const sugestao = resolverSugestaoOfertaAvulsa(encontrada, dataConsultaOfertas)
    setDescricao(sugestao.descricao)
    setValorTexto(
      sugestao.valorCentavos !== null ? formatarCentavosParaInputReais(sugestao.valorCentavos) : '',
    )
    setErros((atual) => ({
      ...atual,
      descricao: undefined,
      valorCentavos: undefined,
    }))
  }

  async function aoSubmeter(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: ErrosFormularioAvulsa = {}
    if (!pagadorId) {
      novosErros.pagadorId = 'Selecione o pagador.'
    }

    const descricaoLimpa = descricao.trim()
    if (!descricaoLimpa) {
      novosErros.descricao = 'Informe a descrição.'
    } else if (descricaoLimpa.length > LIMITE_DESCRICAO_COBRANCA_AVULSA) {
      novosErros.descricao = `Use no máximo ${LIMITE_DESCRICAO_COBRANCA_AVULSA} caracteres.`
    }

    const valorLimpo = valorTextoEfetivo.trim()
    const centavos = interpretarValorReaisParaCentavos(valorLimpo, LIMITE_MAX_VALOR_CENTAVOS)
    if (!valorLimpo || centavos === 0) {
      novosErros.valorCentavos = MENSAGEM_VALOR_OBRIGATORIO_AVULSA
    } else if (centavos === null || centavos < 1) {
      novosErros.valorCentavos = 'Informe um valor válido maior que zero (ex.: 120,00).'
    }

    if (!ehDataIsoValida(vencimento)) {
      novosErros.vencimento = 'Informe uma data válida no formato AAAA-MM-DD.'
    }

    if (
      novosErros.pagadorId ||
      novosErros.ofertaId ||
      novosErros.descricao ||
      novosErros.valorCentavos ||
      novosErros.vencimento
    ) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    setEnviando(true)
    try {
      const criada = await criarCobrancaAvulsaApi({
        pagadorId,
        descricao: descricaoLimpa,
        valorCentavos: centavos!,
        vencimento,
        ofertaId: ofertaId || null,
      })
      await aoSucesso(criada)
    } catch (falha) {
      if (falha instanceof ErroApiAvulsa) {
        const mapeados: ErrosFormularioAvulsa = {}
        if (falha.details) {
          mapeados.pagadorId = falha.details.pagadorId?.[0]
          mapeados.ofertaId = falha.details.ofertaId?.[0]
          mapeados.descricao = falha.details.descricao?.[0]
          mapeados.valorCentavos = falha.details.valorCentavos?.[0]
          mapeados.vencimento = falha.details.vencimento?.[0]
        }
        const temCampo = Boolean(
          mapeados.pagadorId ||
            mapeados.ofertaId ||
            mapeados.descricao ||
            mapeados.valorCentavos ||
            mapeados.vencimento,
        )
        if (!temCampo) {
          mapeados.geral = falha.message
        }
        setErros(mapeados)
        setFocoPendente((n) => n + 1)
      } else if (falha instanceof ErroSemConexaoAvulsa) {
        setErros({ geral: falha.message })
      } else {
        setErros({ geral: 'Não foi possível criar a cobrança avulsa. Tente novamente.' })
      }
    } finally {
      setEnviando(false)
    }
  }

  const carregandoInicial =
    (consultaOfertas.isPending && !consultaOfertas.data) ||
    (!modoFicha && consultaPessoas.isPending && !consultaPessoas.data && !buscaPagador.trim())
  const erroInicial =
    (consultaOfertas.isError && !consultaOfertas.data) ||
    (!modoFicha && consultaPessoas.isError && !consultaPessoas.data)

  const idBuscaPagador = `${prefixoId}-busca-pagador`
  const idPagador = `${prefixoId}-pagador`
  const idOferta = `${prefixoId}-oferta`
  const idDescricao = `${prefixoId}-descricao`
  const idValor = `${prefixoId}-valor`
  const idVencimento = `${prefixoId}-vencimento`

  if (carregandoInicial) {
    return (
      <div
        aria-busy="true"
        aria-label="Carregando formulário de cobrança avulsa"
        className="flex flex-col gap-3 rounded-md border border-border bg-card p-3"
      >
        <div className="h-5 w-44 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-11 w-full animate-pulse rounded bg-muted" />
        <div className="h-11 w-full animate-pulse rounded bg-muted" />
        <div className="h-11 w-full animate-pulse rounded bg-muted" />
      </div>
    )
  }

  if (erroInicial) {
    const mensagemErro = consultaOfertas.isError
      ? consultaOfertas.error instanceof Error
        ? consultaOfertas.error.message
        : 'Não foi possível carregar as opções avulsas.'
      : consultaPessoas.error instanceof Error
        ? consultaPessoas.error.message
        : 'Não foi possível carregar os pagadores.'

    return (
      <div
        role="alert"
        className="flex min-w-0 flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3"
      >
        <p className="text-sm text-destructive wrap-anywhere">{mensagemErro}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              void consultaOfertas.refetch()
              if (!modoFicha) void consultaPessoas.refetch()
            }}
          >
            Tentar de novo
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={aoCancelar}>
            Cancelar
          </Button>
        </div>
      </div>
    )
  }

  const ofertaSemPrecoVigente = ofertaSelecionada !== null && ofertaSelecionada.precoVigente === null

  return (
    <form
      aria-label="Nova cobrança avulsa"
      onSubmit={aoSubmeter}
      noValidate
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-card p-3"
    >
      <h2 className="text-base font-semibold text-foreground wrap-anywhere">Nova cobrança avulsa</h2>

      {!modoFicha ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={idBuscaPagador}>Buscar pagador (opcional)</Label>
          <Input
            id={idBuscaPagador}
            type="search"
            value={buscaPagador}
            disabled={enviando}
            placeholder="Digite um nome para filtrar"
            className="h-11"
            onChange={(e) => setBuscaPagador(e.target.value)}
          />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idPagador}>Pagador</Label>
        <select
          ref={refPagador}
          id={idPagador}
          className={CLASSE_SELECT}
          value={pagadorId}
          disabled={enviando || (!modoFicha && pessoasPagadoras.length === 0)}
          aria-invalid={Boolean(erros.pagadorId)}
          aria-describedby={erros.pagadorId ? `${idPagador}-erro` : undefined}
          onChange={(e) => {
            setPagadorId(e.target.value)
            if (erros.pagadorId) setErros((atual) => ({ ...atual, pagadorId: undefined }))
          }}
        >
          {pagadoresFicha ? (
            <>
              {!pagadorInicialId ? <option value="">Selecione o pagador</option> : null}
              {pagadoresFicha.map((pagador) => {
                const detalhe = pagador.ehPropriaPessoa
                  ? clienteMasculino
                    ? `próprio ${t('cliente')}`
                    : `própria ${t('cliente')}`
                  : pagador.tipo
                    ? `${ROTULOS_TIPO_RELACAO[pagador.tipo]}${pagador.financeiro ? ', financeiro' : ''}`
                    : pagador.financeiro
                      ? 'financeiro'
                      : ''
                return (
                  <option key={pagador.id} value={pagador.id}>
                    {detalhe ? `${pagador.nome} (${detalhe})` : pagador.nome}
                  </option>
                )
              })}
            </>
          ) : (
            <>
              <option value="">
                {consultaPessoas.isFetching
                  ? 'Buscando pagadores...'
                  : pessoasPagadoras.length === 0
                    ? 'Nenhuma pessoa encontrada'
                    : 'Selecione o pagador'}
              </option>
              {pessoasPagadoras.map((pessoa) => (
                <option key={pessoa.id} value={pessoa.id}>
                  {pessoa.nome}
                </option>
              ))}
            </>
          )}
        </select>
        {erros.pagadorId ? (
          <p id={`${idPagador}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.pagadorId}
          </p>
        ) : null}
      </div>

      {ofertasAvulsas.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={idOferta}>Oferta avulsa (opcional)</Label>
          <select
            ref={refOferta}
            id={idOferta}
            className={CLASSE_SELECT}
            value={ofertaId}
            disabled={enviando}
            aria-invalid={Boolean(erros.ofertaId)}
            aria-describedby={erros.ofertaId ? `${idOferta}-erro` : undefined}
            onChange={(e) => aoSelecionarOferta(e.target.value)}
          >
            <option value="">Sem oferta do catálogo (digitar livre)</option>
            {ofertasAvulsas.map((oferta) => (
              <option key={oferta.id} value={oferta.id}>
                {oferta.nome} · {formatarPrecoVigenteOferta(oferta)}
              </option>
            ))}
          </select>
          {ofertaSemPrecoVigente ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              Valor não informado para esta data. Informe o valor manualmente abaixo.
            </p>
          ) : null}
          {erros.ofertaId ? (
            <p id={`${idOferta}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.ofertaId}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idDescricao}>Descrição</Label>
        <Input
          ref={refDescricao}
          id={idDescricao}
          type="text"
          maxLength={LIMITE_DESCRICAO_COBRANCA_AVULSA}
          value={descricao}
          disabled={enviando}
          placeholder="Ex.: Uniforme ou taxa"
          aria-invalid={Boolean(erros.descricao)}
          aria-describedby={erros.descricao ? `${idDescricao}-erro` : undefined}
          className="h-11"
          onChange={(e) => {
            setDescricao(e.target.value)
            if (erros.descricao) setErros((atual) => ({ ...atual, descricao: undefined }))
          }}
        />
        {erros.descricao ? (
          <p id={`${idDescricao}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.descricao}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idValor}>Valor (R$)</Label>
        <Input
          ref={refValor}
          id={idValor}
          type="text"
          inputMode="decimal"
          value={valorTextoEfetivo}
          disabled={enviando}
          placeholder="120,00"
          aria-invalid={Boolean(erros.valorCentavos)}
          aria-describedby={erros.valorCentavos ? `${idValor}-erro` : undefined}
          className="h-11"
          onChange={(e) => {
            setValorTexto(e.target.value)
            setValorEditadoManualmente(true)
            if (erros.valorCentavos) setErros((atual) => ({ ...atual, valorCentavos: undefined }))
          }}
        />
        {erros.valorCentavos ? (
          <p id={`${idValor}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.valorCentavos}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idVencimento}>Vencimento</Label>
        <Input
          ref={refVencimento}
          id={idVencimento}
          type="date"
          value={vencimento}
          disabled={enviando}
          aria-invalid={Boolean(erros.vencimento)}
          aria-describedby={erros.vencimento ? `${idVencimento}-erro` : undefined}
          className="h-11"
          onChange={(e) => {
            setVencimento(e.target.value)
            if (erros.vencimento) setErros((atual) => ({ ...atual, vencimento: undefined }))
          }}
        />
        {erros.vencimento ? (
          <p id={`${idVencimento}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.vencimento}
          </p>
        ) : null}
      </div>

      {erros.geral ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere"
        >
          {erros.geral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={enviando} className="min-h-11">
          {enviando ? 'Salvando...' : 'Criar cobrança avulsa'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={enviando}
          onClick={aoCancelar}
          className="min-h-11"
        >
          Cancelar
        </Button>
      </div>
    </form>
  )
}
