import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatarTelefoneExibicao,
  JANELA_DESFAZER_ENVIO_MS,
  LIMITE_TEXTO_MENSAGEM,
  ROTULOS_SITUACAO_MENSAGEM,
  type MensagemDto,
  type RespostaListaMensagensDto,
} from '@/lib/comunicacao'
import type { ResumoLembretesPagamentoDto } from '@/lib/dinheiro'
import { formatarDataHoraDocumentos } from '@/lib/documentos'
import { MENSAGEM_PESSOA_SAIU_ASSISTIDO } from '@/lib/preferencias-envio'
import { explicarFalhaMensagem } from '@/lib/whatsapp'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

type AbaMensagens = 'preparada' | 'enviada'

// Mensagem da API (COM.4) mostra a situação que veio da Meta; a do envio assistido continua só com a data.
function descreverSituacao(mensagem: MensagemDto, fuso: string): string {
  if (mensagem.canal === 'api' && mensagem.situacao !== 'enviada') {
    const quando = mensagem.enviadaEm
      ? `enviada em ${formatarDataHoraDocumentos(mensagem.enviadaEm, fuso)}`
      : `pedida em ${formatarDataHoraDocumentos(mensagem.preparadaEm, fuso)}`
    const agendamento = mensagem.agendadaPara ? `. Agendada para ${formatarDataHoraDocumentos(mensagem.agendadaPara, fuso)}` : ''
    return `${ROTULOS_SITUACAO_MENSAGEM[mensagem.situacao]}, ${quando}${agendamento}${mensagem.motivoRegra ? `. ${mensagem.motivoRegra}` : ''}`
  }
  return mensagem.enviadaEm ? `Enviada em ${formatarDataHoraDocumentos(mensagem.enviadaEm, fuso)}` : 'Enviada'
}

interface ErroRespostaApi {
  error?: { message?: string; details?: Record<string, string[]> }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const detalhe = corpo.error?.details ? Object.values(corpo.error.details).flat()[0] : undefined
    return detalhe || corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarMensagensApi(
  situacao: AbaMensagens,
  origem: string | undefined,
  signal?: AbortSignal,
): Promise<RespostaListaMensagensDto> {
  const params = new URLSearchParams({ situacao })
  if (origem) params.set('origem', origem)
  const resposta = await fetch(`/api/comunicacao/mensagens?${params.toString()}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar as mensagens.'))
  }
  return (await resposta.json()) as RespostaListaMensagensDto
}

async function atualizarTextoMensagemApi(id: string, textoFinal: string): Promise<MensagemDto> {
  const resposta = await fetch(`/api/comunicacao/mensagens/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ textoFinal }),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível salvar o texto da mensagem.'))
  }
  return ((await resposta.json()) as { mensagem: MensagemDto }).mensagem
}

async function marcarEnviadaApi(
  id: string,
  textoFinal?: string,
  urgente?: boolean,
  confirmarSaida?: boolean,
): Promise<MensagemDto> {
  const resposta = await fetch(`/api/comunicacao/mensagens/${encodeURIComponent(id)}/enviar`, {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(textoFinal !== undefined ? { textoFinal } : {}),
      ...(urgente ? { urgente } : {}),
      ...(confirmarSaida ? { confirmarSaida } : {}),
    }),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível marcar a mensagem como enviada.'))
  }
  return ((await resposta.json()) as { mensagem: MensagemDto }).mensagem
}

