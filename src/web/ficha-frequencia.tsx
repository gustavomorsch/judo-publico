import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { FuncaoTradutorTermos, GeneroTermo } from '@/lib/dicionario'
import {
  formatarAusenciasSeguidas,
  formatarFaltasJustificadas,
  formatarFrequenciaNoMes,
  formatarVazioFrequenciaMes,
  type FrequenciaPessoaRespostaDto,
} from '@/lib/frequencia'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

export async function carregarFrequenciaPessoaApi(
  pessoaId: string,
  signal?: AbortSignal,
): Promise<FrequenciaPessoaRespostaDto> {
  const resposta = await fetch(`/api/presencas/pessoas/${encodeURIComponent(pessoaId)}/frequencia`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    let mensagem = 'Não foi possível carregar a frequência.'
    try {
      const corpo = (await resposta.json()) as { error?: { message?: string } }
      if (corpo.error?.message) mensagem = corpo.error.message
    } catch {
      // Mantém a mensagem padrão.
    }
    throw new Error(mensagem)
  }
  const dados = (await resposta.json()) as Partial<FrequenciaPessoaRespostaDto>
  if (typeof dados.realizadas !== 'number' || typeof dados.presencas !== 'number') {
    throw new Error('Não foi possível carregar a frequência.')
  }
  return dados as FrequenciaPessoaRespostaDto
}

export function ConteudoFrequencia({
  dados,
  t,
  generoCompromisso,
}: {
  dados: FrequenciaPessoaRespostaDto
  t: FuncaoTradutorTermos
  generoCompromisso: GeneroTermo
}) {
  const textoMes = formatarFrequenciaNoMes(dados)
  const textoJustificadas = formatarFaltasJustificadas(dados.justificadas)
  const textoAusenciasSeguidas = formatarAusenciasSeguidas(
    dados.ausenciasSeguidas,
    t,
    generoCompromisso,
  )
  const mediaAnterior = dados.mediaTresMesesAnteriores.percentual

  return (
    <div className="flex min-w-0 flex-col gap-2 wrap-anywhere">
      {textoMes ? (
        <p className="text-base font-medium text-foreground wrap-anywhere">{textoMes}</p>
      ) : (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {formatarVazioFrequenciaMes(t, generoCompromisso)}
        </p>
      )}
      {textoJustificadas ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">{textoJustificadas}</p>
      ) : null}
      {textoAusenciasSeguidas ? (
        <p className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm font-medium text-foreground wrap-anywhere">
          {textoAusenciasSeguidas}
        </p>
      ) : null}
      {mediaAnterior !== null ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Média dos 3 meses anteriores: {mediaAnterior.toLocaleString('pt-BR')}%
        </p>
      ) : null}
    </div>
  )
}

export function SecaoFrequencia({
  espaco,
  pessoaId,
}: {
  espaco: EspacoUsuario
  pessoaId: string
}) {
  const { t, dicionario } = useTermos(espaco)
  const consulta = useQuery({
    queryKey: ['presenca-frequencia', espaco.id, pessoaId],
    queryFn: ({ signal }) => carregarFrequenciaPessoaApi(pessoaId, signal),
    retry: false,
  })

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <h2 className="text-lg font-semibold">Frequência</h2>
        {consulta.isPending ? (
          <div
            aria-busy="true"
            aria-label="Carregando frequência"
            className="h-20 w-full animate-pulse rounded bg-muted"
          />
        ) : consulta.isError ? (
          <div role="alert" className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar a frequência.'}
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
        ) : (
          <ConteudoFrequencia
            dados={consulta.data}
            t={t}
            generoCompromisso={dicionario.compromisso.genero}
          />
        )}
      </CardContent>
    </Card>
  )
}
