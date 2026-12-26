import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { Search, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { GrupoListadoDto } from '@/lib/grupos'
import { flexaoGenero } from '@/lib/implantacao'
import type { LocalDto } from '@/lib/locais'
import type { NivelDto } from '@/lib/niveis'
import {
  analisarSearchClientes,
  construirQueryListaPessoas,
  IDADE_MAXIMA_FILTRO,
  IDADE_MINIMA_FILTRO,
  LIMITE_BUSCA_PESSOAS,
  temFiltroAtivoClientes,
  type FiltrosUrlClientes,
  type ItemListaPessoasDto,
  type RespostaListaPessoasDto,
  type SituacaoListaPessoas,
} from '@/lib/pessoas-busca'
import type { FiltrosSegmento } from '@/lib/segmentos'
import type { EspacoUsuario } from './espacos-api'
import { ListasSalvas } from './listas-salvas'
import { useBloco } from './use-bloco'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: { message?: string; details?: Record<string, string[]> }
}

const ATRASO_DEBOUNCE_BUSCA_MS = 250

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const detalhe = corpo.error?.details ? Object.values(corpo.error.details).flat()[0] : undefined
    return detalhe || corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarPessoasApi(
  queryString: string,
  signal?: AbortSignal,
): Promise<RespostaListaPessoasDto> {
  const url = queryString ? `/api/pessoas/lista?${queryString}` : '/api/pessoas/lista'
  const resposta = await fetch(url, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'))
  }
  return (await resposta.json()) as RespostaListaPessoasDto
}

async function listarGruposApi(signal?: AbortSignal): Promise<GrupoListadoDto[]> {
  const resposta = await fetch('/api/grupos', { credentials: 'same-origin', signal })
  if (!resposta.ok) return []
  const dados = (await resposta.json()) as { grupos?: GrupoListadoDto[] }
  return dados.grupos ?? []
}

async function listarLocaisApi(signal?: AbortSignal): Promise<LocalDto[]> {
  const resposta = await fetch('/api/locais', { credentials: 'same-origin', signal })
  if (!resposta.ok) return []
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

async function listarNiveisApi(signal?: AbortSignal): Promise<NivelDto[]> {
  const resposta = await fetch('/api/niveis', { credentials: 'same-origin', signal })
  if (!resposta.ok) return []
  const dados = (await resposta.json()) as { niveis?: NivelDto[] }
  return dados.niveis ?? []
}

function limparSearchParaUrl(filtros: FiltrosUrlClientes): Record<string, unknown> {
  const proximo: Record<string, unknown> = {}
  if (filtros.busca?.trim()) proximo.busca = filtros.busca.trim()
  if (filtros.grupo) proximo.grupo = filtros.grupo
  if (filtros.local) proximo.local = filtros.local
  if (filtros.situacao && filtros.situacao !== 'todos') proximo.situacao = filtros.situacao
  if (filtros.idadeMin !== undefined) proximo.idadeMin = filtros.idadeMin
  if (filtros.idadeMax !== undefined) proximo.idadeMax = filtros.idadeMax
  if (filtros.nivel) proximo.nivel = filtros.nivel
  if (filtros.pagina && filtros.pagina > 1) proximo.pagina = filtros.pagina
  return proximo
}

function interpretarIdadeCampo(valor: string): number | undefined {
  const limpo = valor.trim()
  if (!limpo) return undefined
  const numero = Number(limpo)
  if (!Number.isInteger(numero) || numero < IDADE_MINIMA_FILTRO || numero > IDADE_MAXIMA_FILTRO) {
    return undefined
  }
  return numero
}

function formatarTelefoneCurto(telefone: string): string {
  const digitos = telefone.replace(/\D/g, '')
  if (digitos.startsWith('55') && digitos.length === 13) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 9)}-${digitos.slice(9)}`
  }
  if (digitos.startsWith('55') && digitos.length === 12) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 8)}-${digitos.slice(8)}`
  }
  return telefone
}

