import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { StickyNote } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarCabecalhoDia } from '@/lib/agenda'
import { flexaoGenero } from '@/lib/implantacao'
import { esquemaDadosFilaObservacao, TIPO_FILA_OBSERVACAO } from '@/lib/observacoes'
import {
  contarSituacoesPresenca,
  formatarContadorPresenca,
  proximaSituacaoPresenca,
  ROTULOS_SITUACAO_PRESENCA,
  selecionarItensParaEnvioPresenca,
  situacaoInicialPessoa,
  TIPO_FILA_PRESENCA,
  type ListaPresencaCompromissoDto,
  type SituacaoCicloPresenca,
  type SituacaoPresenca,
  type SituacaoVisitantePresenca,
} from '@/lib/presencas'
import { listaLocal } from './preparo-dia'
import { limparContextoLocal } from './fila/banco'
import type { EspacoUsuario } from './espacos-api'
import type { ValorContextoFila } from './fila/contexto-fila'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: { message?: string }
}

interface ItemRecusaExibicao {
  id: string
  nome: string
  mensagem: string
}

type EstadoEnvioChamada =
  | { tipo: 'sucesso'; mensagem: string }
  | { tipo: 'sem_mudanca'; mensagem: string }
  | { tipo: 'aguardando_envio'; quantidade: number }
  | { tipo: 'recusado'; itens: ItemRecusaExibicao[]; aceitos: number }
  | { tipo: 'erro'; mensagem: string }

type EstadoAvisoObservacao =
  | { tipo: 'sucesso'; mensagem: string }
  | { tipo: 'fila'; mensagem: string }
  | { tipo: 'erro'; mensagem: string }

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    return corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function buscarListaPresencaApi(
  compromissoId: string,
  espacoId: string,
  signal?: AbortSignal,
): Promise<ListaPresencaCompromissoDto> {
  if (navigator.onLine === false) return listaLocal(espacoId, compromissoId)
  let resposta: Response
  try {
    resposta = await fetch(
      `/api/presencas/compromissos/${encodeURIComponent(compromissoId)}`,
      { credentials: 'same-origin', signal },
    )
  } catch {
    return listaLocal(espacoId, compromissoId)
  }
  if (resposta.status === 401) await limparContextoLocal()
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'))
  }
  return (await resposta.json()) as ListaPresencaCompromissoDto
}

function classeSeloSituacao(situacao: SituacaoPresenca): string {
  if (situacao === 'presente') {
    return 'bg-success/15 text-success'
  }
  if (situacao === 'falta') {
    return 'bg-destructive/15 text-destructive'
  }
  if (situacao === 'experimental') {
    return 'bg-primary/15 text-primary'
  }
  if (situacao === 'visitante') {
    return 'bg-secondary text-secondary-foreground'
  }
  return 'bg-warning/20 text-foreground'
}

function classeBordaLinha(situacao: SituacaoPresenca): string {
  if (situacao === 'falta') {
    return 'border-destructive/40 bg-destructive/5 hover:bg-destructive/10'
  }
  if (situacao === 'falta_justificada') {
    return 'border-warning/60 bg-warning/10 hover:bg-warning/15'
  }
  if (situacao === 'experimental') {
    return 'border-primary/40 bg-primary/5 hover:bg-primary/10'
  }
  return 'border-border bg-card hover:bg-accent/40'
}

interface VisitanteRascunho {
  localId: string
  nome: string
  situacao: SituacaoVisitantePresenca
}

function classeSeloVisitante(situacao: SituacaoVisitantePresenca): string {
  if (situacao === 'experimental') {
    return 'bg-primary/15 text-primary'
  }
  return 'bg-secondary text-secondary-foreground'
}

function calcularCarimboFechamento(
  pessoas: ListaPresencaCompromissoDto['pessoas'],
  visitantes: ListaPresencaCompromissoDto['visitantes'] = [],
  experimentais: ListaPresencaCompromissoDto['experimentais'] = [],
): string {
  let maximoMs = 0
  for (const pessoa of pessoas) {
    if (!pessoa.marcadoEm) continue
    const parsed = Date.parse(pessoa.marcadoEm)
    if (Number.isFinite(parsed) && parsed > maximoMs) {
      maximoMs = parsed
    }
  }
  for (const experimental of experimentais) {
    const parsed = Date.parse(experimental.marcadoEm ?? '')
    if (Number.isFinite(parsed) && parsed > maximoMs) {
      maximoMs = parsed
    }
  }
  for (const visitante of visitantes) {
    const parsed = Date.parse(visitante.marcadoEm)
    if (Number.isFinite(parsed) && parsed > maximoMs) {
      maximoMs = parsed
    }
  }
  const agora = Date.now()
  return new Date(agora > maximoMs ? agora : maximoMs + 1).toISOString()
}

