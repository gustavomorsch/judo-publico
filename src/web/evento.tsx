import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatarDataIsoBr, formatarMoedaCentavos } from '@/lib/dinheiro'
import {
  mensagemInativos,
  mensagemInscricoesEncerradas,
  mensagemPendencias,
  resumirPainelEvento,
  type ConvidadosDto,
  type EventoComInscricoesDto,
  type InscricaoComNomeDto,
  type SituacaoInscricao,
} from '@/lib/eventos'
import { obterPacote, obterTiposEventoPacote } from '@/pacotes'
import type { EspacoUsuario } from './espacos-api'
import { chaveEvento, chaveEventos, requisitarEventos } from './eventos-api'
import { useTermos } from './use-termos'

// alvo: onde a ação foi pedida, para o erro aparecer ao lado do botão.
type Acao = { alvo: string; url: string; corpo?: unknown; sucesso: string | ((resposta: unknown) => string) }

function BotaoComConfirmacao({ rotulo, pergunta, confirmar, desabilitado, aoConfirmar }: {
  rotulo: string
  pergunta: string
  confirmar: string
  desabilitado: boolean
  aoConfirmar: () => void
}) {
  const [perguntando, setPerguntando] = useState(false)
  if (!perguntando) {
    return (
      <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" disabled={desabilitado} onClick={() => setPerguntando(true)}>
        {rotulo}
      </Button>
    )
  }
  return (
    <div role="group" aria-label={rotulo} className="flex w-full min-w-0 flex-col gap-2 rounded-md border border-border bg-muted p-3">
      <p className="text-sm wrap-anywhere">{pergunta}</p>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button autoFocus type="button" className="h-auto min-h-11 whitespace-normal" disabled={desabilitado} onClick={() => { setPerguntando(false); aoConfirmar() }}>
          {confirmar}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={desabilitado} onClick={() => setPerguntando(false)}>Voltar</Button>
      </div>
    </div>
  )
}

const ROTULOS_SITUACAO: Partial<Record<SituacaoInscricao, string>> = { compareceu: 'Compareceu', ausente: 'Ausente' }
const ROTULOS_RESULTADO: Record<string, string> = { aprovado: 'Aprovado', nao_aprovado: 'Não aprovado' }

