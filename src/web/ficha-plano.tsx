import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  aplicarDesconto,
  descreverImpactoTrocaOferta,
  formatarDataIsoBr,
  formatarMoedaCentavos,
  formatarPrecoVigenteOferta,
  formatarResumoAssinaturaFicha,
  formatarSituacaoMesPessoa,
  formatarValorDesconto,
  LIMITE_MAX_DIA_VENCIMENTO,
  LIMITE_MIN_DIA_VENCIMENTO,
  MOTIVOS_PAUSA,
  ROTULOS_MOTIVO_PAUSA,
  type AssinaturaDto,
  type AssinaturaFichaDto,
  type DescontoDto,
  type MotivoPausa,
  type OfertaComPrecoDto,
  type PagadorOpcaoFichaDto,
  type PausaDto,
  type PlanoEPagamentoPessoaDto,
  type RecebedorAssinatura,
  type VinculoAssinaturasFichaDto,
} from '@/lib/dinheiro'
import type { FichaDto } from '@/lib/ficha'
import { ROTULOS_TIPO_RELACAO } from '@/lib/relacoes'
import { FormularioCobrancaAvulsa } from './cobranca-avulsa-form'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiPlano extends Error {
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

class ErroSemConexaoPlano extends Error {
  constructor() {
    super('Sem conexão com a internet. Os dados não foram salvos.')
  }
}

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiPlano> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiPlano(
      primeiroDetalhe || corpo.error?.message || padrao,
      resposta.status,
      corpo.error?.code,
      details,
    )
  } catch {
    return new ErroApiPlano(padrao, resposta.status)
  }
}

async function fetchSeguro(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') {
      throw erro
    }
    throw new ErroSemConexaoPlano()
  }
}

async function carregarPlanoPessoaApi(
  pessoaId: string,
  signal?: AbortSignal,
): Promise<PlanoEPagamentoPessoaDto> {
  const resposta = await fetchSeguro(
    `/api/assinaturas?pessoaId=${encodeURIComponent(pessoaId)}`,
    { credentials: 'same-origin', signal },
  )
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os dados de pagamento.')
  }
  return (await resposta.json()) as PlanoEPagamentoPessoaDto
}

async function listarOfertasAtivasApi(signal?: AbortSignal): Promise<OfertaComPrecoDto[]> {
  const resposta = await fetchSeguro('/api/ofertas', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar as opções disponíveis.')
  }
  const dados = (await resposta.json()) as { ofertas?: OfertaComPrecoDto[] }
  return dados.ofertas ?? []
}

async function listarDescontosAtivosApi(signal?: AbortSignal): Promise<DescontoDto[]> {
  const resposta = await fetchSeguro('/api/descontos', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os descontos.')
  }
  const dados = (await resposta.json()) as { descontos?: DescontoDto[] }
  return dados.descontos ?? []
}

interface OrganizacaoOpcao {
  id: string
  nome: string
}

async function listarOrganizacoesApi(signal?: AbortSignal): Promise<OrganizacaoOpcao[]> {
  const resposta = await fetchSeguro('/api/organizacoes', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar as organizações parceiras.')
  }
  const dados = (await resposta.json()) as { organizacoes?: OrganizacaoOpcao[] }
  return dados.organizacoes ?? []
}

interface PayloadCriarAssinatura {
  vinculoId: string
  ofertaId: string
  descontoId: string | null
  pagadorId: string | null
  recebedor: RecebedorAssinatura
  organizacaoRecebedoraId: string | null
  diaVencimento: number
}

interface PayloadTrocarAssinatura {
  ofertaId: string
  descontoId: string | null
  pagadorId: string | null
  recebedor: RecebedorAssinatura
  organizacaoRecebedoraId: string | null
  diaVencimento: number
}

async function criarAssinaturaApi(payload: PayloadCriarAssinatura): Promise<AssinaturaDto> {
  const resposta = await fetchSeguro('/api/assinaturas', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível salvar a assinatura.')
  }
  const dados = (await resposta.json()) as { assinatura: AssinaturaDto }
  return dados.assinatura
}

async function trocarAssinaturaApi(
  assinaturaId: string,
  payload: PayloadTrocarAssinatura,
): Promise<{ assinaturaAnterior: AssinaturaDto; assinaturaNova: AssinaturaDto }> {
  const resposta = await fetchSeguro(
    `/api/assinaturas/${encodeURIComponent(assinaturaId)}/trocar`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível trocar a assinatura.')
  }
  return (await resposta.json()) as {
    assinaturaAnterior: AssinaturaDto
    assinaturaNova: AssinaturaDto
  }
}

async function criarPausaAssinaturaApi(
  assinaturaId: string,
  payload: { inicio: string; fim: string; motivo: MotivoPausa | null },
): Promise<PausaDto> {
  const resposta = await fetchSeguro(
    `/api/assinaturas/${encodeURIComponent(assinaturaId)}/pausas`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível pausar a assinatura.')
  }
  const dados = (await resposta.json()) as { pausa: PausaDto }
  return dados.pausa
}

