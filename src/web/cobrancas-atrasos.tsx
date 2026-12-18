import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  dividirValorEmParcelas,
  formatarDataIsoBr,
  formatarDiasAtrasoResumo,
  formatarMoedaCentavos,
  interpretarValorReaisParaCentavos,
  LIMITE_MAX_PARCELAS_ACORDO,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_MIN_PARCELAS_ACORDO,
  MOTIVOS_AJUSTE_ITEM_COBRANCA,
  ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA,
  ROTULOS_MOTIVO_CANCELAMENTO_COBRANCA,
  ROTULOS_SITUACAO_COBRANCA,
  ROTULOS_TIPO_ACORDO,
  somarDiasIso,
  type AcordoDto,
  type AcordoRecenteDto,
  type CobrancaAtrasoDto,
  type DetalhesAcordoDesconto,
  type DetalhesAcordoNovaData,
  type DetalhesAcordoParcelamento,
  type HistoricoAcordosCobrancaDto,
  type ListaAtrasosDto,
  type MotivoAjusteItemCobranca,
  type ResponsavelAtrasoDto,
  type ResultadoRegistrarAcordoDto,
} from '@/lib/dinheiro'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiAtrasos extends Error {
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

class ErroSemConexaoAtrasos extends Error {
  constructor() {
    super('Sem conexão com a internet. O acordo não foi registrado.')
  }
}

type PayloadAcordo =
  | { tipo: 'nova_data'; vencimentoNovo: string }
  | { tipo: 'desconto'; valorCentavos: number; motivo: MotivoAjusteItemCobranca }
  | { tipo: 'parcelamento'; vencimentos: string[] }

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiAtrasos> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiAtrasos(
      primeiroDetalhe || corpo.error?.message || padrao,
      resposta.status,
      corpo.error?.code,
      details,
    )
  } catch {
    return new ErroApiAtrasos(padrao, resposta.status)
  }
}

async function fetchSeguro(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') {
      throw erro
    }
    throw new ErroSemConexaoAtrasos()
  }
}

async function listarAtrasosApi(signal?: AbortSignal): Promise<ListaAtrasosDto> {
  const resposta = await fetchSeguro('/api/cobrancas/atrasos', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os atrasos.')
  }
  return (await resposta.json()) as ListaAtrasosDto
}

async function registrarAcordoApi(
  cobrancaId: string,
  payload: PayloadAcordo,
): Promise<ResultadoRegistrarAcordoDto> {
  const resposta = await fetchSeguro(`/api/cobrancas/${encodeURIComponent(cobrancaId)}/acordos`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível registrar o acordo.')
  }
  return (await resposta.json()) as ResultadoRegistrarAcordoDto
}

async function obterHistoricoAcordosApi(
  cobrancaId: string,
  signal?: AbortSignal,
): Promise<HistoricoAcordosCobrancaDto> {
  const resposta = await fetchSeguro(`/api/cobrancas/${encodeURIComponent(cobrancaId)}/acordos`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar o histórico de acordos.')
  }
  return (await resposta.json()) as HistoricoAcordosCobrancaDto
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

const QUANTIDADES_PARCELAS = Array.from(
  { length: LIMITE_MAX_PARCELAS_ACORDO - LIMITE_MIN_PARCELAS_ACORDO + 1 },
  (_, indice) => LIMITE_MIN_PARCELAS_ACORDO + indice,
)

function gerarDatasParcelasPadrao(dataReferencia: string, quantidade: number): string[] {
  return Array.from({ length: quantidade }, (_, indice) =>
    somarDiasIso(dataReferencia, 7 + indice * 30),
  )
}

function ItemAcordoResumo({ acordo }: { acordo: AcordoDto }) {
  if (acordo.tipo === 'nova_data') {
    const detalhes = acordo.detalhes as DetalhesAcordoNovaData
    return (
      <div className="flex flex-col gap-0.5 text-sm">
        <span className="font-medium text-foreground">{ROTULOS_TIPO_ACORDO.nova_data}</span>
        <span className="text-muted-foreground wrap-anywhere">
          Vencimento original: {formatarDataIsoBr(detalhes.vencimentoOriginal)} · Novo vencimento:{' '}
          {formatarDataIsoBr(detalhes.vencimentoNovo)}
        </span>
      </div>
    )
  }

  if (acordo.tipo === 'desconto') {
    const detalhes = acordo.detalhes as DetalhesAcordoDesconto
    const rotuloMotivo = ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA[detalhes.motivo] ?? detalhes.motivo
    return (
      <div className="flex flex-col gap-0.5 text-sm">
        <span className="font-medium text-foreground">
          {ROTULOS_TIPO_ACORDO.desconto} · {formatarMoedaCentavos(detalhes.valorDescontoCentavos)} ({rotuloMotivo})
        </span>
        <span className="text-muted-foreground wrap-anywhere">
          De {formatarMoedaCentavos(detalhes.valorTotalAnteriorCentavos)} para{' '}
          {formatarMoedaCentavos(detalhes.valorTotalNovoCentavos)}
        </span>
      </div>
    )
  }

  const detalhes = acordo.detalhes as DetalhesAcordoParcelamento
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-foreground">
        {ROTULOS_TIPO_ACORDO.parcelamento} em {detalhes.quantidadeParcelas} vezes · Original{' '}
        {formatarMoedaCentavos(detalhes.valorOriginalCentavos)} (cancelada por acordo)
      </span>
      <ul className="flex flex-col gap-0.5 pl-3 text-muted-foreground">
        {detalhes.parcelas.map((parcela) => (
          <li key={parcela.cobrancaId} className="wrap-anywhere">
            Parcela {parcela.numero}: {formatarMoedaCentavos(parcela.valorCentavos)} · vence em{' '}
            {formatarDataIsoBr(parcela.vencimento)}
          </li>
        ))}
      </ul>
    </div>
  )
}

