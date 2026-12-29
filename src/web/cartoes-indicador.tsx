import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatarDataIsoBr } from '@/lib/dinheiro'
import {
  avaliarComparacaoCartaoIndicador,
  formatarLinhaComoEsta,
  formatarValorCartaoIndicador,
  type CartaoIndicadorDto,
  type EstadoComparacaoCartao,
  type RespostaCartoesIndicadorDto,
} from '@/lib/indicadores-explicados'
import { ROTULOS_SITUACAO_META, type SituacaoMeta } from '@/lib/metas'
import type { PainelCartoesIndicador } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'

const TEMPO_LIMITE_TOQUE_MS = 3000

async function consultarCartoesIndicadorApi(
  painel: PainelCartoesIndicador,
  signal?: AbortSignal,
): Promise<RespostaCartoesIndicadorDto> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/painel/cartoes?painel=${encodeURIComponent(painel)}`, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new Error('Sem conexão com a internet. Tente novamente.')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new Error(
      corpo.error?.message ?? 'Não foi possível carregar os indicadores explicados.',
    )
  }

  return (await resposta.json()) as RespostaCartoesIndicadorDto
}

async function registrarToqueAcaoApi(indicadorId: string): Promise<void> {
  const controlador = new AbortController()
  const temporizador = setTimeout(() => controlador.abort(), TEMPO_LIMITE_TOQUE_MS)
  try {
    await fetch('/api/painel/cartoes/toques', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      signal: controlador.signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ indicadorId }),
    })
  } finally {
    clearTimeout(temporizador)
  }
}

function classeBadgeComparacao(estado: EstadoComparacaoCartao): string {
  if (estado === 'melhorou') return 'border-success/30 bg-success/10 text-success'
  if (estado === 'piorou') return 'border-destructive/30 bg-destructive/10 text-destructive'
  if (estado === 'em_andamento') return 'border-warning/40 bg-warning/15 text-warning'
  return 'border-border bg-muted text-muted-foreground'
}

function classeBadgeSituacaoMeta(situacao: SituacaoMeta): string {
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

function textoBadgeMeta(meta: NonNullable<CartaoIndicadorDto['meta']>): string {
  const rotulo = ROTULOS_SITUACAO_META[meta.situacao]
  const prefixo = meta.situacao === 'atingida' ? rotulo : `Meta: ${rotulo}`
  return `${prefixo} (até ${formatarDataIsoBr(meta.fim)})`
}

function CartaoExplicadoDetalhe({
  cartao,
  mesAtual,
  navegandoAcao,
  aoAcionarProximaAcao,
  aoFechar,
}: {
  cartao: CartaoIndicadorDto
  mesAtual: string
  navegandoAcao: boolean
  aoAcionarProximaAcao: (cartao: CartaoIndicadorDto) => void
  aoFechar: () => void
}) {
  const refTitulo = useRef<HTMLHeadingElement>(null)
  const comparacao = avaliarComparacaoCartaoIndicador(cartao, mesAtual)
  const linhaComoEsta = formatarLinhaComoEsta(cartao, mesAtual)

  useEffect(() => {
    refTitulo.current?.focus()
  }, [cartao.indicadorId])

  useEffect(() => {
    const aoTeclar = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') {
        evento.preventDefault()
        aoFechar()
      }
    }
    window.addEventListener('keydown', aoTeclar)
    return () => window.removeEventListener('keydown', aoTeclar)
  }, [aoFechar])

  return (
    <article
      id="cartao-indicador-detalhe"
      aria-labelledby="cartao-indicador-titulo"
      className="min-w-0"
    >
      <Card className="min-w-0 border-primary/30 bg-card">
        <CardContent className="flex min-w-0 flex-col gap-4 py-5">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <h3
              id="cartao-indicador-titulo"
              ref={refTitulo}
              tabIndex={-1}
              className="scroll-mt-4 text-lg font-semibold text-foreground outline-none wrap-anywhere"
            >
              {cartao.titulo}
            </h3>
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 shrink-0 gap-1.5"
              onClick={aoFechar}
            >
              <X className="h-4 w-4" aria-hidden="true" />
              <span>Fechar</span>
            </Button>
          </div>

          <div className="flex min-w-0 flex-col gap-1">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              O que é
            </h4>
            <p className="text-sm text-foreground wrap-anywhere">{cartao.oQueE}</p>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Como está
            </h4>
            <p className="text-base font-semibold text-foreground wrap-anywhere">
              {linhaComoEsta}
            </p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classeBadgeComparacao(comparacao.estado)}`}
              >
                {comparacao.rotuloCurto}
              </span>
              {cartao.meta ? (
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classeBadgeSituacaoMeta(cartao.meta.situacao)}`}
                >
                  {textoBadgeMeta(cartao.meta)}
                </span>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground wrap-anywhere">{comparacao.texto}</p>
            {!cartao.meta ? (
              <div>
                <Link
                  to="/metas"
                  className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4 wrap-anywhere"
                >
                  Definir meta
                </Link>
              </div>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              O que mexe nele
            </h4>
            <ul className="flex min-w-0 list-disc flex-col gap-1.5 pl-5 text-sm text-foreground">
              {cartao.alavancas.map((alavanca, indice) => (
                <li key={indice} className="wrap-anywhere">
                  {alavanca}
                </li>
              ))}
            </ul>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Próxima ação
            </h4>
            <div className="flex min-w-0">
              <Button
                type="button"
                className="min-h-11 max-w-full justify-between gap-2 whitespace-normal text-left"
                disabled={navegandoAcao}
                onClick={() => aoAcionarProximaAcao(cartao)}
              >
                <span className="wrap-anywhere">{cartao.proximaAcao.rotulo}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </article>
  )
}

export function SecaoCartoesIndicador({
  espaco,
  painel,
}: {
  espaco: EspacoUsuario
  painel: PainelCartoesIndicador
}) {
  const navigate = useNavigate()
  const escopoAtual = `${espaco.id}:${painel}`
  const [abertura, setAbertura] = useState<{ escopo: string; indicadorId: string } | null>(null)
  const [navegandoEscopo, setNavegandoEscopo] = useState<string | null>(null)
  const refBotaoOrigem = useRef<HTMLButtonElement | null>(null)
  const enviandoToqueEscopoRef = useRef<string | null>(null)

  const consulta = useQuery({
    queryKey: ['painel-cartoes', espaco.id, painel],
    queryFn: ({ signal }) => consultarCartoesIndicadorApi(painel, signal),
    retry: false,
  })

  const indicadorAbertoId = abertura?.escopo === escopoAtual ? abertura.indicadorId : null
  const navegandoAcao = navegandoEscopo === escopoAtual

  function alternarCartao(indicadorId: string, botao: HTMLButtonElement) {
    if (indicadorAbertoId === indicadorId) {
      setAbertura(null)
      botao.focus()
      return
    }
    refBotaoOrigem.current = botao
    setAbertura({ escopo: escopoAtual, indicadorId })
  }

  function fecharCartao() {
    setAbertura(null)
    refBotaoOrigem.current?.focus()
  }

  async function acionarProximaAcao(cartao: CartaoIndicadorDto) {
    if (enviandoToqueEscopoRef.current === escopoAtual) return
    enviandoToqueEscopoRef.current = escopoAtual
    setNavegandoEscopo(escopoAtual)
    try {
      await registrarToqueAcaoApi(cartao.indicadorId)
    } catch {
      // Se o registro falhar ou não houver internet, a navegação acontece do mesmo jeito.
    } finally {
      void navigate({ to: cartao.proximaAcao.destino })
    }
  }

  if (consulta.isPending) {
    return (
      <section
        aria-labelledby="titulo-entenda-numeros"
        aria-busy="true"
        className="flex min-w-0 flex-col gap-3"
      >
        <h2 id="titulo-entenda-numeros" className="text-lg font-semibold">
          Entenda seus números
        </h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="h-16 w-full animate-pulse rounded-lg bg-muted" />
          <div className="h-16 w-full animate-pulse rounded-lg bg-muted" />
        </div>
      </section>
    )
  }

  if (consulta.isError) {
    const mensagem =
      consulta.error instanceof Error
        ? consulta.error.message
        : 'Não foi possível carregar os indicadores explicados.'
    return (
      <section aria-labelledby="titulo-entenda-numeros" className="flex min-w-0 flex-col gap-3">
        <h2 id="titulo-entenda-numeros" className="text-lg font-semibold">
          Entenda seus números
        </h2>
        <Card className="min-w-0">
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 py-4">
            <p className="text-sm text-destructive wrap-anywhere">{mensagem}</p>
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
      </section>
    )
  }

  const dados = consulta.data
  const { cartoes, indicadoresComFalha } = dados
  const cartaoAberto = cartoes.find((item) => item.indicadorId === indicadorAbertoId) ?? null

  return (
    <section aria-labelledby="titulo-entenda-numeros" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="titulo-entenda-numeros" className="text-lg font-semibold">
          Entenda seus números
        </h2>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Números do mês atual até hoje. Toque em um indicador para ver o que significa e o próximo passo.
        </p>
      </div>

      {indicadoresComFalha.length > 0 ? (
        <div
          role="alert"
          className="flex min-w-0 flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm"
        >
          <p className="text-foreground wrap-anywhere">
            Não foi possível calcular agora:{' '}
            {indicadoresComFalha.map((item) => item.titulo).join(', ')}.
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
      ) : null}

      {cartoes.length === 0 ? (
        indicadoresComFalha.length === 0 ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Nenhum indicador explicado disponível com os recursos ativos deste espaço.
          </p>
        ) : null
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          {cartoes.map((cartao) => {
            const aberto = cartao.indicadorId === cartaoAberto?.indicadorId
            const valorTexto = formatarValorCartaoIndicador(cartao.valorAtual, cartao.unidade, {
              maiusculaSemDados: true,
            })
            return (
              <button
                key={cartao.indicadorId}
                type="button"
                aria-expanded={aberto}
                aria-controls={aberto ? 'cartao-indicador-detalhe' : undefined}
                onClick={(evento) => alternarCartao(cartao.indicadorId, evento.currentTarget)}
                className={`flex min-h-14 w-full min-w-0 items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                  aberto
                    ? 'border-primary bg-secondary/50'
                    : 'border-border bg-card hover:bg-secondary/30'
                }`}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium text-muted-foreground wrap-anywhere">
                    {cartao.titulo}
                  </span>
                  <span className="text-lg font-semibold text-foreground wrap-anywhere">
                    {valorTexto}
                  </span>
                </span>
                {aberto ? (
                  <ChevronUp className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
              </button>
            )
          })}
        </div>
      )}

      {cartaoAberto ? (
        <CartaoExplicadoDetalhe
          cartao={cartaoAberto}
          mesAtual={dados.periodo}
          navegandoAcao={navegandoAcao}
          aoAcionarProximaAcao={(cartao) => void acionarProximaAcao(cartao)}
          aoFechar={fecharCartao}
        />
      ) : null}
    </section>
  )
}
