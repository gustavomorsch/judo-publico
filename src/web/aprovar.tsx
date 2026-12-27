import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { AprovacoesDto, DecisaoAprovacoes, DecisoesAprovacoesDto, ResultadoAprovacoesDto } from '@/lib/aprovacoes'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

export const chaveAprovacoes = (espacoId: string) => ['automacoes-aprovacoes', espacoId] as const
const LIMITE_ACOMPANHAMENTO_MS = 5 * 60_000
const INTERVALO_ACOMPANHAMENTO_MS = 3000

function intervaloAcompanhamento(inicio: number | null, dados: ResultadoAprovacoesDto | undefined, erro: Error | null): number | false {
  if (inicio === null || dados?.pendentes === 0) return false
  if (erro instanceof ErroApiAuth && [401, 403].includes(erro.status)) return false
  // Não agenda uma consulta que começaria no limite ou depois dele, inclusive após erros.
  return Date.now() - inicio < LIMITE_ACOMPANHAMENTO_MS - INTERVALO_ACOMPANHAMENTO_MS ? INTERVALO_ACOMPANHAMENTO_MS : false
}

async function requisitar<T>(caminho = '', corpo?: unknown, signal?: AbortSignal): Promise<T> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/automacoes/aprovacoes${caminho}`, {
      method: corpo ? 'POST' : 'GET', credentials: 'same-origin', signal,
      headers: { Accept: 'application/json', ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }
  if (resposta.status === 401) await limparContextoLocal()
  if (!resposta.ok) throw new ErroApiAuth(resposta.status, 'APROVACAO_INDISPONIVEL',
    [401, 403].includes(resposta.status) ? 'Você não tem acesso a esta tela.' : 'Não foi possível consultar ou decidir as aprovações. Tente de novo.')
  return await resposta.json() as T
}

export default function TelaAprovar({ espaco }: { espaco: EspacoUsuario }) {
  const cache = useQueryClient()
  const trava = useRef(false)
  const [lote, definirLote] = useState<string[]>([])
  const [inicioAcompanhamento, definirInicioAcompanhamento] = useState<number | null>(null)
  const [acompanhamentoEncerrado, definirAcompanhamentoEncerrado] = useState(false)
  const [resumo, definirResumo] = useState<DecisoesAprovacoesDto | null>(null)
  const consulta = useQuery({ queryKey: chaveAprovacoes(espaco.id),
    queryFn: ({ signal }) => requisitar<AprovacoesDto>('', undefined, signal), retry: false, networkMode: 'always',
  })
  const mutacao = useMutation({
    networkMode: 'always', mutationFn: (entrada: DecisaoAprovacoes) => requisitar<DecisoesAprovacoesDto>('', entrada),
    onSuccess: async (dados, entrada) => {
      definirResumo(dados)
      definirLote(entrada.decisao === 'aprovar' ? dados.itens.filter((item) => item.resultado === 'APROVADA').map((item) => item.id) : [])
      definirInicioAcompanhamento(Date.now())
      await Promise.all([cache.invalidateQueries({ queryKey: chaveAprovacoes(espaco.id) }),
        cache.invalidateQueries({ queryKey: ['hoje'] }), cache.invalidateQueries({ queryKey: ['automacoes-registro', espaco.id] })])
    },
    onSettled: () => { trava.current = false },
  })
  const resultado = useQuery({ queryKey: ['automacoes-resultado-aprovacoes', espaco.id, lote, inicioAcompanhamento],
    enabled: lote.length > 0 && !acompanhamentoEncerrado, queryFn: ({ signal }) => requisitar<ResultadoAprovacoesDto>('/resultado', { ids: lote }, signal),
    retry: false, networkMode: 'always', refetchInterval: (query) => intervaloAcompanhamento(inicioAcompanhamento, query.state.data, query.state.error),
    refetchOnWindowFocus: false, refetchOnReconnect: false, refetchOnMount: false,
  })
  useEffect(() => {
    if (inicioAcompanhamento === null) return
    const temporizador = setTimeout(() => definirAcompanhamentoEncerrado(true), Math.max(0, LIMITE_ACOMPANHAMENTO_MS - (Date.now() - inicioAcompanhamento)))
    return () => clearTimeout(temporizador)
  }, [inicioAcompanhamento])
  const aguardandoAprovacao = resultado.data?.aguardandoAprovacao ?? 0
  useEffect(() => {
    if (aguardandoAprovacao === 0) return
    // Depender da contagem, não de cada resposta, evita recargas em ciclo do mesmo resultado.
    void Promise.all([cache.invalidateQueries({ queryKey: chaveAprovacoes(espaco.id) }), cache.invalidateQueries({ queryKey: ['hoje'] })])
  }, [cache, espaco.id, inicioAcompanhamento, aguardandoAprovacao])
  const decidir = (entrada: DecisaoAprovacoes) => {
    if (trava.current) return
    trava.current = true
    definirResumo(null)
    definirLote([])
    definirInicioAcompanhamento(null)
    definirAcompanhamentoEncerrado(false)
    mutacao.mutate(entrada)
  }
  const erroAcesso = [consulta.error, mutacao.error, resultado.error].find((erro) => erro instanceof ErroApiAuth && [401, 403].includes(erro.status))
  const dados = consulta.isError || erroAcesso ? undefined : consulta.data
  return <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
    <h1 className="text-2xl font-semibold">Aprovar</h1>
    <p>Confira as mensagens de {espaco.nome}. Aprovar coloca a preparação na fila de tarefas. Depois, o dono envia pela fila de envio assistido.</p>
    <p>A preparação não é imediata. A fila roda às 6h e de hora em hora, das 7h às 22h, no horário de Brasília.</p>
    <p className="text-sm text-muted-foreground">Se o destinatário, o texto ou os ajustes mudarem, pediremos uma nova aprovação. A condição será conferida novamente. Sem aprovação em 48 horas, a execução é cancelada.</p>
    {erroAcesso ? <p role="alert">Você não tem acesso a esta tela.</p> : <>
      {consulta.isPending ? <Card aria-busy="true" aria-label="Carregando aprovações"><CardContent className="pt-6"><div className="h-32 animate-pulse rounded bg-muted" /></CardContent></Card> : consulta.isError ?
        <Card><CardContent role="alert" className="flex flex-col gap-3 pt-6"><p>{consulta.error instanceof ErroSemRede ? 'Sem conexão para consultar as aprovações.' : consulta.error.message}</p>
          <Button className="min-h-11" onClick={() => void consulta.refetch()}>Tentar de novo</Button></CardContent></Card> : dados && <>
          {dados.grupos.length === 0 && <p>Nenhuma mensagem para aprovar. As próximas aparecerão aqui quando precisarem da sua decisão.</p>}
          {dados.grupos.map((grupo) => <section key={grupo.chave} aria-label={grupo.nome} className="flex min-w-0 flex-col gap-3">
            <h2 className="text-xl font-semibold">{grupo.nome}</h2>
            <Button className="min-h-11 whitespace-normal" disabled={mutacao.isPending || grupo.execucoes.every((item) => !item.revisao)}
              onClick={() => decidir({ decisao: 'aprovar', itens: grupo.execucoes.filter((item) => item.revisao).map((item) => ({ id: item.id, revisao: item.revisao! })) })}>
              Aprovar todas
            </Button>
            {grupo.execucoes.some((item) => !item.revisao) && <p className="text-sm text-warning">Prévias indisponíveis ficam fora de Aprovar todas. Atualize para conferir ou descarte essas execuções.</p>}
            <ul className="flex min-w-0 flex-col gap-3" aria-label={`Prévias de ${grupo.nome}`}>
              {grupo.execucoes.map((item) => <li key={item.id} className="min-w-0"><Card><CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                {item.previa ? <><h3 className="font-semibold">{item.previa.destinatario}</h3><p className="whitespace-pre-wrap wrap-anywhere">{item.previa.texto}</p></> : <p role="alert">Prévia indisponível. Atualize para tentar de novo ou descarte esta execução.</p>}
                <div className="flex flex-wrap gap-2">
                  <Button className="min-h-11" disabled={mutacao.isPending || !item.revisao} onClick={() => decidir({ decisao: 'aprovar', itens: [{ id: item.id, revisao: item.revisao! }] })}>Aprovar</Button>
                  <Button className="min-h-11" variant="outline" disabled={mutacao.isPending} onClick={() => decidir({ decisao: 'descartar', itens: [{ id: item.id }] })}>Descartar</Button>
                </div>
              </CardContent></Card></li>)}
            </ul>
          </section>)}
          {dados.haMais && <p>Mostrando até 20 mensagens. Após decidir, atualize para conferir as próximas.</p>}
          <Button variant="outline" className="min-h-11" disabled={mutacao.isPending || consulta.isFetching} onClick={() => void consulta.refetch()}>Atualizar prévias</Button>
        </>}
      {mutacao.isPending && <p role="status">Registrando decisões...</p>}
      {mutacao.isError && <p role="alert">Não foi possível registrar as decisões. Atualize as prévias e tente de novo.</p>}
      {resumo && !mutacao.isPending && <p role="status">Decisões registradas: {resumo.aceitas}. Não concluídas: {resumo.falhas}.</p>}
      {lote.length > 0 && <div aria-live="polite" className="flex min-w-0 flex-col gap-3">
        {resultado.isPending && !resultado.isError && <p>Consultando a fila de preparação...</p>}
        {resultado.isError && <p role="alert">Não foi possível consultar o resultado da fila. Você pode consultar de novo.</p>}
        {resultado.data && <p>
          Mensagens preparadas: {resultado.data.preparadas}. Falhas: {resultado.data.falhas}. Ignoradas: {resultado.data.ignoradas}. Canceladas: {resultado.data.canceladas}. Aguardando: {resultado.data.pendentes}.
        </p>}
        {aguardandoAprovacao > 0 && <p role="status" className="text-warning">{aguardandoAprovacao === 1 ? '1 mensagem mudou e precisa de nova aprovação.' : `${aguardandoAprovacao} mensagens mudaram e precisam de nova aprovação.`}</p>}
        {acompanhamentoEncerrado && resultado.data?.pendentes !== 0 && <p>Acompanhamento automático encerrado após 5 minutos. {resultado.data && 'O último resultado continua disponível. '}Consulte de novo para atualizar.</p>}
        {(resultado.isError || resultado.data?.pendentes !== 0) && <Button variant="outline" className="min-h-11 whitespace-normal" disabled={resultado.isFetching} onClick={() => void resultado.refetch()}>Consultar resultado de novo</Button>}
        <a className="inline-flex min-h-11 items-center text-primary underline" href="/configuracoes/automacoes/registro">Ver registro de automações</a>
      </div>}
    </>}
  </div>
}
