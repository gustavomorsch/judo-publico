import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ehDataIsoValida,
  formatarDataIsoBr,
  formatarDetalhesCreditosOferta,
  formatarMoedaCentavos,
  formatarPrecoVigenteOferta,
  formatarProximoReajuste,
  interpretarValorReaisParaCentavos,
  LIMITE_MAX_CREDITOS_OFERTA,
  LIMITE_MAX_IDADE_OFERTA,
  LIMITE_MAX_VALIDADE_DIAS_OFERTA,
  LIMITE_MIN_CREDITOS_OFERTA,
  LIMITE_MIN_IDADE_OFERTA,
  LIMITE_MIN_VALIDADE_DIAS_OFERTA,
  LIMITE_NOME_OFERTA,
  PERIODICIDADES_OFERTA,
  ROTULOS_PERIODICIDADE_SELETOR,
  ROTULOS_TIPO_OFERTA,
  TIPOS_OFERTA,
  type OfertaComPrecoDto,
  type OfertaDetalhadaDto,
  type PeriodicidadeOferta,
  type PrecoOfertaDto,
  type TipoOferta,
} from '@/lib/dinheiro'
import { formatarFaixaEtaria } from '@/lib/grupos'
import type { LocalDto } from '@/lib/locais'
import type { EspacoUsuario } from './espacos-api'
import { useBloco } from './use-bloco'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiOfertas extends Error {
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

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiOfertas> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiOfertas(
      primeiroDetalhe || corpo.error?.message || padrao,
      resposta.status,
      corpo.error?.code,
      details,
    )
  } catch {
    return new ErroApiOfertas(padrao, resposta.status)
  }
}

async function listarOfertasApi(signal?: AbortSignal): Promise<OfertaComPrecoDto[]> {
  const resposta = await fetch('/api/ofertas?incluirInativas=true', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar a lista.')
  }
  const dados = (await resposta.json()) as { ofertas?: OfertaComPrecoDto[] }
  return dados.ofertas ?? []
}

