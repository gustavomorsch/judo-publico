import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, Copy, Download, ExternalLink, MessageSquare, Printer, QrCode, RefreshCw } from 'lucide-react'
import { encode as encodeQr } from 'uqr'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  formatarIntervaloSemanaCampanha,
  montarTextoGruposCampanhaAvaliacao,
  type ResumoCampanhaAvaliacoesDto,
} from '@/lib/reputacao'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroApiCampanha {
  error?: { message?: string }
}

async function lerErroCampanha(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroApiCampanha
    return corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function consultarCampanhaApi(signal?: AbortSignal): Promise<ResumoCampanhaAvaliacoesDto> {
  const resposta = await fetch('/api/reputacao/campanha', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!resposta.ok) {
    throw new Error(
      await lerErroCampanha(resposta, 'Não foi possível carregar a campanha de avaliações.'),
    )
  }
  return (await resposta.json()) as ResumoCampanhaAvaliacoesDto
}

function formatarContagemAvaliacoes(total: number): string {
  return total === 1 ? '1 avaliação' : `${total.toLocaleString('pt-BR')} avaliações`
}

function montarDadosQrCode(valor: string): { tamanho: number; caminhos: string } {
  const matriz = encodeQr(valor, { ecc: 'M', border: 2 }).data
  const partes: string[] = []
  for (let y = 0; y < matriz.length; y += 1) {
    const linha = matriz[y]
    if (!linha) continue
    for (let x = 0; x < linha.length; x += 1) {
      if (linha[x]) {
        partes.push(`M${x} ${y}h1v1h-1z`)
      }
    }
  }
  return { tamanho: matriz.length, caminhos: partes.join('') }
}

function gerarSvgQrCodeStandalone(valor: string): string {
  const { tamanho, caminhos } = montarDadosQrCode(valor)
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${tamanho} ${tamanho}" width="512" height="512" shape-rendering="crispEdges">`,
    `<rect width="${tamanho}" height="${tamanho}" fill="#FFFFFF"/>`,
    `<path d="${caminhos}" fill="#000000"/>`,
    '</svg>',
  ].join('')
}

function QrCodeLinkGeral({
  valor,
  ariaLabel = 'QR code do link geral de avaliação',
  tamanhoClasse = 'h-auto w-full max-w-[220px]',
}: {
  valor: string
  ariaLabel?: string
  tamanhoClasse?: string
}) {
  const { tamanho, caminhos } = useMemo(() => montarDadosQrCode(valor), [valor])

  return (
    <div className="flex justify-center rounded-md border border-border bg-white p-3">
      <svg
        role="img"
        aria-label={ariaLabel}
        data-qr-valor={valor}
        viewBox={`0 0 ${tamanho} ${tamanho}`}
        className={tamanhoClasse}
        shapeRendering="crispEdges"
      >
        <rect width={tamanho} height={tamanho} fill="#FFFFFF" />
        <path d={caminhos} fill="#000000" />
      </svg>
    </div>
  )
}

const CLASSE_LINK_BOTAO_OUTLINE =
  'inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring wrap-anywhere'

