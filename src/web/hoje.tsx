import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  formatarDataPorExtenso,
  MENSAGEM_HOJE_VAZIO,
  type Cartao,
  type RespostaHoje,
} from '@/lib/hoje'
import { CHAVE_SESSAO, ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { AVISO_BAIXAR_DIA, AVISO_EVENTOS_INDISPONIVEIS } from '@/lib/preparo-dia'
import { flexaoGenero } from '@/lib/implantacao'
import { baixarDia } from './preparo-dia'
import { useTermos } from './use-termos'
import { lerDiaLocal, limparContextoLocal } from './fila/banco'

async function consultarHojeApi(
  endpoint: '/api/hoje' | '/api/demo/hoje',
  cenarioDemo?: string,
  signal?: AbortSignal,
): Promise<RespostaHoje> {
  const url =
    endpoint === '/api/demo/hoje' && cenarioDemo
      ? `${endpoint}?cenario=${encodeURIComponent(cenarioDemo)}`
      : endpoint

  let resposta: Response
  try {
    resposta = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch {
    throw new ErroSemRede()
  }

  if (resposta.status === 401) {
    await limparContextoLocal()
    throw new ErroApiAuth(401, 'UNAUTHENTICATED', 'Sessão expirada.')
  }

  if (!resposta.ok) {
    throw new ErroApiAuth(
      resposta.status,
      'SERVICO_INDISPONIVEL',
      'Não foi possível carregar o dia de hoje.',
    )
  }

  return (await resposta.json()) as RespostaHoje
}

function dividirDestinoLink(destino: string): {
  to: string
  search?: Record<string, string>
} {
  const indice = destino.indexOf('?')
  if (indice === -1) return { to: destino }
  const to = destino.slice(0, indice)
  const params = new URLSearchParams(destino.slice(indice + 1))
  const search: Record<string, string> = {}
  for (const [chave, valor] of params.entries()) {
    search[chave] = valor
  }
  return Object.keys(search).length > 0 ? { to, search } : { to }
}

// Também desenha as seções da ficha (PES.6), que usam o mesmo formato de cartão dos encaixes.
export function CartaoHoje({ cartao }: { cartao: Cartao }) {
  if (cartao.erro || cartao.conteudo.tipo === 'erro') {
    return (
      <Card role="alert" className="min-w-0 border-destructive/40 bg-destructive/5 wrap-anywhere">
        <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
          <p className="text-sm font-medium text-destructive">
            {cartao.conteudo.tipo === 'erro'
              ? cartao.conteudo.mensagem
              : 'Não foi possível carregar esta parte'}
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground wrap-anywhere">
            {cartao.titulo}
          </h2>
          {cartao.horario ? (
            <span className="shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              {cartao.horario}
            </span>
          ) : null}
        </div>

        {cartao.subtitulo && cartao.subtitulo !== cartao.horario ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">{cartao.subtitulo}</p>
        ) : null}

        {cartao.conteudo.tipo === 'texto' ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">{cartao.conteudo.mensagem}</p>
        ) : cartao.conteudo.tipo === 'indicador' ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-2xl font-semibold text-foreground">{cartao.conteudo.valor}</span>
            <span className="text-sm text-muted-foreground wrap-anywhere">
              {cartao.conteudo.descricao}
            </span>
          </div>
        ) : cartao.conteudo.itens.length === 0 ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {cartao.conteudo.vazio ?? 'Sem itens.'}
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col gap-2">
            {cartao.conteudo.itens.map((item) => (
              <li
                key={item.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 wrap-anywhere font-medium text-foreground">
                  {item.titulo}
                  {item.detalhe ? (
                    <span className="block text-xs font-normal text-muted-foreground wrap-anywhere">
                      {item.detalhe}
                    </span>
                  ) : null}
                </span>
                {item.etiqueta ? (
                  <span className="shrink-0 text-xs text-muted-foreground">{item.etiqueta}</span>
                ) : null}
                {item.acao?.destino.startsWith('https://wa.me/') ? (
                  <a
                    href={item.acao.destino}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={item.acao.rotuloAcessivel}
                    className="inline-flex min-h-11 max-w-full shrink-0 items-center justify-center rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {item.acao.rotulo}
                  </a>
                ) : item.acao ? (() => {
                  const link = dividirDestinoLink(item.acao.destino)
                  return (
                    <Link
                      to={link.to}
                      {...(link.search ? { search: link.search } : {})}
                      className="inline-flex min-h-11 max-w-full shrink-0 items-center justify-center rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {item.acao.rotulo}
                    </Link>
                  )
                })() : null}
              </li>
            ))}
          </ul>
        )}

        {cartao.acao ? (() => {
          const link = dividirDestinoLink(cartao.acao.destino)
          return (
            <div className="pt-1">
              <Link
                to={link.to}
                {...(link.search ? { search: link.search } : {})}
                className={cartao.horario
                  ? 'inline-flex min-h-11 max-w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
                  : 'inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4'}
              >
                {cartao.acao.rotulo}
              </Link>
            </div>
          )
        })() : null}
      </CardContent>
    </Card>
  )
}