function FormularioNovaData({
  cobranca,
  dataReferencia,
  enviando,
  aoConfirmar,
  aoCancelar,
}: {
  cobranca: CobrancaAtrasoDto
  dataReferencia: string
  enviando: boolean
  aoConfirmar: (payload: PayloadAcordo, aoErro: (erro: unknown) => void) => void
  aoCancelar: () => void
}) {
  const [vencimentoNovo, setVencimentoNovo] = useState(() => somarDiasIso(dataReferencia, 7))
  const [erroCampo, setErroCampo] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const refInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    refInput.current?.focus()
  }, [])

  function mapearErro(falha: unknown) {
    if (falha instanceof ErroApiAtrasos) {
      const erroData = falha.details?.vencimentoNovo?.[0]
      if (erroData) {
        setErroCampo(erroData)
        setErroGeral(null)
      } else {
        setErroCampo(null)
        setErroGeral(falha.message)
      }
      refInput.current?.focus()
      return
    }
    if (falha instanceof ErroSemConexaoAtrasos) {
      setErroGeral(falha.message)
      return
    }
    setErroGeral('Não foi possível registrar a nova data. Tente novamente.')
  }

  function aoSubmeter(evento: FormEvent) {
    evento.preventDefault()
    if (enviando) return
    if (!vencimentoNovo) {
      setErroCampo('Informe a nova data de vencimento.')
      refInput.current?.focus()
      return
    }
    if (vencimentoNovo < dataReferencia) {
      setErroCampo('A nova data deve ser hoje ou posterior.')
      refInput.current?.focus()
      return
    }
    setErroCampo(null)
    setErroGeral(null)
    aoConfirmar({ tipo: 'nova_data', vencimentoNovo }, mapearErro)
  }

  const idInput = `acordo-nova-data-${cobranca.id}`
  const idErro = `acordo-nova-data-erro-${cobranca.id}`

  return (
    <form
      onSubmit={aoSubmeter}
      noValidate
      aria-label="Registrar nova data"
      className="mt-2 flex flex-col gap-3 rounded-md border border-border bg-secondary/40 p-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idInput}>Nova data de vencimento</Label>
        <Input
          ref={refInput}
          id={idInput}
          type="date"
          min={dataReferencia}
          value={vencimentoNovo}
          onChange={(e) => setVencimentoNovo(e.target.value)}
          disabled={enviando}
          aria-invalid={Boolean(erroCampo)}
          aria-describedby={erroCampo ? idErro : undefined}
          className="h-11"
        />
        {erroCampo ? (
          <p id={idErro} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erroCampo}
          </p>
        ) : null}
      </div>

      {erroGeral ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere">
          {erroGeral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={enviando} className="min-h-11">
          {enviando ? 'Salvando...' : 'Confirmar nova data'}
        </Button>
        <Button type="button" variant="outline" disabled={enviando} onClick={aoCancelar} className="min-h-11">
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function FormularioDesconto({
  cobranca,
  enviando,
  aoConfirmar,
  aoCancelar,
}: {
  cobranca: CobrancaAtrasoDto
  enviando: boolean
  aoConfirmar: (payload: PayloadAcordo, aoErro: (erro: unknown) => void) => void
  aoCancelar: () => void
}) {
  const [valorTexto, setValorTexto] = useState('')
  const [motivo, setMotivo] = useState<MotivoAjusteItemCobranca>('negociacao')
  const [erroValor, setErroValor] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const refValor = useRef<HTMLInputElement>(null)

  useEffect(() => {
    refValor.current?.focus()
  }, [])

  const descontoCentavosPrevia = interpretarValorReaisParaCentavos(valorTexto, LIMITE_MAX_VALOR_CENTAVOS)
  const novoTotalPrevia =
    descontoCentavosPrevia !== null && descontoCentavosPrevia >= 1
      ? cobranca.valorTotalCentavos - descontoCentavosPrevia
      : null

  function mapearErro(falha: unknown) {
    if (falha instanceof ErroApiAtrasos) {
      const erroCampo = falha.details?.valorCentavos?.[0]
      if (erroCampo) {
        setErroValor(erroCampo)
        setErroGeral(null)
      } else {
        setErroValor(null)
        setErroGeral(falha.message)
      }
      refValor.current?.focus()
      return
    }
    if (falha instanceof ErroSemConexaoAtrasos) {
      setErroGeral(falha.message)
      return
    }
    setErroGeral('Não foi possível registrar o desconto. Tente novamente.')
  }

  function aoSubmeter(evento: FormEvent) {
    evento.preventDefault()
    if (enviando) return
    const centavos = interpretarValorReaisParaCentavos(valorTexto, LIMITE_MAX_VALOR_CENTAVOS)
    if (centavos === null || centavos < 1) {
      setErroValor('Informe um valor de desconto válido maior que zero (ex.: 20,00).')
      refValor.current?.focus()
      return
    }
    if (cobranca.valorTotalCentavos - centavos < 1) {
      setErroValor('O desconto não pode deixar o total abaixo de R$ 0,01.')
      refValor.current?.focus()
      return
    }
    if (cobranca.valorTotalCentavos - centavos < cobranca.valorRecebidoCentavos) {
      setErroValor(
        `O desconto não pode deixar o total abaixo do valor já recebido (${formatarMoedaCentavos(cobranca.valorRecebidoCentavos)}).`,
      )
      refValor.current?.focus()
      return
    }
    setErroValor(null)
    setErroGeral(null)
    aoConfirmar({ tipo: 'desconto', valorCentavos: centavos, motivo }, mapearErro)
  }

  const idValor = `acordo-desconto-valor-${cobranca.id}`
  const idValorErro = `acordo-desconto-valor-erro-${cobranca.id}`
  const idMotivo = `acordo-desconto-motivo-${cobranca.id}`

  return (
    <form
      onSubmit={aoSubmeter}
      noValidate
      aria-label="Registrar desconto"
      className="mt-2 flex flex-col gap-3 rounded-md border border-border bg-secondary/40 p-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idValor}>Valor do desconto (R$)</Label>
        <Input
          ref={refValor}
          id={idValor}
          type="text"
          inputMode="decimal"
          placeholder="20,00"
          value={valorTexto}
          onChange={(e) => setValorTexto(e.target.value)}
          disabled={enviando}
          aria-invalid={Boolean(erroValor)}
          aria-describedby={erroValor ? idValorErro : undefined}
          className="h-11"
        />
        {erroValor ? (
          <p id={idValorErro} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erroValor}
          </p>
        ) : novoTotalPrevia !== null && novoTotalPrevia >= Math.max(1, cobranca.valorRecebidoCentavos) ? (
          <p className="text-xs text-muted-foreground">
            Novo total: {formatarMoedaCentavos(novoTotalPrevia)}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idMotivo}>Motivo do desconto</Label>
        <select
          id={idMotivo}
          value={motivo}
          onChange={(e) => setMotivo(e.target.value as MotivoAjusteItemCobranca)}
          disabled={enviando}
          className={CLASSE_SELECT}
        >
          {MOTIVOS_AJUSTE_ITEM_COBRANCA.map((opcao) => (
            <option key={opcao} value={opcao}>
              {ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA[opcao]}
            </option>
          ))}
        </select>
      </div>

      {erroGeral ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere">
          {erroGeral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={enviando} className="min-h-11">
          {enviando ? 'Salvando...' : 'Confirmar desconto'}
        </Button>
        <Button type="button" variant="outline" disabled={enviando} onClick={aoCancelar} className="min-h-11">
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function FormularioParcelamento({
  cobranca,
  dataReferencia,
  enviando,
  aoConfirmar,
  aoCancelar,
}: {
  cobranca: CobrancaAtrasoDto
  dataReferencia: string
  enviando: boolean
  aoConfirmar: (payload: PayloadAcordo, aoErro: (erro: unknown) => void) => void
  aoCancelar: () => void
}) {
  const temRecebimentoParcial = cobranca.situacao === 'parcial' || cobranca.valorRecebidoCentavos > 0
  const [quantidade, setQuantidade] = useState(2)
  const [vencimentos, setVencimentos] = useState<string[]>(() =>
    gerarDatasParcelasPadrao(dataReferencia, 2),
  )
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const refSelect = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    if (!temRecebimentoParcial) {
      refSelect.current?.focus()
    }
  }, [temRecebimentoParcial])

  if (temRecebimentoParcial) {
    return (
      <div
        role="region"
        aria-label="Parcelamento indisponível"
        className="mt-2 flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm"
      >
        <p className="text-foreground wrap-anywhere">
          Registre o acordo depois de desfazer o recebimento ou use nova data
        </p>
        <div>
          <Button type="button" variant="outline" onClick={aoCancelar} className="min-h-11">
            Fechar
          </Button>
        </div>
      </div>
    )
  }

  const valoresCalculados =
    Math.floor(cobranca.valorTotalCentavos / quantidade) >= 1
      ? dividirValorEmParcelas(cobranca.valorTotalCentavos, quantidade)
      : null

  function alterarQuantidade(novaQuantidade: number) {
    setQuantidade(novaQuantidade)
    setVencimentos((atuais) => {
      const padrao = gerarDatasParcelasPadrao(dataReferencia, novaQuantidade)
      return padrao.map((dataPadrao, indice) => atuais[indice] ?? dataPadrao)
    })
    setErroGeral(null)
  }

  function alterarVencimento(indice: number, valor: string) {
    setVencimentos((atuais) => atuais.map((item, i) => (i === indice ? valor : item)))
    setErroGeral(null)
  }

  function mapearErro(falha: unknown) {
    if (falha instanceof ErroApiAtrasos || falha instanceof ErroSemConexaoAtrasos) {
      setErroGeral(falha.message)
      return
    }
    setErroGeral('Não foi possível registrar o parcelamento. Tente novamente.')
  }

  function aoSubmeter(evento: FormEvent) {
    evento.preventDefault()
    if (enviando) return
    if (!valoresCalculados) {
      setErroGeral('O saldo é muito baixo para dividir nesta quantidade de parcelas.')
      return
    }
    if (vencimentos.some((v) => !v)) {
      setErroGeral('Informe todas as datas das parcelas.')
      return
    }
    if (vencimentos[0]! < dataReferencia) {
      setErroGeral('A primeira parcela deve vencer hoje ou depois.')
      return
    }
    for (let i = 1; i < vencimentos.length; i += 1) {
      if (vencimentos[i]! <= vencimentos[i - 1]!) {
        setErroGeral('As datas das parcelas devem ser crescentes.')
        return
      }
    }
    setErroGeral(null)
    aoConfirmar({ tipo: 'parcelamento', vencimentos }, mapearErro)
  }

  const idQtd = `acordo-parcelas-qtd-${cobranca.id}`

  return (
    <form
      onSubmit={aoSubmeter}
      noValidate
      aria-label="Registrar parcelamento"
      className="mt-2 flex flex-col gap-3 rounded-md border border-border bg-secondary/40 p-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idQtd}>Quantidade de parcelas</Label>
        <select
          ref={refSelect}
          id={idQtd}
          value={quantidade}
          onChange={(e) => alterarQuantidade(Number(e.target.value))}
          disabled={enviando}
          className={CLASSE_SELECT}
        >
          {QUANTIDADES_PARCELAS.map((qtd) => (
            <option key={qtd} value={qtd}>
              {qtd} vezes
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2">
        {vencimentos.map((dataParcela, indice) => {
          const idData = `acordo-parcela-data-${cobranca.id}-${indice + 1}`
          const valorParcela = valoresCalculados?.[indice]
          return (
            <div key={idData} className="flex flex-col gap-1">
              <Label htmlFor={idData}>
                Data da parcela {indice + 1}
                {valorParcela !== undefined ? ` (${formatarMoedaCentavos(valorParcela)})` : ''}
              </Label>
              <Input
                id={idData}
                type="date"
                min={dataReferencia}
                value={dataParcela}
                onChange={(e) => alterarVencimento(indice, e.target.value)}
                disabled={enviando}
                className="h-11"
              />
            </div>
          )
        })}
      </div>

      {erroGeral ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere">
          {erroGeral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={enviando} className="min-h-11">
          {enviando ? 'Salvando...' : 'Confirmar parcelamento'}
        </Button>
        <Button type="button" variant="outline" disabled={enviando} onClick={aoCancelar} className="min-h-11">
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function PainelHistoricoCobranca({
  espacoId,
  cobrancaId,
  aoFechar,
}: {
  espacoId: string
  cobrancaId: string
  aoFechar: () => void
}) {
  const consulta = useQuery({
    queryKey: ['cobranca-acordos', espacoId, cobrancaId],
    queryFn: ({ signal }) => obterHistoricoAcordosApi(cobrancaId, signal),
    retry: false,
    networkMode: 'always',
  })

  return (
    <Card aria-label="Histórico de acordos da cobrança">
      <CardContent className="flex flex-col gap-3 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">Histórico de acordos</h2>
          <Button type="button" variant="outline" onClick={aoFechar} className="min-h-11">
            Fechar histórico
          </Button>
        </div>

        {consulta.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            <div className="h-5 w-48 animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
          </div>
        ) : consulta.isError ? (
          <div role="alert" className="flex flex-col gap-2">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar o histórico.'}
            </p>
            <div>
              <Button type="button" variant="outline" onClick={() => void consulta.refetch()} className="min-h-11">
                Tentar de novo
              </Button>
            </div>
          </div>
        ) : !consulta.data ? null : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5 rounded-md border border-border bg-secondary/30 p-3 text-sm">
              <p className="font-semibold text-foreground wrap-anywhere">
                {consulta.data.pagadorNome ?? 'Responsável removido'}
              </p>
              <p className="text-muted-foreground wrap-anywhere">
                Total: {formatarMoedaCentavos(consulta.data.cobranca.valorTotalCentavos)} · Vencimento:{' '}
                {formatarDataIsoBr(consulta.data.cobranca.vencimento)} · Situação:{' '}
                {ROTULOS_SITUACAO_COBRANCA[consulta.data.cobranca.situacao]}
                {consulta.data.cobranca.situacao === 'cancelada' &&
                consulta.data.cobranca.motivoCancelamento
                  ? ` (${ROTULOS_MOTIVO_CANCELAMENTO_COBRANCA[consulta.data.cobranca.motivoCancelamento]})`
                  : ''}
              </p>
            </div>

            {consulta.data.acordos.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum acordo registrado nesta cobrança.</p>
            ) : (
              <ol className="flex flex-col gap-2">
                {consulta.data.acordos.map((acordo) => (
                  <li key={acordo.id} className="rounded-md border border-border p-3">
                    <ItemAcordoResumo acordo={acordo} />
                  </li>
                ))}
              </ol>
            )}

            {consulta.data.parcelas.length > 0 ? (
              <div className="flex flex-col gap-1.5 border-t border-border pt-2">
                <p className="text-sm font-medium text-foreground">Parcelas geradas</p>
                <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                  {consulta.data.parcelas.map((parcela, indice) => (
                    <li key={parcela.id} className="wrap-anywhere">
                      Parcela {indice + 1}: {formatarMoedaCentavos(parcela.valorTotalCentavos)} · vence em{' '}
                      {formatarDataIsoBr(parcela.vencimento)} ·{' '}
                      {ROTULOS_SITUACAO_COBRANCA[parcela.situacao]}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function CartaoResponsavelAtraso({
  responsavel,
  dataReferencia,
  expandido,
  acaoAberta,
  salvandoAcordo,
  aoAlternarExpandido,
  aoAbrirAcao,
  aoFecharAcao,
  aoConfirmarAcordo,
  aoVerHistorico,
}: {
  responsavel: ResponsavelAtrasoDto
  dataReferencia: string
  expandido: boolean
  acaoAberta: { cobrancaId: string; tipo: 'nova_data' | 'desconto' | 'parcelamento' } | null
  salvandoAcordo: boolean
  aoAlternarExpandido: () => void
  aoAbrirAcao: (cobrancaId: string, tipo: 'nova_data' | 'desconto' | 'parcelamento') => void
  aoFecharAcao: () => void
  aoConfirmarAcordo: (
    cobrancaId: string,
    payload: PayloadAcordo,
    aoErro: (erro: unknown) => void,
  ) => void
  aoVerHistorico: (cobrancaId: string) => void
}) {
  const nomeResponsavel = responsavel.pagadorNome ?? 'Responsável removido'
  const nomesClientes = responsavel.clientes.map((c) => c.nome).join(', ')

  return (
    <li>
      <Card>
        <CardContent className="flex flex-col gap-3 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-foreground wrap-anywhere">{nomeResponsavel}</p>
              {nomesClientes ? (
                <p className="text-sm text-muted-foreground wrap-anywhere">{nomesClientes}</p>
              ) : null}
              <p className="text-xs font-medium text-destructive">
                {formatarDiasAtrasoResumo(responsavel.diasAtrasoMaisAntigo)}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-semibold text-foreground">
                {formatarMoedaCentavos(responsavel.totalEmAtrasoCentavos)}
              </p>
              <p className="text-xs text-muted-foreground">
                {responsavel.quantidadeCobrancas === 1
                  ? '1 em atraso'
                  : `${responsavel.quantidadeCobrancas} em atraso`}
              </p>
            </div>
          </div>

          <div>
            <Button
              type="button"
              variant="outline"
              aria-expanded={expandido}
              onClick={aoAlternarExpandido}
              className="min-h-11 w-full justify-between"
            >
              <span>{expandido ? 'Ocultar detalhes e acordos' : 'Abrir detalhes e acordos'}</span>
              {expandido ? (
                <ChevronUp aria-hidden="true" className="size-4 shrink-0" />
              ) : (
                <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
              )}
            </Button>
          </div>

          {expandido ? (
            <div className="flex flex-col gap-3 border-t border-border pt-3">
              {responsavel.cobrancas.map((cobranca) => {
                const acaoDesta =
                  acaoAberta?.cobrancaId === cobranca.id ? acaoAberta.tipo : null
                const bloqueadaPorProvedor = cobranca.estadoProvedor !== null

                return (
                  <div
                    key={cobranca.id}
                    className="flex flex-col gap-2 rounded-md border border-border p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-foreground">
                          Venceu em {formatarDataIsoBr(cobranca.vencimento)}
                        </p>
                        <p className="text-xs text-destructive">
                          {formatarDiasAtrasoResumo(cobranca.diasAtraso)}
                        </p>
                        {cobranca.itens.length > 0 ? (
                          <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
                            {cobranca.itens
                              .map((i) => `${i.descricao} (${formatarMoedaCentavos(i.valorCentavos)})`)
                              .join(' · ')}
                          </p>
                        ) : null}
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold text-foreground">
                          {formatarMoedaCentavos(cobranca.saldoCentavos)}
                        </p>
                        {cobranca.valorRecebidoCentavos > 0 ? (
                          <p className="text-xs text-warning">
                            Parcial (total {formatarMoedaCentavos(cobranca.valorTotalCentavos)})
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {bloqueadaPorProvedor ? (
                      <p className="text-xs text-muted-foreground">
                        Enviada ao provedor de pagamento (acordo indisponível).
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          type="button"
                          variant={acaoDesta === 'nova_data' ? 'default' : 'outline'}
                          disabled={salvandoAcordo}
                          onClick={() => aoAbrirAcao(cobranca.id, 'nova_data')}
                          className="min-h-11"
                        >
                          Nova data
                        </Button>
                        <Button
                          type="button"
                          variant={acaoDesta === 'desconto' ? 'default' : 'outline'}
                          disabled={salvandoAcordo}
                          onClick={() => aoAbrirAcao(cobranca.id, 'desconto')}
                          className="min-h-11"
                        >
                          Desconto
                        </Button>
                        <Button
                          type="button"
                          variant={acaoDesta === 'parcelamento' ? 'default' : 'outline'}
                          disabled={salvandoAcordo}
                          onClick={() => aoAbrirAcao(cobranca.id, 'parcelamento')}
                          className="min-h-11"
                        >
                          Parcelar
                        </Button>
                      </div>
                    )}

                    {acaoDesta === 'nova_data' ? (
                      <FormularioNovaData
                        cobranca={cobranca}
                        dataReferencia={dataReferencia}
                        enviando={salvandoAcordo}
                        aoConfirmar={(payload, aoErro) =>
                          aoConfirmarAcordo(cobranca.id, payload, aoErro)
                        }
                        aoCancelar={aoFecharAcao}
                      />
                    ) : acaoDesta === 'desconto' ? (
                      <FormularioDesconto
                        cobranca={cobranca}
                        enviando={salvandoAcordo}
                        aoConfirmar={(payload, aoErro) =>
                          aoConfirmarAcordo(cobranca.id, payload, aoErro)
                        }
                        aoCancelar={aoFecharAcao}
                      />
                    ) : acaoDesta === 'parcelamento' ? (
                      <FormularioParcelamento
                        cobranca={cobranca}
                        dataReferencia={dataReferencia}
                        enviando={salvandoAcordo}
                        aoConfirmar={(payload, aoErro) =>
                          aoConfirmarAcordo(cobranca.id, payload, aoErro)
                        }
                        aoCancelar={aoFecharAcao}
                      />
                    ) : null}

                    {cobranca.acordos.length > 0 ? (
                      <div className="mt-1 flex flex-col gap-1.5 border-t border-border pt-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-foreground">
                            Histórico desta cobrança ({cobranca.acordos.length})
                          </p>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => aoVerHistorico(cobranca.id)}
                            className="min-h-11 px-2 text-xs text-primary underline underline-offset-4"
                          >
                            Ver histórico completo
                          </Button>
                        </div>
                        {cobranca.acordos.map((acordo) => (
                          <ItemAcordoResumo key={acordo.id} acordo={acordo} />
                        ))}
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

function LinhaAcordoRecente({
  item,
  aoVerHistorico,
}: {
  item: AcordoRecenteDto
  aoVerHistorico: (cobrancaId: string) => void
}) {
  return (
    <li>
      <Card>
        <CardContent className="flex flex-col gap-2 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="font-semibold text-foreground wrap-anywhere">
              {item.pagadorNome ?? 'Responsável removido'}
            </p>
            <span className="text-xs font-medium text-muted-foreground">
              {ROTULOS_SITUACAO_COBRANCA[item.cobranca.situacao]}
              {item.cobranca.situacao === 'cancelada' && item.cobranca.motivoCancelamento
                ? ` (${ROTULOS_MOTIVO_CANCELAMENTO_COBRANCA[item.cobranca.motivoCancelamento]})`
                : ''}
            </span>
          </div>
          <ItemAcordoResumo acordo={item.acordo} />
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => aoVerHistorico(item.cobranca.id)}
              className="min-h-11"
            >
              Ver histórico completo
            </Button>
          </div>
        </CardContent>
      </Card>
    </li>
  )
}

export default function TelaCobrancasAtrasos({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)

  const termoPlural = t('cobranca', { plural: true })
  const termoSingular = t('cobranca')

  const [expandidoChave, setExpandidoChave] = useState<string | null>(null)
  const [acaoAberta, setAcaoAberta] = useState<{
    cobrancaId: string
    tipo: 'nova_data' | 'desconto' | 'parcelamento'
  } | null>(null)
  const [historicoCobrancaId, setHistoricoCobrancaId] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['cobrancas-atrasos', espaco.id],
    queryFn: ({ signal }) => listarAtrasosApi(signal),
    retry: false,
    networkMode: 'always',
  })

  const mutacaoAcordo = useMutation({
    mutationFn: (entrada: { cobrancaId: string; payload: PayloadAcordo }) =>
      registrarAcordoApi(entrada.cobrancaId, entrada.payload),
    onSuccess: async (resultado) => {
      setAcaoAberta(null)
      setHistoricoCobrancaId(resultado.cobranca.id)
      if (resultado.acordo.tipo === 'nova_data') {
        const det = resultado.acordo.detalhes as DetalhesAcordoNovaData
        setMensagemStatus(
          `Nova data registrada: de ${formatarDataIsoBr(det.vencimentoOriginal)} para ${formatarDataIsoBr(det.vencimentoNovo)}.`,
        )
      } else if (resultado.acordo.tipo === 'desconto') {
        const det = resultado.acordo.detalhes as DetalhesAcordoDesconto
        setMensagemStatus(
          `Desconto de ${formatarMoedaCentavos(det.valorDescontoCentavos)} registrado. Novo total: ${formatarMoedaCentavos(det.valorTotalNovoCentavos)}.`,
        )
      } else {
        const det = resultado.acordo.detalhes as DetalhesAcordoParcelamento
        setMensagemStatus(
          `Parcelamento registrado em ${det.quantidadeParcelas} vezes. Original cancelada por acordo.`,
        )
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['cobrancas-atrasos', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] }),
        queryClient.invalidateQueries({
          queryKey: ['cobranca-acordos', espaco.id, resultado.cobranca.id],
        }),
      ])
    },
  })

  function aoConfirmarAcordo(
    cobrancaId: string,
    payload: PayloadAcordo,
    aoErro: (erro: unknown) => void,
  ) {
    if (mutacaoAcordo.isPending) return
    setMensagemStatus(null)
    mutacaoAcordo.mutate({ cobrancaId, payload }, { onError: aoErro })
  }

  const dados = consulta.data

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="titulo-atrasos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            to="/cobrancas"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Voltar para {termoPlural}
          </Link>
          <h1 id="titulo-atrasos" className="text-2xl font-semibold text-foreground wrap-anywhere">
            Atrasos e acordos
          </h1>
        </div>
      </div>

      {mensagemStatus ? (
        <p
          role="status"
          className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          {mensagemStatus}
        </p>
      ) : null}

      {historicoCobrancaId ? (
        <PainelHistoricoCobranca
          espacoId={espaco.id}
          cobrancaId={historicoCobrancaId}
          aoFechar={() => setHistoricoCobrancaId(null)}
        />
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando atrasos">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card role="alert">
          <CardContent className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold text-foreground">
              Não foi possível carregar os atrasos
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
          <Card aria-label="Resumo de atrasos">
            <CardContent className="pt-4">
              <p className="text-sm font-medium text-foreground wrap-anywhere">
                {dados.resumo.quantidadeResponsaveis === 0
                  ? 'Nenhum atraso em aberto.'
                  : `${
                      dados.resumo.quantidadeResponsaveis === 1
                        ? '1 responsável'
                        : `${dados.resumo.quantidadeResponsaveis} responsáveis`
                    } · ${
                      dados.resumo.quantidadeCobrancas === 1
                        ? `1 ${termoSingular} em atraso`
                        : `${dados.resumo.quantidadeCobrancas} ${termoPlural} em atraso`
                    } · Total ${formatarMoedaCentavos(dados.resumo.totalEmAtrasoCentavos)}`}
              </p>
            </CardContent>
          </Card>

          {dados.truncado ? (
            <p
              role="status"
              className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
            >
              Mostrando as primeiras {dados.limite} linhas em atraso.
            </p>
          ) : null}

          {dados.responsaveis.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col gap-3 pt-6">
                <p className="text-sm text-muted-foreground">
                  Nenhum responsável com atraso em aberto no momento.
                </p>
                <div>
                  <Link
                    to="/cobrancas"
                    className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
                  >
                    Ver {termoPlural} do mês
                  </Link>
                </div>
              </CardContent>
            </Card>
          ) : (
            <ul aria-label="Responsáveis em atraso" className="flex flex-col gap-3">
              {dados.responsaveis.map((responsavel) => {
                const chave = responsavel.pagadorId ?? '__removido__'
                const expandido = expandidoChave === chave
                return (
                  <CartaoResponsavelAtraso
                    key={chave}
                    responsavel={responsavel}
                    dataReferencia={dados.dataReferencia}
                    expandido={expandido}
                    acaoAberta={acaoAberta}
                    salvandoAcordo={mutacaoAcordo.isPending}
                    aoAlternarExpandido={() => {
                      setAcaoAberta(null)
                      setExpandidoChave(expandido ? null : chave)
                    }}
                    aoAbrirAcao={(cobrancaId, tipo) => {
                      setMensagemStatus(null)
                      setAcaoAberta((atual) =>
                        atual?.cobrancaId === cobrancaId && atual.tipo === tipo
                          ? null
                          : { cobrancaId, tipo },
                      )
                    }}
                    aoFecharAcao={() => setAcaoAberta(null)}
                    aoConfirmarAcordo={aoConfirmarAcordo}
                    aoVerHistorico={(cobrancaId) => setHistoricoCobrancaId(cobrancaId)}
                  />
                )
              })}
            </ul>
          )}

          {dados.acordosRecentes.length > 0 ? (
            <div className="mt-2 flex flex-col gap-3 border-t border-border pt-4">
              <h2 className="text-lg font-semibold text-foreground">Acordos recentes</h2>
              <ul aria-label="Acordos recentes" className="flex flex-col gap-3">
                {dados.acordosRecentes.map((item) => (
                  <LinhaAcordoRecente
                    key={item.acordo.id}
                    item={item}
                    aoVerHistorico={(cobrancaId) => setHistoricoCobrancaId(cobrancaId)}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
