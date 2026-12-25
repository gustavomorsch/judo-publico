import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  formatarDataHoraDocumentos,
  ROTULO_CURTO_TIPO_TERMO,
  type LinkAceiteGeradoDto,
  type SituacaoAceitesRespostaDto,
} from '@/lib/documentos'
import { flexaoGenero } from '@/lib/implantacao'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

interface ErroApiDocumentos {
  error?: {
    message?: string
  }
}

async function lerErroDocumentos(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroApiDocumentos
    if (corpo.error?.message) return corpo.error.message
  } catch {
    // Mantém a mensagem padrão.
  }
  return padrao
}

export async function carregarSituacaoTermosApi(
  pessoaId: string,
  signal?: AbortSignal,
): Promise<SituacaoAceitesRespostaDto> {
  const resposta = await fetch(`/api/documentos/pessoas/${encodeURIComponent(pessoaId)}/situacao`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerErroDocumentos(resposta, 'Não foi possível carregar os termos.'))
  }
  const corpo = (await resposta.json()) as Partial<SituacaoAceitesRespostaDto>
  return {
    termos: Array.isArray(corpo.termos) ? corpo.termos : [],
    fuso: typeof corpo.fuso === 'string' && corpo.fuso ? corpo.fuso : 'America/Sao_Paulo',
  }
}

export async function gerarLinkAceiteApi(entrada: {
  criancaId: string
  responsavelId?: string
  escopo?: 'pessoa' | 'familia'
  termoId?: string
}): Promise<LinkAceiteGeradoDto> {
  const resposta = await fetch('/api/documentos/links-aceite', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new Error(await lerErroDocumentos(resposta, 'Não foi possível gerar o link de aceite.'))
  }
  const corpo = (await resposta.json()) as { link?: LinkAceiteGeradoDto }
  if (!corpo.link) {
    throw new Error('Não foi possível gerar o link de aceite.')
  }
  return corpo.link
}

function resolverUrlCompleta(caminho: string): string {
  if (/^https?:\/\//i.test(caminho)) return caminho
  if (typeof window === 'undefined' || !window.location?.origin) return caminho
  return `${window.location.origin}${caminho}`
}

export function PainelLinkAceiteGerado({ link }: { link: LinkAceiteGeradoDto }) {
  const [copiado, setCopiado] = useState<'nao' | 'sim' | 'erro'>('nao')
  const urlCompleta = resolverUrlCompleta(link.url)

  async function copiarLink() {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        setCopiado('erro')
        return
      }
      await navigator.clipboard.writeText(urlCompleta)
      setCopiado('sim')
    } catch {
      setCopiado('erro')
    }
  }

  return (
    <div
      role="status"
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-muted/40 p-3 wrap-anywhere"
    >
      {link.linkWhatsApp ? (
        <>
          <p className="text-sm font-medium text-foreground">
            Link pronto para {link.responsavel.nome}
          </p>
          <p className="text-xs text-muted-foreground break-all">{link.mensagem}</p>
          <div className="flex flex-wrap gap-2">
            <a
              href={link.linkWhatsApp}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Abrir WhatsApp para ${link.responsavel.nome}`}
              className="inline-flex min-h-11 max-w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Abrir no WhatsApp
            </a>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void copiarLink()}
            >
              {copiado === 'sim' ? 'Link copiado' : 'Copiar link'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm font-medium text-foreground">
            {link.responsavel.nome} está sem telefone cadastrado. Copie o link abaixo para enviar:
          </p>
          <p className="rounded bg-background px-2.5 py-2 font-mono text-xs break-all text-foreground">
            {urlCompleta}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11" onClick={() => void copiarLink()}>
              {copiado === 'sim' ? 'Link copiado' : 'Copiar link'}
            </Button>
          </div>
        </>
      )}
      {copiado === 'erro' ? (
        <p className="text-xs text-muted-foreground">
          Não foi possível copiar automaticamente. Selecione o link acima para copiar.
        </p>
      ) : null}
    </div>
  )
}

export function SecaoTermos({
  espaco,
  pessoaId,
  temResponsavel,
}: {
  espaco: EspacoUsuario
  pessoaId: string
  temResponsavel: boolean
}) {
  const { pode } = usePapel(espaco)
  const { t } = useTermos(espaco)
  const podeEnviarLink = pode('dono')
  const [linkGerado, setLinkGerado] = useState<LinkAceiteGeradoDto | null>(null)

  const consulta = useQuery({
    queryKey: ['documentos-situacao', espaco.id, pessoaId],
    queryFn: ({ signal }) => carregarSituacaoTermosApi(pessoaId, signal),
    retry: false,
  })

  const gerar = useMutation({
    mutationFn: () => gerarLinkAceiteApi({ criancaId: pessoaId, escopo: 'pessoa' }),
    onSuccess: (dados) => {
      setLinkGerado(dados)
    },
  })

  const termos = consulta.data?.termos ?? []
  const fuso = consulta.data?.fuso ?? 'America/Sao_Paulo'
  const temPendente = termos.some((termo) => termo.pendente)

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <h2 className="text-lg font-semibold">Termos</h2>

        {consulta.isPending ? (
          <div
            aria-busy="true"
            aria-label="Carregando termos"
            className="h-20 w-full animate-pulse rounded bg-muted"
          />
        ) : consulta.isError ? (
          <div role="alert" className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar os termos.'}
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
        ) : termos.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhum termo obrigatório cadastrado neste espaço.
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <ul aria-label="Situação dos termos" className="flex min-w-0 flex-col divide-y divide-border">
              {termos.map((termo) => {
                const rotuloCurto = ROTULO_CURTO_TIPO_TERMO[termo.tipo]
                return (
                  <li key={termo.termoId} className="flex min-w-0 flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
                    <span className="text-sm font-medium text-foreground wrap-anywhere">
                      {termo.titulo}
                    </span>
                    {termo.pendente ? (
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-sm font-medium text-warning wrap-anywhere">
                          {rotuloCurto}: pendente
                        </span>
                        {termo.versaoAceita !== null && termo.aceitoEm ? (
                          <span className="text-xs text-muted-foreground wrap-anywhere">
                            Aceitou a versão {termo.versaoAceita} em{' '}
                            {formatarDataHoraDocumentos(termo.aceitoEm, fuso)} (versão atual:{' '}
                            {termo.versaoAtual})
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-sm text-success wrap-anywhere">
                        {rotuloCurto}: aceito
                        {termo.aceitoEm ? ` em ${formatarDataHoraDocumentos(termo.aceitoEm, fuso)}` : ''}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>

            {temPendente && podeEnviarLink ? (
              temResponsavel ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <div>
                    <Button
                      type="button"
                      className="min-h-11"
                      disabled={gerar.isPending}
                      onClick={() => gerar.mutate()}
                    >
                      {gerar.isPending ? 'Gerando link...' : 'Enviar link'}
                    </Button>
                  </div>
                  {gerar.isError ? (
                    <div role="alert" className="flex min-w-0 flex-col gap-2">
                      <p className="text-sm text-destructive wrap-anywhere">
                        {gerar.error instanceof Error
                          ? gerar.error.message
                          : 'Não foi possível gerar o link de aceite.'}
                      </p>
                    </div>
                  ) : null}
                  {linkGerado ? <PainelLinkAceiteGerado link={linkGerado} /> : null}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Cadastre {flexaoGenero(t, 'contato_relacionado', 'um', 'uma')} {t('contato_relacionado')} para enviar o link de aceite.
                </p>
              )
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