export function ConteudoHoje({
  espaco,
  modoSemRede,
  endpoint = '/api/hoje',
  cenarioDemo,
}: {
  espaco: EspacoUsuario
  modoSemRede: boolean
  endpoint?: '/api/hoje' | '/api/demo/hoje'
  cenarioDemo?: string
}) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const conclusaoDisparadaRef = useRef<Set<string>>(new Set())

  const consulta = useQuery({
    queryKey: ['hoje', espaco.id, endpoint, cenarioDemo ?? 'padrao'],
    queryFn: ({ signal }) => consultarHojeApi(endpoint, cenarioDemo, signal),
    enabled: !modoSemRede,
    retry: false,
    networkMode: 'always',
  })

  useEffect(() => {
    if (
      endpoint !== '/api/hoje' ||
      modoSemRede ||
      consulta.data?.implantacaoConcluidaPendente !== true
    ) {
      return
    }
    if (conclusaoDisparadaRef.current.has(espaco.id)) return
    conclusaoDisparadaRef.current.add(espaco.id)

    void fetch('/api/nucleo/implantacao/concluir', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then((resposta) => {
        if (!resposta.ok) {
          conclusaoDisparadaRef.current.delete(espaco.id)
          return
        }
        void queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] })
      })
      .catch(() => {
        conclusaoDisparadaRef.current.delete(espaco.id)
      })
  }, [consulta.data?.implantacaoConcluidaPendente, endpoint, espaco.id, modoSemRede, queryClient])

  const preparo = useQuery({
    queryKey: ['preparo-dia', espaco.id],
    queryFn: async ({ signal }) => {
      if (modoSemRede || navigator.onLine === false) return lerDiaLocal(espaco.id)
      try { return await baixarDia(espaco.id, signal) } catch (erro) {
        if (erro instanceof ErroApiAuth) throw erro
        return lerDiaLocal(espaco.id)
      }
    },
    enabled: endpoint === '/api/hoje' && espaco.blocosLigados?.includes('presenca') === true,
    networkMode: 'always', retry: false,
    refetchInterval: () => modoSemRede || navigator.onLine === false ? 30_000 : false,
    refetchOnReconnect: true,
  })

  const semConexao = modoSemRede || (consulta.isError && consulta.error instanceof ErroSemRede)
  const dataAtual = semConexao ? preparo.data?.dia : consulta.data?.data
  const dataPorExtenso = dataAtual ? formatarDataPorExtenso(dataAtual) : null
  const nomeEspaco = consulta.data?.espacoNome ?? espaco.nome
  const cartoesEventos: Cartao[] = (preparo.data?.eventos ?? []).filter(evento => evento.inscritos.length > 0).map(evento => ({
    id: evento.eventoId, encaixeId: 'eventos.do_dia', bloco: 'nucleo', prioridade: 10,
    titulo: evento.nome, ...(evento.hora ? { horario: evento.hora } : {}),
    conteudo: { tipo: 'texto', mensagem: `${evento.inscritos.filter(i => i.situacao !== 'confirmado').length} de ${evento.inscritos.length} marcados` },
    acao: { rotulo: 'Marcar presença', destino: `/eventos/${evento.eventoId}/presenca` },
  }))
  const cartoesDoDia: Cartao[] = semConexao ? (preparo.data?.listas ?? []).map(lista => ({
    id: lista.compromisso.id, encaixeId: 'agenda.compromissos_hoje', bloco: 'agenda', prioridade: 20,
    titulo: lista.compromisso.grupoNome ?? t('compromisso', { maiuscula: true }),
    subtitulo: lista.compromisso.localNome, horario: lista.compromisso.horaInicio,
    conteudo: { tipo: 'texto', mensagem: lista.compromisso.situacao === 'cancelada'
      ? flexaoGenero(t, 'compromisso', 'Cancelado', 'Cancelada')
      : `${t('presenca', { maiuscula: true })} ${lista.compromisso.situacao === 'realizada' ? flexaoGenero(t, 'presenca', 'feito', 'feita') : 'a fazer'}` },
    ...(lista.compromisso.situacao !== 'cancelada' ? { acao: { rotulo: `Fazer ${t('presenca')}`, destino: `/compromissos/${lista.compromisso.id}/chamada` } } : {}),
  })) : consulta.data?.cartoes ?? []
  const cartoes = [...cartoesEventos, ...cartoesDoDia]

  function tentarNovamente() {
    if (modoSemRede) {
      void queryClient.invalidateQueries({ queryKey: CHAVE_SESSAO })
      void queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] })
    }
    void consulta.refetch()
    void preparo.refetch()
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">Hoje</h1>
        {dataPorExtenso ? (
          <p className="text-base font-medium capitalize text-foreground wrap-anywhere">
            {dataPorExtenso}
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground wrap-anywhere">{nomeEspaco}</p>
      </div>

      {!semConexao && preparo.data ? <p role="status" className="text-sm text-muted-foreground">Listas do dia disponíveis sem internet.</p> : null}
      {!semConexao && preparo.isError ? <p role="alert" className="text-sm text-destructive">Não foi possível baixar as listas. Abra o Hoje novamente com internet.</p> : null}
      {preparo.data?.eventosIndisponiveis ? <p role="alert" className="text-sm text-destructive wrap-anywhere">{AVISO_EVENTOS_INDISPONIVEIS}</p> : null}
      {semConexao ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="status" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">Sem conexão no momento</h2>
            <p className="text-sm text-muted-foreground">
              {preparo.data ? 'As listas baixadas estão disponíveis neste aparelho.' : AVISO_BAIXAR_DIA}
            </p>
            {cartoes.length > 0 ? <ul aria-label="Cartões de hoje" className="flex min-w-0 flex-col gap-3">
              {cartoes.map(cartao => <li key={cartao.id} className="min-w-0"><CartaoHoje cartao={cartao} /></li>)}
            </ul> : null}
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={tentarNovamente}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando o dia de hoje">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">Não foi possível carregar o dia de hoje</h2>
            <p className="text-sm text-muted-foreground">
              Ocorreu um problema no servidor. Tente novamente em instantes.
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={tentarNovamente}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : cartoes.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">{MENSAGEM_HOJE_VAZIO}</p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Cartões de hoje" className="flex min-w-0 flex-col gap-3">
          {cartoes.map((cartao) => (
            <li key={cartao.id} className="min-w-0">
              <CartaoHoje cartao={cartao} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
