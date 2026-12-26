import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatarDataHoraDocumentos } from '@/lib/documentos'
import type { RespostaListaSaidasFichaDto } from '@/lib/pesquisa-saida'
import { ROTULOS_MOTIVO_SAIDA } from '@/lib/vinculos'
import type { EspacoUsuario } from './espacos-api'

interface ErroApiRetencao {
  error?: { message?: string }
}

async function carregarRespostasSaidaApi(
  pessoaId: string,
  signal?: AbortSignal,
): Promise<RespostaListaSaidasFichaDto> {
  const resposta = await fetch(
    `/api/retencao/pessoas/${encodeURIComponent(pessoaId)}/respostas-saida`,
    { credentials: 'same-origin', signal },
  )
  if (!resposta.ok) {
    let mensagem = 'Não foi possível carregar a pesquisa de saída.'
    try {
      const corpo = (await resposta.json()) as ErroApiRetencao
      if (corpo.error?.message) mensagem = corpo.error.message
    } catch {
      // Mantém a mensagem padrão.
    }
    throw new Error(mensagem)
  }
  const corpo = (await resposta.json()) as Partial<RespostaListaSaidasFichaDto>
  return {
    fuso: typeof corpo.fuso === 'string' && corpo.fuso ? corpo.fuso : 'America/Sao_Paulo',
    respostas: Array.isArray(corpo.respostas) ? corpo.respostas : [],
  }
}

function formatarDataIso(dataIso: string): string {
  const [ano, mes, dia] = dataIso.split('-')
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : dataIso
}

// Seção da ficha restrita ao dono (RET.3): mostra tanto o motivo informado pela família
// quanto o motivo registrado pelo dono ao encerrar, sem substituir um pelo outro.
export function SecaoPesquisaSaida({
  espaco,
  pessoaId,
}: {
  espaco: EspacoUsuario
  pessoaId: string
}) {
  const consulta = useQuery({
    queryKey: ['retencao-respostas-saida', espaco.id, pessoaId],
    queryFn: ({ signal }) => carregarRespostasSaidaApi(pessoaId, signal),
    retry: false,
  })

  const fuso = consulta.data?.fuso ?? 'America/Sao_Paulo'
  const respostas = consulta.data?.respostas ?? []

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <h2 className="text-lg font-semibold">Pesquisa de saída</h2>

        {consulta.isPending ? (
          <div
            aria-busy="true"
            aria-label="Carregando pesquisa de saída"
            className="h-20 w-full animate-pulse rounded bg-muted"
          />
        ) : consulta.isError ? (
          <div role="alert" className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar a pesquisa de saída.'}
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
        ) : respostas.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhuma resposta de pesquisa de saída registrada.
          </p>
        ) : (
          <ul
            aria-label="Respostas da pesquisa de saída"
            className="flex min-w-0 flex-col divide-y divide-border"
          >
            {respostas.map((item) => (
              <li
                key={item.id}
                className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <span className="text-sm font-semibold text-foreground wrap-anywhere">
                    {item.grupoNome || 'Saída registrada'}
                    {item.fimEm ? ` · saiu em ${formatarDataIso(item.fimEm)}` : ''}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Respondida em {formatarDataHoraDocumentos(item.respondidoEm, fuso)}
                  </span>
                </div>

                <dl className="flex min-w-0 flex-col gap-1 text-sm">
                  <div className="flex min-w-0 flex-wrap gap-x-1.5">
                    <dt className="font-medium text-muted-foreground">Motivo informado pela família:</dt>
                    <dd className="text-foreground wrap-anywhere">
                      {ROTULOS_MOTIVO_SAIDA[item.motivoFamilia] ?? item.motivoFamilia}
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-x-1.5">
                    <dt className="font-medium text-muted-foreground">Motivo registrado ao encerrar:</dt>
                    <dd className="text-foreground wrap-anywhere">
                      {ROTULOS_MOTIVO_SAIDA[item.motivoDono] ?? item.motivoDono}
                    </dd>
                  </div>
                </dl>

                {item.comentario ? (
                  <div className="rounded-md bg-muted/50 p-3">
                    <p className="text-xs font-medium text-muted-foreground">Comentário da família</p>
                    <p className="mt-1 whitespace-pre-line text-sm text-foreground wrap-anywhere">
                      {item.comentario}
                    </p>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