async function encerrarPausaFichaApi(pausaId: string): Promise<PausaDto> {
  const resposta = await fetchSeguro(`/api/pausas/${encodeURIComponent(pausaId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ativa: false }),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível encerrar a pausa.')
  }
  const dados = (await resposta.json()) as { pausa: PausaDto }
  return dados.pausa
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

interface ErrosFormularioAssinatura {
  ofertaId?: string
  descontoId?: string
  pagadorId?: string
  recebedor?: string
  organizacaoRecebedoraId?: string
  diaVencimento?: string
  geral?: string
}

export interface ResultadoFormularioAssinatura {
  assinatura: AssinaturaDto
  ofertaNome: string
  valorCombinadoCentavos: number
  recebedor: RecebedorAssinatura
  organizacaoRecebedoraNome: string | null
}

function ordenarOfertasParaEscolha(lista: readonly OfertaComPrecoDto[]): OfertaComPrecoDto[] {
  const pesoTipo = (tipo: OfertaComPrecoDto['tipo']) =>
    tipo === 'recorrente' ? 0 : tipo === 'creditos' ? 1 : 2
  return [...lista]
    .filter((o) => o.ativa)
    .sort((a, b) => pesoTipo(a.tipo) - pesoTipo(b.tipo) || a.nome.localeCompare(b.nome, 'pt-BR'))
}

function classeSituacaoMes(situacao: PlanoEPagamentoPessoaDto['situacaoMes']['situacaoMes']): string {
  if (situacao === 'pago') return 'text-success font-medium'
  if (situacao === 'parcial') return 'text-warning font-medium'
  if (situacao === 'em_atraso') return 'text-destructive font-medium'
  return 'text-foreground font-medium'
}

export function FormularioAssinatura({
  espaco,
  modo,
  vinculoId,
  assinaturaAtual = null,
  pagadores,
  responsavelFinanceiroId,
  prefixoId = 'assinatura',
  rotuloBotaoSalvar,
  rotuloBotaoCancelar = 'Cancelar',
  aoSucesso,
  aoCancelar,
  aoErro,
}: {
  espaco: EspacoUsuario
  modo: 'escolher' | 'trocar'
  vinculoId: string
  assinaturaAtual?: AssinaturaFichaDto | null
  pagadores: readonly PagadorOpcaoFichaDto[]
  responsavelFinanceiroId: string | null
  prefixoId?: string
  rotuloBotaoSalvar?: string
  rotuloBotaoCancelar?: string
  aoSucesso: (resultado: ResultadoFormularioAssinatura) => void | Promise<void>
  aoCancelar: () => void
  aoErro?: (mensagem: string) => void
}) {
  const { t, dicionario } = useTermos(espaco)
  const termoOferta = t('oferta')
  const termoOfertaMaiusculo = t('oferta', { maiuscula: true })
  const termoOfertaArtigo = t('oferta', { artigo: true })
  const clienteMasculino = dicionario.cliente.genero === 'm'

  const [ofertaId, setOfertaId] = useState('')
  const [descontoId, setDescontoId] = useState(
    modo === 'trocar' ? (assinaturaAtual?.descontoId ?? '') : '',
  )
  const [pagadorId, setPagadorId] = useState(
    modo === 'trocar'
      ? (assinaturaAtual?.pagadorId ?? responsavelFinanceiroId ?? '')
      : (responsavelFinanceiroId ?? ''),
  )
  const [recebedor, setRecebedor] = useState<RecebedorAssinatura>(
    modo === 'trocar' ? (assinaturaAtual?.recebedor ?? 'espaco') : 'espaco',
  )
  const [organizacaoRecebedoraId, setOrganizacaoRecebedoraId] = useState(
    modo === 'trocar' ? (assinaturaAtual?.organizacaoRecebedoraId ?? '') : '',
  )
  const [diaVencimentoTexto, setDiaVencimentoTexto] = useState(
    modo === 'trocar' ? String(assinaturaAtual?.diaVencimento ?? 10) : '10',
  )
  const [enviando, setEnviando] = useState(false)
  const [erros, setErros] = useState<ErrosFormularioAssinatura>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refOferta = useRef<HTMLSelectElement>(null)
  const refDesconto = useRef<HTMLSelectElement>(null)
  const refPagador = useRef<HTMLSelectElement>(null)
  const refRecebedor = useRef<HTMLSelectElement>(null)
  const refOrganizacao = useRef<HTMLSelectElement>(null)
  const refDiaVencimento = useRef<HTMLInputElement>(null)

  const consultaOfertas = useQuery({
    queryKey: ['ofertas', espaco.id, 'ativas'],
    queryFn: ({ signal }) => listarOfertasAtivasApi(signal),
    retry: false,
  })

  const consultaDescontos = useQuery({
    queryKey: ['descontos', espaco.id, 'ativos'],
    queryFn: ({ signal }) => listarDescontosAtivosApi(signal),
    retry: false,
  })

  const consultaOrganizacoes = useQuery({
    queryKey: ['organizacoes', espaco.id, 'assinatura'],
    queryFn: ({ signal }) => listarOrganizacoesApi(signal),
    enabled: recebedor === 'organizacao',
    retry: false,
  })

  const ofertasAtivas = useMemo(
    () => ordenarOfertasParaEscolha(consultaOfertas.data ?? []),
    [consultaOfertas.data],
  )
  const descontosAtivos = useMemo(
    () => (consultaDescontos.data ?? []).filter((d) => d.ativo),
    [consultaDescontos.data],
  )
  const organizacoes = consultaOrganizacoes.data ?? []

  // Na troca, se o desconto anterior foi desativado, desconsidera a pré-seleção para não enviar inativo.
  const descontoIdEfetivo =
    consultaDescontos.isSuccess && descontoId && !descontosAtivos.some((d) => d.id === descontoId)
      ? ''
      : descontoId

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.ofertaId) refOferta.current?.focus()
    else if (erros.descontoId) refDesconto.current?.focus()
    else if (erros.pagadorId) refPagador.current?.focus()
    else if (erros.recebedor) refRecebedor.current?.focus()
    else if (erros.organizacaoRecebedoraId) refOrganizacao.current?.focus()
    else if (erros.diaVencimento) refDiaVencimento.current?.focus()
  }, [enviando, focoPendente, erros])

  const ofertaSelecionada = ofertasAtivas.find((o) => o.id === ofertaId) ?? null
  const descontoSelecionado = descontosAtivos.find((d) => d.id === descontoIdEfetivo) ?? null
  const organizacaoSelecionada = organizacoes.find((o) => o.id === organizacaoRecebedoraId) ?? null

  const valorPrevistoCentavos = useMemo(() => {
    if (!ofertaSelecionada?.precoVigente) return null
    const base = ofertaSelecionada.precoVigente.valorCentavos
    if (!descontoSelecionado) return base
    return aplicarDesconto(base, {
      tipo: descontoSelecionado.tipo,
      valor: descontoSelecionado.valor,
    })
  }, [ofertaSelecionada, descontoSelecionado])

  const textoImpactoTroca =
    modo === 'trocar' && assinaturaAtual && ofertaSelecionada
      ? descreverImpactoTrocaOferta(assinaturaAtual, ofertaSelecionada, recebedor)
      : null

  async function aoSubmeter(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: ErrosFormularioAssinatura = {}
    if (!ofertaId) {
      novosErros.ofertaId = `Escolha ${termoOfertaArtigo}.`
    } else if (ofertaSelecionada && !ofertaSelecionada.precoVigente) {
      novosErros.ofertaId = `${termoOfertaMaiusculo} sem preço vigente hoje.`
    }

    if (recebedor === 'organizacao' && !organizacaoRecebedoraId) {
      novosErros.organizacaoRecebedoraId = 'Escolha a organização parceira.'
    }

    const diaLimpo = diaVencimentoTexto.trim()
    const diaNumero = /^\d+$/.test(diaLimpo) ? Number(diaLimpo) : Number.NaN
    if (
      Number.isNaN(diaNumero) ||
      diaNumero < LIMITE_MIN_DIA_VENCIMENTO ||
      diaNumero > LIMITE_MAX_DIA_VENCIMENTO
    ) {
      novosErros.diaVencimento = `Informe um dia entre ${LIMITE_MIN_DIA_VENCIMENTO} e ${LIMITE_MAX_DIA_VENCIMENTO}.`
    }

    if (
      novosErros.ofertaId ||
      novosErros.descontoId ||
      novosErros.pagadorId ||
      novosErros.recebedor ||
      novosErros.organizacaoRecebedoraId ||
      novosErros.diaVencimento
    ) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    setEnviando(true)
    try {
      const payloadBase = {
        ofertaId,
        descontoId: descontoIdEfetivo || null,
        pagadorId: pagadorId || null,
        recebedor,
        organizacaoRecebedoraId: recebedor === 'organizacao' ? organizacaoRecebedoraId : null,
        diaVencimento: diaNumero,
      }

      let assinaturaSalva: AssinaturaDto
      if (modo === 'trocar' && assinaturaAtual) {
        const res = await trocarAssinaturaApi(assinaturaAtual.id, payloadBase)
        assinaturaSalva = res.assinaturaNova
      } else {
        assinaturaSalva = await criarAssinaturaApi({
          vinculoId,
          ...payloadBase,
        })
      }

      await aoSucesso({
        assinatura: assinaturaSalva,
        ofertaNome: ofertaSelecionada?.nome ?? termoOfertaMaiusculo,
        valorCombinadoCentavos: assinaturaSalva.valorCombinadoCentavos,
        recebedor: assinaturaSalva.recebedor,
        organizacaoRecebedoraNome: organizacaoSelecionada?.nome ?? null,
      })
    } catch (falha) {
      if (falha instanceof ErroApiPlano) {
        const mapeados: ErrosFormularioAssinatura = {}
        if (falha.details) {
          mapeados.ofertaId = falha.details.ofertaId?.[0]
          mapeados.descontoId = falha.details.descontoId?.[0]
          mapeados.pagadorId = falha.details.pagadorId?.[0]
          mapeados.recebedor = falha.details.recebedor?.[0]
          mapeados.organizacaoRecebedoraId = falha.details.organizacaoRecebedoraId?.[0]
          mapeados.diaVencimento = falha.details.diaVencimento?.[0]
        }
        const temCampo = Boolean(
          mapeados.ofertaId ||
            mapeados.descontoId ||
            mapeados.pagadorId ||
            mapeados.recebedor ||
            mapeados.organizacaoRecebedoraId ||
            mapeados.diaVencimento,
        )
        if (!temCampo) {
          if (/responsável financeiro|pagador/i.test(falha.message)) {
            mapeados.pagadorId = falha.message
          } else if (/organiza/i.test(falha.message)) {
            mapeados.organizacaoRecebedoraId = falha.message
          } else {
            mapeados.geral = falha.message
          }
        }
        setErros(mapeados)
        setFocoPendente((n) => n + 1)
        aoErro?.(falha.message)
      } else {
        const msg =
          falha instanceof Error ? falha.message : `Não foi possível salvar ${termoOfertaArtigo}.`
        setErros({ geral: msg })
        aoErro?.(msg)
      }
    } finally {
      setEnviando(false)
    }
  }

  const carregandoOpcoes = consultaOfertas.isPending || consultaDescontos.isPending
  const erroOpcoes = consultaOfertas.isError || consultaDescontos.isError

  const idOferta = `${prefixoId}-oferta`
  const idDesconto = `${prefixoId}-desconto`
  const idPagador = `${prefixoId}-pagador`
  const idRecebedor = `${prefixoId}-recebedor`
  const idOrganizacao = `${prefixoId}-organizacao`
  const idDiaVencimento = `${prefixoId}-dia-vencimento`

  if (carregandoOpcoes) {
    return (
      <div
        aria-busy="true"
        aria-label={`Carregando opções de ${termoOferta}`}
        className="flex flex-col gap-3 rounded-md border border-border p-3"
      >
        <div className="h-5 w-40 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-11 w-full animate-pulse rounded bg-muted" />
        <div className="h-11 w-full animate-pulse rounded bg-muted" />
      </div>
    )
  }

  if (erroOpcoes) {
    const mensagemErro = consultaOfertas.isError
      ? consultaOfertas.error instanceof Error
        ? consultaOfertas.error.message
        : `Não foi possível carregar ${t('oferta', { plural: true, artigo: true })}.`
      : consultaDescontos.error instanceof Error
        ? consultaDescontos.error.message
        : 'Não foi possível carregar os descontos.'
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
              void consultaDescontos.refetch()
            }}
          >
            Tentar de novo
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={aoCancelar}>
            {rotuloBotaoCancelar}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <form
      aria-label={modo === 'trocar' ? `Trocar ${termoOferta}` : `Escolher ${termoOferta}`}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
      onSubmit={aoSubmeter}
      noValidate
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idOferta}>{termoOfertaMaiusculo}</Label>
        <select
          ref={refOferta}
          id={idOferta}
          className={CLASSE_SELECT}
          value={ofertaId}
          disabled={enviando || ofertasAtivas.length === 0}
          aria-invalid={Boolean(erros.ofertaId)}
          aria-describedby={erros.ofertaId ? `${idOferta}-erro` : undefined}
          onChange={(e) => {
            setOfertaId(e.target.value)
            if (erros.ofertaId) setErros((atual) => ({ ...atual, ofertaId: undefined }))
          }}
        >
          <option value="">
            {ofertasAtivas.length === 0
              ? `Nenhum ${termoOferta} ativo cadastrado`
              : `Escolha ${termoOfertaArtigo}`}
          </option>
          {ofertasAtivas.map((oferta) => (
            <option key={oferta.id} value={oferta.id}>
              {oferta.nome} · {formatarPrecoVigenteOferta(oferta)}
            </option>
          ))}
        </select>
        {erros.ofertaId ? (
          <p id={`${idOferta}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.ofertaId}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idDesconto}>Desconto (opcional)</Label>
        <select
          ref={refDesconto}
          id={idDesconto}
          className={CLASSE_SELECT}
          value={descontoIdEfetivo}
          disabled={enviando}
          aria-invalid={Boolean(erros.descontoId)}
          aria-describedby={erros.descontoId ? `${idDesconto}-erro` : undefined}
          onChange={(e) => {
            setDescontoId(e.target.value)
            if (erros.descontoId) setErros((atual) => ({ ...atual, descontoId: undefined }))
          }}
        >
          <option value="">Sem desconto</option>
          {descontosAtivos.map((desconto) => (
            <option key={desconto.id} value={desconto.id}>
              {desconto.nome} ({formatarValorDesconto(desconto)})
            </option>
          ))}
        </select>
        {erros.descontoId ? (
          <p id={`${idDesconto}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.descontoId}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idPagador}>Pagador</Label>
        <select
          ref={refPagador}
          id={idPagador}
          className={CLASSE_SELECT}
          value={pagadorId}
          disabled={enviando}
          aria-invalid={Boolean(erros.pagadorId)}
          aria-describedby={erros.pagadorId ? `${idPagador}-erro` : undefined}
          onChange={(e) => {
            setPagadorId(e.target.value)
            if (erros.pagadorId) setErros((atual) => ({ ...atual, pagadorId: undefined }))
          }}
        >
          {!responsavelFinanceiroId ? (
            <option value="">Responsável financeiro (não marcado)</option>
          ) : null}
          {pagadores.map((pagador) => {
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
        </select>
        {erros.pagadorId ? (
          <p id={`${idPagador}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.pagadorId}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idRecebedor}>Quem recebe</Label>
        <select
          ref={refRecebedor}
          id={idRecebedor}
          className={CLASSE_SELECT}
          value={recebedor}
          disabled={enviando}
          aria-invalid={Boolean(erros.recebedor)}
          aria-describedby={erros.recebedor ? `${idRecebedor}-erro` : undefined}
          onChange={(e) => {
            const proximo = e.target.value as RecebedorAssinatura
            setRecebedor(proximo)
            if (proximo === 'espaco') {
              setOrganizacaoRecebedoraId('')
            }
            setErros((atual) => ({
              ...atual,
              recebedor: undefined,
              organizacaoRecebedoraId: undefined,
            }))
          }}
        >
          <option value="espaco">{espaco.nome}</option>
          <option value="organizacao">Organização parceira</option>
        </select>
        {erros.recebedor ? (
          <p id={`${idRecebedor}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.recebedor}
          </p>
        ) : null}
      </div>

      {recebedor === 'organizacao' ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={idOrganizacao}>Organização parceira</Label>
          {consultaOrganizacoes.isError ? (
            <div role="alert" className="flex flex-col gap-2 text-sm text-destructive">
              <span>
                {consultaOrganizacoes.error instanceof Error
                  ? consultaOrganizacoes.error.message
                  : 'Não foi possível carregar as organizações parceiras.'}
              </span>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void consultaOrganizacoes.refetch()}
                >
                  Tentar de novo
                </Button>
              </div>
            </div>
          ) : (
            <select
              ref={refOrganizacao}
              id={idOrganizacao}
              className={CLASSE_SELECT}
              value={organizacaoRecebedoraId}
              disabled={enviando || consultaOrganizacoes.isPending}
              aria-invalid={Boolean(erros.organizacaoRecebedoraId)}
              aria-describedby={erros.organizacaoRecebedoraId ? `${idOrganizacao}-erro` : undefined}
              onChange={(e) => {
                setOrganizacaoRecebedoraId(e.target.value)
                if (erros.organizacaoRecebedoraId) {
                  setErros((atual) => ({ ...atual, organizacaoRecebedoraId: undefined }))
                }
              }}
            >
              <option value="">
                {consultaOrganizacoes.isPending
                  ? 'Carregando...'
                  : organizacoes.length === 0
                    ? 'Nenhuma organização cadastrada'
                    : 'Escolha a organização'}
              </option>
              {organizacoes.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.nome}
                </option>
              ))}
            </select>
          )}
          {erros.organizacaoRecebedoraId ? (
            <p
              id={`${idOrganizacao}-erro`}
              role="alert"
              className="text-sm text-destructive wrap-anywhere"
            >
              {erros.organizacaoRecebedoraId}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idDiaVencimento}>Dia de vencimento (1 a 28)</Label>
        <Input
          ref={refDiaVencimento}
          id={idDiaVencimento}
          type="number"
          inputMode="numeric"
          min={LIMITE_MIN_DIA_VENCIMENTO}
          max={LIMITE_MAX_DIA_VENCIMENTO}
          value={diaVencimentoTexto}
          disabled={enviando}
          aria-invalid={Boolean(erros.diaVencimento)}
          aria-describedby={erros.diaVencimento ? `${idDiaVencimento}-erro` : undefined}
          onChange={(e) => {
            setDiaVencimentoTexto(e.target.value)
            if (erros.diaVencimento) {
              setErros((atual) => ({ ...atual, diaVencimento: undefined }))
            }
          }}
        />
        {erros.diaVencimento ? (
          <p
            id={`${idDiaVencimento}-erro`}
            role="alert"
            className="text-sm text-destructive wrap-anywhere"
          >
            {erros.diaVencimento}
          </p>
        ) : null}
      </div>

      {valorPrevistoCentavos !== null ? (
        <div
          aria-live="polite"
          className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-secondary/40 p-3 text-sm"
        >
          <p className="font-medium text-foreground wrap-anywhere">
            Valor combinado: {formatarMoedaCentavos(valorPrevistoCentavos)}
          </p>
          {descontoSelecionado && ofertaSelecionada?.precoVigente ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              De {formatarMoedaCentavos(ofertaSelecionada.precoVigente.valorCentavos)} com{' '}
              {descontoSelecionado.nome} ({formatarValorDesconto(descontoSelecionado)}).
            </p>
          ) : null}
          {recebedor === 'organizacao' ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              Cobrança pela organização parceira (o espaço não gera cobrança).
            </p>
          ) : null}
        </div>
      ) : null}

      {textoImpactoTroca ? (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground wrap-anywhere">
          {textoImpactoTroca}
        </p>
      ) : null}

      {erros.geral ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere"
        >
          {erros.geral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={enviando || ofertasAtivas.length === 0}>
          {enviando
            ? 'Salvando...'
            : rotuloBotaoSalvar ??
              (modo === 'trocar' ? 'Confirmar troca' : `Salvar ${termoOferta}`)}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={enviando}
          onClick={aoCancelar}
        >
          {rotuloBotaoCancelar}
        </Button>
      </div>
    </form>
  )
}

function FormularioPausaPlano({
  espaco,
  assinaturaId,
  dataPadrao,
  prefixoId,
  aoSucesso,
  aoCancelar,
}: {
  espaco: EspacoUsuario
  assinaturaId: string
  dataPadrao: string
  prefixoId: string
  aoSucesso: (pausa: PausaDto) => void | Promise<void>
  aoCancelar: () => void
}) {
  const { t } = useTermos(espaco)
  const termoOferta = t('oferta')

  const [inicio, setInicio] = useState(dataPadrao)
  const [fim, setFim] = useState('')
  const [motivo, setMotivo] = useState<MotivoPausa | ''>('')
  const [enviando, setEnviando] = useState(false)
  const [erros, setErros] = useState<{ inicio?: string; fim?: string; geral?: string }>({})

  const refInicio = useRef<HTMLInputElement>(null)
  const refFim = useRef<HTMLInputElement>(null)

  async function aoSubmeter(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: { inicio?: string; fim?: string } = {}
    if (!inicio) novosErros.inicio = 'Informe a data de início.'
    if (!fim) novosErros.fim = 'Informe a data final.'
    else if (inicio && fim < inicio) {
      novosErros.fim = 'A data final não pode ser anterior à data de início.'
    }

    if (novosErros.inicio || novosErros.fim) {
      setErros(novosErros)
      if (novosErros.inicio) refInicio.current?.focus()
      else if (novosErros.fim) refFim.current?.focus()
      return
    }

    setErros({})
    setEnviando(true)
    try {
      const criada = await criarPausaAssinaturaApi(assinaturaId, {
        inicio,
        fim,
        motivo: motivo || null,
      })
      await aoSucesso(criada)
    } catch (falha) {
      if (falha instanceof ErroApiPlano && falha.details) {
        const mapeados = {
          inicio: falha.details.inicio?.[0],
          fim: falha.details.fim?.[0],
          geral: !falha.details.inicio && !falha.details.fim ? falha.message : undefined,
        }
        setErros(mapeados)
        if (mapeados.inicio) refInicio.current?.focus()
        else if (mapeados.fim) refFim.current?.focus()
      } else {
        setErros({
          geral: falha instanceof Error ? falha.message : 'Não foi possível criar a pausa.',
        })
      }
    } finally {
      setEnviando(false)
    }
  }

  const idInicio = `${prefixoId}-pausa-inicio`
  const idFim = `${prefixoId}-pausa-fim`
  const idMotivo = `${prefixoId}-pausa-motivo`

  return (
    <form
      aria-label={`Pausar ${termoOferta}`}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
      onSubmit={aoSubmeter}
      noValidate
    >
      <p className="text-xs text-muted-foreground wrap-anywhere">
        Pausas não alteram cobranças já geradas.
      </p>

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={idInicio}>Início da pausa</Label>
          <Input
            ref={refInicio}
            id={idInicio}
            type="date"
            value={inicio}
            disabled={enviando}
            aria-invalid={Boolean(erros.inicio)}
            aria-describedby={erros.inicio ? `${idInicio}-erro` : undefined}
            onChange={(e) => {
              setInicio(e.target.value)
              if (erros.inicio) setErros((atual) => ({ ...atual, inicio: undefined }))
            }}
          />
          {erros.inicio ? (
            <p id={`${idInicio}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.inicio}
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={idFim}>Fim da pausa</Label>
          <Input
            ref={refFim}
            id={idFim}
            type="date"
            value={fim}
            disabled={enviando}
            aria-invalid={Boolean(erros.fim)}
            aria-describedby={erros.fim ? `${idFim}-erro` : undefined}
            onChange={(e) => {
              setFim(e.target.value)
              if (erros.fim) setErros((atual) => ({ ...atual, fim: undefined }))
            }}
          />
          {erros.fim ? (
            <p id={`${idFim}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.fim}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={idMotivo}>Motivo (opcional)</Label>
        <select
          id={idMotivo}
          className={CLASSE_SELECT}
          value={motivo}
          disabled={enviando}
          onChange={(e) => setMotivo(e.target.value as MotivoPausa | '')}
        >
          <option value="">Não informado</option>
          {MOTIVOS_PAUSA.map((item) => (
            <option key={item} value={item}>
              {ROTULOS_MOTIVO_PAUSA[item]}
            </option>
          ))}
        </select>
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
        <Button type="submit" className="min-h-11" disabled={enviando}>
          {enviando ? 'Salvando...' : 'Confirmar pausa'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={enviando}
          onClick={aoCancelar}
        >
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function BlocoVinculoPlano({
  espaco,
  vinculo,
  dataReferencia,
  mostrarTituloGrupo,
  acaoAberta,
  pagadores,
  responsavelFinanceiroId,
  idPausaEncerrando,
  aoAbrirEscolher,
  aoAbrirTrocar,
  aoAbrirPausar,
  aoEncerrarPausa,
  aoFecharFormulario,
  aoSalvo,
}: {
  espaco: EspacoUsuario
  vinculo: VinculoAssinaturasFichaDto
  dataReferencia: string
  mostrarTituloGrupo: boolean
  acaoAberta: 'escolher' | 'trocar' | 'pausar' | null
  pagadores: readonly PagadorOpcaoFichaDto[]
  responsavelFinanceiroId: string | null
  idPausaEncerrando: string | null
  aoAbrirEscolher: () => void
  aoAbrirTrocar: () => void
  aoAbrirPausar: () => void
  aoEncerrarPausa: (pausaId: string) => void
  aoFecharFormulario: () => void
  aoSalvo: (mensagem: string) => Promise<void>
}) {
  const { t } = useTermos(espaco)
  const termoOferta = t('oferta')
  const termoOfertaPlural = t('oferta', { plural: true })

  const itensHistorico = useMemo(() => {
    if (vinculo.historico.length === 0) return []
    const lista: Array<{ assinatura: AssinaturaFichaDto; atual: boolean }> = []
    if (vinculo.vigente) {
      lista.push({ assinatura: vinculo.vigente, atual: true })
    }
    for (const encerrada of vinculo.historico) {
      lista.push({ assinatura: encerrada, atual: false })
    }
    return lista
  }, [vinculo.vigente, vinculo.historico])

  return (
    <div className="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0">
      {mostrarTituloGrupo ? (
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground wrap-anywhere">
            {vinculo.grupoNome} ({vinculo.localNome})
          </h3>
          {!vinculo.ativo ? (
            <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
              Encerrada
            </span>
          ) : null}
        </div>
      ) : null}

      {vinculo.vigente ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-base text-foreground wrap-anywhere">
            {formatarResumoAssinaturaFicha(vinculo.vigente)}
          </p>
          {vinculo.vigente.recebedor === 'organizacao' ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Cobrança pela organização parceira (o espaço não gera cobrança).
            </p>
          ) : null}
          {vinculo.vigente.creditosSaldo !== null ? (
            <p className="text-sm text-muted-foreground">
              Saldo: {vinculo.vigente.creditosSaldo}{' '}
              {vinculo.vigente.creditosSaldo === 1 ? 'crédito' : 'créditos'}
            </p>
          ) : null}
          {(vinculo.vigente.pausas ?? []).length > 0 ? (
            <ul
              aria-label={`Pausas de ${termoOferta}`}
              className="flex min-w-0 flex-col gap-2 pt-1"
            >
              {(vinculo.vigente.pausas ?? []).map((pausa) => {
                const emVigor = pausa.inicio <= dataReferencia && pausa.fim >= dataReferencia
                const encerrandoEsta = idPausaEncerrando === pausa.id
                return (
                  <li
                    key={pausa.id}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-warning/50 bg-warning/10 p-2.5 text-sm"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium text-foreground wrap-anywhere">
                        {emVigor ? 'Pausa vigente' : 'Pausa programada'}:{' '}
                        {formatarDataIsoBr(pausa.inicio)} a {formatarDataIsoBr(pausa.fim)}
                      </span>
                      {pausa.motivo ? (
                        <span className="text-xs text-muted-foreground wrap-anywhere">
                          Motivo: {ROTULOS_MOTIVO_PAUSA[pausa.motivo]}
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 shrink-0"
                      disabled={idPausaEncerrando !== null}
                      onClick={() => aoEncerrarPausa(pausa.id)}
                    >
                      {encerrandoEsta ? 'Encerrando...' : 'Encerrar pausa'}
                    </Button>
                  </li>
                )
              })}
            </ul>
          ) : null}
          {vinculo.ativo && acaoAberta === null ? (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                aria-label={
                  mostrarTituloGrupo
                    ? `Trocar ${termoOferta}: ${vinculo.grupoNome}`
                    : `Trocar ${termoOferta}`
                }
                onClick={aoAbrirTrocar}
              >
                Trocar {termoOferta}
              </Button>
              {vinculo.vigente.ofertaTipo === 'recorrente' ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  aria-label={
                    mostrarTituloGrupo
                      ? `Pausar ${termoOferta}: ${vinculo.grupoNome}`
                      : `Pausar ${termoOferta}`
                  }
                  onClick={aoAbrirPausar}
                >
                  Pausar {termoOferta}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : vinculo.ativo ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Nenhum {termoOferta} definido ainda.
          </p>
          {acaoAberta === null ? (
            <div>
              <Button
                type="button"
                className="min-h-11"
                aria-label={
                  mostrarTituloGrupo
                    ? `Escolher ${termoOferta}: ${vinculo.grupoNome}`
                    : `Escolher ${termoOferta}`
                }
                onClick={aoAbrirEscolher}
              >
                Escolher {termoOferta}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {acaoAberta === 'escolher' || acaoAberta === 'trocar' ? (
        <FormularioAssinatura
          key={`${vinculo.vinculoId}:${acaoAberta}:${vinculo.vigente?.id ?? 'novo'}`}
          espaco={espaco}
          modo={acaoAberta}
          vinculoId={vinculo.vinculoId}
          assinaturaAtual={acaoAberta === 'trocar' ? vinculo.vigente : null}
          pagadores={pagadores}
          responsavelFinanceiroId={responsavelFinanceiroId}
          prefixoId={`ficha-plano-${vinculo.vinculoId}`}
          aoSucesso={async (res) => {
            const verbo = acaoAberta === 'trocar' ? 'trocado para' : 'definido:'
            await aoSalvo(
              `${t('oferta', { maiuscula: true })} ${verbo} ${res.ofertaNome}.`,
            )
          }}
          aoCancelar={aoFecharFormulario}
        />
      ) : acaoAberta === 'pausar' && vinculo.vigente ? (
        <FormularioPausaPlano
          key={`${vinculo.vinculoId}:pausar:${vinculo.vigente.id}`}
          espaco={espaco}
          assinaturaId={vinculo.vigente.id}
          dataPadrao={dataReferencia}
          prefixoId={`ficha-plano-${vinculo.vinculoId}`}
          aoSucesso={async () => {
            await aoSalvo(`Pausa registrada para ${t('oferta', { artigo: true })}.`)
          }}
          aoCancelar={aoFecharFormulario}
        />
      ) : null}

      {itensHistorico.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2">
          <h4 className="text-sm font-medium text-muted-foreground">Histórico</h4>
          <ul
            aria-label={`Histórico de ${termoOfertaPlural}`}
            className="flex min-w-0 flex-col divide-y divide-border"
          >
            {itensHistorico.map(({ assinatura, atual }) => {
              const valorTexto =
                assinatura.recebedor === 'organizacao'
                  ? `recebe ${assinatura.organizacaoRecebedoraNome ?? 'Organização parceira'}`
                  : formatarMoedaCentavos(assinatura.valorCombinadoCentavos)
              const periodoTexto = atual
                ? `Desde ${formatarDataIsoBr(assinatura.inicioEm)}`
                : `${formatarDataIsoBr(assinatura.inicioEm)} a ${formatarDataIsoBr(assinatura.fimEm ?? assinatura.inicioEm)}`
              return (
                <li
                  key={assinatura.id}
                  className="flex min-w-0 flex-col gap-0.5 py-2 first:pt-0 last:pb-0 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground wrap-anywhere">
                      {assinatura.ofertaNome} · {valorTexto}
                    </span>
                    {atual ? (
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        Atual
                      </span>
                    ) : null}
                  </div>
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {periodoTexto}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

// Seção "Plano e pagamento" da ficha (DIN.5): componente React próprio (os cartões do contrato de
// encaixes em src/encaixes/tipos.ts são somente leitura e não comportam "Escolher plano" nem "Trocar plano").
// A tela só renderiza para dono e rahz com o bloco dinheiro ligado; a proteção real está nas rotas /api/assinaturas (403 para equipe) e na RLS.
export function SecaoPlano({ espaco, ficha }: { espaco: EspacoUsuario; ficha: FichaDto }) {
  const { t } = useTermos(espaco)
  const { pode } = usePapel(espaco)
  const queryClient = useQueryClient()
  const podeVerDinheiro = pode('dono') && Boolean(espaco.blocosLigados?.includes('dinheiro'))
  const pessoaId = ficha.pessoa.id

  const [acaoAberta, setAcaoAberta] = useState<{
    vinculoId: string
    tipo: 'escolher' | 'trocar' | 'pausar'
  } | null>(null)
  const [novaAvulsaAberta, setNovaAvulsaAberta] = useState(false)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [erroAcaoPausa, setErroAcaoPausa] = useState<string | null>(null)
  const [idPausaEncerrando, setIdPausaEncerrando] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['plano-ficha', espaco.id, pessoaId],
    queryFn: ({ signal }) => carregarPlanoPessoaApi(pessoaId, signal),
    enabled: podeVerDinheiro,
    retry: false,
  })

  if (!podeVerDinheiro) return null

  const titulo = `${t('oferta', { maiuscula: true })} e pagamento`

  async function aoSalvarAssinatura(mensagem: string) {
    setAcaoAberta(null)
    setErroAcaoPausa(null)
    setMensagemStatus(mensagem)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['plano-ficha', espaco.id, pessoaId] }),
      queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id, pessoaId] }),
      queryClient.invalidateQueries({ queryKey: ['ofertas', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['dinheiro', 'pausas', espaco.id] }),
    ])
  }

  async function aoEncerrarPausa(pausaId: string) {
    if (idPausaEncerrando) return
    setErroAcaoPausa(null)
    setMensagemStatus(null)
    setIdPausaEncerrando(pausaId)
    try {
      await encerrarPausaFichaApi(pausaId)
      setMensagemStatus('Pausa encerrada.')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['plano-ficha', espaco.id, pessoaId] }),
        queryClient.invalidateQueries({ queryKey: ['dinheiro', 'pausas', espaco.id] }),
      ])
    } catch (falha) {
      setErroAcaoPausa(
        falha instanceof Error ? falha.message : 'Não foi possível encerrar a pausa.',
      )
    } finally {
      setIdPausaEncerrando(null)
    }
  }

  async function aoSalvarCobrancaAvulsa() {
    setNovaAvulsaAberta(false)
    setMensagemStatus('Cobrança avulsa criada.')
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['plano-ficha', espaco.id, pessoaId] }),
      queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['atrasos', espaco.id] }),
    ])
  }

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold wrap-anywhere">{titulo}</h2>
          {consulta.data && !novaAvulsaAberta ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                setAcaoAberta(null)
                setMensagemStatus(null)
                setNovaAvulsaAberta(true)
              }}
            >
              Nova cobrança avulsa
            </Button>
          ) : null}
        </div>

        {mensagemStatus ? (
          <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
            {mensagemStatus}
          </p>
        ) : null}

        {erroAcaoPausa ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {erroAcaoPausa}
          </p>
        ) : null}

        {consulta.isPending ? (
          <div
            aria-busy="true"
            aria-label={`Carregando ${titulo.toLowerCase()}`}
            className="flex flex-col gap-2"
          >
            <div className="h-5 w-56 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-11 w-40 max-w-full animate-pulse rounded bg-muted" />
          </div>
        ) : consulta.isError ? (
          <div role="alert" className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar os dados de pagamento.'}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </div>
        ) : !consulta.data ? null : (
          <>
            {novaAvulsaAberta ? (
              <FormularioCobrancaAvulsa
                espaco={espaco}
                dataPadrao={consulta.data.dataReferencia}
                pagadoresFicha={consulta.data.pagadores ?? []}
                pagadorInicialId={
                  consulta.data.responsavelFinanceiroId ?? consulta.data.pessoaId
                }
                prefixoId={`ficha-avulsa-${pessoaId}`}
                aoCancelar={() => setNovaAvulsaAberta(false)}
                aoSucesso={aoSalvarCobrancaAvulsa}
              />
            ) : null}

            {(() => {
              const textoSituacaoMes = consulta.data.situacaoMes
                ? formatarSituacaoMesPessoa(consulta.data.situacaoMes)
                : null
              if (!textoSituacaoMes || !consulta.data.situacaoMes) return null
              return (
                <p className="text-sm wrap-anywhere">
                  <span className="text-muted-foreground">Situação do mês: </span>
                  <span className={classeSituacaoMes(consulta.data.situacaoMes.situacaoMes)}>
                    {textoSituacaoMes}
                  </span>
                </p>
              )
            })()}

            {(consulta.data.vinculos ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Sem {t('vinculo')} ativa para definir {t('oferta')}.
              </p>
            ) : (
              <div className="flex min-w-0 flex-col divide-y divide-border">
                {(consulta.data.vinculos ?? []).map((vinculo) => (
                  <BlocoVinculoPlano
                    key={vinculo.vinculoId}
                    espaco={espaco}
                    vinculo={vinculo}
                    dataReferencia={consulta.data.dataReferencia}
                    mostrarTituloGrupo={
                      (consulta.data.vinculos ?? []).length > 1 || !vinculo.ativo
                    }
                    acaoAberta={
                      acaoAberta?.vinculoId === vinculo.vinculoId ? acaoAberta.tipo : null
                    }
                    pagadores={consulta.data.pagadores ?? []}
                    responsavelFinanceiroId={consulta.data.responsavelFinanceiroId ?? null}
                    idPausaEncerrando={idPausaEncerrando}
                    aoAbrirEscolher={() => {
                      setNovaAvulsaAberta(false)
                      setErroAcaoPausa(null)
                      setMensagemStatus(null)
                      setAcaoAberta({ vinculoId: vinculo.vinculoId, tipo: 'escolher' })
                    }}
                    aoAbrirTrocar={() => {
                      setNovaAvulsaAberta(false)
                      setErroAcaoPausa(null)
                      setMensagemStatus(null)
                      setAcaoAberta({ vinculoId: vinculo.vinculoId, tipo: 'trocar' })
                    }}
                    aoAbrirPausar={() => {
                      setNovaAvulsaAberta(false)
                      setErroAcaoPausa(null)
                      setMensagemStatus(null)
                      setAcaoAberta({ vinculoId: vinculo.vinculoId, tipo: 'pausar' })
                    }}
                    aoEncerrarPausa={(pausaId) => void aoEncerrarPausa(pausaId)}
                    aoFecharFormulario={() => setAcaoAberta(null)}
                    aoSalvo={aoSalvarAssinatura}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
