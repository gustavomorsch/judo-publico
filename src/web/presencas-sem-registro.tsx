import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { caminhoPresencaCompromisso } from '@/lib/agenda-hoje'
import { flexaoGenero } from '@/lib/implantacao'
import type { RespostaCompromissosSemPresencaDto } from '@/lib/presencas'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    message?: string
  }
}

function formatarDiaHoraBr(diaIso: string, horaInicio: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(diaIso)
  if (!partes) return `${diaIso} ${horaInicio}`
  return `${partes[3]}/${partes[2]}/${partes[1]} ${horaInicio}`
}

async function carregarSemRegistroApi(
  signal?: AbortSignal,
): Promise<RespostaCompromissosSemPresencaDto> {
  const resposta = await fetch('/api/presencas/sem-registro', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!resposta.ok) {
    let mensagem = 'Não foi possível carregar as pendências.'
    try {
      const corpo = (await resposta.json()) as ErroRespostaApi
      if (corpo.error?.message) mensagem = corpo.error.message
    } catch {
      // Mantém a mensagem padrão.
    }
    throw new Error(mensagem)
  }
  return (await resposta.json()) as RespostaCompromissosSemPresencaDto
}

export default function TelaPresencasSemRegistro({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)

  const consulta = useQuery({
    queryKey: ['presenca-sem-registro', espaco.id],
    queryFn: ({ signal }) => carregarSemRegistroApi(signal),
    retry: false,
  })

  const tituloPagina = `${t('compromisso', { plural: true, maiuscula: true })} sem ${t('presenca')}`
  const nenhumCompromisso = `${flexaoGenero(t, 'compromisso', 'Nenhum', 'Nenhuma')} ${t('compromisso')} sem ${t('presenca')}`
  const todosCompromissos = `${flexaoGenero(t, 'compromisso', 'Todos os', 'Todas as')} ${t('compromisso', { plural: true })}`
  const rotuloAcao = `Fazer ${t('presenca')}`

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">{tituloPagina}</h1>
        <p className="text-sm text-muted-foreground">
          {t('compromisso', { plural: true, maiuscula: true })} cujo prazo de correção da equipe encerrou sem registro de {t('presenca')}.
        </p>
        <div>
          <Link
            to="/hoje"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Voltar para Hoje
          </Link>
        </div>
      </div>

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${tituloPagina.toLocaleLowerCase('pt-BR')}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar as pendências.'}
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
      ) : consulta.data.itens.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-semibold">{nenhumCompromisso}</p>
            <p className="text-sm text-muted-foreground">
              {todosCompromissos} fora do prazo de correção já estão com {t('presenca')} em dia.
            </p>
            <div>
              <Link
                to="/hoje"
                className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
              >
                Voltar para Hoje
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {consulta.data.total.toLocaleString('pt-BR')}{' '}
            {t('compromisso', { plural: consulta.data.total !== 1 })} sem {t('presenca')} após o prazo
          </p>
          <ul aria-label={tituloPagina} className="flex min-w-0 flex-col gap-3">
            {consulta.data.itens.map((item) => (
              <li key={item.id} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                      <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
                        {item.grupoNome ?? t('compromisso', { maiuscula: true })}
                      </h2>
                      <span className="shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                        {formatarDiaHoraBr(item.dia, item.horaInicio)}
                      </span>
                    </div>
                    <p className="text-sm text-muted-foreground wrap-anywhere">{item.localNome}</p>
                    <div>
                      <Link
                        to={caminhoPresencaCompromisso(item.id)}
                        className="inline-flex min-h-11 max-w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        {rotuloAcao}
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