export default function TelaChamada({
  espaco,
  compromissoId,
  fila,
}: {
  espaco: EspacoUsuario
  compromissoId: string
  fila: ValorContextoFila
}) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const { adicionarEmLote, enviarAgora, recarregarResumo, descartarRecusados, itensEspaco } = fila

  const [alteracoes, setAlteracoes] = useState<Record<string, SituacaoCicloPresenca>>({})
  const [escolhasExperimentais, setEscolhasExperimentais] = useState<Record<string, boolean>>({})
  const [visitantesNovos, setVisitantesNovos] = useState<VisitanteRascunho[]>([])
  const [formularioVisitanteAberto, setFormularioVisitanteAberto] = useState(false)
  const [nomeVisitante, setNomeVisitante] = useState('')
  const [erroVisitante, setErroVisitante] = useState<string | null>(null)
  const [observacaoPessoaId, setObservacaoPessoaId] = useState<string | null>(null)
  const [textoObservacao, setTextoObservacao] = useState('')
  const [saudeObservacao, setSaudeObservacao] = useState(false)
  const [erroObservacao, setErroObservacao] = useState<string | null>(null)
  const [salvandoObservacao, setSalvandoObservacao] = useState(false)
  const [avisoObservacao, setAvisoObservacao] = useState<EstadoAvisoObservacao | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [resultadoEnvio, setResultadoEnvio] = useState<EstadoEnvioChamada | null>(null)
  const contadorRascunhoRef = useRef(0)
  const inputNomeVisitanteRef = useRef<HTMLInputElement | null>(null)
  const campoObservacaoRef = useRef<HTMLTextAreaElement | null>(null)
  const salvandoObservacaoRef = useRef(false)
  const botoesNotaRef = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    if (formularioVisitanteAberto) {
      inputNomeVisitanteRef.current?.focus()
    }
  }, [formularioVisitanteAberto])

  useEffect(() => {
    if (observacaoPessoaId) {
      campoObservacaoRef.current?.focus()
    }
  }, [observacaoPessoaId])

  const consulta = useQuery({
    queryKey: ['presenca-compromisso', espaco.id, compromissoId],
    queryFn: ({ signal }) => buscarListaPresencaApi(compromissoId, espaco.id, signal),
    retry: false,
    networkMode: 'always',
    refetchInterval: () => navigator.onLine === false ? 30_000 : false,
    refetchOnReconnect: true,
  })

  const dados = consulta.data

  const escolhasAtuais = useMemo(() => {
    if (!dados) return {} as Record<string, SituacaoPresenca>
    const mapa: Record<string, SituacaoPresenca> = {}
    for (const pessoa of dados.pessoas) {
      mapa[pessoa.pessoaId] =
        alteracoes[pessoa.pessoaId] ??
        situacaoInicialPessoa(pessoa.situacaoAtual, dados.padraoSituacao)
    }
    return mapa
  }, [dados, alteracoes])

  const visitantesSalvos = useMemo(() => dados?.visitantes ?? [], [dados?.visitantes])
  // Interessados com experimental marcada (VND.1): quem ainda não foi marcado conta como "não veio".
  const experimentais = useMemo(
    () =>
      (dados?.experimentais ?? []).map((e) => ({
        ...e,
        veioAgora: escolhasExperimentais[e.oportunidadeId] ?? e.veio ?? false,
      })),
    [dados?.experimentais, escolhasExperimentais],
  )

  const notasNaFilaPorPessoa = useMemo(() => {
    const mapa = new Map<string, number>()
    for (const item of itensEspaco) {
      if (
        item.tipo !== TIPO_FILA_OBSERVACAO ||
        item.situacao !== 'pendente' ||
        item.dados.compromissoId !== compromissoId ||
        typeof item.dados.pessoaId !== 'string'
      ) {
        continue
      }
      mapa.set(item.dados.pessoaId, (mapa.get(item.dados.pessoaId) ?? 0) + 1)
    }
    return mapa
  }, [itensEspaco, compromissoId])

  const contagem = useMemo(() => {
    const situacoes: SituacaoPresenca[] = [
      ...Object.values(escolhasAtuais),
      ...visitantesSalvos.map((v) => v.situacao),
      ...visitantesNovos.map((v) => v.situacao),
      ...experimentais.filter((e) => e.veioAgora).map(() => 'experimental' as const),
    ]
    return contarSituacoesPresenca(situacoes)
  }, [escolhasAtuais, visitantesSalvos, visitantesNovos, experimentais])
  const textoContador = formatarContadorPresenca(contagem)

  const termoPresenca = t('presenca')
  const termoPresencaMaiusculo = t('presenca', { maiuscula: true })
  const termoPresencaFeita = `${termoPresencaMaiusculo} ${flexaoGenero(t, 'presenca', 'feito', 'feita')}`
  const termoCompromisso = t('compromisso')
  const termoCompromissoMaiusculo = t('compromisso', { maiuscula: true })
  const termoCliente = t('cliente')
  const termoGrupo = t('grupo')
  const termoExperienciaMaiusculo = t('experiencia', { maiuscula: true })

  const bloqueadoPorCompromisso = Boolean(
    dados && (dados.compromisso.situacao === 'cancelada' || dados.aulaFutura),
  )

  function abrirFormularioVisitante() {
    if (salvando || bloqueadoPorCompromisso) return
    setErroVisitante(null)
    setFormularioVisitanteAberto(true)
  }

  function fecharFormularioVisitante() {
    setFormularioVisitanteAberto(false)
    setNomeVisitante('')
    setErroVisitante(null)
  }

  function adicionarVisitante(situacao: SituacaoVisitantePresenca) {
    if (salvando || bloqueadoPorCompromisso) return
    const limpo = nomeVisitante.trim()
    if (!limpo) {
      setErroVisitante('Informe o nome.')
      inputNomeVisitanteRef.current?.focus()
      return
    }
    if (limpo.length > 120) {
      setErroVisitante('O nome pode ter no máximo 120 caracteres.')
      inputNomeVisitanteRef.current?.focus()
      return
    }
    contadorRascunhoRef.current += 1
    setVisitantesNovos((anterior) => [
      ...anterior,
      { localId: `visitante-${contadorRascunhoRef.current}`, nome: limpo, situacao },
    ])
    setNomeVisitante('')
    setErroVisitante(null)
    setFormularioVisitanteAberto(false)
    setResultadoEnvio(null)
  }

  function removerVisitanteNovo(localId: string) {
    if (salvando) return
    setVisitantesNovos((anterior) => anterior.filter((v) => v.localId !== localId))
  }

  function alternarObservacaoPessoa(pessoaId: string) {
    if (salvando || salvandoObservacao || bloqueadoPorCompromisso) return
    if (observacaoPessoaId === pessoaId) {
      setObservacaoPessoaId(null)
      setTextoObservacao('')
      setSaudeObservacao(false)
      setErroObservacao(null)
      return
    }
    setObservacaoPessoaId(pessoaId)
    setTextoObservacao('')
    setSaudeObservacao(false)
    setErroObservacao(null)
    setAvisoObservacao(null)
  }

  function fecharObservacao(pessoaId: string) {
    setObservacaoPessoaId(null)
    setTextoObservacao('')
    setSaudeObservacao(false)
    setErroObservacao(null)
    botoesNotaRef.current.get(pessoaId)?.focus()
  }

  async function aoSalvarObservacao(pessoaId: string, pessoaNome: string) {
    if (!dados || salvandoObservacaoRef.current || salvando || bloqueadoPorCompromisso) return
    setErroObservacao(null)
    setAvisoObservacao(null)

    const validado = esquemaDadosFilaObservacao.safeParse({
      pessoaId,
      compromissoId: dados.compromisso.id,
      texto: textoObservacao,
      saude: saudeObservacao,
    })
    if (!validado.success) {
      setErroObservacao(validado.error.issues[0]?.message ?? 'Escreva a observação.')
      campoObservacaoRef.current?.focus()
      return
    }

    salvandoObservacaoRef.current = true
    setSalvandoObservacao(true)
    try {
      const criados = await adicionarEmLote(TIPO_FILA_OBSERVACAO, [validado.data])
      const criado = criados[0]
      if (!criado) {
        setAvisoObservacao({
          tipo: 'erro',
          mensagem: 'Não foi possível guardar a observação na fila.',
        })
        return
      }

      let resultado = await enviarAgora()
      if (resultado?.puladoPorTrava) {
        await new Promise<void>((resolver) => setTimeout(resolver, 150))
        resultado = await enviarAgora()
      }

      if (resultado?.sessaoInvalida) {
        return
      }

      if (resultado?.espacoDivergente) {
        setAvisoObservacao({
          tipo: 'erro',
          mensagem: 'O espaço ativo mudou. Troque de espaço para enviar.',
        })
        return
      }

      if (resultado?.semPermissao) {
        setAvisoObservacao({
          tipo: 'erro',
          mensagem: 'Você não tem permissão para registrar esta observação.',
        })
        return
      }

      const itensFilaAtual = await recarregarResumo()
      const itemAtual = itensFilaAtual.find((item) => item.id === criado.id)

      if (itemAtual?.situacao === 'recusado') {
        setAvisoObservacao({
          tipo: 'erro',
          mensagem: `${pessoaNome}: ${itemAtual.mensagemRecusa ?? 'Observação recusada pelo servidor.'}`,
        })
        setObservacaoPessoaId(null)
        setTextoObservacao('')
        setSaudeObservacao(false)
        botoesNotaRef.current.get(pessoaId)?.focus()
        return
      }

      setObservacaoPessoaId(null)
      setTextoObservacao('')
      setSaudeObservacao(false)

      if (itemAtual?.situacao === 'pendente' || !resultado || resultado.erroRede || resultado.puladoPorTrava) {
        setAvisoObservacao({
          tipo: 'fila',
          mensagem: `Observação sobre ${pessoaNome} guardada na fila. O texto sai do celular assim que for enviado.`,
        })
        botoesNotaRef.current.get(pessoaId)?.focus()
        return
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['observacoes', espaco.id, pessoaId] }),
        queryClient.invalidateQueries({
          queryKey: ['presenca-compromisso', espaco.id, compromissoId],
        }),
      ])
      setAvisoObservacao({
        tipo: 'sucesso',
        mensagem: `Observação sobre ${pessoaNome} salva na ficha.`,
      })
      botoesNotaRef.current.get(pessoaId)?.focus()
    } catch {
      setAvisoObservacao({
        tipo: 'erro',
        mensagem: 'Não foi possível salvar a observação no momento.',
      })
    } finally {
      salvandoObservacaoRef.current = false
      setSalvandoObservacao(false)
    }
  }

  function aoTocarPessoa(pessoaId: string) {
    if (salvando || bloqueadoPorCompromisso) return
    const atual = escolhasAtuais[pessoaId] ?? 'presente'
    setResultadoEnvio(null)
    setAlteracoes((anterior) => ({
      ...anterior,
      [pessoaId]: proximaSituacaoPresenca(atual),
    }))
  }

  function aoTocarExperimental(oportunidadeId: string, veio: boolean) {
    if (salvando || bloqueadoPorCompromisso) return
    setResultadoEnvio(null)
    setEscolhasExperimentais((anterior) => ({ ...anterior, [oportunidadeId]: veio }))
  }

  async function aoFecharChamada() {
    if (
      !dados ||
      salvando ||
      bloqueadoPorCompromisso ||
      (dados.pessoas.length === 0 && visitantesNovos.length === 0 && experimentais.length === 0)
    ) {
      return
    }

    const itensPessoas = selecionarItensParaEnvioPresenca({
      pessoas: dados.pessoas,
      escolhas: escolhasAtuais,
      jaRegistrada: dados.jaRegistrada,
      padraoSituacao: dados.padraoSituacao,
    })

    const itensExperimentais = experimentais.filter((e) => e.veio !== e.veioAgora)
    const totalItens = itensPessoas.length + visitantesNovos.length + itensExperimentais.length
    if (totalItens === 0) {
      setResultadoEnvio({
        tipo: 'sem_mudanca',
        mensagem: 'Nenhuma alteração para salvar.',
      })
      return
    }

    setSalvando(true)
    setResultadoEnvio(null)

    try {
      const marcadoEm = calcularCarimboFechamento(dados.pessoas, visitantesSalvos, dados.experimentais)
      const nomesLote: string[] = []
      const payloadLote: Array<Record<string, unknown>> = []

      for (const item of itensPessoas) {
        nomesLote.push(item.nome)
        payloadLote.push({
          compromissoId: dados.compromisso.id,
          pessoaId: item.pessoaId,
          nomeVisitante: null,
          situacao: item.situacao,
          marcadoEm,
        })
      }

      for (const visitante of visitantesNovos) {
        nomesLote.push(visitante.nome)
        payloadLote.push({
          compromissoId: dados.compromisso.id,
          pessoaId: null,
          nomeVisitante: visitante.nome,
          situacao: visitante.situacao,
          marcadoEm,
        })
      }

      for (const experimental of itensExperimentais) {
        nomesLote.push(experimental.nome)
        payloadLote.push({
          compromissoId: dados.compromisso.id,
          oportunidadeId: experimental.oportunidadeId,
          pessoaId: null,
          nomeVisitante: experimental.nome,
          situacao: experimental.veioAgora ? 'experimental' : 'falta',
          marcadoEm,
        })
      }

      const criados = await adicionarEmLote(TIPO_FILA_PRESENCA, payloadLote)
      const mapaItemParaNome = new Map<string, string>()
      for (let i = 0; i < criados.length; i++) {
        mapaItemParaNome.set(criados[i]!.id, nomesLote[i]!)
      }

      let resultado = await enviarAgora()
      if (resultado?.puladoPorTrava) {
        await new Promise<void>((resolver) => setTimeout(resolver, 150))
        resultado = await enviarAgora()
      }

      if (!resultado || resultado.erroRede || resultado.puladoPorTrava) {
        setVisitantesNovos([])
        await queryClient.invalidateQueries({
          queryKey: ['presenca-compromisso', espaco.id, compromissoId],
        })
        setResultadoEnvio({
          tipo: 'aguardando_envio',
          quantidade: totalItens,
        })
        return
      }

      if (resultado.sessaoInvalida) {
        return
      }

      if (resultado.espacoDivergente) {
        setResultadoEnvio({
          tipo: 'erro',
          mensagem: 'O espaço ativo mudou. Troque de espaço para enviar.',
        })
        return
      }

      if (resultado.semPermissao) {
        setResultadoEnvio({
          tipo: 'erro',
          mensagem: 'Você não tem permissão para registrar esta ação.',
        })
        return
      }

      if (resultado.recusados > 0) {
        setVisitantesNovos([])
        const itensFilaAtual = await recarregarResumo()
        const recusadosLote: ItemRecusaExibicao[] = itensFilaAtual
          .filter((item) => item.situacao === 'recusado' && mapaItemParaNome.has(item.id))
          .map((item) => ({
            id: item.id,
            nome: mapaItemParaNome.get(item.id) ?? 'Registro',
            mensagem: item.mensagemRecusa ?? 'Item não pôde ser registrado.',
          }))

        if (resultado.aceitos > 0) {
          await queryClient.invalidateQueries({
            queryKey: ['presenca-compromisso', espaco.id, compromissoId],
          })
          await queryClient.invalidateQueries({ queryKey: ['presenca-sem-registro', espaco.id] })
          await queryClient.invalidateQueries({ queryKey: ['agenda-semana', espaco.id] })
          await queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] })
          await queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] })
        }

        setResultadoEnvio({
          tipo: 'recusado',
          itens:
            recusadosLote.length > 0
              ? recusadosLote
              : [
                  {
                    id: 'lote',
                    nome: termoPresencaMaiusculo,
                    mensagem: 'Algumas marcações foram recusadas pelo servidor.',
                  },
                ],
          aceitos: resultado.aceitos,
        })
        return
      }

      setAlteracoes({})
      setEscolhasExperimentais({})
      setVisitantesNovos([])
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['presenca-compromisso', espaco.id, compromissoId],
        }),
        queryClient.invalidateQueries({ queryKey: ['presenca-sem-registro', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['agenda-semana', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] }),
      ])

      setResultadoEnvio({
        tipo: 'sucesso',
        mensagem: `${termoPresencaFeita}.`,
      })
    } catch {
      setResultadoEnvio({
        tipo: 'erro',
        mensagem: 'Não foi possível salvar no momento.',
      })
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          to="/hoje"
          className="inline-flex min-h-11 items-center self-start text-sm text-primary underline"
        >
          Voltar para Hoje
        </Link>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold wrap-anywhere">{termoPresencaMaiusculo}</h1>
          {dados?.compromisso.situacao === 'realizada' ? (
            <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
              {termoPresencaFeita}
            </span>
          ) : null}
        </div>
        {dados ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {dados.compromisso.grupoNome ?? `${termoCompromissoMaiusculo} avulso`} ·{' '}
            {formatarCabecalhoDia(dados.compromisso.dia)} às {dados.compromisso.horaInicio} ·{' '}
            {dados.compromisso.localNome}
          </p>
        ) : null}
      </div>

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${termoPresenca}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-44 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
            <div className="h-12 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold wrap-anywhere">
              Não foi possível carregar {t('presenca', { artigo: true })}
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Ocorreu um problema ao falar com o servidor.'}
            </p>
            <div>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : !dados ? null : (
        <>
          {dados.compromisso.situacao === 'cancelada' ? (
            <Card>
              <CardContent role="alert" className="flex min-w-0 flex-col gap-2 pt-6">
                <p className="font-medium text-foreground wrap-anywhere">
                  {flexaoGenero(t, 'compromisso', 'Este', 'Esta')} {termoCompromisso} foi{' '}
                  {flexaoGenero(t, 'compromisso', 'cancelado', 'cancelada')} na agenda.
                </p>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Não é possível registrar {t('presenca', { artigo: true })} para um horário cancelado.
                </p>
              </CardContent>
            </Card>
          ) : dados.aulaFutura ? (
            <Card>
              <CardContent role="alert" className="flex min-w-0 flex-col gap-2 pt-6">
                <p className="font-medium text-foreground wrap-anywhere">
                  {flexaoGenero(t, 'compromisso', 'Este', 'Esta')} {termoCompromisso} ainda não aconteceu.
                </p>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  O registro fica disponível no dia {formatarCabecalhoDia(dados.compromisso.dia)}.
                </p>
              </CardContent>
            </Card>
          ) : null}

          {!bloqueadoPorCompromisso && espaco.papel === 'equipe' && dados.prazoEquipeEncerrado ? (
            <p
              role="status"
              className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm text-foreground wrap-anywhere"
            >
              O prazo de correção para a equipe se encerrou (até o fim do dia seguinte). Se precisar alterar, peça ao responsável pela escola.
            </p>
          ) : null}

          {resultadoEnvio?.tipo === 'sucesso' ? (
            <div
              role="status"
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2.5 text-sm text-foreground"
            >
              <span className="font-medium wrap-anywhere">{resultadoEnvio.mensagem}</span>
              <Link to="/demo/agenda" className="inline-flex min-h-11 items-center text-primary underline">
                Ver agenda
              </Link>
            </div>
          ) : null}

          {resultadoEnvio?.tipo === 'sem_mudanca' ? (
            <p
              role="status"
              className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground wrap-anywhere"
            >
              {resultadoEnvio.mensagem}
            </p>
          ) : null}

          {resultadoEnvio?.tipo === 'aguardando_envio' ? (
            <div
              role="status"
              className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2.5 text-sm text-foreground wrap-anywhere"
            >
              <p className="font-medium">
                {resultadoEnvio.quantidade === 1
                  ? '1 marcação guardada na fila, aguardando envio.'
                  : `${resultadoEnvio.quantidade} marcações guardadas na fila, aguardando envio.`}
              </p>
              <p className="mt-1 text-muted-foreground">
                Assim que o sinal voltar, o envio será concluído automaticamente.
              </p>
            </div>
          ) : null}

          {resultadoEnvio?.tipo === 'erro' ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive wrap-anywhere"
            >
              {resultadoEnvio.mensagem}
            </p>
          ) : null}

          {resultadoEnvio?.tipo === 'recusado' ? (
            <div
              role="alert"
              className="flex min-w-0 flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-3 text-sm text-destructive"
            >
              <p className="font-medium wrap-anywhere">
                {resultadoEnvio.itens.length === 1
                  ? '1 marcação foi recusada pelo servidor:'
                  : `${resultadoEnvio.itens.length} marcações foram recusadas pelo servidor:`}
              </p>
              {new Set(resultadoEnvio.itens.map((i) => i.mensagem)).size === 1 &&
              resultadoEnvio.itens.length > 5 ? (
                <p className="wrap-anywhere">{resultadoEnvio.itens[0]!.mensagem}</p>
              ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                  {resultadoEnvio.itens.map((item) => (
                    <li key={item.id} className="wrap-anywhere">
                      <span className="font-medium">{item.nome}:</span> {item.mensagem}
                    </li>
                  ))}
                </ul>
              )}
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 border-destructive/40 text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    void descartarRecusados().then(() => setResultadoEnvio(null))
                  }}
                >
                  Descartar recusados
                </Button>
              </div>
            </div>
          ) : null}

          {avisoObservacao?.tipo === 'sucesso' ? (
            <p
              role="status"
              className="rounded-md border border-success/40 bg-success/10 px-3 py-2.5 text-sm font-medium text-foreground wrap-anywhere"
            >
              {avisoObservacao.mensagem}
            </p>
          ) : null}

          {avisoObservacao?.tipo === 'fila' ? (
            <p
              role="status"
              className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2.5 text-sm text-foreground wrap-anywhere"
            >
              {avisoObservacao.mensagem}
            </p>
          ) : null}

          {avisoObservacao?.tipo === 'erro' ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive wrap-anywhere"
            >
              {avisoObservacao.mensagem}
            </p>
          ) : null}

          {!bloqueadoPorCompromisso ? (
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={salvando}
                  aria-expanded={formularioVisitanteAberto}
                  onClick={() =>
                    formularioVisitanteAberto
                      ? fecharFormularioVisitante()
                      : abrirFormularioVisitante()
                  }
                >
                  + Visitante
                </Button>
              </div>

              {formularioVisitanteAberto ? (
                <Card role="region" aria-label="Adicionar visitante" className="min-w-0">
                  <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label htmlFor="chamada-nome-visitante">Nome</Label>
                      <Input
                        ref={inputNomeVisitanteRef}
                        id="chamada-nome-visitante"
                        autoComplete="off"
                        maxLength={120}
                        placeholder="Nome de quem veio participar"
                        value={nomeVisitante}
                        disabled={salvando}
                        onChange={(e) => {
                          setNomeVisitante(e.target.value)
                          if (erroVisitante) setErroVisitante(null)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') fecharFormularioVisitante()
                        }}
                      />
                    </div>
                    {erroVisitante ? (
                      <p role="alert" className="text-sm text-destructive wrap-anywhere">
                        {erroVisitante}
                      </p>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap gap-2">
                      <Button
                        type="button"
                        className="min-h-11 flex-1"
                        disabled={salvando}
                        onClick={() => adicionarVisitante('experimental')}
                      >
                        {termoExperienciaMaiusculo}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 flex-1"
                        disabled={salvando}
                        onClick={() => adicionarVisitante('visitante')}
                      >
                        Visitante
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-11"
                        disabled={salvando}
                        onClick={fecharFormularioVisitante}
                      >
                        Cancelar
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ) : null}
            </div>
          ) : null}

          {dados.pessoas.length === 0 &&
          visitantesSalvos.length === 0 &&
          experimentais.length === 0 &&
          visitantesNovos.length === 0 ? (
            <Card>
              <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                <p className="text-base font-medium text-foreground wrap-anywhere">
                  {flexaoGenero(t, 'cliente', 'Nenhum', 'Nenhuma')} {termoCliente}{' '}
                  {flexaoGenero(t, 'cliente', 'ativo', 'ativa')}{' '}
                  {flexaoGenero(t, 'grupo', 'neste', 'nesta')} {termoGrupo} nesta data.
                </p>
                <Link
                  to="/hoje"
                  className="inline-flex min-h-11 items-center self-start text-sm text-primary underline"
                >
                  Voltar para Hoje
                </Link>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-secondary px-3 py-2 text-sm">
                <p role="status" className="font-medium text-secondary-foreground wrap-anywhere">
                  {textoContador}
                </p>
                {!bloqueadoPorCompromisso && (dados.pessoas.length > 0 || experimentais.length > 0) ? (
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    Toque no nome para mudar
                  </span>
                ) : null}
              </div>

              <ul aria-label={`Lista de ${termoPresenca}`} className="flex min-w-0 flex-col gap-2">
                {dados.pessoas.map((pessoa) => {
                  const situacao = escolhasAtuais[pessoa.pessoaId] ?? dados.padraoSituacao
                  const proxima = proximaSituacaoPresenca(situacao)
                  const rotuloAtual = ROTULOS_SITUACAO_PRESENCA[situacao]
                  const rotuloProxima = ROTULOS_SITUACAO_PRESENCA[proxima]
                  const notaAberta = observacaoPessoaId === pessoa.pessoaId
                  const notasNaFila = notasNaFilaPorPessoa.get(pessoa.pessoaId) ?? 0
                  const idCampoTexto = `chamada-obs-texto-${pessoa.pessoaId}`
                  const idCampoSaude = `chamada-obs-saude-${pessoa.pessoaId}`
                  const idAjudaObs = `chamada-obs-ajuda-${pessoa.pessoaId}`
                  const idErroObs = `chamada-obs-erro-${pessoa.pessoaId}`
                  return (
                    <li key={pessoa.pessoaId} className="flex min-w-0 flex-col gap-2">
                      <div
                        className={`flex min-h-12 w-full min-w-0 items-stretch rounded-md border transition-colors ${classeBordaLinha(situacao)}`}
                      >
                        <button
                          type="button"
                          disabled={salvando || bloqueadoPorCompromisso}
                          onClick={() => aoTocarPessoa(pessoa.pessoaId)}
                          aria-label={`${pessoa.nome}: ${rotuloAtual}.${pessoa.temAlerta ? ' Tem alerta, ver ficha.' : ''} Toque para marcar como ${rotuloProxima}`}
                          className="flex min-h-12 min-w-0 flex-1 cursor-pointer flex-wrap items-center justify-between gap-2 rounded-l-md px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <span className="flex min-w-0 flex-1 basis-32 flex-col gap-0.5">
                            <span className="text-base font-medium leading-snug text-foreground wrap-anywhere">
                              {pessoa.nome}
                              {pessoa.temAlerta ? (
                                <span className="block text-sm text-warning">Tem alerta, ver ficha</span>
                              ) : null}
                            </span>
                            {pessoa.nivel ? (
                              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                {pessoa.nivel.cor ? (
                                  <span
                                    aria-hidden="true"
                                    className="inline-block size-2.5 shrink-0 rounded-full border border-border"
                                    style={{ backgroundColor: pessoa.nivel.cor }}
                                  />
                                ) : null}
                                <span className="min-w-0 wrap-anywhere">{pessoa.nivel.nome}</span>
                              </span>
                            ) : null}
                            {notasNaFila > 0 ? (
                              <span className="text-xs font-medium text-warning wrap-anywhere">
                                {notasNaFila === 1 ? '1 nota na fila' : `${notasNaFila} notas na fila`}
                              </span>
                            ) : null}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-medium ${classeSeloSituacao(situacao)}`}
                          >
                            {rotuloAtual}
                          </span>
                        </button>
                        <button
                          ref={(el) => {
                            if (el) botoesNotaRef.current.set(pessoa.pessoaId, el)
                            else botoesNotaRef.current.delete(pessoa.pessoaId)
                          }}
                          type="button"
                          disabled={salvando || salvandoObservacao || bloqueadoPorCompromisso}
                          aria-label={
                            notasNaFila > 0
                              ? `Anotar observação sobre ${pessoa.nome} (${notasNaFila === 1 ? '1 nota na fila' : `${notasNaFila} notas na fila`})`
                              : `Anotar observação sobre ${pessoa.nome}`
                          }
                          aria-expanded={notaAberta}
                          aria-controls={notaAberta ? `chamada-obs-form-${pessoa.pessoaId}` : undefined}
                          onClick={() => alternarObservacaoPessoa(pessoa.pessoaId)}
                          className={`inline-flex min-h-12 w-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-r-md border-l border-border/60 transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                            notaAberta ? 'bg-accent/60 text-foreground' : 'text-muted-foreground'
                          } ${notasNaFila > 0 ? 'text-warning' : ''}`}
                        >
                          <StickyNote aria-hidden="true" className="size-4 shrink-0" />
                        </button>
                      </div>

                      {notaAberta ? (
                        <Card
                          id={`chamada-obs-form-${pessoa.pessoaId}`}
                          role="region"
                          aria-label={`Formulário de observação sobre ${pessoa.nome}`}
                          className="min-w-0"
                        >
                          <CardContent className="pt-4">
                            <form
                              className="flex min-w-0 flex-col gap-3"
                              onSubmit={(e) => {
                                e.preventDefault()
                                void aoSalvarObservacao(pessoa.pessoaId, pessoa.nome)
                              }}
                            >
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor={idCampoTexto}>Observação sobre {pessoa.nome}</Label>
                                <textarea
                                  ref={campoObservacaoRef}
                                  id={idCampoTexto}
                                  value={textoObservacao}
                                  onChange={(e) => {
                                    setTextoObservacao(e.target.value)
                                    if (erroObservacao) setErroObservacao(null)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') fecharObservacao(pessoa.pessoaId)
                                  }}
                                  maxLength={1000}
                                  rows={3}
                                  disabled={salvandoObservacao}
                                  aria-invalid={Boolean(erroObservacao)}
                                  aria-describedby={
                                    erroObservacao ? `${idErroObs} ${idAjudaObs}` : idAjudaObs
                                  }
                                  placeholder={`Escreva a observação ${flexaoGenero(t, 'compromisso', 'deste', 'desta')} ${termoCompromisso}`}
                                  className="w-full min-w-0 rounded-md border border-input bg-background p-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                                />
                                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                  <span id={idAjudaObs} className="wrap-anywhere">
                                    Depois de enviar, o texto sai do celular.
                                  </span>
                                  <span className="shrink-0">
                                    {textoObservacao.length.toLocaleString('pt-BR')} / 1.000 caracteres
                                  </span>
                                </div>
                              </div>

                              {erroObservacao ? (
                                <p id={idErroObs} role="alert" className="text-sm text-destructive wrap-anywhere">
                                  {erroObservacao}
                                </p>
                              ) : null}

                              <label
                                htmlFor={idCampoSaude}
                                className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground"
                              >
                                <input
                                  id={idCampoSaude}
                                  type="checkbox"
                                  checked={saudeObservacao}
                                  disabled={salvandoObservacao}
                                  onChange={(e) => setSaudeObservacao(e.target.checked)}
                                />
                                <span>É sobre saúde</span>
                              </label>

                              <div className="flex min-w-0 flex-wrap gap-2">
                                <Button
                                  type="submit"
                                  className="min-h-11 flex-1"
                                  disabled={salvandoObservacao}
                                >
                                  {salvandoObservacao ? 'Salvando...' : 'Salvar observação'}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  className="min-h-11"
                                  disabled={salvandoObservacao}
                                  onClick={() => fecharObservacao(pessoa.pessoaId)}
                                >
                                  Cancelar
                                </Button>
                              </div>
                            </form>
                          </CardContent>
                        </Card>
                      ) : null}
                    </li>
                  )
                })}

                {experimentais.map((experimental) => (
                  <li key={experimental.oportunidadeId} className="min-w-0">
                    <button
                      type="button"
                      disabled={salvando || bloqueadoPorCompromisso}
                      aria-pressed={experimental.veioAgora}
                      aria-label={`${experimental.nome}, ${ROTULOS_SITUACAO_PRESENCA.experimental}: ${experimental.veioAgora ? 'veio' : 'não veio'}. Toque para marcar que ${experimental.veioAgora ? 'não veio' : 'veio'}`}
                      onClick={() => aoTocarExperimental(experimental.oportunidadeId, !experimental.veioAgora)}
                      className={`flex min-h-12 w-full min-w-0 cursor-pointer flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 ${classeBordaLinha(experimental.veioAgora ? 'experimental' : 'presente')}`}
                    >
                      <span className="flex min-w-0 flex-1 basis-32 flex-col gap-0.5">
                        <span className="text-base font-medium leading-snug text-foreground wrap-anywhere">
                          {experimental.nome}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {experimental.veioAgora ? 'Veio' : experimental.veio === null ? 'Ainda não veio' : 'Não veio'}
                        </span>
                      </span>
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-medium ${classeSeloVisitante('experimental')}`}
                      >
                        {ROTULOS_SITUACAO_PRESENCA.experimental}
                      </span>
                    </button>
                  </li>
                ))}

                {visitantesSalvos.map((visitante) => (
                  <li
                    key={visitante.id}
                    className="flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-3"
                  >
                    <span className="min-w-0 flex-1 basis-40 text-base font-medium leading-snug text-foreground wrap-anywhere">
                      {visitante.nome}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-medium ${classeSeloVisitante(visitante.situacao)}`}
                    >
                      {ROTULOS_SITUACAO_PRESENCA[visitante.situacao]}
                    </span>
                  </li>
                ))}

                {visitantesNovos.map((visitante) => (
                  <li
                    key={visitante.localId}
                    className="flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 basis-40 text-base font-medium leading-snug text-foreground wrap-anywhere">
                      {visitante.nome}
                    </span>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-medium ${classeSeloVisitante(visitante.situacao)}`}
                      >
                        {ROTULOS_SITUACAO_PRESENCA[visitante.situacao]}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-11 px-2 text-xs"
                        disabled={salvando}
                        aria-label={`Remover ${visitante.nome}`}
                        onClick={() => removerVisitanteNovo(visitante.localId)}
                      >
                        Remover
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>

              {!bloqueadoPorCompromisso && (dados.pessoas.length > 0 || visitantesNovos.length > 0 || experimentais.length > 0) ? (
                <div className="pt-2">
                  <Button
                    type="button"
                    className="min-h-12 w-full text-base font-medium"
                    disabled={salvando}
                    onClick={() => void aoFecharChamada()}
                  >
                    {salvando ? 'Salvando...' : `Fechar ${termoPresenca}`}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </div>
  )
}