async function desfazerEnvioApi(id: string): Promise<MensagemDto> {
  const resposta = await fetch(`/api/comunicacao/mensagens/${encodeURIComponent(id)}/desfazer`, {
    method: 'POST',
    credentials: 'same-origin',
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível desfazer o envio.'))
  }
  return ((await resposta.json()) as { mensagem: MensagemDto }).mensagem
}

async function prepararDemoApi(lote?: string): Promise<{ mensagens: MensagemDto[]; criadas: number }> {
  const resposta = await fetch('/api/demo/mensagens/preparar', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(lote ? { lote } : {}),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível preparar as mensagens de teste.'))
  }
  return (await resposta.json()) as { mensagens: MensagemDto[]; criadas: number }
}

async function prepararDemoLembretesApi(data?: string): Promise<ResumoLembretesPagamentoDto> {
  const corpo = data && data.trim().length > 0 ? { data: data.trim() } : {}
  const resposta = await fetch('/api/demo/cobrancas/lembretes', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível preparar os lembretes do dia.'))
  }
  return ((await resposta.json()) as { lembretes: ResumoLembretesPagamentoDto }).lembretes
}

const CLASSE_TEXTAREA =
  'min-h-32 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

const CLASSE_LINK_BOTAO_PRIMARIO =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

interface EstadoDesfazer {
  mensagem: MensagemDto
  expiraEm: number
}

interface EstadoRecemEnviada {
  mensagem: MensagemDto
  proximaId: string | null
}

export default function TelaMensagensEnviar({
  espaco,
  demoBlocos = false,
  origemFiltro,
}: {
  espaco: EspacoUsuario
  demoBlocos?: boolean
  origemFiltro?: string
}) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const ehLembretesDinheiro = origemFiltro === 'dinheiro'
  const [urgenteId, setUrgenteId] = useState<string | null>(null)
  const [confirmarSaidaId, setConfirmarSaidaId] = useState<string | null>(null)
  const [aba, setAba] = useState<AbaMensagens>('preparada')
  const [mensagemAtivaId, setMensagemAtivaId] = useState<string | null>(null)
  const [rascunhos, setRascunhos] = useState<Record<string, string>>({})
  const [recemEnviada, setRecemEnviada] = useState<EstadoRecemEnviada | null>(null)
  const [desfazerAtivo, setDesfazerAtivo] = useState<EstadoDesfazer | null>(null)
  const [agoraMs, setAgoraMs] = useState<number>(() => Date.now())
  const [avisoStatus, setAvisoStatus] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [dataDemoLembretes, setDataDemoLembretes] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const janelaEnvioRef = useRef<Window | null>(null)
  const contadorLoteDemoRef = useRef(0)

  const chavePreparadas = ['comunicacao', 'mensagens', espaco.id, 'preparada', origemFiltro ?? ''] as const
  const chaveEnviadas = ['comunicacao', 'mensagens', espaco.id, 'enviada', origemFiltro ?? ''] as const
  const chaveAtual = aba === 'preparada' ? chavePreparadas : chaveEnviadas

  const consulta = useQuery({
    queryKey: chaveAtual,
    queryFn: ({ signal }) => listarMensagensApi(aba, origemFiltro, signal),
  })

  // Atualiza a contagem regressiva de 10 segundos do botão "Desfazer" e encerra quando expira.
  useEffect(() => {
    if (!desfazerAtivo) return
    const restante = Math.max(0, desfazerAtivo.expiraEm - Date.now())
    const intervalo =
      restante > 0
        ? window.setInterval(() => {
            const atual = Date.now()
            setAgoraMs(atual)
            if (atual >= desfazerAtivo.expiraEm) {
              setDesfazerAtivo(null)
            }
          }, 250)
        : null
    const timeout = window.setTimeout(() => {
      setAgoraMs(Date.now())
      setDesfazerAtivo(null)
    }, restante)
    return () => {
      if (intervalo !== null) window.clearInterval(intervalo)
      window.clearTimeout(timeout)
    }
  }, [desfazerAtivo])

  const listaPreparadas = useMemo(
    () => (aba === 'preparada' ? (consulta.data?.mensagens ?? []) : []),
    [aba, consulta.data],
  )
  const listaEnviadas = aba === 'enviada' ? (consulta.data?.mensagens ?? []) : []

  const mensagemAtual = useMemo<MensagemDto | null>(() => {
    if (aba !== 'preparada' || listaPreparadas.length === 0) return null
    if (mensagemAtivaId) {
      const encontrada = listaPreparadas.find((item) => item.id === mensagemAtivaId)
      if (encontrada) return encontrada
    }
    return listaPreparadas[0] ?? null
  }, [aba, listaPreparadas, mensagemAtivaId])

  const textoAtual = mensagemAtual ? (rascunhos[mensagemAtual.id] ?? mensagemAtual.textoFinal) : ''
  const textoFoiEditado = Boolean(
    mensagemAtual && textoAtual.trim() !== mensagemAtual.textoFinal,
  )

  const segundosRestantesDesfazer = desfazerAtivo
    ? Math.max(0, Math.ceil((desfazerAtivo.expiraEm - agoraMs) / 1_000))
    : 0

  const salvarTexto = useMutation({
    mutationFn: ({ id, textoFinal }: { id: string; textoFinal: string }) =>
      atualizarTextoMensagemApi(id, textoFinal),
    onMutate: () => {
      setErroAcao(null)
      setAvisoStatus(null)
    },
    onSuccess: (atualizada) => {
      queryClient.setQueryData<RespostaListaMensagensDto>(chavePreparadas, (anterior) => {
        if (!anterior) return anterior
        return {
          ...anterior,
          mensagens: anterior.mensagens.map((item) =>
            item.id === atualizada.id ? atualizada : item,
          ),
        }
      })
      setRascunhos((anterior) => {
        const proximo = { ...anterior }
        delete proximo[atualizada.id]
        return proximo
      })
      setAvisoStatus('Texto ajustado.')
    },
    onError: (falha) => {
      setErroAcao(falha instanceof Error ? falha.message : 'Não foi possível salvar o texto.')
      textareaRef.current?.focus()
    },
  })

  const marcarEnviada = useMutation({
    mutationFn: ({
      id,
      textoFinal,
      urgente,
      confirmarSaida,
    }: {
      id: string
      textoFinal?: string
      proximaId: string | null
      urgente?: boolean
      confirmarSaida?: boolean
    }) => marcarEnviadaApi(id, textoFinal, urgente, confirmarSaida),
    onMutate: () => {
      setErroAcao(null)
      setAvisoStatus(null)
    },
    onSuccess: (enviada, variaveis) => {
      setUrgenteId(null)
      setConfirmarSaidaId(null)
      if (janelaEnvioRef.current) {
        janelaEnvioRef.current.location.href = enviada.linkWhatsApp
        janelaEnvioRef.current = null
      }
      const agora = Date.now()
      setAgoraMs(agora)
      setRecemEnviada({ mensagem: enviada, proximaId: variaveis.proximaId })
      setDesfazerAtivo({ mensagem: enviada, expiraEm: agora + JANELA_DESFAZER_ENVIO_MS })
      setRascunhos((anterior) => {
        const proximo = { ...anterior }
        delete proximo[enviada.id]
        return proximo
      })

      queryClient.setQueryData<RespostaListaMensagensDto>(chavePreparadas, (anterior) => {
        if (!anterior) return anterior
        const filtradas = anterior.mensagens.filter((item) => item.id !== enviada.id)
        return {
          ...anterior,
          mensagens: filtradas,
          contagens: {
            preparadas: Math.max(0, anterior.contagens.preparadas - 1),
            enviadas: anterior.contagens.enviadas + 1,
          },
        }
      })
      void queryClient.invalidateQueries({ queryKey: chaveEnviadas })
    },
    onError: (falha) => {
      janelaEnvioRef.current?.close()
      janelaEnvioRef.current = null
      setErroAcao(
        falha instanceof Error
          ? falha.message
          : 'Não foi possível marcar a mensagem como enviada.',
      )
      void queryClient.invalidateQueries({ queryKey: chavePreparadas })
    },
  })

  const desfazerEnvio = useMutation({
    mutationFn: (id: string) => desfazerEnvioApi(id),
    onMutate: () => {
      setErroAcao(null)
      setAvisoStatus(null)
    },
    onSuccess: (reaberta) => {
      setDesfazerAtivo(null)
      setRecemEnviada(null)
      setMensagemAtivaId(reaberta.id)
      setRascunhos((anterior) => ({ ...anterior, [reaberta.id]: reaberta.textoFinal }))
      setAvisoStatus('Envio desfeito. A mensagem voltou para a fila.')
      setAba('preparada')
      void queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] })
    },
    onError: (falha) => {
      setErroAcao(falha instanceof Error ? falha.message : 'Não foi possível desfazer o envio.')
    },
  })

  const prepararDemo = useMutation({
    mutationFn: () => {
      contadorLoteDemoRef.current += 1
      return prepararDemoApi(`teste-${contadorLoteDemoRef.current}`)
    },
    onMutate: () => {
      setErroAcao(null)
      setAvisoStatus(null)
    },
    onSuccess: (resultado) => {
      setRecemEnviada(null)
      setDesfazerAtivo(null)
      setAba('preparada')
      if (resultado.mensagens[0]) {
        setMensagemAtivaId(resultado.mensagens[0].id)
      }
      setAvisoStatus(
        resultado.criadas === 1
          ? '1 mensagem de teste preparada.'
          : `${resultado.criadas} mensagens de teste preparadas.`,
      )
      void queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] })
    },
    onError: (falha) => {
      setErroAcao(
        falha instanceof Error
          ? falha.message
          : 'Não foi possível preparar as mensagens de teste.',
      )
    },
  })

  const prepararDemoLembretes = useMutation({
    mutationFn: () => prepararDemoLembretesApi(dataDemoLembretes || undefined),
    onMutate: () => {
      setErroAcao(null)
      setAvisoStatus(null)
    },
    onSuccess: (resumo) => {
      setRecemEnviada(null)
      setDesfazerAtivo(null)
      setAba('preparada')
      const base =
        resumo.mensagensCriadas === 0
          ? 'Nenhum lembrete novo para esta data.'
          : resumo.mensagensCriadas === 1
            ? '1 lembrete preparado.'
            : `${resumo.mensagensCriadas.toLocaleString('pt-BR')} lembretes preparados.`
      const sufixoSemTelefone =
        resumo.ignoradasSemTelefone > 0
          ? resumo.ignoradasSemTelefone === 1
            ? ' 1 contato sem telefone foi ignorado.'
            : ` ${resumo.ignoradasSemTelefone.toLocaleString('pt-BR')} contatos sem telefone foram ignorados.`
          : ''
      setAvisoStatus(`${base}${sufixoSemTelefone}`)
      void queryClient.invalidateQueries({ queryKey: ['comunicacao', 'mensagens', espaco.id] })
    },
    onError: (falha) => {
      setErroAcao(
        falha instanceof Error ? falha.message : 'Não foi possível preparar os lembretes do dia.',
      )
    },
  })

  const ocupado =
    salvarTexto.isPending ||
    marcarEnviada.isPending ||
    desfazerEnvio.isPending ||
    prepararDemo.isPending ||
    prepararDemoLembretes.isPending

  function calcularProximaId(atualId: string): string | null {
    const indice = listaPreparadas.findIndex((item) => item.id === atualId)
    if (indice === -1) return listaPreparadas[0]?.id ?? null
    const seguinte = listaPreparadas[indice + 1]
    if (seguinte) return seguinte.id
    const anterior = listaPreparadas.find((item) => item.id !== atualId)
    return anterior?.id ?? null
  }

  function aoClicarEnviar(evento: React.MouseEvent<HTMLAnchorElement>) {
    evento.preventDefault()
    if (!mensagemAtual || ocupado) {
      evento.preventDefault()
      return
    }
    const limpo = textoAtual.trim()
    if (!limpo) {
      evento.preventDefault()
      setErroAcao('Escreva o texto da mensagem antes de enviar.')
      textareaRef.current?.focus()
      return
    }
    janelaEnvioRef.current = window.open('about:blank', '_blank')
    if (!janelaEnvioRef.current) {
      setErroAcao('Permita abrir uma nova aba para enviar pelo WhatsApp.')
      return
    }
    janelaEnvioRef.current.opener = null
    const proximaId = calcularProximaId(mensagemAtual.id)
    marcarEnviada.mutate({
      id: mensagemAtual.id,
      textoFinal: textoFoiEditado ? limpo : undefined,
      proximaId,
      urgente: urgenteId === mensagemAtual.id,
      confirmarSaida: confirmarSaidaId === mensagemAtual.id,
    })
  }

  function avancarParaProxima() {
    if (!recemEnviada) return
    const alvo =
      listaPreparadas.find((item) => item.id === recemEnviada.proximaId) ?? listaPreparadas[0] ?? null
    setRecemEnviada(null)
    setErroAcao(null)
    setAvisoStatus(null)
    setMensagemAtivaId(alvo?.id ?? null)
  }

  const proximaDisponivel = recemEnviada
    ? listaPreparadas.find((item) => item.id === recemEnviada.proximaId) ?? listaPreparadas[0] ?? null
    : null

  const filaRestante = mensagemAtual
    ? listaPreparadas.filter((item) => item.id !== mensagemAtual.id)
    : listaPreparadas

  const posicaoAtual = mensagemAtual
    ? listaPreparadas.findIndex((item) => item.id === mensagemAtual.id) + 1
    : 0

  const contagens = consulta.data?.contagens ?? { preparadas: 0, enviadas: 0 }
  const fuso = consulta.data?.fuso ?? 'America/Sao_Paulo'

  const mostrarBarraDesfazerExterna = Boolean(
    desfazerAtivo &&
      segundosRestantesDesfazer > 0 &&
      (!recemEnviada || recemEnviada.mensagem.id !== desfazerAtivo.mensagem.id),
  )

  const tituloTela = ehLembretesDinheiro ? 'Lembretes de hoje' : 'Mensagens a enviar'
  const subtituloTela = ehLembretesDinheiro
    ? `Lembretes automáticos das ${t('cobranca', { plural: true })} que vencem em 3 dias ou venceram ontem. Toque em Enviar para abrir o WhatsApp com o texto pronto.`
    : 'Toque em Enviar para abrir o WhatsApp com o texto pronto e siga para a próxima sem voltar à lista.'
  const rotuloItemSingular = ehLembretesDinheiro ? 'lembrete' : 'mensagem'
  const rotuloItemPlural = ehLembretesDinheiro ? 'lembretes' : 'mensagens'

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{tituloTela}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">{subtituloTela}</p>
        <div className="flex flex-wrap items-center gap-3">
          {ehLembretesDinheiro ? (
            <Link
              to="/cobrancas"
              className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
            >
              Ver {t('cobranca', { plural: true })}
            </Link>
          ) : null}
          <Link
            to="/configuracoes/mensagens"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Editar modelos
          </Link>
          {demoBlocos && !ehLembretesDinheiro ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={ocupado}
              onClick={() => prepararDemo.mutate()}
            >
              {prepararDemo.isPending ? 'Preparando...' : 'Preparar 5 mensagens de teste'}
            </Button>
          ) : null}
        </div>
        {demoBlocos && ehLembretesDinheiro ? (
          <div className="mt-2 flex min-w-0 flex-wrap items-end gap-2 rounded-md border border-border bg-muted/30 p-3">
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor="data-demo-lembretes" className="text-xs text-muted-foreground">
                Data simulada (demonstração)
              </Label>
              <Input
                id="data-demo-lembretes"
                type="date"
                value={dataDemoLembretes}
                disabled={ocupado}
                onChange={(evento) => setDataDemoLembretes(evento.target.value)}
                className="min-h-11 w-full max-w-48"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={ocupado}
              onClick={() => prepararDemoLembretes.mutate()}
            >
              {prepararDemoLembretes.isPending ? 'Preparando...' : 'Preparar lembretes do dia'}
            </Button>
          </div>
        ) : null}
      </div>

      <div role="tablist" aria-label="Situação das mensagens" className="flex flex-wrap gap-2">
        <Button
          type="button"
          role="tab"
          aria-selected={aba === 'preparada'}
          variant={aba === 'preparada' ? 'default' : 'outline'}
          className="min-h-11"
          onClick={() => {
            setAba('preparada')
            setErroAcao(null)
          }}
        >
          A enviar ({contagens.preparadas.toLocaleString('pt-BR')})
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={aba === 'enviada'}
          variant={aba === 'enviada' ? 'default' : 'outline'}
          className="min-h-11"
          onClick={() => {
            setAba('enviada')
            setRecemEnviada(null)
            setErroAcao(null)
          }}
        >
          Enviadas ({contagens.enviadas.toLocaleString('pt-BR')})
        </Button>
      </div>

      {mostrarBarraDesfazerExterna && desfazerAtivo ? (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary p-3 text-sm"
        >
          <span className="min-w-0 flex-1 text-secondary-foreground wrap-anywhere">
            Enviada para {desfazerAtivo.mensagem.destinatarioNome}.
          </span>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={desfazerEnvio.isPending}
            onClick={() => desfazerEnvio.mutate(desfazerAtivo.mensagem.id)}
          >
            {desfazerEnvio.isPending ? 'Desfazendo...' : `Desfazer (${segundosRestantesDesfazer}s)`}
          </Button>
        </div>
      ) : null}

      {avisoStatus ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {avisoStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere">
          {erroAcao}
        </p>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando mensagens">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-4 w-36 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-28 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar as mensagens.'}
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
      ) : aba === 'preparada' ? (
        recemEnviada ? (
          <Card className="min-w-0">
            <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-xs font-medium text-muted-foreground">Envio registrado</p>
                <h2 className="text-lg font-semibold text-foreground wrap-anywhere">
                  {recemEnviada.mensagem.destinatarioNome}
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {formatarTelefoneExibicao(recemEnviada.mensagem.telefone)}
                </p>
              </div>

              <div
                role="status"
                className="rounded-md border border-border bg-muted/40 p-3 text-sm text-foreground wrap-anywhere"
              >
                Marcada como enviada.
                {proximaDisponivel
                  ? ` Próxima na fila: ${proximaDisponivel.destinatarioNome}.`
                  : ' Todas as mensagens da fila foram enviadas.'}
              </div>

              <div className="flex flex-wrap gap-2">
                {proximaDisponivel ? (
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={desfazerEnvio.isPending}
                    onClick={avancarParaProxima}
                  >
                    Próxima
                  </Button>
                ) : (
                  <Button
                    type="button"
                    className="min-h-11"
                    onClick={() => {
                      setRecemEnviada(null)
                      setAba('enviada')
                    }}
                  >
                    Ver enviadas
                  </Button>
                )}

                {desfazerAtivo &&
                desfazerAtivo.mensagem.id === recemEnviada.mensagem.id &&
                segundosRestantesDesfazer > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={desfazerEnvio.isPending}
                    onClick={() => desfazerEnvio.mutate(recemEnviada.mensagem.id)}
                  >
                    {desfazerEnvio.isPending
                      ? 'Desfazendo...'
                      : `Desfazer (${segundosRestantesDesfazer}s)`}
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        ) : !mensagemAtual ? (
          <Card>
            <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
              <p className="text-base font-semibold wrap-anywhere">
                {ehLembretesDinheiro
                  ? 'Nenhum lembrete para enviar hoje'
                  : 'Nenhuma mensagem a enviar'}
              </p>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {ehLembretesDinheiro
                  ? `Quando houver ${t('cobranca', { plural: true })} vencendo em 3 dias ou vencidas há 1 dia sem pagamento, os lembretes aparecem aqui.`
                  : 'Quando houver avisos ou lembretes preparados, eles aparecem aqui prontos para envio pelo WhatsApp.'}
              </p>
              {contagens.enviadas > 0 ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => setAba('enviada')}
                  >
                    Ver enviadas ({contagens.enviadas.toLocaleString('pt-BR')})
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ) : (
          <>
            <Card className="min-w-0">
              <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-xs font-medium text-muted-foreground">
                    {ehLembretesDinheiro ? 'Lembrete' : 'Mensagem'}{' '}
                    {posicaoAtual.toLocaleString('pt-BR')} de{' '}
                    {listaPreparadas.length.toLocaleString('pt-BR')}
                  </p>
                  <h2 className="text-lg font-semibold text-foreground wrap-anywhere">
                    {mensagemAtual.destinatarioNome}
                  </h2>
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {formatarTelefoneExibicao(mensagemAtual.telefone)}
                  </p>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor={`mensagem-texto-${mensagemAtual.id}`}>Texto da mensagem</Label>
                  <textarea
                    ref={textareaRef}
                    id={`mensagem-texto-${mensagemAtual.id}`}
                    className={CLASSE_TEXTAREA}
                    maxLength={LIMITE_TEXTO_MENSAGEM}
                    value={textoAtual}
                    disabled={ocupado}
                    onChange={(evento) => {
                      const novoTexto = evento.target.value
                      setRascunhos((anterior) => ({ ...anterior, [mensagemAtual.id]: novoTexto }))
                      if (erroAcao) setErroAcao(null)
                    }}
                  />
                </div>

                {mensagemAtual.pessoaSaiu ? (
                  <div
                    role="alert"
                    className="flex min-w-0 flex-col gap-2 rounded-md border border-warning/60 bg-warning/15 p-3 text-sm text-foreground wrap-anywhere"
                  >
                    <p className="font-medium wrap-anywhere">{MENSAGEM_PESSOA_SAIU_ASSISTIDO}.</p>
                    {espaco.papel === 'dono' ? (
                      <label className="flex min-h-11 items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1 shrink-0"
                          checked={confirmarSaidaId === mensagemAtual.id}
                          disabled={ocupado}
                          onChange={(evento) => {
                            setConfirmarSaidaId(evento.target.checked ? mensagemAtual.id : null)
                            if (erroAcao) setErroAcao(null)
                          }}
                        />
                        <span className="min-w-0 wrap-anywhere">
                          Confirmo que quero enviar esta mensagem mesmo assim.
                        </span>
                      </label>
                    ) : (
                      <p className="text-xs text-muted-foreground wrap-anywhere">
                        Apenas o dono pode confirmar o envio mesmo assim.
                      </p>
                    )}
                  </div>
                ) : null}

                {espaco.papel === 'dono' && <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={urgenteId === mensagemAtual.id} disabled={ocupado} onChange={(e) => setUrgenteId(e.target.checked ? mensagemAtual.id : null)} />
                  Aviso urgente: aprovo ultrapassar o limite semanal. O silêncio continua valendo.
                </label>}
                {mensagemAtual.motivoRegra && <p role="status">{mensagemAtual.motivoRegra}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href="#enviar"
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-disabled={ocupado || !textoAtual.trim() ? 'true' : undefined}
                    className={CLASSE_LINK_BOTAO_PRIMARIO}
                    onClick={aoClicarEnviar}
                  >
                    {marcarEnviada.isPending ? 'Marcando...' : 'Enviar'}
                  </a>

                  {textoFoiEditado ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={ocupado}
                      onClick={() => {
                        const limpo = textoAtual.trim()
                        if (!limpo) {
                          setErroAcao('Escreva o texto da mensagem.')
                          textareaRef.current?.focus()
                          return
                        }
                        salvarTexto.mutate({ id: mensagemAtual.id, textoFinal: limpo })
                      }}
                    >
                      {salvarTexto.isPending ? 'Salvando...' : 'Salvar texto'}
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            {filaRestante.length > 0 ? (
              <section aria-label="Próximas da fila" className="flex min-w-0 flex-col gap-2">
                <h2 className="text-sm font-semibold text-muted-foreground">
                  {filaRestante.length === 1
                    ? `Mais 1 ${rotuloItemSingular} na fila`
                    : `Mais ${filaRestante.length.toLocaleString('pt-BR')} ${rotuloItemPlural} na fila`}
                </h2>
                <ul className="flex min-w-0 flex-col gap-2">
                  {filaRestante.map((item) => (
                    <li key={item.id} className="min-w-0">
                      <Card className="min-w-0">
                        <CardContent className="flex min-w-0 flex-col gap-2 py-4">
                          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                            <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                              {item.destinatarioNome}
                            </span>
                            <span className="text-xs text-muted-foreground wrap-anywhere">
                              {formatarTelefoneExibicao(item.telefone)}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
                            {item.textoFinal}
                          </p>
                          <div>
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-11"
                              disabled={ocupado}
                              onClick={() => {
                                setMensagemAtivaId(item.id)
                                setErroAcao(null)
                                setAvisoStatus(null)
                              }}
                            >
                              Abrir agora
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )
      ) : listaEnviadas.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {ehLembretesDinheiro
                ? 'Nenhum lembrete enviado ainda'
                : 'Nenhuma mensagem enviada ainda'}
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {ehLembretesDinheiro
                ? 'Os lembretes marcados como enviados aparecem aqui para conferência.'
                : 'As mensagens marcadas como enviadas aparecem aqui para conferência.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Mensagens enviadas" className="flex min-w-0 flex-col gap-3">
          {listaEnviadas.map((item) => (
            <li key={item.id} className="min-w-0">
              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
                  <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                    <h2 className="min-w-0 text-base font-semibold text-foreground wrap-anywhere">
                      {item.destinatarioNome}
                    </h2>
                    <span className="text-xs text-muted-foreground wrap-anywhere">
                      {descreverSituacao(item, fuso)}
                    </span>
                  </div>
                  {explicarFalhaMensagem(item) ? (
                    <p className="text-sm text-destructive wrap-anywhere">{explicarFalhaMensagem(item)}</p>
                  ) : null}
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {formatarTelefoneExibicao(item.telefone)}
                  </p>
                  <p className="whitespace-pre-wrap text-sm text-foreground wrap-anywhere">
                    {item.textoFinal}
                  </p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
