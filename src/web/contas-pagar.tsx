import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Plus, Repeat } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  classificarVencimentoConta,
  contaEstaVencida,
  ESCOPOS_LISTA_CONTAS_PAGAR,
  formatarDataPagamentoNoFuso,
  LIMITE_DESCRICAO_CONTA_PAGAR,
  LIMITE_FAVORECIDO_TEXTO_CONTA_PAGAR,
  LIMITE_MAX_VALOR_CONTA_PAGAR_CENTAVOS,
  montarPagoEmIso,
  obterRotuloContaPagar,
  ROTULOS_ESCOPO_CONTAS_PAGAR,
  ROTULOS_TIPO_FAVORECIDO_CONTA,
  TIPOS_FAVORECIDO_CONTA,
  type ContaPagarDto,
  type EscopoListaContasPagar,
  type ListaContasPagarDto,
  type TipoFavorecidoConta,
} from '@/lib/contas-pagar'
import {
  ehDataIsoValida,
  FORMAS_RECEBIMENTO,
  formatarCentavosParaInputReais,
  formatarDataIsoBr,
  formatarMoedaCentavos,
  interpretarValorReaisParaCentavos,
  ROTULOS_FORMA_RECEBIMENTO,
  type FormaRecebimento,
} from '@/lib/dinheiro'
import type { CategoriaDto } from '@/lib/lancamentos'
import type { ItemListaPessoasDto, RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import type { EspacoUsuario } from './espacos-api'

interface OrganizacaoOpcaoDto {
  id: string
  nome: string
}

interface CorpoErroApi {
  error?: {
    code?: string
    message?: string
  }
}

class ErroApiContasPagar extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function fetchJson<T>(
  url: string,
  opcoes?: { method?: string; body?: unknown; signal?: AbortSignal; erroPadrao?: string },
): Promise<T> {
  let resposta: Response
  try {
    resposta = await fetch(url, {
      method: opcoes?.method ?? 'GET',
      credentials: 'same-origin',
      signal: opcoes?.signal,
      headers: {
        Accept: 'application/json',
        ...(opcoes?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(opcoes?.body === undefined ? {} : { body: JSON.stringify(opcoes.body) }),
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroApiContasPagar('Sem conexão com a internet. Tente novamente.', 0, 'OFFLINE')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as CorpoErroApi
    throw new ErroApiContasPagar(
      corpo.error?.message ?? opcoes?.erroPadrao ?? 'Não foi possível concluir a operação.',
      resposta.status,
      corpo.error?.code,
    )
  }

  return (await resposta.json()) as T
}

function normalizarBusca(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

interface ErrosNovaConta {
  favorecido?: string
  categoriaId?: string
  valor?: string
  vencimento?: string
  geral?: string
}

interface ErrosPagamento {
  valor?: string
  data?: string
  geral?: string
}

interface PayloadCriarConta {
  favorecidoPessoaId?: string
  favorecidoOrganizacaoId?: string
  favorecidoTexto?: string
  categoriaId: string
  descricao?: string
  valorCentavos: number
  vencimento: string
  recorrente: boolean
}

function FormularioNovaConta({
  espaco,
  hojePadrao,
  aoCriada,
  aoCancelar,
}: {
  espaco: EspacoUsuario
  hojePadrao: string
  aoCriada: () => void | Promise<void>
  aoCancelar: () => void
}) {
  const [descricao, setDescricao] = useState('')
  const [tipoFavorecido, setTipoFavorecido] = useState<TipoFavorecidoConta>('organizacao')
  const [buscaOrganizacao, setBuscaOrganizacao] = useState('')
  const [favorecidoOrganizacaoId, setFavorecidoOrganizacaoId] = useState('')
  const [buscaPessoa, setBuscaPessoa] = useState('')
  const [favorecidoPessoaId, setFavorecidoPessoaId] = useState('')
  const [favorecidoTexto, setFavorecidoTexto] = useState('')
  const [categoriaId, setCategoriaId] = useState('')
  const [valorTexto, setValorTexto] = useState('')
  const [vencimentoEditado, setVencimentoEditado] = useState('')
  const [recorrente, setRecorrente] = useState(false)
  const [erros, setErros] = useState<ErrosNovaConta>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refFavorecidoOrg = useRef<HTMLSelectElement>(null)
  const refFavorecidoPessoa = useRef<HTMLSelectElement>(null)
  const refFavorecidoTexto = useRef<HTMLInputElement>(null)
  const refCategoria = useRef<HTMLSelectElement>(null)
  const refValor = useRef<HTMLInputElement>(null)
  const refVencimento = useRef<HTMLInputElement>(null)
  const enviandoRef = useRef(false)

  const consultaCategorias = useQuery({
    queryKey: ['dinheiro', 'categorias', espaco.id],
    queryFn: ({ signal }) =>
      fetchJson<{ categorias: CategoriaDto[]; hoje: string }>('/api/categorias', {
        signal,
        erroPadrao: 'Não foi possível carregar as categorias.',
      }),
    retry: false,
  })

  const consultaOrganizacoes = useQuery({
    queryKey: ['organizacoes', espaco.id],
    queryFn: ({ signal }) =>
      fetchJson<{ organizacoes?: OrganizacaoOpcaoDto[] }>('/api/organizacoes', {
        signal,
        erroPadrao: 'Não foi possível carregar as organizações.',
      }).then((d) => d.organizacoes ?? []),
    enabled: tipoFavorecido === 'organizacao',
    retry: false,
  })

  const consultaPessoas = useQuery({
    queryKey: ['pessoas-favorecido', espaco.id, buscaPessoa.trim()],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ situacao: 'todos', limite: '50' })
      if (buscaPessoa.trim()) params.set('busca', buscaPessoa.trim())
      return fetchJson<RespostaListaPessoasDto>(`/api/pessoas/lista?${params.toString()}`, {
        signal,
        erroPadrao: 'Não foi possível buscar pessoas.',
      }).then((d) => d.itens ?? [])
    },
    enabled: tipoFavorecido === 'pessoa',
    placeholderData: (anterior) => anterior,
    retry: false,
  })

  const categoriasDespesa = useMemo(
    () =>
      (consultaCategorias.data?.categorias ?? [])
        .filter((c) => c.ativa && c.tipo === 'despesa')
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [consultaCategorias.data?.categorias],
  )

  const organizacoesFiltradas = useMemo(() => {
    const lista = [...(consultaOrganizacoes.data ?? [])].sort((a, b) =>
      a.nome.localeCompare(b.nome, 'pt-BR'),
    )
    const termo = normalizarBusca(buscaOrganizacao)
    if (!termo) return lista
    return lista.filter((org) => normalizarBusca(org.nome).includes(termo))
  }, [consultaOrganizacoes.data, buscaOrganizacao])

  const pessoasOrdenadas = useMemo<ItemListaPessoasDto[]>(
    () => [...(consultaPessoas.data ?? [])].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [consultaPessoas.data],
  )

  const vencimento = vencimentoEditado || hojePadrao || consultaCategorias.data?.hoje || ''

  const mutacaoCriar = useMutation({
    mutationFn: (payload: PayloadCriarConta) =>
      fetchJson<{ conta: { id: string } }>('/api/contas-pagar', {
        method: 'POST',
        body: payload,
        erroPadrao: 'Não foi possível salvar a conta.',
      }),
    onSuccess: async () => {
      enviandoRef.current = false
      await aoCriada()
    },
    onError: (erro) => {
      enviandoRef.current = false
      setErros({
        geral: erro instanceof Error ? erro.message : 'Não foi possível salvar a conta.',
      })
    },
  })

  useEffect(() => {
    if (focoPendente === 0) return
    if (erros.favorecido) {
      if (tipoFavorecido === 'organizacao') refFavorecidoOrg.current?.focus()
      else if (tipoFavorecido === 'pessoa') refFavorecidoPessoa.current?.focus()
      else refFavorecidoTexto.current?.focus()
    } else if (erros.categoriaId) {
      refCategoria.current?.focus()
    } else if (erros.valor) {
      refValor.current?.focus()
    } else if (erros.vencimento) {
      refVencimento.current?.focus()
    }
  }, [erros, focoPendente, tipoFavorecido])

  function enviar(evento: FormEvent) {
    evento.preventDefault()
    if (enviandoRef.current || mutacaoCriar.isPending) return

    const novosErros: ErrosNovaConta = {}
    if (tipoFavorecido === 'organizacao' && !favorecidoOrganizacaoId) {
      novosErros.favorecido = 'Escolha uma organização.'
    } else if (tipoFavorecido === 'pessoa' && !favorecidoPessoaId) {
      novosErros.favorecido = 'Escolha uma pessoa.'
    } else if (tipoFavorecido === 'texto' && !favorecidoTexto.trim()) {
      novosErros.favorecido = 'Informe o nome do favorecido.'
    }

    if (!categoriaId) {
      novosErros.categoriaId = 'Escolha uma categoria de despesa.'
    }

    const valorCentavos = interpretarValorReaisParaCentavos(valorTexto)
    if (
      valorCentavos === null ||
      valorCentavos <= 0 ||
      valorCentavos > LIMITE_MAX_VALOR_CONTA_PAGAR_CENTAVOS
    ) {
      novosErros.valor = 'Informe um valor positivo.'
    }

    if (!ehDataIsoValida(vencimento)) {
      novosErros.vencimento = 'Informe uma data de vencimento válida.'
    }

    if (Object.keys(novosErros).length > 0) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    enviandoRef.current = true

    const payload: PayloadCriarConta = {
      categoriaId,
      valorCentavos: valorCentavos!,
      vencimento,
      recorrente,
      ...(descricao.trim() ? { descricao: descricao.trim() } : {}),
      ...(tipoFavorecido === 'organizacao'
        ? { favorecidoOrganizacaoId }
        : tipoFavorecido === 'pessoa'
          ? { favorecidoPessoaId }
          : { favorecidoTexto: favorecidoTexto.trim() }),
    }

    mutacaoCriar.mutate(payload)
  }

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form onSubmit={enviar} noValidate aria-label="Nova conta a pagar" className="flex min-w-0 flex-col gap-4">
          <h2 className="text-lg font-semibold">Nova conta a pagar</h2>

          {erros.geral ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
            >
              {erros.geral}
            </p>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="conta-descricao">Descrição</Label>
            <Input
              id="conta-descricao"
              value={descricao}
              maxLength={LIMITE_DESCRICAO_CONTA_PAGAR}
              placeholder="Ex.: Aluguel da sede, Federação"
              onChange={(e) => setDescricao(e.target.value)}
            />
          </div>

          <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
            <legend className="px-1 text-sm font-medium">Favorecido</legend>
            <div className="flex flex-wrap gap-2">
              {TIPOS_FAVORECIDO_CONTA.map((tipo) => (
                <label
                  key={tipo}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-input px-3 py-2 text-sm"
                >
                  <input
                    type="radio"
                    name="tipo-favorecido"
                    value={tipo}
                    checked={tipoFavorecido === tipo}
                    onChange={() => {
                      setTipoFavorecido(tipo)
                      setErros((prev) => ({ ...prev, favorecido: undefined }))
                    }}
                  />
                  <span>{ROTULOS_TIPO_FAVORECIDO_CONTA[tipo]}</span>
                </label>
              ))}
            </div>

            {tipoFavorecido === 'organizacao' ? (
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="conta-busca-organizacao">Buscar organização</Label>
                  <Input
                    id="conta-busca-organizacao"
                    type="search"
                    value={buscaOrganizacao}
                    placeholder="Digite o nome da organização"
                    onChange={(e) => setBuscaOrganizacao(e.target.value)}
                  />
                </div>
                {consultaOrganizacoes.isPending ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    Carregando organizações...
                  </p>
                ) : consultaOrganizacoes.isError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                    <span>Não foi possível carregar as organizações.</span>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => void consultaOrganizacoes.refetch()}
                    >
                      Tentar de novo
                    </Button>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor="conta-favorecido-organizacao">Selecionar organização</Label>
                    <select
                      ref={refFavorecidoOrg}
                      id="conta-favorecido-organizacao"
                      className={CLASSE_SELECT}
                      value={favorecidoOrganizacaoId}
                      aria-invalid={Boolean(erros.favorecido)}
                      aria-describedby={erros.favorecido ? 'erro-conta-favorecido' : undefined}
                      onChange={(e) => {
                        setFavorecidoOrganizacaoId(e.target.value)
                        setErros((prev) => ({ ...prev, favorecido: undefined }))
                      }}
                    >
                      <option value="">Escolha uma organização</option>
                      {organizacoesFiltradas.map((org) => (
                        <option key={org.id} value={org.id}>
                          {org.nome}
                        </option>
                      ))}
                    </select>
                    {organizacoesFiltradas.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Nenhuma organização encontrada para essa busca.
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            ) : tipoFavorecido === 'pessoa' ? (
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="conta-busca-pessoa">Buscar pessoa</Label>
                  <Input
                    id="conta-busca-pessoa"
                    type="search"
                    value={buscaPessoa}
                    placeholder="Digite o nome da pessoa"
                    onChange={(e) => setBuscaPessoa(e.target.value)}
                  />
                </div>
                {consultaPessoas.isPending ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    Buscando pessoas...
                  </p>
                ) : consultaPessoas.isError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                    <span>Não foi possível buscar pessoas.</span>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => void consultaPessoas.refetch()}
                    >
                      Tentar de novo
                    </Button>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor="conta-favorecido-pessoa">Selecionar pessoa</Label>
                    <select
                      ref={refFavorecidoPessoa}
                      id="conta-favorecido-pessoa"
                      className={CLASSE_SELECT}
                      value={favorecidoPessoaId}
                      aria-invalid={Boolean(erros.favorecido)}
                      aria-describedby={erros.favorecido ? 'erro-conta-favorecido' : undefined}
                      onChange={(e) => {
                        setFavorecidoPessoaId(e.target.value)
                        setErros((prev) => ({ ...prev, favorecido: undefined }))
                      }}
                    >
                      <option value="">Escolha uma pessoa</option>
                      {pessoasOrdenadas.map((pessoa) => (
                        <option key={pessoa.id} value={pessoa.id}>
                          {pessoa.nome}
                        </option>
                      ))}
                    </select>
                    {pessoasOrdenadas.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Nenhuma pessoa encontrada para essa busca.
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="conta-favorecido-texto">Nome do favorecido</Label>
                <Input
                  ref={refFavorecidoTexto}
                  id="conta-favorecido-texto"
                  value={favorecidoTexto}
                  maxLength={LIMITE_FAVORECIDO_TEXTO_CONTA_PAGAR}
                  placeholder="Ex.: Locador da sede"
                  aria-invalid={Boolean(erros.favorecido)}
                  aria-describedby={erros.favorecido ? 'erro-conta-favorecido' : undefined}
                  onChange={(e) => {
                    setFavorecidoTexto(e.target.value)
                    setErros((prev) => ({ ...prev, favorecido: undefined }))
                  }}
                />
              </div>
            )}

            {erros.favorecido ? (
              <p id="erro-conta-favorecido" role="alert" className="text-sm text-destructive">
                {erros.favorecido}
              </p>
            ) : null}
          </fieldset>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="conta-categoria">Categoria</Label>
            {consultaCategorias.isPending ? (
              <p role="status" className="text-sm text-muted-foreground">
                Carregando categorias...
              </p>
            ) : consultaCategorias.isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                <span>Não foi possível carregar as categorias.</span>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void consultaCategorias.refetch()}
                >
                  Tentar de novo
                </Button>
              </div>
            ) : (
              <select
                ref={refCategoria}
                id="conta-categoria"
                className={CLASSE_SELECT}
                value={categoriaId}
                aria-invalid={Boolean(erros.categoriaId)}
                aria-describedby={erros.categoriaId ? 'erro-conta-categoria' : undefined}
                onChange={(e) => {
                  setCategoriaId(e.target.value)
                  setErros((prev) => ({ ...prev, categoriaId: undefined }))
                }}
              >
                <option value="">Escolha uma categoria de despesa</option>
                {categoriasDespesa.map((categoria) => (
                  <option key={categoria.id} value={categoria.id}>
                    {categoria.nome}
                  </option>
                ))}
              </select>
            )}
            {erros.categoriaId ? (
              <p id="erro-conta-categoria" role="alert" className="text-sm text-destructive">
                {erros.categoriaId}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="conta-valor">Valor (R$)</Label>
              <Input
                ref={refValor}
                id="conta-valor"
                inputMode="decimal"
                value={valorTexto}
                placeholder="Ex.: 1500,00"
                aria-invalid={Boolean(erros.valor)}
                aria-describedby={erros.valor ? 'erro-conta-valor' : undefined}
                onChange={(e) => {
                  setValorTexto(e.target.value)
                  setErros((prev) => ({ ...prev, valor: undefined }))
                }}
              />
              {erros.valor ? (
                <p id="erro-conta-valor" role="alert" className="text-sm text-destructive">
                  {erros.valor}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="conta-vencimento">Vencimento</Label>
              <Input
                ref={refVencimento}
                id="conta-vencimento"
                type="date"
                value={vencimento}
                aria-invalid={Boolean(erros.vencimento)}
                aria-describedby={erros.vencimento ? 'erro-conta-vencimento' : undefined}
                onChange={(e) => {
                  setVencimentoEditado(e.target.value)
                  setErros((prev) => ({ ...prev, vencimento: undefined }))
                }}
              />
              {erros.vencimento ? (
                <p id="erro-conta-vencimento" role="alert" className="text-sm text-destructive">
                  {erros.vencimento}
                </p>
              ) : null}
            </div>
          </div>

          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              id="conta-recorrente"
              type="checkbox"
              checked={recorrente}
              onChange={(e) => setRecorrente(e.target.checked)}
            />
            <span>Conta recorrente (repetir todo mês)</span>
          </label>

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className="min-h-11"
              disabled={mutacaoCriar.isPending || consultaCategorias.isPending || consultaCategorias.isError}
            >
              {mutacaoCriar.isPending ? 'Salvando...' : 'Salvar conta'}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={aoCancelar}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function FormularioPagamentoConta({
  conta,
  hojePadrao,
  aoPago,
  aoCancelar,
}: {
  conta: ContaPagarDto
  hojePadrao: string
  aoPago: () => void | Promise<void>
  aoCancelar: () => void
}) {
  const [valorTexto, setValorTexto] = useState(() => formatarCentavosParaInputReais(conta.valorCentavos))
  const [forma, setForma] = useState<FormaRecebimento>('pix')
  const [dataPagamento, setDataPagamento] = useState(hojePadrao)
  const [erros, setErros] = useState<ErrosPagamento>({})
  const [focoPendente, setFocoPendente] = useState(0)

  const refValor = useRef<HTMLInputElement>(null)
  const refData = useRef<HTMLInputElement>(null)
  const enviandoRef = useRef(false)

  const mutacaoPagar = useMutation({
    mutationFn: (payload: { valorCentavos: number; forma: FormaRecebimento; pagoEm: string }) =>
      fetchJson<{ pagamento: { id: string } }>(
        `/api/contas-pagar/${encodeURIComponent(conta.id)}/pagamentos`,
        {
          method: 'POST',
          body: payload,
          erroPadrao: 'Não foi possível registrar o pagamento.',
        },
      ),
    onSuccess: async () => {
      enviandoRef.current = false
      await aoPago()
    },
    onError: (erro) => {
      enviandoRef.current = false
      setErros({
        geral: erro instanceof Error ? erro.message : 'Não foi possível registrar o pagamento.',
      })
    },
  })

  useEffect(() => {
    if (focoPendente === 0) return
    if (erros.valor) refValor.current?.focus()
    else if (erros.data) refData.current?.focus()
  }, [erros, focoPendente])

  function enviar(evento: FormEvent) {
    evento.preventDefault()
    if (enviandoRef.current || mutacaoPagar.isPending) return

    const novosErros: ErrosPagamento = {}
    const valorCentavos = interpretarValorReaisParaCentavos(valorTexto)
    if (
      valorCentavos === null ||
      valorCentavos <= 0 ||
      valorCentavos > LIMITE_MAX_VALOR_CONTA_PAGAR_CENTAVOS
    ) {
      novosErros.valor = 'Informe um valor positivo.'
    }

    const pagoEm = montarPagoEmIso(dataPagamento)
    if (!pagoEm) {
      novosErros.data = 'Informe uma data válida.'
    }

    if (Object.keys(novosErros).length > 0) {
      setErros(novosErros)
      setFocoPendente((n) => n + 1)
      return
    }

    setErros({})
    enviandoRef.current = true
    mutacaoPagar.mutate({
      valorCentavos: valorCentavos!,
      forma,
      pagoEm: pagoEm!,
    })
  }

  const sufixo = conta.id

  return (
    <form
      onSubmit={enviar}
      noValidate
      aria-label={`Registrar pagamento de ${obterRotuloContaPagar(conta)}`}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-background p-3"
    >
      {erros.geral ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive wrap-anywhere"
        >
          {erros.geral}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={`pagamento-valor-${sufixo}`}>Valor pago (R$)</Label>
          <Input
            ref={refValor}
            id={`pagamento-valor-${sufixo}`}
            inputMode="decimal"
            value={valorTexto}
            aria-invalid={Boolean(erros.valor)}
            aria-describedby={erros.valor ? `erro-pagamento-valor-${sufixo}` : undefined}
            onChange={(e) => {
              setValorTexto(e.target.value)
              setErros((prev) => ({ ...prev, valor: undefined, geral: undefined }))
            }}
          />
          {erros.valor ? (
            <p id={`erro-pagamento-valor-${sufixo}`} role="alert" className="text-xs text-destructive">
              {erros.valor}
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={`pagamento-forma-${sufixo}`}>Forma de pagamento</Label>
          <select
            id={`pagamento-forma-${sufixo}`}
            className={CLASSE_SELECT}
            value={forma}
            onChange={(e) => setForma(e.target.value as FormaRecebimento)}
          >
            {FORMAS_RECEBIMENTO.map((opcao) => (
              <option key={opcao} value={opcao}>
                {ROTULOS_FORMA_RECEBIMENTO[opcao]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={`pagamento-data-${sufixo}`}>Data do pagamento</Label>
          <Input
            ref={refData}
            id={`pagamento-data-${sufixo}`}
            type="date"
            value={dataPagamento}
            aria-invalid={Boolean(erros.data)}
            aria-describedby={erros.data ? `erro-pagamento-data-${sufixo}` : undefined}
            onChange={(e) => {
              setDataPagamento(e.target.value)
              setErros((prev) => ({ ...prev, data: undefined, geral: undefined }))
            }}
          />
          {erros.data ? (
            <p id={`erro-pagamento-data-${sufixo}`} role="alert" className="text-xs text-destructive">
              {erros.data}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={mutacaoPagar.isPending}>
          {mutacaoPagar.isPending ? 'Registrando...' : 'Confirmar pagamento'}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={aoCancelar}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function ItemContaPagar({
  conta,
  hoje,
  fuso,
  pagandoAberta,
  alterandoRecorrencia,
  aoAlternarPagamento,
  aoPago,
  aoDesativarRecorrencia,
}: {
  conta: ContaPagarDto
  hoje: string
  fuso: string
  pagandoAberta: boolean
  alterandoRecorrencia: boolean
  aoAlternarPagamento: () => void
  aoPago: () => void | Promise<void>
  aoDesativarRecorrencia: () => void
}) {
  const titulo = obterRotuloContaPagar(conta)
  const prazo = classificarVencimentoConta(conta, hoje)
  const podeDesativarRecorrencia =
    conta.recorrente && conta.recorrenciaOrigemId === null && conta.situacao !== 'cancelada'

  const classeCartao = prazo.vencida
    ? 'min-w-0 border-destructive/50 bg-destructive/5 wrap-anywhere'
    : 'min-w-0 wrap-anywhere'

  return (
    <Card className={classeCartao}>
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 className="text-base font-semibold text-foreground wrap-anywhere">{titulo}</h3>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {conta.favorecidoNome} · {conta.categoriaNome}
            </p>
          </div>
          <span className="shrink-0 text-base font-semibold text-foreground">
            {formatarMoedaCentavos(conta.valorCentavos)}
          </span>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">
            Vencimento: {formatarDataIsoBr(conta.vencimento)}
          </span>

          {prazo.vencida ? (
            <span className="inline-flex items-center gap-1 rounded bg-destructive/15 px-2 py-0.5 font-medium text-destructive">
              <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
              {prazo.rotuloPrazo}
            </span>
          ) : prazo.venceHoje || prazo.venceAmanha ? (
            <span className="inline-flex items-center rounded border border-warning/50 bg-warning/15 px-2 py-0.5 font-medium text-foreground">
              {prazo.rotuloPrazo}
            </span>
          ) : conta.situacao === 'paga' ? (
            <span className="inline-flex items-center gap-1 rounded bg-success/15 px-2 py-0.5 font-medium text-success">
              <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />
              Paga
            </span>
          ) : (
            <span className="rounded bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
              {prazo.rotuloPrazo}
            </span>
          )}

          {conta.recorrente ? (
            <span className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
              <Repeat aria-hidden="true" className="size-3.5 shrink-0" />
              Recorrente
            </span>
          ) : null}
        </div>

        {conta.situacao === 'paga' && conta.pagamento ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Pago em {formatarDataPagamentoNoFuso(conta.pagamento.pagoEm, fuso)} ·{' '}
            {ROTULOS_FORMA_RECEBIMENTO[conta.pagamento.forma]} ·{' '}
            {formatarMoedaCentavos(conta.pagamento.valorCentavos)}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {conta.situacao === 'aberta' ? (
            <Button
              type="button"
              variant={pagandoAberta ? 'outline' : 'default'}
              className="min-h-11"
              aria-expanded={pagandoAberta}
              aria-label={`Marcar como paga: ${titulo}`}
              onClick={aoAlternarPagamento}
            >
              Marcar como paga
            </Button>
          ) : null}

          {podeDesativarRecorrencia ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={alterandoRecorrencia}
              aria-label={`Desativar recorrência de ${titulo}`}
              onClick={aoDesativarRecorrencia}
            >
              Desativar recorrência
            </Button>
          ) : null}
        </div>

        {conta.situacao === 'aberta' && pagandoAberta ? (
          <FormularioPagamentoConta
            conta={conta}
            hojePadrao={hoje}
            aoPago={aoPago}
            aoCancelar={aoAlternarPagamento}
          />
        ) : null}
      </CardContent>
    </Card>
  )
}

export default function TelaContasPagar({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const [escopo, setEscopo] = useState<EscopoListaContasPagar>('proximos_30_dias')
  const [pagina, setPagina] = useState(0)
  const [formularioAberto, setFormularioAberto] = useState(false)
  const [contaPagandoId, setContaPagandoId] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState('')
  const [erroAcao, setErroAcao] = useState('')

  const chaveContas = ['dinheiro', 'contas-pagar', espaco.id] as const

  const consulta = useQuery({
    queryKey: [...chaveContas, escopo, pagina],
    queryFn: ({ signal }) =>
      fetchJson<ListaContasPagarDto>(
        `/api/contas-pagar?escopo=${encodeURIComponent(escopo)}&pagina=${pagina}`,
        {
          signal,
          erroPadrao: 'Não foi possível carregar as contas a pagar.',
        },
      ),
    retry: false,
  })

  const mutacaoRecorrencia = useMutation({
    mutationFn: (contaId: string) =>
      fetchJson<{ id: string }>(`/api/contas-pagar/${encodeURIComponent(contaId)}/recorrencia`, {
        method: 'PATCH',
        body: { recorrente: false },
        erroPadrao: 'Não foi possível desativar a recorrência.',
      }),
    onSuccess: async () => {
      setErroAcao('')
      setMensagemStatus('Recorrência desativada.')
      await queryClient.invalidateQueries({ queryKey: chaveContas })
    },
    onError: (erro) => {
      setMensagemStatus('')
      setErroAcao(
        erro instanceof Error ? erro.message : 'Não foi possível desativar a recorrência.',
      )
    },
  })

  async function atualizarAposMutacao(mensagem: string) {
    setErroAcao('')
    setMensagemStatus(mensagem)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: chaveContas }),
      queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
    ])
  }

  const hoje = consulta.data?.hoje ?? ''
  const ate = consulta.data?.ate ?? ''
  const fuso = consulta.data?.fuso ?? 'America/Sao_Paulo'
  const contas = useMemo(() => consulta.data?.contas ?? [], [consulta.data?.contas])

  const vencidas = useMemo(
    () => (escopo === 'proximos_30_dias' ? contas.filter((c) => contaEstaVencida(c, hoje)) : []),
    [contas, escopo, hoje],
  )
  const proximas = useMemo(
    () => (escopo === 'proximos_30_dias' ? contas.filter((c) => !contaEstaVencida(c, hoje)) : []),
    [contas, escopo, hoje],
  )

  return (
    <section className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold">Contas a pagar</h1>
          {escopo === 'proximos_30_dias' && ate ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Vencidas em destaque e contas até {formatarDataIsoBr(ate)}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          className="min-h-11"
          aria-expanded={formularioAberto}
          onClick={() => {
            setFormularioAberto((aberto) => !aberto)
            setMensagemStatus('')
            setErroAcao('')
          }}
        >
          <Plus aria-hidden="true" className="size-4" />
          Nova conta
        </Button>
      </div>

      <div role="group" aria-label="Filtro de contas a pagar" className="flex flex-wrap gap-2">
        {ESCOPOS_LISTA_CONTAS_PAGAR.map((opcao) => (
          <Button
            key={opcao}
            type="button"
            variant={escopo === opcao ? 'default' : 'outline'}
            className="min-h-11"
            aria-pressed={escopo === opcao}
            onClick={() => {
              setEscopo(opcao)
              setPagina(0)
              setContaPagandoId(null)
            }}
          >
            {ROTULOS_ESCOPO_CONTAS_PAGAR[opcao]}
          </Button>
        ))}
      </div>

      {mensagemStatus ? (
        <p
          role="status"
          className="rounded-md border border-success/40 bg-success/10 p-3 text-sm text-foreground wrap-anywhere"
        >
          {mensagemStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
        >
          {erroAcao}
        </p>
      ) : null}

      {formularioAberto ? (
        <FormularioNovaConta
          espaco={espaco}
          hojePadrao={hoje}
          aoCriada={async () => {
            setFormularioAberto(false)
            await atualizarAposMutacao('Conta salva.')
          }}
          aoCancelar={() => setFormularioAberto(false)}
        />
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando contas a pagar">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card className="min-w-0">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">Não foi possível carregar as contas a pagar</h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Ocorreu um problema ao falar com o servidor.'}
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
          </CardContent>
        </Card>
      ) : contas.length === 0 ? (
        <Card className="min-w-0">
          <CardContent className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-muted-foreground">
              {escopo === 'proximos_30_dias'
                ? 'Nenhuma conta vencida ou a vencer nos próximos 30 dias.'
                : escopo === 'pagas'
                  ? 'Nenhuma conta paga registrada.'
                  : 'Nenhuma conta a pagar cadastrada.'}
            </p>
            {escopo !== 'pagas' && !formularioAberto ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setFormularioAberto(true)}
                >
                  Cadastrar conta
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : escopo === 'proximos_30_dias' ? (
        <div className="flex min-w-0 flex-col gap-5">
          {vencidas.length > 0 ? (
            <section aria-label="Contas vencidas" className="flex min-w-0 flex-col gap-3">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-destructive">
                <AlertTriangle aria-hidden="true" className="size-5 shrink-0" />
                Vencidas ({vencidas.length.toLocaleString('pt-BR')})
              </h2>
              <ul className="flex min-w-0 flex-col gap-3">
                {vencidas.map((conta) => (
                  <li key={conta.id} className="min-w-0">
                    <ItemContaPagar
                      conta={conta}
                      hoje={hoje}
                      fuso={fuso}
                      pagandoAberta={contaPagandoId === conta.id}
                      alterandoRecorrencia={mutacaoRecorrencia.isPending}
                      aoAlternarPagamento={() =>
                        setContaPagandoId((atual) => (atual === conta.id ? null : conta.id))
                      }
                      aoPago={async () => {
                        setContaPagandoId(null)
                        await atualizarAposMutacao('Pagamento registrado.')
                      }}
                      aoDesativarRecorrencia={() => mutacaoRecorrencia.mutate(conta.id)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {proximas.length > 0 ? (
            <section aria-label="A vencer nos próximos 30 dias" className="flex min-w-0 flex-col gap-3">
              <h2 className="text-lg font-semibold">
                A vencer nos próximos 30 dias ({proximas.length.toLocaleString('pt-BR')})
              </h2>
              <ul className="flex min-w-0 flex-col gap-3">
                {proximas.map((conta) => (
                  <li key={conta.id} className="min-w-0">
                    <ItemContaPagar
                      conta={conta}
                      hoje={hoje}
                      fuso={fuso}
                      pagandoAberta={contaPagandoId === conta.id}
                      alterandoRecorrencia={mutacaoRecorrencia.isPending}
                      aoAlternarPagamento={() =>
                        setContaPagandoId((atual) => (atual === conta.id ? null : conta.id))
                      }
                      aoPago={async () => {
                        setContaPagandoId(null)
                        await atualizarAposMutacao('Pagamento registrado.')
                      }}
                      aoDesativarRecorrencia={() => mutacaoRecorrencia.mutate(conta.id)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : (
        <section aria-label="Lista de contas" className="flex min-w-0 flex-col gap-3">
          <ul className="flex min-w-0 flex-col gap-3">
            {contas.map((conta) => (
              <li key={conta.id} className="min-w-0">
                <ItemContaPagar
                  conta={conta}
                  hoje={hoje}
                  fuso={fuso}
                  pagandoAberta={contaPagandoId === conta.id}
                  alterandoRecorrencia={mutacaoRecorrencia.isPending}
                  aoAlternarPagamento={() =>
                    setContaPagandoId((atual) => (atual === conta.id ? null : conta.id))
                  }
                  aoPago={async () => {
                    setContaPagandoId(null)
                    await atualizarAposMutacao('Pagamento registrado.')
                  }}
                  aoDesativarRecorrencia={() => mutacaoRecorrencia.mutate(conta.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {!consulta.isPending && !consulta.isError && (pagina > 0 || consulta.data?.proximaPagina !== null) ? (
        <div className="flex flex-wrap gap-2">
          {pagina > 0 ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setPagina((atual) => Math.max(0, atual - 1))}
            >
              Anterior
            </Button>
          ) : null}
          {consulta.data?.proximaPagina !== null && consulta.data?.proximaPagina !== undefined ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setPagina(consulta.data!.proximaPagina!)}
            >
              Próxima
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