export default function TelaEvento({ espaco, id }: { espaco: EspacoUsuario; id: string }) {
  const { t, dicionario } = useTermos(espaco)
  const queryClient = useQueryClient()
  const enviando = useRef(false)
  const chave = chaveEvento(espaco.id, id)
  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => requisitarEventos<EventoComInscricoesDto>(`/api/eventos/${encodeURIComponent(id)}`, { signal }),
    retry: false,
  })
  const acao = useMutation({
    mutationFn: async ({ url, corpo = {}, sucesso }: Acao) => {
      const resposta = await requisitarEventos<unknown>(url, { corpo })
      return typeof sucesso === 'string' ? sucesso : sucesso(resposta)
    },
    // Também depois do erro: a recusa costuma dizer que algo mudou. A lista e este evento têm a mesma raiz de chave.
    onSettled: async () => {
      enviando.current = false
      const chaves = [chaveEventos(espaco.id), ['hoje', espaco.id], ['cobrancas-mes', espaco.id], ['cobrancas-atrasos', espaco.id]]
      await Promise.all(chaves.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
    },
  })

  const voltar = (
    <Link to="/eventos" className="flex min-h-11 items-center self-start text-sm font-medium underline">
      Voltar para {t('evento', { plural: true })}
    </Link>
  )
  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label={`Carregando ${t('evento')}`}>
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }
  if (consulta.isError) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {voltar}
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">{consulta.error.message}</p>
            <div><Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar de novo</Button></div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const evento = consulta.data
  const ehDono = espaco.papel !== 'equipe'
  const temTaxa = Boolean(evento.ofertaTaxaId)
  const tipo = obterTiposEventoPacote(obterPacote(espaco.pacoteId)).find((item) => item.chave === evento.tipo)?.rotulo
  const executar = (pedido: Acao) => {
    if (enviando.current) return
    enviando.current = true
    acao.mutate(pedido)
  }
  const erroEm = (alvo: string) =>
    acao.isError && acao.variables.alvo === alvo ? (
      <p role="alert" className="text-sm text-destructive wrap-anywhere">{acao.error.message}</p>
    ) : null

  const inscreverBotao = (item: InscricaoComNomeDto, rotulo: string) =>
    evento.inscricoesAbertas ? (
      <Button
        type="button"
        className="min-h-11"
        aria-label={`${rotulo} ${item.nome}`}
        disabled={acao.isPending}
        onClick={() => executar({ alvo: item.id, url: `/api/eventos/${evento.id}/inscricoes`, corpo: { pessoaId: item.pessoaId }, sucesso: `Inscrição feita: ${item.nome}.` })}
      >
        {rotulo}
      </Button>
    ) : null
  const cancelarBotao = (item: InscricaoComNomeDto, convite = false) => (
    <BotaoComConfirmacao
      rotulo={convite ? 'Retirar convite' : 'Cancelar inscrição'}
      pergunta={
        convite
          ? `Retirar o convite de ${item.nome}?`
          : `Cancelar a inscrição de ${item.nome}?${temTaxa ? ' A taxa em aberto é cancelada junto. Se algo já foi pago, você decide a devolução.' : ''}`
      }
      confirmar={convite ? 'Retirar' : 'Cancelar inscrição'}
      desabilitado={acao.isPending}
      aoConfirmar={() =>
        executar({
          alvo: item.id,
          url: `/api/eventos/inscricoes/${item.id}/cancelar`,
          sucesso: `${convite ? 'Convite retirado' : 'Inscrição cancelada'}: ${item.nome}.`,
        })}
    />
  )
  const acoesDe = (item: InscricaoComNomeDto) => {
    switch (item.situacao) {
      case 'convidado':
        return <>{inscreverBotao(item, 'Inscrever')}{cancelarBotao(item, true)}</>
      case 'inscrito':
        return (
          <>
            {item.pendencias.length === 0 && evento.situacao !== 'cancelado' ? (
              <Button
                type="button"
                className="min-h-11"
                aria-label={`Confirmar ${item.nome}`}
                disabled={acao.isPending}
                onClick={() => executar({ alvo: item.id, url: `/api/eventos/inscricoes/${item.id}/confirmar`, sucesso: `Inscrição confirmada: ${item.nome}.` })}
              >
                Confirmar
              </Button>
            ) : null}
            {item.podeIsentar ? (
              <BotaoComConfirmacao
                rotulo="Isentar da taxa"
                pergunta={`Isentar ${item.nome} da taxa? A cobrança é cancelada como cortesia e isso não pode ser desfeito.`}
                confirmar="Isentar"
                desabilitado={acao.isPending}
                aoConfirmar={() =>
                  executar({ alvo: item.id, url: `/api/eventos/inscricoes/${item.id}/isentar`, sucesso: `Taxa isentada: ${item.nome}.` })}
              />
            ) : null}
            {cancelarBotao(item)}
          </>
        )
      case 'confirmado':
        return cancelarBotao(item)
      case 'cancelado':
        return inscreverBotao(item, 'Inscrever de novo')
      default:
        return null
    }
  }

  const devolucoes = evento.inscricoes.filter((item) => item.devolucao)
  const secoes: { titulo: string; situacoes: SituacaoInscricao[]; ajuda?: string }[] = [
    { titulo: 'Inscritos', situacoes: ['inscrito'] },
    { titulo: 'Confirmados', situacoes: ['confirmado', 'compareceu', 'ausente'] },
    {
      titulo: 'Convidados sem resposta',
      situacoes: ['convidado'],
      ajuda: ehDono && temTaxa && evento.inscricoesAbertas ? 'Inscrever cria a cobrança da taxa.' : undefined,
    },
    { titulo: 'Cancelados', situacoes: ['cancelado'] },
  ]

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {voltar}
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{evento.nome}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {[tipo, formatarDataIsoBr(evento.data) + (evento.hora ? ` ${evento.hora}` : ''), evento.localNome].filter(Boolean).join(' · ')}
        </p>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {evento.situacao === 'cancelado'
            ? 'Cancelado: ninguém mais pode ser confirmado.'
            : evento.situacao === 'encerrado'
              ? 'Não aceita mais inscrições.'
              : evento.inscricoesAbertas
                ? `Inscrições até ${formatarDataIsoBr(evento.prazoInscricao)}`
                : mensagemInscricoesEncerradas(evento.prazoInscricao)}
        </p>
      </div>

      <section aria-label="Resumo" className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-4">
        <p className="text-base font-medium wrap-anywhere">{resumirPainelEvento(evento.painel)}</p>
        {ehDono ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">O convite ainda não é enviado pelo aplicativo: avise por fora.</p>
        ) : (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Você vê só quem é {dicionario.grupo.genero === 'f' ? 'das' : 'dos'} {t('grupo', { plural: true })} em que é titular.
          </p>
        )}
        {ehDono && evento.publico && evento.inscricoesAbertas ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-11 whitespace-normal"
                disabled={acao.isPending}
                onClick={() =>
                  executar({
                    alvo: 'convidados',
                    url: `/api/eventos/${evento.id}/convidar`,
                    sucesso: (resposta) => {
                      const { convidados, inativos } = resposta as ConvidadosDto
                      const novos =
                        convidados === 0
                          ? 'Ninguém novo para convidar. Confira se a lista tem alguém marcado.'
                          : convidados === 1 ? '1 convidado novo.' : `${convidados.toLocaleString('pt-BR')} convidados novos.`
                      return `${novos} ${mensagemInativos(inativos)}`.trim()
                    },
                  })}
              >
                Atualizar convidados
              </Button>
            </div>
            {erroEm('convidados')}
          </div>
        ) : null}
      </section>

      {evento.podeMarcarPresenca && evento.painel.confirmados > 0 ? (
        <Link
          to="/eventos/$id/presenca"
          params={{ id: evento.id }}
          className="inline-flex min-h-12 items-center justify-center rounded-md bg-primary px-4 py-2 text-center text-sm font-medium text-primary-foreground wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Marcar presença
        </Link>
      ) : null}

      {acao.isSuccess ? <p role="status" className="text-sm font-medium text-primary wrap-anywhere">{acao.data}</p> : null}

      {devolucoes.length > 0 ? (
        <section aria-label="Taxa paga: decidir devolução" className="flex min-w-0 flex-col gap-2 rounded-md border border-warning/60 bg-warning/15 p-4">
          <h2 className="text-lg font-semibold">Taxa paga: decidir devolução</h2>
          <p className="text-sm wrap-anywhere">
            Quem está aqui pagou e cancelou. O aplicativo não devolve dinheiro: devolva por fora e registre o que você fez.
          </p>
          <ul className="flex min-w-0 flex-col divide-y divide-border">
            {devolucoes.map((item) => {
              const { cobrancaId, recebidoCentavos } = item.devolucao!
              const valor = formatarMoedaCentavos(recebidoCentavos)
              const decidir = (desfecho: 'devolvida' | 'mantida', sucesso: string) =>
                executar({ alvo: cobrancaId, url: `/api/cobrancas/${cobrancaId}/conferir-pendencia`, corpo: { desfecho }, sucesso })
              return (
                <li key={cobrancaId} className="flex min-w-0 flex-col gap-2 py-3">
                  <p className="text-base font-medium wrap-anywhere">{item.nome} · {valor}</p>
                  <div className="flex min-w-0 flex-wrap gap-2">
                    <BotaoComConfirmacao
                      rotulo="Devolvi"
                      pergunta={`Registrar que ${valor} voltou para quem pagou a taxa de ${item.nome}? Se voltar a se inscrever, paga de novo. Isso não pode ser desfeito.`}
                      confirmar="Sim, devolvi"
                      desabilitado={acao.isPending}
                      aoConfirmar={() => decidir('devolvida', `Devolução registrada: ${item.nome}.`)}
                    />
                    <BotaoComConfirmacao
                      rotulo="Fiquei com o valor"
                      pergunta={`Registrar que você ficou com ${valor} de ${item.nome}? Se voltar a se inscrever, o valor pago continua valendo. Isso não pode ser desfeito.`}
                      confirmar="Sim, fiquei"
                      desabilitado={acao.isPending}
                      aoConfirmar={() => decidir('mantida', `Registrado que você ficou com o valor: ${item.nome}.`)}
                    />
                  </div>
                  {erroEm(cobrancaId)}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {evento.inscricoes.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold">Ninguém por aqui ainda</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {ehDono
                ? evento.publico && evento.inscricoesAbertas
                  ? 'A lista escolhida estava vazia. Quando ela tiver alguém, toque em Atualizar convidados.'
                  : 'Não há convidados nem inscritos.'
                : `Ninguém ${dicionario.grupo.genero === 'f' ? 'das suas' : 'dos seus'} ${t('grupo', { plural: true })} foi convidado.`}
            </p>
          </CardContent>
        </Card>
      ) : (
        secoes.map((secao) => {
          const itens = evento.inscricoes.filter((item) => secao.situacoes.includes(item.situacao))
          if (itens.length === 0) return null
          return (
            <section key={secao.titulo} aria-label={secao.titulo} className="min-w-0">
              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
                  <h2 className="text-lg font-semibold">{secao.titulo} ({itens.length.toLocaleString('pt-BR')})</h2>
                  {secao.ajuda ? <p className="text-sm text-muted-foreground">{secao.ajuda}</p> : null}
                  <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {itens.map((item) => (
                      <li key={item.id} className="flex min-w-0 flex-col gap-2 py-3">
                        <p className="text-base font-medium wrap-anywhere">{item.nome}</p>
                        {ROTULOS_SITUACAO[item.situacao] ? <p className="text-sm text-muted-foreground">{[ROTULOS_SITUACAO[item.situacao], ROTULOS_RESULTADO[item.resultado ?? '']].filter(Boolean).join(' · ')}</p> : null}
                        {item.pendencias.length > 0 ? (
                          <p className="self-start rounded bg-warning/20 px-2 py-0.5 text-sm text-foreground wrap-anywhere">{mensagemPendencias(item.pendencias)}</p>
                        ) : null}
                        {ehDono ? <div className="flex min-w-0 flex-wrap gap-2">{acoesDe(item)}</div> : null}
                        {erroEm(item.id)}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            </section>
          )
        })
      )}
    </div>
  )
}
