import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatarDataHoraLocalBr } from '@/lib/automacoes'
import { formatarDataIsoBr } from '@/lib/dinheiro'
import {
  formatarResumoRitmoMeta,
  formatarValorIndicadorMeta,
  ROTULOS_SITUACAO_META,
  type SituacaoMeta,
} from '@/lib/metas'
import {
  formatarAcaoSistema,
  type MetaSemanaDto,
  type NumeroSemanaDto,
  type RespostaResumoSemanaDto,
} from '@/lib/resumo-semana'
import { ErroApiAuth } from './autenticacao'
import { esquecerDestinoLogin } from './destino-login'
import { limparCacheDeEspacos, selecionarEspacoAtivoApi, type EspacoUsuario } from './espacos-api'

const CLASSE_LINK = 'inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4'

async function consultarResumoSemanaApi(semana: string, signal?: AbortSignal): Promise<RespostaResumoSemanaDto> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/resumo/semana/${encodeURIComponent(semana)}`, {
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new Error('Sem conexão com a internet. Tente novamente.')
  }
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    throw new ErroApiAuth(
      resposta.status,
      corpo.error?.code ?? 'INTERNAL',
      corpo.error?.message ?? 'Não foi possível carregar o resumo da semana.',
    )
  }
  return (await resposta.json()) as RespostaResumoSemanaDto
}

function classeSituacaoMeta(situacao: SituacaoMeta): string {
  if (situacao === 'atingida' || situacao === 'no_ritmo') return 'border-success/30 bg-success/10 text-success'
  if (situacao === 'abaixo_do_ritmo') return 'border-warning/40 bg-warning/15 text-warning'
  if (situacao === 'prazo_vencido') return 'border-destructive/30 bg-destructive/10 text-destructive'
  return 'border-border bg-muted text-muted-foreground'
}

function Secao({ id, titulo, acao, children }: { id: string; titulo: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-lg font-semibold">{titulo}</h2>
        {acao}
      </div>
      {children}
    </section>
  )
}

function ErroSecao({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-sm text-destructive wrap-anywhere">{children}</p>
}

// O link é de outro espaço: mostrar os números do espaço aberto aqui enganaria quem veio pelo e-mail.
function AvisoOutroEspaco({ espaco, espacoLink, aoTrocarEspaco }: {
  espaco: EspacoUsuario
  espacoLink: string
  aoTrocarEspaco: (espaco: EspacoUsuario) => void
}) {
  const queryClient = useQueryClient()
  const trocar = useMutation({
    mutationFn: () => selecionarEspacoAtivoApi(espacoLink),
    onSuccess: async (novo) => {
      await limparCacheDeEspacos(queryClient)
      aoTrocarEspaco(novo)
    },
  })
  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
        <h1 className="text-xl font-semibold">Este resumo é de outro espaço</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">Agora você está em {espaco.nome}.</p>
        {trocar.isError ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {trocar.error instanceof ErroApiAuth ? trocar.error.message : 'Não foi possível trocar de espaço agora. Tente novamente.'}
          </p>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <Button disabled={trocar.isPending} onClick={() => trocar.mutate()}>
            {trocar.isPending ? 'Trocando...' : 'Trocar e abrir o resumo'}
          </Button>
          <Link to="/resumo/semana" className={CLASSE_LINK}>Ver o resumo do espaço atual</Link>
        </div>
      </CardContent>
    </Card>
  )
}

function textoNumero(numero: NumeroSemanaDto): string {
  if (numero.estado === 'ok') return formatarValorIndicadorMeta(numero.valor, numero.unidade)
  if (numero.estado === 'erro') return 'Não foi possível calcular'
  return numero.estado === 'sem_historico' ? 'Sem histórico' : 'Sem dados'
}

function detalheNumero(numero: NumeroSemanaDto, dados: RespostaResumoSemanaDto): string | null {
  if (numero.estado === 'sem_historico') return 'O sistema não guarda como este número estava nessa semana.'
  if (numero.estado !== 'ok') return null
  if (numero.calculadoEm) return `Situação de ${formatarDataHoraLocalBr(numero.calculadoEm, dados.fuso)}`
  if (numero.indicadorId === 'dinheiro.em_atraso') return `No fim de ${formatarDataIsoBr(dados.referencia)}`
  return null
}

function CartaoMeta({ meta, referencia }: { meta: MetaSemanaDto; referencia: string }) {
  // Aqui "hoje" seria o dia do resumo, não o dia em que a pessoa lê.
  const comecou = meta.situacao === 'comecou_hoje'
  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-1.5 py-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{meta.indicadorNome}</h3>
          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classeSituacaoMeta(meta.situacao)}`}>
            {meta.semHistorico
              ? 'Sem histórico'
              : comecou
                ? `Começou em ${formatarDataIsoBr(referencia)}`
                : ROTULOS_SITUACAO_META[meta.situacao]}
          </span>
        </div>
        {meta.semHistorico ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            O sistema não guarda como este número estava nessa semana. Meta de{' '}
            {formatarValorIndicadorMeta(meta.valorAlvo, meta.unidade)} até {formatarDataIsoBr(meta.fim)}.
          </p>
        ) : (
          <>
            <p className="text-sm wrap-anywhere">
              {formatarValorIndicadorMeta(meta.valorAtual, meta.unidade)} · meta{' '}
              {formatarValorIndicadorMeta(meta.valorAlvo, meta.unidade)} · prazo {formatarDataIsoBr(meta.fim)}
            </p>
            {comecou ? null : (
              <p className="text-sm text-muted-foreground wrap-anywhere">{formatarResumoRitmoMeta(meta)}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default function TelaResumoSemana({ espaco, semana, espacoLink, aoTrocarEspaco }: {
  espaco: EspacoUsuario
  semana: string
  espacoLink: string | null
  aoTrocarEspaco: (espaco: EspacoUsuario) => void
}) {
  const outroEspaco = espacoLink !== null && espacoLink !== espaco.id
  const consulta = useQuery({
    queryKey: ['resumo-semana', espaco.id, semana],
    queryFn: ({ signal }) => consultarResumoSemanaApi(semana, signal),
    enabled: !outroEspaco,
    retry: false,
  })

  // Quem chegou aqui já usou o destino guardado antes do login.
  useEffect(() => esquecerDestinoLogin(), [])

  if (outroEspaco) return <AvisoOutroEspaco espaco={espaco} espacoLink={espacoLink} aoTrocarEspaco={aoTrocarEspaco} />

  if (consulta.isPending) {
    return (
      <section aria-busy="true" aria-label="Carregando resumo da semana" className="flex min-w-0 flex-col gap-4">
        <div className="h-8 w-52 max-w-full animate-pulse rounded bg-muted" />
        <div className="h-44 w-full animate-pulse rounded-lg bg-muted" />
        <div className="h-28 w-full animate-pulse rounded-lg bg-muted" />
      </section>
    )
  }

  if (consulta.isError) {
    const semanaRecusada = consulta.error instanceof ErroApiAuth && consulta.error.status === 400
    return (
      <Card className="min-w-0">
        <CardContent role="alert" className="flex min-w-0 flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível abrir o resumo da semana</h1>
          <p className="text-sm text-destructive wrap-anywhere">{consulta.error.message}</p>
          <div>
            {semanaRecusada ? (
              <Link to="/resumo/semana" className={CLASSE_LINK}>Ver a última semana completa</Link>
            ) : (
              <Button onClick={() => void consulta.refetch()}>Tentar de novo</Button>
            )}
          </div>
        </CardContent>
      </Card>
    )
  }

  const dados = consulta.data
  const { numeros, metas, sistema } = dados
  const nadaRegistrado =
    numeros.every((n) => n.estado !== 'erro' && !n.valor) && sistema.estado === 'ok' && sistema.itens.length === 0

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Resumo da semana</h1>
        <p className="text-sm text-muted-foreground">
          {formatarDataIsoBr(dados.inicio)} a {formatarDataIsoBr(dados.fim)}
        </p>
        {dados.emAndamento ? (
          <p role="note" className="text-sm text-muted-foreground">
            Semana em andamento, com números até {formatarDataIsoBr(dados.referencia)}.
          </p>
        ) : null}
        {dados.espacoCriadoDepois ? (
          <p role="note" className="text-sm text-muted-foreground">
            Seu espaço entrou no sistema depois dessa semana. Os números podem estar incompletos.
          </p>
        ) : null}
        <nav aria-label="Outras semanas" className="flex min-w-0 flex-wrap gap-x-4">
          <Link to="/resumo/semana/$semana" params={{ semana: dados.anterior }} className={CLASSE_LINK}>Semana anterior</Link>
          {dados.proxima ? (
            <Link to="/resumo/semana/$semana" params={{ semana: dados.proxima }} className={CLASSE_LINK}>Próxima semana</Link>
          ) : null}
        </nav>
      </header>

      <Secao id="resumo-numeros" titulo="Números da semana">
        {nadaRegistrado ? (
          <p className="text-sm text-muted-foreground">Nada foi registrado nessa semana.</p>
        ) : null}
        <dl className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border bg-card px-3">
          {numeros.map((numero) => {
            const detalhe = detalheNumero(numero, dados)
            return (
              <div key={numero.indicadorId} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <dt className="min-w-0 text-sm wrap-anywhere">{numero.nome}</dt>
                <dd className={`min-w-0 wrap-anywhere ${
                  numero.estado === 'ok'
                    ? 'text-base font-semibold'
                    : numero.estado === 'erro' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
                }`}>
                  {textoNumero(numero)}
                </dd>
                {detalhe ? <dd className="w-full text-xs text-muted-foreground wrap-anywhere">{detalhe}</dd> : null}
              </div>
            )
          })}
        </dl>
        {numeros.some((n) => n.estado === 'erro') ? (
          <div>
            <Button variant="outline" onClick={() => void consulta.refetch()}>Calcular de novo</Button>
          </div>
        ) : null}
      </Secao>

      <Secao
        id="resumo-metas"
        titulo="Ritmo das metas"
        acao={<Link to="/metas" className={CLASSE_LINK}>Gerenciar metas</Link>}
      >
        {metas.estado === 'erro' ? (
          <ErroSecao>Não foi possível calcular as metas dessa semana.</ErroSecao>
        ) : metas.itens.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma meta estava ativa nessa semana.</p>
        ) : (
          <ul aria-labelledby="resumo-metas" className="flex min-w-0 flex-col gap-2">
            {metas.itens.map((meta) => (
              <li key={meta.metaId} className="min-w-0"><CartaoMeta meta={meta} referencia={dados.referencia} /></li>
            ))}
          </ul>
        )}
      </Secao>

      <Secao id="resumo-sistema" titulo="O que o sistema fez por você">
        {sistema.estado === 'erro' ? (
          <ErroSecao>Não foi possível contar o que o sistema fez nessa semana.</ErroSecao>
        ) : sistema.itens.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma mensagem preparada pelo sistema foi enviada nessa semana.</p>
        ) : (
          <>
            <ul aria-labelledby="resumo-sistema" className="flex min-w-0 flex-col gap-1">
              {sistema.itens.map((acao) => (
                <li key={acao.tipo} className="text-base font-medium wrap-anywhere">{formatarAcaoSistema(acao)}</li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Conta as mensagens que o sistema preparou e que foram enviadas. As que você abriu no WhatsApp contam quando foram
              marcadas como enviadas.
            </p>
          </>
        )}
      </Secao>
    </div>
  )
}
