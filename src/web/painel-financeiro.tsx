import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, TrendingDown, TrendingUp } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { adicionarMesesIso, ehMesIsoValido, formatarMesAnoExtenso } from '@/lib/dinheiro'
import {
  calcularLarguraBarraPercentual,
  classificarSituacaoCaixa,
  formatarComparacaoMesAnterior,
  formatarParentesesMesAnterior,
  formatarResumoCaixaPainel,
  formatarValorPainelOuNaoInformado,
  painelFinanceiroEstaVazio,
  rotuloSituacaoCaixa,
  type RespostaPainelFinanceiroDto,
  type SituacaoCaixaPainel,
} from '@/lib/painel-financeiro'
import { SecaoCartoesIndicador } from './cartoes-indicador'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface CorpoErroApi {
  error?: {
    code?: string
    message?: string
  }
}

class ErroApiPainelFinanceiro extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function consultarPainelFinanceiroApi(
  periodo: string | undefined,
  signal?: AbortSignal,
): Promise<RespostaPainelFinanceiroDto> {
  const query = periodo ? `?periodo=${encodeURIComponent(periodo)}` : ''
  let resposta: Response
  try {
    resposta = await fetch(`/api/painel/financeiro${query}`, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroApiPainelFinanceiro('Sem conexão com a internet. Tente novamente.', 0, 'OFFLINE')
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as CorpoErroApi
    throw new ErroApiPainelFinanceiro(
      corpo.error?.message ?? 'Não foi possível carregar o painel financeiro.',
      resposta.status,
      corpo.error?.code,
    )
  }

  return (await resposta.json()) as RespostaPainelFinanceiroDto
}

function classeCorSituacao(situacao: SituacaoCaixaPainel): string {
  if (situacao === 'azul') return 'text-success'
  if (situacao === 'vermelho') return 'text-destructive'
  return 'text-foreground'
}

function classeBadgeSituacao(situacao: SituacaoCaixaPainel): string {
  if (situacao === 'azul') return 'border-success/30 bg-success/10 text-success'
  if (situacao === 'vermelho') return 'border-destructive/30 bg-destructive/10 text-destructive'
  return 'border-border bg-muted text-muted-foreground'
}

function formatarContagem(quantidade: number, singular: string, plural: string): string {
  return quantidade === 1 ? `1 ${singular}` : `${quantidade} ${plural}`
}

export default function TelaPainelFinanceiro({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [periodoSelecionado, setPeriodoSelecionado] = useState<string | undefined>(undefined)

  const consulta = useQuery({
    queryKey: ['painel-financeiro', espaco.id, periodoSelecionado ?? 'atual'],
    queryFn: ({ signal }) => consultarPainelFinanceiroApi(periodoSelecionado, signal),
    retry: false,
  })

  const termoCobrancaSingular = t('cobranca', { plural: false })
  const termoCobrancasPlural = t('cobranca', { plural: true })
  const termoCobrancasTitulo = t('cobranca', { plural: true, maiuscula: true })

  const periodoExibido = consulta.data?.periodo ?? periodoSelecionado

  function trocarMes(delta: number) {
    if (!periodoExibido || !ehMesIsoValido(periodoExibido)) return
    const proximo = adicionarMesesIso(periodoExibido, delta)
    if (proximo < '1970-01' || proximo > '2100-12') return
    setPeriodoSelecionado(proximo)
  }

  if (consulta.isPending) {
    return (
      <section aria-busy="true" aria-label="Carregando painel financeiro" className="flex min-w-0 flex-col gap-4">
        <div className="h-8 w-52 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-12 w-full animate-pulse rounded bg-muted" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="h-28 w-full animate-pulse rounded-lg bg-muted" />
          <div className="h-28 w-full animate-pulse rounded-lg bg-muted" />
          <div className="h-28 w-full animate-pulse rounded-lg bg-muted" />
        </div>
        <div className="h-36 w-full animate-pulse rounded-lg bg-muted" />
        <div className="h-44 w-full animate-pulse rounded-lg bg-muted" />
      </section>
    )
  }

  if (consulta.isError) {
    const mensagem =
      consulta.error instanceof Error
        ? consulta.error.message
        : 'Ocorreu um erro ao carregar o painel financeiro.'
    return (
      <Card className="min-w-0">
        <CardContent role="alert" className="flex min-w-0 flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível carregar o painel financeiro</h1>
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
  const { atual, anterior, periodo, mesAnterior, despesasPorCategoria } = dados
  const ehMesAtual = periodo === dados.hoje.slice(0, 7)
  const situacaoAtual = classificarSituacaoCaixa(atual.resultadoCentavos)
  const situacaoFechamento = classificarSituacaoCaixa(atual.previstoFimMes.fechamentoPrevistoCentavos)
  const vazio = painelFinanceiroEstaVazio(dados)

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex min-w-0 flex-col gap-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">Painel financeiro</h1>
            <p className="text-sm text-muted-foreground">
              Visão de caixa: o que entrou, o que saiu e o que ainda vence no mês.
            </p>
          </div>
          {!vazio ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium ${classeBadgeSituacao(situacaoAtual)}`}
            >
              {situacaoAtual === 'azul' ? (
                <TrendingUp className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : situacaoAtual === 'vermelho' ? (
                <TrendingDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : null}
              <span>{rotuloSituacaoCaixa(situacaoAtual)}</span>
            </span>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-card p-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 min-w-11 shrink-0 px-0"
              aria-label="Mês anterior"
              onClick={() => trocarMes(-1)}
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </Button>
            <div className="min-w-0 px-1">
              <p className="text-base font-semibold wrap-anywhere">{formatarMesAnoExtenso(periodo)}</p>
              <p className="text-xs text-muted-foreground">
                Comparado com {formatarMesAnoExtenso(mesAnterior)}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 min-w-11 shrink-0 px-0"
              aria-label="Próximo mês"
              onClick={() => trocarMes(1)}
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="painel-financeiro-mes" className="text-xs text-muted-foreground">
              Escolher mês
            </Label>
            <Input
              id="painel-financeiro-mes"
              type="month"
              min="1970-01"
              max="2100-12"
              value={periodo}
              className="min-h-11 w-full max-w-full sm:w-44"
              onChange={(evento) => {
                const valor = evento.target.value
                if (ehMesIsoValido(valor)) {
                  setPeriodoSelecionado(valor)
                }
              }}
            />
          </div>
        </div>
      </header>

      {ehMesAtual ? <SecaoCartoesIndicador espaco={espaco} painel="financeiro" /> : null}

      {vazio ? (
        <Card className="min-w-0">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
            <h2 className="text-lg font-semibold">Nenhuma movimentação financeira neste mês</h2>
            <p className="text-sm text-muted-foreground">
              Quando houver recebimentos, contas pagas, lançamentos avulsos ou vencimentos em{' '}
              {formatarMesAnoExtenso(periodo)}, os números aparecem aqui.
            </p>
            {anterior.entradasCentavos > 0 || anterior.saidasCentavos > 0 ? (
              <p className="text-sm text-muted-foreground">
                {formatarComparacaoMesAnterior({
                  rotulo: 'Resultado',
                  valorCentavos: atual.resultadoCentavos,
                  mesAtual: periodo,
                  mesAnterior,
                  valorAnteriorCentavos: anterior.resultadoCentavos,
                })}
              </p>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-3">
              <Link
                to="/cobrancas"
                className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-primary underline underline-offset-4"
              >
                Ver {termoCobrancasPlural}
              </Link>
              <Link
                to="/contas"
                className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-primary underline underline-offset-4"
              >
                Ver contas a pagar
              </Link>
              <Link
                to="/configuracoes/categorias"
                className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-primary underline underline-offset-4"
              >
                Registrar lançamento
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <section aria-labelledby="titulo-resumo-caixa" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-resumo-caixa" className="text-lg font-semibold">
              Caixa do mês
            </h2>

            <Card className="min-w-0 border-primary/20 bg-secondary/40">
              <CardContent className="pt-5 pb-5">
                <p className="text-base font-semibold wrap-anywhere">
                  {formatarResumoCaixaPainel(atual)}
                </p>
              </CardContent>
            </Card>

            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-1.5 pt-5 pb-5">
                  <p className="text-sm font-medium text-muted-foreground">Entrou</p>
                  <p className="text-lg font-semibold text-success wrap-anywhere">
                    {formatarComparacaoMesAnterior({
                      rotulo: 'Entrou',
                      valorCentavos: atual.entradasCentavos,
                      mesAtual: periodo,
                      mesAnterior,
                      valorAnteriorCentavos: anterior.entradasCentavos,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {termoCobrancasTitulo}: {formatarValorPainelOuNaoInformado(atual.recebimentosCentavos)} · Outras receitas:{' '}
                    {formatarValorPainelOuNaoInformado(atual.lancamentosReceitaCentavos)}
                  </p>
                </CardContent>
              </Card>

              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-1.5 pt-5 pb-5">
                  <p className="text-sm font-medium text-muted-foreground">Saiu</p>
                  <p className="text-lg font-semibold text-foreground wrap-anywhere">
                    {formatarComparacaoMesAnterior({
                      rotulo: 'Saiu',
                      valorCentavos: atual.saidasCentavos,
                      mesAtual: periodo,
                      mesAnterior,
                      valorAnteriorCentavos: anterior.saidasCentavos,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    Contas pagas: {formatarValorPainelOuNaoInformado(atual.pagamentosContasCentavos)} · Outras despesas:{' '}
                    {formatarValorPainelOuNaoInformado(atual.lancamentosDespesaCentavos)}
                  </p>
                </CardContent>
              </Card>

              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-1.5 pt-5 pb-5">
                  <p className="text-sm font-medium text-muted-foreground">Resultado</p>
                  <p className={`text-lg font-semibold wrap-anywhere ${classeCorSituacao(situacaoAtual)}`}>
                    {formatarComparacaoMesAnterior({
                      rotulo: 'Resultado',
                      valorCentavos: atual.resultadoCentavos,
                      mesAtual: periodo,
                      mesAnterior,
                      valorAnteriorCentavos: anterior.resultadoCentavos,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {situacaoAtual === 'azul'
                      ? 'Entrou mais do que saiu no mês.'
                      : situacaoAtual === 'vermelho'
                        ? 'Saiu mais do que entrou no mês.'
                        : 'Entradas e saídas empatadas no mês.'}
                  </p>
                </CardContent>
              </Card>
            </div>
          </section>

          <section aria-labelledby="titulo-previsto-fim-mes" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-previsto-fim-mes" className="text-lg font-semibold">
              Previsto até o fim do mês
            </h2>

            <Card className="min-w-0">
              <CardContent className="flex min-w-0 flex-col gap-4 pt-5 pb-5">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                    <p className="text-sm font-medium text-muted-foreground">
                      {termoCobrancasTitulo} a vencer
                    </p>
                    <p className="text-base font-semibold text-success wrap-anywhere">
                      {formatarComparacaoMesAnterior({
                        rotulo: `${termoCobrancasTitulo} a vencer`,
                        valorCentavos: atual.previstoFimMes.aReceberCentavos,
                        mesAtual: periodo,
                        mesAnterior,
                        valorAnteriorCentavos: anterior.previstoFimMes.aReceberCentavos,
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatarContagem(
                        atual.previstoFimMes.quantidadeCobrancasAVencer,
                        termoCobrancaSingular,
                        termoCobrancasPlural,
                      )}
                    </p>
                  </div>

                  <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                    <p className="text-sm font-medium text-muted-foreground">Contas a pagar abertas</p>
                    <p className="text-base font-semibold text-warning wrap-anywhere">
                      {formatarComparacaoMesAnterior({
                        rotulo: 'Contas a pagar abertas',
                        valorCentavos: atual.previstoFimMes.aPagarCentavos,
                        mesAtual: periodo,
                        mesAnterior,
                        valorAnteriorCentavos: anterior.previstoFimMes.aPagarCentavos,
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatarContagem(
                        atual.previstoFimMes.quantidadeContasAPagar,
                        'conta aberta',
                        'contas abertas',
                      )}
                    </p>
                  </div>

                  <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                    <p className="text-sm font-medium text-muted-foreground">Fechamento previsto</p>
                    <p className={`text-base font-semibold wrap-anywhere ${classeCorSituacao(situacaoFechamento)}`}>
                      {formatarComparacaoMesAnterior({
                        rotulo: 'Fechamento previsto',
                        valorCentavos: atual.previstoFimMes.fechamentoPrevistoCentavos,
                        mesAtual: periodo,
                        mesAnterior,
                        valorAnteriorCentavos: anterior.previstoFimMes.fechamentoPrevistoCentavos,
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Resultado somado ao que ainda vence menos as contas abertas do mês.
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="titulo-em-aberto" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-em-aberto" className="text-lg font-semibold">
              Em aberto
            </h2>

            <Card className="min-w-0">
              <CardContent className="flex min-w-0 flex-col gap-4 pt-5 pb-5">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                    <p className="text-sm font-medium text-muted-foreground">
                      {termoCobrancasTitulo} em aberto no mês
                    </p>
                    <p className="text-base font-semibold wrap-anywhere">
                      {formatarComparacaoMesAnterior({
                        rotulo: 'Em aberto',
                        valorCentavos: atual.emAberto.cobrancasCentavos,
                        mesAtual: periodo,
                        mesAnterior,
                        valorAnteriorCentavos: anterior.emAberto.cobrancasCentavos,
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatarContagem(
                        atual.emAberto.quantidadeCobrancas,
                        termoCobrancaSingular,
                        termoCobrancasPlural,
                      )}
                    </p>
                  </div>

                  <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                    <p className="text-sm font-medium text-muted-foreground">Em atraso no mês</p>
                    <p
                      className={`text-base font-semibold wrap-anywhere ${atual.emAberto.emAtrasoCentavos > 0 ? 'text-destructive' : 'text-foreground'}`}
                    >
                      {formatarComparacaoMesAnterior({
                        rotulo: 'Em atraso',
                        valorCentavos: atual.emAberto.emAtrasoCentavos,
                        mesAtual: periodo,
                        mesAnterior,
                        valorAnteriorCentavos: anterior.emAberto.emAtrasoCentavos,
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatarContagem(
                        atual.emAberto.quantidadeEmAtraso,
                        `${termoCobrancaSingular} vencida`,
                        `${termoCobrancasPlural} vencidas`,
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex min-w-0 flex-wrap gap-4 text-sm">
                  <Link
                    to="/cobrancas"
                    className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
                  >
                    Ver {termoCobrancasPlural}
                  </Link>
                  <Link
                    to="/cobrancas/atrasos"
                    className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
                  >
                    Ver atrasos e acordos
                  </Link>
                  <Link
                    to="/contas"
                    className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
                  >
                    Ver contas a pagar
                  </Link>
                </div>
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="titulo-despesas-categoria" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-despesas-categoria" className="text-lg font-semibold">
              Despesas por categoria
            </h2>

            <Card className="min-w-0">
              <CardContent className="pt-5 pb-5">
                {despesasPorCategoria.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nenhuma despesa paga ou lançada neste mês.
                  </p>
                ) : (
                  <ol className="flex min-w-0 flex-col gap-4">
                    {despesasPorCategoria.map((item) => {
                      const largura = calcularLarguraBarraPercentual(item.percentual)
                      return (
                        <li key={item.categoriaId} className="flex min-w-0 flex-col gap-1.5">
                          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-sm">
                            <span className="font-medium wrap-anywhere">{item.categoriaNome}</span>
                            <span className="text-foreground wrap-anywhere">
                              <span className="font-semibold">
                                {formatarValorPainelOuNaoInformado(item.valorCentavos)}
                              </span>{' '}
                              <span className="text-muted-foreground">({item.percentual}%)</span>{' '}
                              <span className="text-xs text-muted-foreground">
                                {formatarParentesesMesAnterior(
                                  periodo,
                                  mesAnterior,
                                  item.valorMesAnteriorCentavos,
                                )}
                              </span>
                            </span>
                          </div>
                          <div
                            className="h-3 w-full overflow-hidden rounded-full bg-muted"
                            aria-hidden="true"
                          >
                            <div
                              className={`h-full rounded-full bg-primary transition-[width] ${largura > 0 ? 'min-w-1' : ''}`}
                              style={{ width: `${largura}%` }}
                            />
                          </div>
                        </li>
                      )
                    })}
                  </ol>
                )}
              </CardContent>
            </Card>
          </section>
        </>
      )}
    </div>
  )
}