function CartaoPessoaLista({
  item,
  rotuloResponsavel,
  mostrarNivel,
}: {
  item: ItemListaPessoasDto
  rotuloResponsavel: string
  mostrarNivel: boolean
}) {
  const nivelAtual = mostrarNivel ? (item.extras.nivel ?? null) : null
  const idadeTexto =
    item.idade !== null ? (item.idade === 1 ? '1 ano' : `${item.idade} anos`) : null

  return (
    <li className="min-w-0">
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-2 py-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <Link
                to="/clientes/$id"
                params={{ id: item.id }}
                className="inline-flex min-h-11 items-center text-base font-semibold leading-snug text-foreground underline-offset-4 hover:underline wrap-anywhere"
              >
                {item.nome}
              </Link>
              {idadeTexto || item.telefone ? (
                <p className="mt-0.5 text-sm text-muted-foreground wrap-anywhere">
                  {[idadeTexto, item.telefone ? formatarTelefoneCurto(item.telefone) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              ) : null}
            </div>
            <span
              className={
                item.ativo
                  ? 'inline-flex shrink-0 items-center rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-medium text-primary'
                  : 'inline-flex shrink-0 items-center rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground'
              }
            >
              {item.ativo ? 'Ativo' : 'Inativo'}
            </span>
          </div>

          {nivelAtual ? (
            <div className="flex min-w-0 items-center gap-2 text-sm text-foreground">
              {nivelAtual.cor ? (
                <span
                  aria-hidden="true"
                  className="inline-block size-3 shrink-0 rounded-full border border-border"
                  style={{ backgroundColor: nivelAtual.cor }}
                />
              ) : null}
              <span className="min-w-0 wrap-anywhere">{nivelAtual.nome}</span>
            </div>
          ) : null}

          {item.vinculosAtivos.length > 0 ? (
            <div className="flex min-w-0 flex-wrap gap-1.5">
              {item.vinculosAtivos.map((vinculo) => (
                <span
                  key={vinculo.id}
                  className="inline-flex max-w-full items-center rounded-md bg-secondary px-2 py-1 text-xs text-secondary-foreground wrap-anywhere"
                >
                  {vinculo.grupoNome} ({vinculo.localNome})
                </span>
              ))}
            </div>
          ) : null}

          {item.responsaveis.length > 0 ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {rotuloResponsavel}: {item.responsaveis.map((r) => r.nome).join(', ')}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </li>
  )
}

export default function TelaClientes({ espaco }: { espaco: EspacoUsuario }) {
  const navigate = useNavigate()
  const { ligado } = useBloco(espaco)
  const { t, dicionario } = useTermos(espaco)

  const agendaLigada = ligado('agenda')
  const niveisLigado = ligado('niveis')

  const searchBruto = useRouterState({
    select: (estado) => (estado.location.search ?? {}) as Record<string, unknown>,
  })

  const filtros = useMemo(() => {
    const analisados = analisarSearchClientes(searchBruto)
    return {
      ...analisados,
      grupo: agendaLigada ? analisados.grupo : undefined,
      local: agendaLigada ? analisados.local : undefined,
      nivel: niveisLigado ? analisados.nivel : undefined,
    }
  }, [searchBruto, agendaLigada, niveisLigado])

  const buscaUrl = filtros.busca ?? ''
  const idadeMinUrl = filtros.idadeMin !== undefined ? String(filtros.idadeMin) : ''
  const idadeMaxUrl = filtros.idadeMax !== undefined ? String(filtros.idadeMax) : ''

  const [buscaRascunho, setBuscaRascunho] = useState<{ base: string; valor: string } | null>(null)
  const [idadeMinRascunho, setIdadeMinRascunho] = useState<{ base: string; valor: string } | null>(null)
  const [idadeMaxRascunho, setIdadeMaxRascunho] = useState<{ base: string; valor: string } | null>(null)

  const buscaTexto =
    buscaRascunho && buscaRascunho.base === buscaUrl ? buscaRascunho.valor : buscaUrl
  const idadeMinTexto =
    idadeMinRascunho && idadeMinRascunho.base === idadeMinUrl ? idadeMinRascunho.valor : idadeMinUrl
  const idadeMaxTexto =
    idadeMaxRascunho && idadeMaxRascunho.base === idadeMaxUrl ? idadeMaxRascunho.valor : idadeMaxUrl

  function atualizarUrl(proximo: FiltrosUrlClientes) {
    void navigate({
      to: '/clientes',
      search: limparSearchParaUrl(proximo),
      replace: true,
    })
  }

  useEffect(() => {
    const limpa = buscaTexto.trim().slice(0, LIMITE_BUSCA_PESSOAS)
    if (limpa === buscaUrl) return
    const temporizador = setTimeout(() => {
      void navigate({
        to: '/clientes',
        search: limparSearchParaUrl({
          ...filtros,
          busca: limpa || undefined,
          pagina: undefined,
        }),
        replace: true,
      })
    }, ATRASO_DEBOUNCE_BUSCA_MS)
    return () => clearTimeout(temporizador)
  }, [buscaTexto, buscaUrl, filtros, navigate])

  const idadeMinInterpretada = interpretarIdadeCampo(idadeMinTexto)
  const idadeMaxInterpretada = interpretarIdadeCampo(idadeMaxTexto)
  const faixaIdadeInvertida =
    idadeMinInterpretada !== undefined &&
    idadeMaxInterpretada !== undefined &&
    idadeMinInterpretada > idadeMaxInterpretada

  useEffect(() => {
    if (faixaIdadeInvertida) return
    if (idadeMinInterpretada === filtros.idadeMin && idadeMaxInterpretada === filtros.idadeMax) {
      return
    }
    const temporizador = setTimeout(() => {
      void navigate({
        to: '/clientes',
        search: limparSearchParaUrl({
          ...filtros,
          idadeMin: idadeMinInterpretada,
          idadeMax: idadeMaxInterpretada,
          pagina: undefined,
        }),
        replace: true,
      })
    }, ATRASO_DEBOUNCE_BUSCA_MS)
    return () => clearTimeout(temporizador)
  }, [faixaIdadeInvertida, idadeMinInterpretada, idadeMaxInterpretada, filtros, navigate])

  const queryString = useMemo(() => construirQueryListaPessoas(filtros).toString(), [filtros])

  const consultaLista = useQuery({
    queryKey: ['clientes-lista', espaco.id, queryString],
    queryFn: ({ signal }) => listarPessoasApi(queryString, signal),
    placeholderData: keepPreviousData,
  })

  const consultaGrupos = useQuery({
    queryKey: ['grupos-opcoes-filtro', espaco.id],
    queryFn: ({ signal }) => listarGruposApi(signal),
    enabled: agendaLigada,
    staleTime: 60_000,
  })

  const consultaLocais = useQuery({
    queryKey: ['locais-opcoes-filtro', espaco.id],
    queryFn: ({ signal }) => listarLocaisApi(signal),
    enabled: agendaLigada,
    staleTime: 60_000,
  })

  const consultaNiveis = useQuery({
    queryKey: ['niveis-opcoes-filtro', espaco.id],
    queryFn: ({ signal }) => listarNiveisApi(signal),
    enabled: niveisLigado,
    staleTime: 60_000,
  })

  function aoSubmeterBusca(evento: FormEvent) {
    evento.preventDefault()
    const limpa = buscaTexto.trim().slice(0, LIMITE_BUSCA_PESSOAS)
    atualizarUrl({
      ...filtros,
      busca: limpa || undefined,
      pagina: undefined,
    })
  }

  function limparFiltros() {
    setBuscaRascunho(null)
    setIdadeMinRascunho(null)
    setIdadeMaxRascunho(null)
    atualizarUrl({})
  }

  // Abrir uma lista salva troca todos os filtros da tela pelos dela (PES.10).
  function abrirLista(filtrosDaLista: FiltrosSegmento) {
    setBuscaRascunho(null)
    setIdadeMinRascunho(null)
    setIdadeMaxRascunho(null)
    atualizarUrl(analisarSearchClientes(filtrosDaLista))
  }

  const filtrosParaLista = useMemo(
    () => limparSearchParaUrl({ ...filtros, busca: undefined, pagina: undefined }) as FiltrosSegmento,
    [filtros],
  )

  const titulo = t('cliente', { plural: true, maiuscula: true })
  const termoCliente = t('cliente')
  const termoClientePlural = t('cliente', { plural: true })
  const rotuloGrupo = t('grupo', { maiuscula: true })
  const rotuloLocal = t('local', { maiuscula: true })
  const rotuloNivel = t('nivel', { maiuscula: true })
  const rotuloResponsavel = t('contato_relacionado', { maiuscula: true })
  const filtroAtivo = temFiltroAtivoClientes(filtros)

  const mensagemVazioComFiltro = `${flexaoGenero(t, 'cliente', 'Nenhum', 'Nenhuma')} ${termoCliente} ${flexaoGenero(t, 'cliente', 'encontrado', 'encontrada')} com esses filtros`
  const mensagemVazioSemFiltro = `${flexaoGenero(t, 'cliente', 'Nenhum', 'Nenhuma')} ${termoCliente} ${flexaoGenero(t, 'cliente', 'cadastrado', 'cadastrada')} ainda.`

  const dados = consultaLista.data
  const itens = dados?.itens ?? []
  const total = dados?.total ?? 0
  const paginaAtual = dados?.pagina ?? filtros.pagina ?? 1
  const totalPaginas = dados?.totalPaginas ?? 0
  const inicioFaixa = total === 0 ? 0 : (paginaAtual - 1) * (dados?.limite ?? 50) + 1
  const fimFaixa = total === 0 ? 0 : inicioFaixa + itens.length - 1

  const textoContagem =
    total === 1
      ? `1 ${termoCliente}`
      : total > itens.length && itens.length > 0
        ? `${total} ${termoClientePlural} (mostrando ${inicioFaixa} a ${fimFaixa})`
        : `${total} ${termoClientePlural}`

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        <Link to="/clientes/novo" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">
          {dicionario.cliente.genero === 'f' ? 'Nova' : 'Novo'} {t('cliente')}
        </Link>
        {dados ? (
          <p role="status" className="text-sm font-medium text-muted-foreground wrap-anywhere">
            {textoContagem}
          </p>
        ) : null}
      </div>

      <ListasSalvas
        espaco={espaco}
        filtros={filtrosParaLista}
        temBusca={Boolean(buscaTexto.trim())}
        filtrosInvalidos={faixaIdadeInvertida}
        aoAbrir={abrirLista}
      />

      <Card>
        <CardContent className="flex min-w-0 flex-col gap-3 py-4">
          <form onSubmit={aoSubmeterBusca} className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="busca-clientes">
              Buscar por nome ou {t('contato_relacionado')}
            </Label>
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  id="busca-clientes"
                  type="search"
                  value={buscaTexto}
                  maxLength={LIMITE_BUSCA_PESSOAS}
                  onChange={(e) => setBuscaRascunho({ base: buscaUrl, valor: e.target.value })}
                  placeholder={`Nome ou ${t('contato_relacionado')}`}
                  className="min-h-11 pl-9"
                />
              </div>
              {buscaTexto ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0"
                  aria-label="Limpar busca"
                  onClick={() => {
                    setBuscaRascunho(null)
                    atualizarUrl({ ...filtros, busca: undefined, pagina: undefined })
                  }}
                >
                  <X aria-hidden="true" className="size-4" />
                </Button>
              ) : null}
            </div>
          </form>

          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="filtro-situacao">Situação</Label>
              <select
                id="filtro-situacao"
                value={filtros.situacao ?? 'todos'}
                onChange={(e) => {
                  const valor = e.target.value as SituacaoListaPessoas
                  atualizarUrl({
                    ...filtros,
                    situacao: valor === 'todos' ? undefined : valor,
                    pagina: undefined,
                  })
                }}
                className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="todos">Todos</option>
                <option value="ativos">Ativos</option>
                <option value="inativos">Inativos</option>
              </select>
            </div>

            {agendaLigada ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="filtro-grupo">{rotuloGrupo}</Label>
                <select
                  id="filtro-grupo"
                  value={filtros.grupo ?? ''}
                  onChange={(e) =>
                    atualizarUrl({
                      ...filtros,
                      grupo: e.target.value || undefined,
                      pagina: undefined,
                    })
                  }
                  className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">
                    {flexaoGenero(t, 'grupo', 'Todos', 'Todas')}
                  </option>
                  {(consultaGrupos.data ?? []).map((grupo) => (
                    <option key={grupo.id} value={grupo.id}>
                      {grupo.nome}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {agendaLigada ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="filtro-local">{rotuloLocal}</Label>
                <select
                  id="filtro-local"
                  value={filtros.local ?? ''}
                  onChange={(e) =>
                    atualizarUrl({
                      ...filtros,
                      local: e.target.value || undefined,
                      pagina: undefined,
                    })
                  }
                  className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">
                    {flexaoGenero(t, 'local', 'Todos', 'Todas')}
                  </option>
                  {(consultaLocais.data ?? []).map((local) => (
                    <option key={local.id} value={local.id}>
                      {local.nome}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {niveisLigado ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="filtro-nivel">{rotuloNivel}</Label>
                <select
                  id="filtro-nivel"
                  value={filtros.nivel ?? ''}
                  onChange={(e) =>
                    atualizarUrl({
                      ...filtros,
                      nivel: e.target.value || undefined,
                      pagina: undefined,
                    })
                  }
                  className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">
                    {flexaoGenero(t, 'nivel', 'Todos', 'Todas')}
                  </option>
                  {(consultaNiveis.data ?? []).map((nivel) => (
                    <option key={nivel.id} value={nivel.id}>
                      {nivel.nome}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          <div className="grid min-w-0 grid-cols-2 gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="filtro-idade-min">Idade mínima</Label>
              <Input
                id="filtro-idade-min"
                type="number"
                inputMode="numeric"
                min={IDADE_MINIMA_FILTRO}
                max={IDADE_MAXIMA_FILTRO}
                value={idadeMinTexto}
                onChange={(e) => setIdadeMinRascunho({ base: idadeMinUrl, valor: e.target.value })}
                placeholder="Ex.: 6"
                className="min-h-11"
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="filtro-idade-max">Idade máxima</Label>
              <Input
                id="filtro-idade-max"
                type="number"
                inputMode="numeric"
                min={IDADE_MINIMA_FILTRO}
                max={IDADE_MAXIMA_FILTRO}
                value={idadeMaxTexto}
                onChange={(e) => setIdadeMaxRascunho({ base: idadeMaxUrl, valor: e.target.value })}
                placeholder="Ex.: 9"
                className="min-h-11"
              />
            </div>
          </div>

          {faixaIdadeInvertida ? (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              A idade mínima não pode ser maior que a idade máxima.
            </p>
          ) : null}

          {filtroAtivo ? (
            <div className="flex min-w-0 justify-end">
              <Button type="button" variant="outline" className="min-h-11" onClick={limparFiltros}>
                Limpar filtros
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {consultaLista.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${termoClientePlural}`}>
          <CardContent className="flex flex-col gap-3 py-6">
            <div className="h-5 w-44 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consultaLista.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 py-6">
            <p className="font-medium text-foreground wrap-anywhere">
              Não foi possível carregar {t('cliente', { plural: true, artigo: true })}.
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consultaLista.error instanceof Error
                ? consultaLista.error.message
                : 'Ocorreu um erro ao falar com o servidor.'}
            </p>
            <div>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => void consultaLista.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : itens.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-3 py-6">
            <p className="text-base font-medium text-foreground wrap-anywhere">
              {filtroAtivo ? mensagemVazioComFiltro : mensagemVazioSemFiltro}
            </p>
            {filtroAtivo ? (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={limparFiltros}>
                  Limpar filtros
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <>
          <ul
            aria-label={`Lista de ${termoClientePlural}`}
            className="flex min-w-0 flex-col gap-2"
          >
            {itens.map((item) => (
              <CartaoPessoaLista
                key={item.id}
                item={item}
                rotuloResponsavel={rotuloResponsavel}
                mostrarNivel={niveisLigado}
              />
            ))}
          </ul>

          {totalPaginas > 1 ? (
            <nav
              aria-label="Paginação"
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 pt-2"
            >
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={paginaAtual <= 1 || consultaLista.isFetching}
                onClick={() =>
                  atualizarUrl({
                    ...filtros,
                    pagina: paginaAtual - 1 > 1 ? paginaAtual - 1 : undefined,
                  })
                }
              >
                Anterior
              </Button>
              <span className="text-sm text-muted-foreground">
                Página {paginaAtual} de {totalPaginas}
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={paginaAtual >= totalPaginas || consultaLista.isFetching}
                onClick={() =>
                  atualizarUrl({
                    ...filtros,
                    pagina: paginaAtual + 1,
                  })
                }
              >
                Próxima
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </div>
  )
}