async function listarLocaisAtivosApi(signal?: AbortSignal): Promise<LocalDto[]> {
  const resposta = await fetch('/api/locais', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os locais.')
  }
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

interface PayloadCriarOferta {
  nome: string
  tipo: TipoOferta
  periodicidade?: PeriodicidadeOferta | null
  creditos?: number | null
  validadeDias?: number | null
  localId?: string | null
  idadeMin?: number | null
  idadeMax?: number | null
  valorCentavos: number
}

async function criarOfertaApi(entrada: PayloadCriarOferta): Promise<OfertaDetalhadaDto> {
  const resposta = await fetch('/api/ofertas', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível salvar.')
  }
  const dados = (await resposta.json()) as { oferta: OfertaDetalhadaDto }
  return dados.oferta
}

interface PayloadAtualizarOferta {
  nome?: string
  localId?: string | null
  idadeMin?: number | null
  idadeMax?: number | null
  ativa?: boolean
}

async function atualizarOfertaApi(
  id: string,
  entrada: PayloadAtualizarOferta,
): Promise<OfertaDetalhadaDto> {
  const resposta = await fetch(`/api/ofertas/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível atualizar.')
  }
  const dados = (await resposta.json()) as { oferta: OfertaDetalhadaDto }
  return dados.oferta
}

async function registrarPrecoOfertaApi(
  id: string,
  entrada: { valorCentavos: number; valeDesde: string },
): Promise<{ preco: PrecoOfertaDto; oferta: OfertaDetalhadaDto }> {
  const resposta = await fetch(`/api/ofertas/${encodeURIComponent(id)}/precos`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível salvar o reajuste.')
  }
  return (await resposta.json()) as { preco: PrecoOfertaDto; oferta: OfertaDetalhadaDto }
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function ordenarOfertas(lista: readonly OfertaComPrecoDto[]): OfertaComPrecoDto[] {
  return [...lista].sort((a, b) => {
    if (a.ativa !== b.ativa) return a.ativa ? -1 : 1
    return a.nome.localeCompare(b.nome, 'pt-BR')
  })
}

function resumirOfertaParaLista(oferta: OfertaDetalhadaDto): OfertaComPrecoDto {
  return {
    id: oferta.id,
    espacoId: oferta.espacoId,
    nome: oferta.nome,
    tipo: oferta.tipo,
    periodicidade: oferta.periodicidade,
    creditos: oferta.creditos,
    validadeDias: oferta.validadeDias,
    localId: oferta.localId,
    localNome: oferta.localNome,
    idadeMin: oferta.idadeMin,
    idadeMax: oferta.idadeMax,
    ativa: oferta.ativa,
    criadoEm: oferta.criadoEm,
    atualizadoEm: oferta.atualizadoEm,
    dataReferencia: oferta.dataReferencia,
    precoVigente: oferta.precoVigente,
    proximoReajuste: oferta.proximoReajuste,
    assinaturasAtivas: oferta.assinaturasAtivas,
  }
}

function lerInteiroOpcional(texto: string): number | null {
  const limpo = texto.trim()
  if (!limpo) return null
  if (!/^\d+$/.test(limpo)) return Number.NaN
  return Number(limpo)
}

interface ErrosCriarOferta {
  nome?: string
  periodicidade?: string
  creditos?: string
  validadeDias?: string
  valor?: string
  localId?: string
  idadeMin?: string
  idadeMax?: string
  geral?: string
}

function FormularioCriarOferta({
  termoSingular,
  feminino,
  agendaLigada,
  locais,
  enviando,
  aoEnviar,
  aoCancelar,
}: {
  termoSingular: string
  feminino: boolean
  agendaLigada: boolean
  locais: readonly LocalDto[]
  enviando: boolean
  aoEnviar: (
    payload: PayloadCriarOferta,
    aoErro: (erro: unknown) => void,
  ) => void
  aoCancelar: () => void
}) {
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoOferta>('recorrente')
  const [periodicidade, setPeriodicidade] = useState<PeriodicidadeOferta>('mensal')
  const [creditosTexto, setCreditosTexto] = useState('')
  const [validadeDiasTexto, setValidadeDiasTexto] = useState('')
  const [valorTexto, setValorTexto] = useState('')
  const [localId, setLocalId] = useState('')
  const [idadeMinTexto, setIdadeMinTexto] = useState('')
  const [idadeMaxTexto, setIdadeMaxTexto] = useState('')
  const [erros, setErros] = useState<ErrosCriarOferta>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refNome = useRef<HTMLInputElement>(null)
  const refPeriodicidade = useRef<HTMLSelectElement>(null)
  const refCreditos = useRef<HTMLInputElement>(null)
  const refValidadeDias = useRef<HTMLInputElement>(null)
  const refValor = useRef<HTMLInputElement>(null)
  const refLocal = useRef<HTMLSelectElement>(null)
  const refIdadeMin = useRef<HTMLInputElement>(null)
  const refIdadeMax = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.nome) refNome.current?.focus()
    else if (erros.periodicidade) refPeriodicidade.current?.focus()
    else if (erros.creditos) refCreditos.current?.focus()
    else if (erros.validadeDias) refValidadeDias.current?.focus()
    else if (erros.valor) refValor.current?.focus()
    else if (erros.localId) refLocal.current?.focus()
    else if (erros.idadeMin) refIdadeMin.current?.focus()
    else if (erros.idadeMax) refIdadeMax.current?.focus()
  }, [enviando, focoPendente, erros])

  function mapearErroServidor(falha: unknown) {
    if (falha instanceof ErroApiOfertas) {
      const novos: ErrosCriarOferta = {}
      if (falha.details) {
        novos.nome = falha.details.nome?.[0]
        novos.periodicidade = falha.details.periodicidade?.[0]
        novos.creditos = falha.details.creditos?.[0]
        novos.validadeDias = falha.details.validadeDias?.[0]
        novos.valor = falha.details.valorCentavos?.[0]
        novos.localId = falha.details.localId?.[0]
        novos.idadeMin = falha.details.idadeMin?.[0]
        novos.idadeMax = falha.details.idadeMax?.[0]
      }
      const temCampo = Boolean(
        novos.nome ||
          novos.periodicidade ||
          novos.creditos ||
          novos.validadeDias ||
          novos.valor ||
          novos.localId ||
          novos.idadeMin ||
          novos.idadeMax,
      )
      if (!temCampo) {
        if (/local/i.test(falha.message)) {
          novos.localId = falha.message
        } else if (/idade/i.test(falha.message)) {
          novos.idadeMax = falha.message
        } else {
          novos.geral = falha.message
        }
      }
      setErros(novos)
      setFocoPendente((n) => n + 1)
      return
    }
    setErros({
      geral: falha instanceof Error ? falha.message : `Não foi possível salvar ${feminino ? 'a' : 'o'} ${termoSingular}.`,
    })
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: ErrosCriarOferta = {}
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      novosErros.nome = `Informe o nome ${feminino ? 'da' : 'do'} ${termoSingular}.`
    } else if (nomeLimpo.length > LIMITE_NOME_OFERTA) {
      novosErros.nome = `Use no máximo ${LIMITE_NOME_OFERTA} caracteres.`
    }

    let creditos: number | null = null
    let validadeDias: number | null = null
    if (tipo === 'creditos') {
      const c = lerInteiroOpcional(creditosTexto)
      if (c === null || Number.isNaN(c) || c < LIMITE_MIN_CREDITOS_OFERTA || c > LIMITE_MAX_CREDITOS_OFERTA) {
        novosErros.creditos = `Informe entre ${LIMITE_MIN_CREDITOS_OFERTA} e ${LIMITE_MAX_CREDITOS_OFERTA} créditos.`
      } else {
        creditos = c
      }
      const v = lerInteiroOpcional(validadeDiasTexto)
      if (v === null || Number.isNaN(v) || v < LIMITE_MIN_VALIDADE_DIAS_OFERTA || v > LIMITE_MAX_VALIDADE_DIAS_OFERTA) {
        novosErros.validadeDias = `Informe entre ${LIMITE_MIN_VALIDADE_DIAS_OFERTA} e ${LIMITE_MAX_VALIDADE_DIAS_OFERTA} dias de validade.`
      } else {
        validadeDias = v
      }
    }

    const valorCentavos = interpretarValorReaisParaCentavos(valorTexto)
    if (valorCentavos === null) {
      novosErros.valor = 'Informe um valor válido em reais (por exemplo, 180 ou 180,50).'
    }

    const idadeMin = lerInteiroOpcional(idadeMinTexto)
    if (
      idadeMin !== null &&
      (Number.isNaN(idadeMin) || idadeMin < LIMITE_MIN_IDADE_OFERTA || idadeMin > LIMITE_MAX_IDADE_OFERTA)
    ) {
      novosErros.idadeMin = `Informe uma idade entre ${LIMITE_MIN_IDADE_OFERTA} e ${LIMITE_MAX_IDADE_OFERTA} anos.`
    }

    const idadeMax = lerInteiroOpcional(idadeMaxTexto)
    if (
      idadeMax !== null &&
      (Number.isNaN(idadeMax) || idadeMax < LIMITE_MIN_IDADE_OFERTA || idadeMax > LIMITE_MAX_IDADE_OFERTA)
    ) {
      novosErros.idadeMax = `Informe uma idade entre ${LIMITE_MIN_IDADE_OFERTA} e ${LIMITE_MAX_IDADE_OFERTA} anos.`
    } else if (
      idadeMin !== null &&
      !Number.isNaN(idadeMin) &&
      idadeMax !== null &&
      !Number.isNaN(idadeMax) &&
      idadeMin > idadeMax
    ) {
      novosErros.idadeMax = 'A idade máxima deve ser maior ou igual à idade mínima.'
    }

    if (
      novosErros.nome ||
      novosErros.periodicidade ||
      novosErros.creditos ||
      novosErros.validadeDias ||
      novosErros.valor ||
      novosErros.localId ||
      novosErros.idadeMin ||
      novosErros.idadeMax
    ) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    const payload: PayloadCriarOferta = {
      nome: nomeLimpo,
      tipo,
      valorCentavos: valorCentavos!,
      ...(tipo === 'recorrente' ? { periodicidade } : {}),
      ...(tipo === 'creditos' ? { creditos, validadeDias } : {}),
      ...(localId ? { localId } : { localId: null }),
      idadeMin,
      idadeMax,
    }
    aoEnviar(payload, mapearErroServidor)
  }

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form className="flex min-w-0 flex-col gap-4" noValidate onSubmit={enviar}>
          <h2 className="text-lg font-semibold wrap-anywhere">
            {feminino ? 'Nova' : 'Novo'} {termoSingular}
          </h2>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="oferta-nome">Nome</Label>
            <Input
              ref={refNome}
              id="oferta-nome"
              type="text"
              maxLength={LIMITE_NOME_OFERTA}
              placeholder="Ex.: Mensal Sede"
              value={nome}
              disabled={enviando}
              aria-invalid={erros.nome ? 'true' : undefined}
              aria-describedby={erros.nome ? 'oferta-nome-erro' : undefined}
              onChange={(e) => {
                setNome(e.target.value)
                if (erros.nome) setErros((atual) => ({ ...atual, nome: undefined }))
              }}
            />
            {erros.nome ? (
              <p id="oferta-nome-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                {erros.nome}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="oferta-tipo">Tipo</Label>
            <select
              id="oferta-tipo"
              className={CLASSE_SELECT}
              value={tipo}
              disabled={enviando}
              onChange={(e) => {
                setTipo(e.target.value as TipoOferta)
                setErros((atual) => ({
                  ...atual,
                  periodicidade: undefined,
                  creditos: undefined,
                  validadeDias: undefined,
                }))
              }}
            >
              {TIPOS_OFERTA.map((item) => (
                <option key={item} value={item}>
                  {ROTULOS_TIPO_OFERTA[item]}
                </option>
              ))}
            </select>
          </div>

          {tipo === 'recorrente' ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="oferta-periodicidade">Periodicidade</Label>
              <select
                ref={refPeriodicidade}
                id="oferta-periodicidade"
                className={CLASSE_SELECT}
                value={periodicidade}
                disabled={enviando}
                aria-invalid={erros.periodicidade ? 'true' : undefined}
                aria-describedby={erros.periodicidade ? 'oferta-periodicidade-erro' : undefined}
                onChange={(e) => {
                  setPeriodicidade(e.target.value as PeriodicidadeOferta)
                  if (erros.periodicidade) {
                    setErros((atual) => ({ ...atual, periodicidade: undefined }))
                  }
                }}
              >
                {PERIODICIDADES_OFERTA.map((item) => (
                  <option key={item} value={item}>
                    {ROTULOS_PERIODICIDADE_SELETOR[item]}
                  </option>
                ))}
              </select>
              {erros.periodicidade ? (
                <p id="oferta-periodicidade-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.periodicidade}
                </p>
              ) : null}
            </div>
          ) : null}

          {tipo === 'creditos' ? (
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="oferta-creditos">Quantidade de créditos</Label>
                <Input
                  ref={refCreditos}
                  id="oferta-creditos"
                  type="text"
                  inputMode="numeric"
                  placeholder="Ex.: 10"
                  value={creditosTexto}
                  disabled={enviando}
                  aria-invalid={erros.creditos ? 'true' : undefined}
                  aria-describedby={erros.creditos ? 'oferta-creditos-erro' : undefined}
                  onChange={(e) => {
                    setCreditosTexto(e.target.value)
                    if (erros.creditos) setErros((atual) => ({ ...atual, creditos: undefined }))
                  }}
                />
                {erros.creditos ? (
                  <p id="oferta-creditos-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.creditos}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="oferta-validade-dias">Validade (dias)</Label>
                <Input
                  ref={refValidadeDias}
                  id="oferta-validade-dias"
                  type="text"
                  inputMode="numeric"
                  placeholder="Ex.: 90"
                  value={validadeDiasTexto}
                  disabled={enviando}
                  aria-invalid={erros.validadeDias ? 'true' : undefined}
                  aria-describedby={erros.validadeDias ? 'oferta-validade-dias-erro' : undefined}
                  onChange={(e) => {
                    setValidadeDiasTexto(e.target.value)
                    if (erros.validadeDias) {
                      setErros((atual) => ({ ...atual, validadeDias: undefined }))
                    }
                  }}
                />
                {erros.validadeDias ? (
                  <p id="oferta-validade-dias-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.validadeDias}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="oferta-valor">Valor (R$)</Label>
            <Input
              ref={refValor}
              id="oferta-valor"
              type="text"
              inputMode="decimal"
              placeholder="Ex.: 180 ou 180,50"
              value={valorTexto}
              disabled={enviando}
              aria-invalid={erros.valor ? 'true' : undefined}
              aria-describedby={erros.valor ? 'oferta-valor-erro' : 'oferta-valor-ajuda'}
              onChange={(e) => {
                setValorTexto(e.target.value)
                if (erros.valor) setErros((atual) => ({ ...atual, valor: undefined }))
              }}
            />
            <p id="oferta-valor-ajuda" className="text-xs text-muted-foreground wrap-anywhere">
              Informe em reais, como 180 ou 180,50.
            </p>
            {erros.valor ? (
              <p id="oferta-valor-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                {erros.valor}
              </p>
            ) : null}
          </div>

          {agendaLigada ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="oferta-local">Local (opcional)</Label>
              <select
                ref={refLocal}
                id="oferta-local"
                className={CLASSE_SELECT}
                value={localId}
                disabled={enviando}
                aria-invalid={erros.localId ? 'true' : undefined}
                aria-describedby={erros.localId ? 'oferta-local-erro' : undefined}
                onChange={(e) => {
                  setLocalId(e.target.value)
                  if (erros.localId) setErros((atual) => ({ ...atual, localId: undefined }))
                }}
              >
                <option value="">Todos os locais</option>
                {locais.map((local) => (
                  <option key={local.id} value={local.id}>
                    {local.nome}
                  </option>
                ))}
              </select>
              {erros.localId ? (
                <p id="oferta-local-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.localId}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="oferta-idade-min">Idade mínima (opcional)</Label>
              <Input
                ref={refIdadeMin}
                id="oferta-idade-min"
                type="text"
                inputMode="numeric"
                placeholder="Ex.: 6"
                value={idadeMinTexto}
                disabled={enviando}
                aria-invalid={erros.idadeMin ? 'true' : undefined}
                aria-describedby={erros.idadeMin ? 'oferta-idade-min-erro' : undefined}
                onChange={(e) => {
                  setIdadeMinTexto(e.target.value)
                  if (erros.idadeMin) setErros((atual) => ({ ...atual, idadeMin: undefined }))
                }}
              />
              {erros.idadeMin ? (
                <p id="oferta-idade-min-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.idadeMin}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="oferta-idade-max">Idade máxima (opcional)</Label>
              <Input
                ref={refIdadeMax}
                id="oferta-idade-max"
                type="text"
                inputMode="numeric"
                placeholder="Ex.: 12"
                value={idadeMaxTexto}
                disabled={enviando}
                aria-invalid={erros.idadeMax ? 'true' : undefined}
                aria-describedby={erros.idadeMax ? 'oferta-idade-max-erro' : undefined}
                onChange={(e) => {
                  setIdadeMaxTexto(e.target.value)
                  if (erros.idadeMax) setErros((atual) => ({ ...atual, idadeMax: undefined }))
                }}
              />
              {erros.idadeMax ? (
                <p id="oferta-idade-max-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.idadeMax}
                </p>
              ) : null}
            </div>
          </div>

          {erros.geral ? (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.geral}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className="min-h-11 h-auto max-w-full whitespace-normal"
              disabled={enviando}
            >
              {enviando ? 'Salvando...' : `Salvar ${termoSingular}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 h-auto max-w-full whitespace-normal"
              disabled={enviando}
              onClick={aoCancelar}
            >
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

interface ErrosEditarOferta {
  nome?: string
  localId?: string
  idadeMin?: string
  idadeMax?: string
  geral?: string
}

function FormularioEditarOferta({
  oferta,
  termoSingular,
  feminino,
  agendaLigada,
  locais,
  enviando,
  aoEnviar,
  aoCancelar,
}: {
  oferta: OfertaComPrecoDto
  termoSingular: string
  feminino: boolean
  agendaLigada: boolean
  locais: readonly LocalDto[]
  enviando: boolean
  aoEnviar: (
    payload: PayloadAtualizarOferta,
    aoErro: (erro: unknown) => void,
  ) => void
  aoCancelar: () => void
}) {
  const [nome, setNome] = useState(oferta.nome)
  const [localId, setLocalId] = useState(oferta.localId ?? '')
  const [idadeMinTexto, setIdadeMinTexto] = useState(
    oferta.idadeMin === null ? '' : String(oferta.idadeMin),
  )
  const [idadeMaxTexto, setIdadeMaxTexto] = useState(
    oferta.idadeMax === null ? '' : String(oferta.idadeMax),
  )
  const [erros, setErros] = useState<ErrosEditarOferta>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refNome = useRef<HTMLInputElement>(null)
  const refLocal = useRef<HTMLSelectElement>(null)
  const refIdadeMin = useRef<HTMLInputElement>(null)
  const refIdadeMax = useRef<HTMLInputElement>(null)

  const opcoesLocal = (() => {
    const lista = locais.map((l) => ({ id: l.id, nome: l.nome }))
    if (oferta.localId && !lista.some((l) => l.id === oferta.localId)) {
      lista.unshift({ id: oferta.localId, nome: oferta.localNome ?? 'Local vinculado' })
    }
    return lista
  })()

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.nome) refNome.current?.focus()
    else if (erros.localId) refLocal.current?.focus()
    else if (erros.idadeMin) refIdadeMin.current?.focus()
    else if (erros.idadeMax) refIdadeMax.current?.focus()
  }, [enviando, focoPendente, erros])

  function mapearErroServidor(falha: unknown) {
    if (falha instanceof ErroApiOfertas) {
      const novos: ErrosEditarOferta = {}
      if (falha.details) {
        novos.nome = falha.details.nome?.[0]
        novos.localId = falha.details.localId?.[0]
        novos.idadeMin = falha.details.idadeMin?.[0]
        novos.idadeMax = falha.details.idadeMax?.[0]
      }
      if (!novos.nome && !novos.localId && !novos.idadeMin && !novos.idadeMax) {
        if (/local/i.test(falha.message)) {
          novos.localId = falha.message
        } else if (/idade/i.test(falha.message)) {
          novos.idadeMax = falha.message
        } else {
          novos.geral = falha.message
        }
      }
      setErros(novos)
      setFocoPendente((n) => n + 1)
      return
    }
    setErros({
      geral: falha instanceof Error ? falha.message : `Não foi possível atualizar ${feminino ? 'a' : 'o'} ${termoSingular}.`,
    })
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: ErrosEditarOferta = {}
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      novosErros.nome = `Informe o nome ${feminino ? 'da' : 'do'} ${termoSingular}.`
    } else if (nomeLimpo.length > LIMITE_NOME_OFERTA) {
      novosErros.nome = `Use no máximo ${LIMITE_NOME_OFERTA} caracteres.`
    }

    const idadeMin = lerInteiroOpcional(idadeMinTexto)
    if (
      idadeMin !== null &&
      (Number.isNaN(idadeMin) || idadeMin < LIMITE_MIN_IDADE_OFERTA || idadeMin > LIMITE_MAX_IDADE_OFERTA)
    ) {
      novosErros.idadeMin = `Informe uma idade entre ${LIMITE_MIN_IDADE_OFERTA} e ${LIMITE_MAX_IDADE_OFERTA} anos.`
    }

    const idadeMax = lerInteiroOpcional(idadeMaxTexto)
    if (
      idadeMax !== null &&
      (Number.isNaN(idadeMax) || idadeMax < LIMITE_MIN_IDADE_OFERTA || idadeMax > LIMITE_MAX_IDADE_OFERTA)
    ) {
      novosErros.idadeMax = `Informe uma idade entre ${LIMITE_MIN_IDADE_OFERTA} e ${LIMITE_MAX_IDADE_OFERTA} anos.`
    } else if (
      idadeMin !== null &&
      !Number.isNaN(idadeMin) &&
      idadeMax !== null &&
      !Number.isNaN(idadeMax) &&
      idadeMin > idadeMax
    ) {
      novosErros.idadeMax = 'A idade máxima deve ser maior ou igual à idade mínima.'
    }

    if (novosErros.nome || novosErros.localId || novosErros.idadeMin || novosErros.idadeMax) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    const payload: PayloadAtualizarOferta = {
      nome: nomeLimpo,
      idadeMin,
      idadeMax,
      ...(agendaLigada || oferta.localId !== null ? { localId: localId || null } : {}),
    }
    aoEnviar(payload, mapearErroServidor)
  }

  return (
    <form
      className="mt-2 flex min-w-0 flex-col gap-3 rounded-md border border-border bg-secondary/20 p-3"
      noValidate
      onSubmit={enviar}
    >
      <h3 className="text-base font-semibold wrap-anywhere">Editar {termoSingular}</h3>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`editar-nome-${oferta.id}`}>Nome</Label>
        <Input
          ref={refNome}
          id={`editar-nome-${oferta.id}`}
          type="text"
          maxLength={LIMITE_NOME_OFERTA}
          value={nome}
          disabled={enviando}
          aria-invalid={erros.nome ? 'true' : undefined}
          aria-describedby={erros.nome ? `editar-nome-erro-${oferta.id}` : undefined}
          onChange={(e) => {
            setNome(e.target.value)
            if (erros.nome) setErros((atual) => ({ ...atual, nome: undefined }))
          }}
        />
        {erros.nome ? (
          <p id={`editar-nome-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.nome}
          </p>
        ) : null}
      </div>

      {agendaLigada || oferta.localId !== null ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`editar-local-${oferta.id}`}>Local (opcional)</Label>
          <select
            ref={refLocal}
            id={`editar-local-${oferta.id}`}
            className={CLASSE_SELECT}
            value={localId}
            disabled={enviando}
            aria-invalid={erros.localId ? 'true' : undefined}
            aria-describedby={erros.localId ? `editar-local-erro-${oferta.id}` : undefined}
            onChange={(e) => {
              setLocalId(e.target.value)
              if (erros.localId) setErros((atual) => ({ ...atual, localId: undefined }))
            }}
          >
            <option value="">Todos os locais</option>
            {opcoesLocal.map((local) => (
              <option key={local.id} value={local.id}>
                {local.nome}
              </option>
            ))}
          </select>
          {erros.localId ? (
            <p id={`editar-local-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.localId}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`editar-idade-min-${oferta.id}`}>Idade mínima (opcional)</Label>
          <Input
            ref={refIdadeMin}
            id={`editar-idade-min-${oferta.id}`}
            type="text"
            inputMode="numeric"
            value={idadeMinTexto}
            disabled={enviando}
            aria-invalid={erros.idadeMin ? 'true' : undefined}
            aria-describedby={erros.idadeMin ? `editar-idade-min-erro-${oferta.id}` : undefined}
            onChange={(e) => {
              setIdadeMinTexto(e.target.value)
              if (erros.idadeMin) setErros((atual) => ({ ...atual, idadeMin: undefined }))
            }}
          />
          {erros.idadeMin ? (
            <p id={`editar-idade-min-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.idadeMin}
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`editar-idade-max-${oferta.id}`}>Idade máxima (opcional)</Label>
          <Input
            ref={refIdadeMax}
            id={`editar-idade-max-${oferta.id}`}
            type="text"
            inputMode="numeric"
            value={idadeMaxTexto}
            disabled={enviando}
            aria-invalid={erros.idadeMax ? 'true' : undefined}
            aria-describedby={erros.idadeMax ? `editar-idade-max-erro-${oferta.id}` : undefined}
            onChange={(e) => {
              setIdadeMaxTexto(e.target.value)
              if (erros.idadeMax) setErros((atual) => ({ ...atual, idadeMax: undefined }))
            }}
          />
          {erros.idadeMax ? (
            <p id={`editar-idade-max-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
              {erros.idadeMax}
            </p>
          ) : null}
        </div>
      </div>

      {erros.geral ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erros.geral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="min-h-11 h-auto max-w-full whitespace-normal"
          disabled={enviando}
        >
          {enviando ? 'Salvando...' : 'Salvar alterações'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 h-auto max-w-full whitespace-normal"
          disabled={enviando}
          onClick={aoCancelar}
        >
          Cancelar
        </Button>
      </div>
    </form>
  )
}

interface ErrosReajuste {
  valor?: string
  valeDesde?: string
  geral?: string
}

function FormularioReajustarOferta({
  oferta,
  enviando,
  aoEnviar,
  aoCancelar,
}: {
  oferta: OfertaComPrecoDto
  enviando: boolean
  aoEnviar: (
    payload: { valorCentavos: number; valeDesde: string },
    aoErro: (erro: unknown) => void,
  ) => void
  aoCancelar: () => void
}) {
  const [valorTexto, setValorTexto] = useState('')
  const [valeDesde, setValeDesde] = useState('')
  const [erros, setErros] = useState<ErrosReajuste>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refValor = useRef<HTMLInputElement>(null)
  const refValeDesde = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (enviando || focoPendente === 0) return
    if (erros.valor) refValor.current?.focus()
    else if (erros.valeDesde) refValeDesde.current?.focus()
  }, [enviando, focoPendente, erros])

  function mapearErroServidor(falha: unknown) {
    if (falha instanceof ErroApiOfertas) {
      const novos: ErrosReajuste = {}
      if (falha.details) {
        novos.valor = falha.details.valorCentavos?.[0]
        novos.valeDesde = falha.details.valeDesde?.[0]
      }
      if (!novos.valor && !novos.valeDesde) {
        if (falha.status === 409 || falha.code === 'CONFLICT' || /data/i.test(falha.message)) {
          novos.valeDesde = falha.message
        } else if (/valor/i.test(falha.message)) {
          novos.valor = falha.message
        } else {
          novos.geral = falha.message
        }
      }
      setErros(novos)
      setFocoPendente((n) => n + 1)
      return
    }
    setErros({
      geral: falha instanceof Error ? falha.message : 'Não foi possível salvar o reajuste.',
    })
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return

    const novosErros: ErrosReajuste = {}
    const valorCentavos = interpretarValorReaisParaCentavos(valorTexto)
    if (valorCentavos === null) {
      novosErros.valor = 'Informe um valor válido em reais (por exemplo, 200 ou 200,50).'
    }

    const dataLimpa = valeDesde.trim()
    if (!dataLimpa || !ehDataIsoValida(dataLimpa)) {
      novosErros.valeDesde = 'Informe a data a partir da qual o novo valor vale.'
    } else if (dataLimpa < oferta.dataReferencia) {
      novosErros.valeDesde = 'A data do reajuste não pode ser anterior a hoje.'
    }

    if (novosErros.valor || novosErros.valeDesde) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    aoEnviar({ valorCentavos: valorCentavos!, valeDesde: dataLimpa }, mapearErroServidor)
  }

  return (
    <form
      className="mt-2 flex min-w-0 flex-col gap-3 rounded-md border border-border bg-secondary/20 p-3"
      noValidate
      onSubmit={enviar}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="text-base font-semibold wrap-anywhere">Programar reajuste</h3>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          Valor atual: {formatarPrecoVigenteOferta(oferta)}
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`reajuste-valor-${oferta.id}`}>Novo valor (R$)</Label>
        <Input
          ref={refValor}
          id={`reajuste-valor-${oferta.id}`}
          type="text"
          inputMode="decimal"
          placeholder="Ex.: 200 ou 200,50"
          value={valorTexto}
          disabled={enviando}
          aria-invalid={erros.valor ? 'true' : undefined}
          aria-describedby={
            erros.valor ? `reajuste-valor-erro-${oferta.id}` : `reajuste-valor-ajuda-${oferta.id}`
          }
          onChange={(e) => {
            setValorTexto(e.target.value)
            if (erros.valor) setErros((atual) => ({ ...atual, valor: undefined }))
          }}
        />
        <p
          id={`reajuste-valor-ajuda-${oferta.id}`}
          className="text-xs text-muted-foreground wrap-anywhere"
        >
          Aceita valores como 180 ou 180,50. O histórico de preços anteriores é mantido.
        </p>
        {erros.valor ? (
          <p id={`reajuste-valor-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.valor}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`reajuste-data-${oferta.id}`}>Vale a partir de</Label>
        <Input
          ref={refValeDesde}
          id={`reajuste-data-${oferta.id}`}
          type="date"
          min={oferta.dataReferencia}
          value={valeDesde}
          disabled={enviando}
          aria-invalid={erros.valeDesde ? 'true' : undefined}
          aria-describedby={erros.valeDesde ? `reajuste-data-erro-${oferta.id}` : undefined}
          onChange={(e) => {
            setValeDesde(e.target.value)
            if (erros.valeDesde) setErros((atual) => ({ ...atual, valeDesde: undefined }))
          }}
        />
        {erros.valeDesde ? (
          <p id={`reajuste-data-erro-${oferta.id}`} role="alert" className="text-sm text-destructive wrap-anywhere">
            {erros.valeDesde}
          </p>
        ) : null}
      </div>

      {erros.geral ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erros.geral}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="min-h-11 h-auto max-w-full whitespace-normal"
          disabled={enviando}
        >
          {enviando ? 'Salvando...' : 'Salvar reajuste'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 h-auto max-w-full whitespace-normal"
          disabled={enviando}
          onClick={aoCancelar}
        >
          Cancelar
        </Button>
      </div>
    </form>
  )
}

type PainelItemAberto =
  | { tipo: 'editar'; ofertaId: string }
  | { tipo: 'reajustar'; ofertaId: string }
  | null

export default function TelaOfertas({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t, dicionario } = useTermos(espaco)
  const { ligado } = useBloco(espaco)
  const agendaLigada = ligado('agenda')

  const feminino = dicionario.oferta.genero === 'f'
  const termoSingular = t('oferta')
  const termoSingularMaiusculo = t('oferta', { maiuscula: true })
  const termoPlural = t('oferta', { plural: true })
  const termoPluralMaiusculo = t('oferta', { plural: true, maiuscula: true })
  const termoPluralComArtigo = t('oferta', { plural: true, artigo: true })

  const chave = ['dinheiro', 'ofertas', espaco.id, 'todas'] as const

  const [criarAberto, setCriarAberto] = useState(false)
  const [painelItem, setPainelItem] = useState<PainelItemAberto>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [idAlternando, setIdAlternando] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => listarOfertasApi(signal),
    retry: false,
  })

  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, false] as const,
    queryFn: ({ signal }) => listarLocaisAtivosApi(signal),
    enabled: agendaLigada,
    retry: false,
  })

  const locais = consultaLocais.data ?? []

  const mutacaoCriar = useMutation({
    mutationFn: (payload: PayloadCriarOferta) => criarOfertaApi(payload),
    onMutate: () => {
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (criada) => {
      setCriarAberto(false)
      setMensagemStatus(
        `${termoSingularMaiusculo} "${criada.nome}" ${feminino ? 'criada' : 'criado'}.`,
      )
      const resumida = resumirOfertaParaLista(criada)
      queryClient.setQueryData<OfertaComPrecoDto[]>(chave, (anterior) =>
        ordenarOfertas(anterior ? [resumida, ...anterior] : [resumida]),
      )
      await queryClient.invalidateQueries({ queryKey: chave })
    },
  })

  const mutacaoEditar = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: PayloadAtualizarOferta }) =>
      atualizarOfertaApi(id, payload),
    onMutate: () => {
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (atualizada) => {
      setPainelItem(null)
      setMensagemStatus(
        `${termoSingularMaiusculo} "${atualizada.nome}" ${feminino ? 'atualizada' : 'atualizado'}.`,
      )
      const resumida = resumirOfertaParaLista(atualizada)
      queryClient.setQueryData<OfertaComPrecoDto[]>(chave, (anterior) =>
        anterior
          ? ordenarOfertas(anterior.map((item) => (item.id === resumida.id ? resumida : item)))
          : [resumida],
      )
      await queryClient.invalidateQueries({ queryKey: chave })
    },
  })

  const mutacaoReajustar = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string
      payload: { valorCentavos: number; valeDesde: string }
    }) => registrarPrecoOfertaApi(id, payload),
    onMutate: () => {
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async ({ preco, oferta }) => {
      setPainelItem(null)
      setMensagemStatus(
        `Reajuste de "${oferta.nome}" salvo (${formatarMoedaCentavos(preco.valorCentavos)} a partir de ${formatarDataIsoBr(preco.valeDesde)}).`,
      )
      const resumida = resumirOfertaParaLista(oferta)
      queryClient.setQueryData<OfertaComPrecoDto[]>(chave, (anterior) =>
        anterior
          ? ordenarOfertas(anterior.map((item) => (item.id === resumida.id ? resumida : item)))
          : [resumida],
      )
      await queryClient.invalidateQueries({ queryKey: chave })
    },
  })

  const mutacaoAlternarAtiva = useMutation({
    mutationFn: ({ id, ativa }: { id: string; ativa: boolean }) =>
      atualizarOfertaApi(id, { ativa }),
    onMutate: ({ id }) => {
      setIdAlternando(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (atualizada) => {
      const resumida = resumirOfertaParaLista(atualizada)
      queryClient.setQueryData<OfertaComPrecoDto[]>(chave, (anterior) =>
        anterior
          ? ordenarOfertas(anterior.map((item) => (item.id === resumida.id ? resumida : item)))
          : [resumida],
      )
      setMensagemStatus(
        `${termoSingularMaiusculo} "${atualizada.nome}" ${
          atualizada.ativa
            ? feminino
              ? 'reativada'
              : 'reativado'
            : feminino
              ? 'desativada'
              : 'desativado'
        }.`,
      )
      await queryClient.invalidateQueries({ queryKey: chave })
    },
    onError: (falha) => {
      setErroAcao(
        falha instanceof Error
          ? falha.message
          : `Não foi possível atualizar ${feminino ? 'a' : 'o'} ${termoSingular}.`,
      )
    },
    onSettled: () => {
      setIdAlternando(null)
    },
  })

  const ocupado =
    mutacaoCriar.isPending ||
    mutacaoEditar.isPending ||
    mutacaoReajustar.isPending ||
    mutacaoAlternarAtiva.isPending

  function abrirCriar() {
    setPainelItem(null)
    setErroAcao(null)
    setMensagemStatus(null)
    setCriarAberto(true)
  }

  function abrirPainelItem(tipo: 'editar' | 'reajustar', ofertaId: string) {
    setCriarAberto(false)
    setErroAcao(null)
    setMensagemStatus(null)
    setPainelItem((atual) =>
      atual && atual.tipo === tipo && atual.ofertaId === ofertaId ? null : { tipo, ofertaId },
    )
  }

  const ofertasOrdenadas = consulta.data ? ordenarOfertas(consulta.data) : []

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">{termoPluralMaiusculo}</h1>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Veja os valores vigentes, ajuste {termoPluralComArtigo} e programe reajustes sem alterar o histórico.
          </p>
        </div>
        {!criarAberto ? (
          <Button
            type="button"
            className="min-h-11 h-auto max-w-full shrink-0 whitespace-normal"
            onClick={abrirCriar}
          >
            {feminino ? 'Nova' : 'Novo'} {termoSingular}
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

      {criarAberto ? (
        <FormularioCriarOferta
          termoSingular={termoSingular}
          feminino={feminino}
          agendaLigada={agendaLigada}
          locais={locais}
          enviando={mutacaoCriar.isPending}
          aoEnviar={(payload, aoErro) => {
            mutacaoCriar.mutate(payload, { onError: aoErro })
          }}
          aoCancelar={() => setCriarAberto(false)}
        />
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${termoPluralComArtigo}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : `Não foi possível carregar ${termoPluralComArtigo}.`}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 h-auto max-w-full whitespace-normal"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : ofertasOrdenadas.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {feminino ? 'Nenhuma' : 'Nenhum'} {termoSingular} {feminino ? 'cadastrada' : 'cadastrado'}
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Cadastre {termoPluralComArtigo} com o valor vigente para organizar os preços e reajustes.
            </p>
            {!criarAberto ? (
              <div>
                <Button
                  type="button"
                  className="min-h-11 h-auto max-w-full whitespace-normal"
                  onClick={abrirCriar}
                >
                  Criar {feminino ? 'primeira' : 'primeiro'} {termoSingular}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0">
          <CardContent className="flex min-w-0 flex-col pt-6">
            <ul
              aria-label={`Lista de ${termoPlural}`}
              className="flex min-w-0 flex-col divide-y divide-border"
            >
              {ofertasOrdenadas.map((oferta) => {
                const faixaEtaria = formatarFaixaEtaria(oferta.idadeMin, oferta.idadeMax)
                const detalhesCreditos =
                  oferta.tipo === 'creditos'
                    ? formatarDetalhesCreditosOferta(oferta.creditos, oferta.validadeDias)
                    : null
                const alternandoEste = idAlternando === oferta.id
                const editandoEste =
                  painelItem?.tipo === 'editar' && painelItem.ofertaId === oferta.id
                const reajustandoEste =
                  painelItem?.tipo === 'reajustar' && painelItem.ofertaId === oferta.id

                return (
                  <li
                    key={oferta.id}
                    className="flex min-w-0 flex-col gap-2 py-4 first:pt-0 last:pb-0"
                  >
                    <p
                      className={`min-w-0 text-base font-medium wrap-anywhere ${
                        oferta.ativa ? 'text-foreground' : 'text-muted-foreground line-through'
                      }`}
                    >
                      <span>{oferta.nome}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-semibold">{formatarPrecoVigenteOferta(oferta)}</span>
                    </p>

                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                        {ROTULOS_TIPO_OFERTA[oferta.tipo]}
                      </span>
                      {detalhesCreditos ? (
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {detalhesCreditos}
                        </span>
                      ) : null}
                      {oferta.localNome ? (
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {oferta.localNome}
                        </span>
                      ) : null}
                      {faixaEtaria ? (
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {faixaEtaria}
                        </span>
                      ) : null}
                      {oferta.assinaturasAtivas > 0 ? (
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {oferta.assinaturasAtivas}{' '}
                          {t('cliente', { plural: oferta.assinaturasAtivas !== 1 })}
                        </span>
                      ) : null}
                      {!oferta.ativa ? (
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {feminino ? 'Desativada' : 'Desativado'}
                        </span>
                      ) : null}
                    </div>

                    {oferta.proximoReajuste ? (
                      <p className="text-sm font-medium text-primary wrap-anywhere">
                        {formatarProximoReajuste(oferta.proximoReajuste)}
                      </p>
                    ) : null}

                    <div className="flex min-w-0 flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 h-auto max-w-full whitespace-normal"
                        aria-label={`Reajustar ${oferta.nome}`}
                        aria-expanded={reajustandoEste}
                        disabled={ocupado}
                        onClick={() => abrirPainelItem('reajustar', oferta.id)}
                      >
                        Reajustar
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 h-auto max-w-full whitespace-normal"
                        aria-label={`Editar ${oferta.nome}`}
                        aria-expanded={editandoEste}
                        disabled={ocupado}
                        onClick={() => abrirPainelItem('editar', oferta.id)}
                      >
                        Editar
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 h-auto max-w-full whitespace-normal"
                        aria-label={`${oferta.ativa ? 'Desativar' : 'Reativar'} ${oferta.nome}`}
                        disabled={ocupado}
                        onClick={() =>
                          mutacaoAlternarAtiva.mutate({ id: oferta.id, ativa: !oferta.ativa })
                        }
                      >
                        {alternandoEste
                          ? 'Salvando...'
                          : oferta.ativa
                            ? 'Desativar'
                            : 'Reativar'}
                      </Button>
                    </div>

                    {editandoEste ? (
                      <FormularioEditarOferta
                        key={`${oferta.id}:${oferta.atualizadoEm}`}
                        oferta={oferta}
                        termoSingular={termoSingular}
                        feminino={feminino}
                        agendaLigada={agendaLigada}
                        locais={locais}
                        enviando={mutacaoEditar.isPending}
                        aoEnviar={(payload, aoErro) => {
                          mutacaoEditar.mutate({ id: oferta.id, payload }, { onError: aoErro })
                        }}
                        aoCancelar={() => setPainelItem(null)}
                      />
                    ) : null}

                    {reajustandoEste ? (
                      <FormularioReajustarOferta
                        key={`reajuste:${oferta.id}`}
                        oferta={oferta}
                        enviando={mutacaoReajustar.isPending}
                        aoEnviar={(payload, aoErro) => {
                          mutacaoReajustar.mutate({ id: oferta.id, payload }, { onError: aoErro })
                        }}
                        aoCancelar={() => setPainelItem(null)}
                      />
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