export default function TelaCampanhaAvaliacoes({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [copiadoItem, setCopiadoItem] = useState<'link' | 'texto' | null>(null)
  const [erroCopia, setErroCopia] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['reputacao', 'campanha', espaco.id],
    queryFn: ({ signal }) => consultarCampanhaApi(signal),
  })

  const espacoComArtigo = t('espaco', { artigo: true })
  const clientesPlural = t('cliente', { plural: true })

  const dados = consulta.data
  const origemAtual = typeof window !== 'undefined' ? window.location.origin : ''
  const urlLinkGeral = dados?.caminhoLinkGeral ? `${origemAtual}${dados.caminhoLinkGeral}` : null
  const textoGrupos = useMemo(() => {
    if (!dados || !urlLinkGeral) return null
    return montarTextoGruposCampanhaAvaliacao({
      escolaNome: dados.escolaNome,
      urlLinkGeral,
      termoEspacoComArtigo: espacoComArtigo,
    })
  }, [dados, urlLinkGeral, espacoComArtigo])

  async function copiarConteudo(tipo: 'link' | 'texto', valor: string) {
    setErroCopia(null)
    try {
      await navigator.clipboard.writeText(valor)
      setCopiadoItem(tipo)
    } catch {
      setCopiadoItem(null)
      setErroCopia('Não foi possível copiar automaticamente. Selecione e copie o conteúdo acima.')
    }
  }

  function baixarQrCode() {
    if (!urlLinkGeral || !dados?.apelido) return
    const svg = gerarSvgQrCodeStandalone(urlLinkGeral)
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const urlObjeto = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = urlObjeto
    link.download = `qrcode-avaliacao-${dados.apelido}.svg`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(urlObjeto), 1_000)
  }

  function imprimirQrCode() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print()
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {dados && urlLinkGeral ? (
        <section
          aria-label="Cartaz do QR code para impressão"
          data-impressao-qr-campanha="true"
          className="hidden"
        >
          <h2 className="text-3xl font-bold tracking-tight text-foreground wrap-anywhere">
            {dados.escolaNome}
          </h2>
          <p className="max-w-md text-lg text-foreground wrap-anywhere">
            Avalie a sua experiência com {espacoComArtigo}. Aponte a câmera do celular para o QR code abaixo.
          </p>
          <QrCodeLinkGeral
            valor={urlLinkGeral}
            ariaLabel="QR code para impressão do link geral de avaliação"
            tamanhoClasse="h-auto w-[300px] max-w-full"
          />
          <p
            data-testid="link-impressao-qr-campanha"
            className="max-w-lg font-mono text-base text-foreground break-all"
          >
            {urlLinkGeral}
          </p>
        </section>
      ) : null}

      <div data-ocultar-impressao-qr="true" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground wrap-anywhere">
          Campanha de avaliações
        </h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Convide famílias e ex-{clientesPlural} para avaliarem a experiência aos poucos, mantendo um ritmo constante toda semana.
        </p>
      </div>

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando campanha de avaliações">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-28 w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
            >
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar a campanha de avaliações.'}
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 gap-2"
                onClick={() => void consulta.refetch()}
              >
                <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
                Tentar novamente
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : dados ? (
        <>
          {!urlLinkGeral ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Link geral ainda não configurado</CardTitle>
                <CardDescription>
                  O apelido público de {espacoComArtigo} precisa ser configurado pela equipe da Rahz.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div
                  role="status"
                  className="rounded-md border border-warning/60 bg-warning/15 p-3 text-sm text-foreground wrap-anywhere"
                >
                  Peça à Rahz para configurar o apelido de {espacoComArtigo}. Assim que o apelido estiver definido, o link geral, o QR code e o texto pronto para grupos aparecem aqui e a fila semanal de segunda-feira começa a preparar os convites.
                </div>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <QrCode className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <span>Link geral e QR code</span>
                  </CardTitle>
                  <CardDescription>
                    Use este link em grupos ou mostre o QR code em eventos e cartazes. A câmera do celular abre direto a página de avaliação.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-4">
                  <div className="flex min-w-0 flex-col gap-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Link geral
                    </p>
                    <p
                      data-testid="link-geral-campanha"
                      className="rounded-md border border-border bg-muted/50 px-3 py-2 font-mono text-sm text-foreground break-all"
                    >
                      {urlLinkGeral}
                    </p>
                    <div className="flex min-w-0 flex-wrap gap-2">
                      <Button
                        type="button"
                        className="min-h-11 gap-2"
                        onClick={() => void copiarConteudo('link', urlLinkGeral)}
                      >
                        {copiadoItem === 'link' ? (
                          <>
                            <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                            Link copiado
                          </>
                        ) : (
                          <>
                            <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                            Copiar link
                          </>
                        )}
                      </Button>
                      <a
                        href={dados.caminhoLinkGeral ?? '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={CLASSE_LINK_BOTAO_OUTLINE}
                      >
                        <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Abrir link geral</span>
                      </a>
                    </div>
                  </div>

                  <div className="flex min-w-0 flex-col gap-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      QR code
                    </p>
                    <QrCodeLinkGeral valor={urlLinkGeral} />
                    <div className="flex min-w-0 flex-wrap gap-2 print:hidden">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 max-w-full gap-2 wrap-anywhere"
                        onClick={baixarQrCode}
                      >
                        <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Baixar QR code</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 max-w-full gap-2 wrap-anywhere"
                        onClick={imprimirQrCode}
                      >
                        <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Imprimir QR code</span>
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Texto pronto para grupos</CardTitle>
                  <CardDescription>
                    Copie e cole nos grupos de WhatsApp das famílias ou em comunicados.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-3">
                  <div
                    data-testid="texto-grupos-campanha"
                    className="rounded-md border border-border bg-muted/50 p-3 text-sm whitespace-pre-line text-foreground wrap-anywhere"
                  >
                    {textoGrupos}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      className="min-h-11 gap-2"
                      onClick={() => {
                        if (textoGrupos) void copiarConteudo('texto', textoGrupos)
                      }}
                    >
                      {copiadoItem === 'texto' ? (
                        <>
                          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                          Texto copiado
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                          Copiar texto
                        </>
                      )}
                    </Button>
                  </div>
                  <div aria-live="polite" className="min-h-5 text-sm">
                    {copiadoItem === 'link' ? (
                      <span className="text-success">Link geral copiado para a área de transferência.</span>
                    ) : copiadoItem === 'texto' ? (
                      <span className="text-success">Texto pronto copiado para a área de transferência.</span>
                    ) : null}
                    {erroCopia ? (
                      <span role="alert" className="text-destructive">
                        {erroCopia}
                      </span>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            </>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <MessageSquare className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span>Ritmo semanal e fila de envio assistido</span>
              </CardTitle>
              <CardDescription>
                Espalhe os envios ao longo da semana para evitar picos e manter avaliações chegando com regularidade.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-3">
              <p className="text-sm text-foreground wrap-anywhere">
                Ritmo sugerido: até <strong>{dados.ritmoSemanalSugerido} envios por semana</strong>, espalhados em dias diferentes. Toda segunda-feira, o sistema prepara até {dados.ritmoSemanalSugerido} ex-{clientesPlural} com telefone na fila de envio assistido, da saída mais recente para a mais antiga, sem repetir ninguém.
              </p>
              <div className="flex min-w-0 flex-wrap gap-3 text-sm text-muted-foreground">
                <span>
                  Na fila agora:{' '}
                  <strong className="text-foreground">
                    {dados.filaAssistida.preparadas.toLocaleString('pt-BR')}
                  </strong>
                </span>
                <span>
                  Já enviadas:{' '}
                  <strong className="text-foreground">
                    {dados.filaAssistida.enviadas.toLocaleString('pt-BR')}
                  </strong>
                </span>
              </div>
              <div>
                <Link to="/mensagens" className={CLASSE_LINK_BOTAO_OUTLINE}>
                  Abrir mensagens a enviar
                </Link>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Avaliações pelo link geral por semana</CardTitle>
              <CardDescription>
                Total acumulado: {formatarContagemAvaliacoes(dados.totalAvaliacoesLinkGeral)}. As avaliações do link geral são anônimas e reúnem quem respondeu pela fila semanal, por grupos ou pelo QR code.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-3">
              {dados.avaliacoesPorSemana.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                  Ainda não há avaliações recebidas pelo link geral.
                </p>
              ) : (
                <ul
                  aria-label="Avaliações por semana pelo link geral"
                  className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border"
                >
                  {dados.avaliacoesPorSemana.map((semana) => (
                    <li
                      key={semana.semanaInicio}
                      className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm"
                    >
                      <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                        {formatarIntervaloSemanaCampanha(semana.semanaInicio, semana.semanaFim)}
                      </span>
                      <span className="shrink-0 font-semibold text-foreground">
                        {formatarContagemAvaliacoes(semana.total)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
      </div>
    </div>
  )
}
