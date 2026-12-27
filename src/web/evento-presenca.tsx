import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { FuncaoTradutorTermos } from '@/lib/dicionario'
import { formatarDataIsoBr } from '@/lib/dinheiro'
import { TIPO_FILA_RESULTADO_EVENTO, type InscritoPresencaDto, type PresencaEventoDto } from '@/lib/eventos'
import { flexaoGenero } from '@/lib/implantacao'
import type { EspacoUsuario } from './espacos-api'
import { atualizarPresencaLocal, buscarPresencaEvento, chaveEventos, chavePresencaEvento } from './eventos-api'
import type { ItemFilaLocal } from './fila/banco'
import type { ValorContextoFila } from './fila/contexto-fila'
import { useTermos } from './use-termos'

type Marcacao = Pick<InscritoPresencaDto, 'situacao' | 'resultado'>
type Opcao = Marcacao & { rotulo: string }

const OPCOES_PRESENCA: readonly Opcao[] = [
  { rotulo: 'Veio', situacao: 'compareceu', resultado: null },
  { rotulo: 'Não veio', situacao: 'ausente', resultado: null },
]
const OPCOES_RESULTADO: readonly Opcao[] = [
  { rotulo: 'Aprovado', situacao: 'compareceu', resultado: 'aprovado' },
  { rotulo: 'Não aprovado', situacao: 'compareceu', resultado: 'nao_aprovado' },
  { rotulo: 'Veio, sem resultado', situacao: 'compareceu', resultado: null },
  { rotulo: 'Não veio', situacao: 'ausente', resultado: null },
]

const iguais = (a: Marcacao, b: Marcacao) => a.situacao === b.situacao && a.resultado === b.resultado

// O que ainda está na fila vale sobre o que veio do servidor ou do celular, sempre pela marcação mais recente.
function comPendentes(inscritos: readonly InscritoPresencaDto[], itens: readonly ItemFilaLocal[]): InscritoPresencaDto[] {
  return inscritos.map((inscrito) =>
    itens.reduce((atual, item) => {
      if (item.tipo !== TIPO_FILA_RESULTADO_EVENTO || item.situacao !== 'pendente' || item.dados.inscricaoId !== inscrito.inscricaoId) return atual
      const { situacao, resultado, marcadoEm } = item.dados as unknown as Marcacao & { marcadoEm: string }
      return atual.marcadoEm && atual.marcadoEm > marcadoEm ? atual : { ...atual, situacao, resultado, marcadoEm }
    }, inscrito),
  )
}

// Sempre depois da última marcação conhecida, mesmo com o relógio do celular atrasado.
function carimbo(inscritos: readonly InscritoPresencaDto[]): string {
  const ultimo = Math.max(0, ...inscritos.map((inscrito) => (inscrito.marcadoEm ? Date.parse(inscrito.marcadoEm) : 0)))
  return new Date(Math.max(Date.now(), ultimo + 1)).toISOString()
}

function textoNivel(nivel: InscritoPresencaDto['nivel'], t: FuncaoTradutorTermos): string | null {
  if (!nivel) return null
  const comArtigo = t('nivel', { artigo: true })
  const novo = flexaoGenero(t, 'nivel', 'novo', 'nova')
  switch (nivel.situacao) {
    case 'novo':
      return `Se for aprovado, ${t('nivel')} ${novo}: ${nivel.nome}`
    case 'ja_tem':
      return `Já tem ${comArtigo} ${nivel.nome}, ou acima: a ficha não muda.`
    case 'ultimo':
      return `Não há ${t('nivel')} acima: a ficha não muda.`
    case 'indefinido':
      return `Sem ${t('nivel')} ${novo} definid${flexaoGenero(t, 'nivel', 'o', 'a')}. Se for aprovado, registre na ficha.`
    case 'registrado':
      return `Na ficha: ${t('nivel')} ${nivel.nome}`
    case 'sem_registro':
      return `Este resultado não tem ${t('nivel')} na ficha. Se precisar, registre lá.`
  }
}

type Aviso = { tipo: 'sucesso' | 'fila' | 'erro' | 'neutro'; mensagem: string }
const CLASSES_AVISO: Record<Aviso['tipo'], string> = {
  sucesso: 'border-success/40 bg-success/10',
  fila: 'border-warning/60 bg-warning/15',
  erro: 'border-destructive/40 bg-destructive/10 text-destructive',
  neutro: 'border-border bg-muted/40',
}

export default function TelaEventoPresenca({ espaco, id, fila }: { espaco: EspacoUsuario; id: string; fila: ValorContextoFila }) {
  const { t } = useTermos(espaco)
  const queryClient = useQueryClient()
  const { adicionarEmLote, enviarAgora, recarregarResumo, descartarRecusados, itensEspaco } = fila
  const [rascunho, setRascunho] = useState<Record<string, Marcacao>>({})
  const [nomesMarcados, setNomesMarcados] = useState<Record<string, string>>({})
  const [salvando, setSalvando] = useState(false)
  const [aviso, setAviso] = useState<Aviso | null>(null)

  const consulta = useQuery({
    queryKey: chavePresencaEvento(espaco.id, id),
    queryFn: ({ signal }) => buscarPresencaEvento(espaco.id, id, signal),
    retry: false,
    networkMode: 'always',
    refetchInterval: () => (navigator.onLine === false ? 30_000 : false),
    refetchOnReconnect: true,
  })
  const inscritos = useMemo(() => comPendentes(consulta.data?.inscritos ?? [], itensEspaco), [consulta.data, itensEspaco])

  const voltar = (
    <Link to="/eventos/$id" params={{ id }} className="flex min-h-11 items-center self-start text-sm font-medium underline">
      Voltar para {t('evento', { artigo: true })}
    </Link>
  )
  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando a lista">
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

  const evento: PresencaEventoDto = consulta.data
  const opcoes = evento.temResultado ? OPCOES_RESULTADO : OPCOES_PRESENCA
  const podeMarcar = !evento.cancelado && evento.chegouODia
  const escolhaDe = (inscrito: InscritoPresencaDto): Marcacao => rascunho[inscrito.inscricaoId] ?? inscrito
  const mudaram = inscritos.filter((inscrito) => !iguais(escolhaDe(inscrito), inscrito))
  const marcados = inscritos.filter((inscrito) => escolhaDe(inscrito).situacao !== 'confirmado').length
  const recusados = itensEspaco.filter((item) => item.tipo === TIPO_FILA_RESULTADO_EVENTO && item.situacao === 'recusado')
  const nomeDe = (inscricaoId: unknown) =>
    inscritos.find((inscrito) => inscrito.inscricaoId === inscricaoId)?.nome ?? nomesMarcados[String(inscricaoId)] ?? 'Quem saiu da lista'

  async function salvar() {
    if (salvando || !podeMarcar) return
    if (mudaram.length === 0) {
      setAviso({ tipo: 'neutro', mensagem: 'Nenhuma alteração para salvar.' })
      return
    }
    setSalvando(true)
    setAviso(null)
    try {
      const marcadoEm = carimbo(inscritos)
      const itens = mudaram.map((inscrito) => {
        const { situacao, resultado } = escolhaDe(inscrito)
        return { inscricaoId: inscrito.inscricaoId, situacao, resultado, marcadoEm }
      })
      const criados = await adicionarEmLote(TIPO_FILA_RESULTADO_EVENTO, itens)
      if (criados.length === 0) throw new Error('Fila indisponível.')
      setNomesMarcados((nomes) => ({ ...nomes, ...Object.fromEntries(mudaram.map((inscrito) => [inscrito.inscricaoId, inscrito.nome])) }))
      const porInscricao = new Map(itens.map((item) => [item.inscricaoId, item]))
      await atualizarPresencaLocal(espaco.id, id, (guardado) => ({
        ...guardado,
        inscritos: guardado.inscritos.map((inscrito) => ({ ...inscrito, ...porInscricao.get(inscrito.inscricaoId) })),
      }))
      // Daqui em diante a marcação está guardada no celular: o rascunho já cumpriu o papel dele.
      setRascunho({})

      let envio = await enviarAgora()
      if (envio?.puladoPorTrava) {
        await new Promise<void>((resolver) => setTimeout(resolver, 150))
        envio = await enviarAgora()
      }
      if (envio?.sessaoInvalida) return
      if (envio?.espacoDivergente) {
        setAviso({ tipo: 'erro', mensagem: 'O espaço ativo mudou. Troque de espaço para enviar.' })
        return
      }
      if (envio?.semPermissao) {
        setAviso({ tipo: 'erro', mensagem: 'Você não tem permissão para registrar esta ação.' })
        return
      }
      const deste = new Set(criados.map((item) => item.id))
      const naFila = (await recarregarResumo()).filter((item) => deste.has(item.id))
      const aguardando = naFila.filter((item) => item.situacao === 'pendente').length
      await queryClient.invalidateQueries({ queryKey: chaveEventos(espaco.id) })
      if (aguardando > 0) {
        setAviso({
          tipo: 'fila',
          mensagem: `${aguardando === 1 ? '1 marcação guardada' : `${aguardando.toLocaleString('pt-BR')} marcações guardadas`} na fila, aguardando envio. Quando o sinal voltar, o envio é automático.`,
        })
      } else if (naFila.length === 0) {
        setAviso({ tipo: 'sucesso', mensagem: criados.length === 1 ? '1 marcação salva.' : `${criados.length.toLocaleString('pt-BR')} marcações salvas.` })
      }
    } catch {
      setAviso({ tipo: 'erro', mensagem: 'Não foi possível salvar no momento.' })
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {voltar}
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{evento.temResultado ? 'Presença e resultado' : 'Presença'}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {evento.nome} · {formatarDataIsoBr(evento.data)}{evento.hora ? ` ${evento.hora}` : ''}
        </p>
      </div>

      {podeMarcar ? null : (
        <p role="status" className={`rounded-md border px-3 py-2.5 text-sm wrap-anywhere ${CLASSES_AVISO.fila}`}>
          {evento.cancelado
            ? `${flexaoGenero(t, 'evento', 'Cancelado', 'Cancelada')}: não dá para marcar.`
            : `Dá para marcar a partir de ${formatarDataIsoBr(evento.data)}.`}
        </p>
      )}
      {evento.semConfirmacao > 0 ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {evento.semConfirmacao === 1
            ? '1 inscrição ainda não está confirmada e fica fora desta lista.'
            : `${evento.semConfirmacao.toLocaleString('pt-BR')} inscrições ainda não estão confirmadas e ficam fora desta lista.`}
        </p>
      ) : null}

      {recusados.length > 0 ? (
        <div role="alert" className={`flex min-w-0 flex-col gap-2 rounded-md border px-3 py-3 text-sm ${CLASSES_AVISO.erro}`}>
          <p className="font-medium wrap-anywhere">
            {recusados.length === 1 ? '1 marcação não foi aceita:' : `${recusados.length.toLocaleString('pt-BR')} marcações não foram aceitas:`}
          </p>
          <ul className="flex min-w-0 flex-col gap-1">
            {recusados.map((item) => (
              <li key={item.id} className="wrap-anywhere">
                <span className="font-medium">{nomeDe(item.dados.inscricaoId)}:</span> {item.mensagemRecusa ?? 'Não foi possível registrar.'}
              </li>
            ))}
          </ul>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void descartarRecusados()}>Descartar recusados</Button>
          </div>
        </div>
      ) : null}

      {inscritos.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold">Ninguém confirmado</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">Só entra aqui quem está com a inscrição confirmada.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <p className="text-base font-medium">{marcados.toLocaleString('pt-BR')} de {inscritos.length.toLocaleString('pt-BR')} marcados</p>
          <ul aria-label="Confirmados" className="flex min-w-0 flex-col gap-3">
            {inscritos.map((inscrito) => {
              const escolha = escolhaDe(inscrito)
              const nivel = textoNivel(inscrito.nivel, t)
              const perdeNivel = inscrito.nivel?.situacao === 'registrado' && inscrito.resultado === 'aprovado' && escolha.resultado !== 'aprovado'
              return (
                <li key={inscrito.inscricaoId} className="min-w-0 rounded-md border border-border bg-card p-3">
                  <div role="group" aria-label={inscrito.nome} className="flex min-w-0 flex-col gap-2">
                    <p className="text-base font-medium wrap-anywhere">{inscrito.nome}</p>
                    {nivel ? <p className="text-sm text-muted-foreground wrap-anywhere">{nivel}</p> : null}
                    {perdeNivel ? (
                      <p className="text-sm wrap-anywhere">Ao salvar, {t('nivel', { artigo: true })} volta ao que era, com a correção no histórico.</p>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap gap-2">
                      {opcoes.map((opcao) => {
                        const marcada = iguais(opcao, escolha)
                        return (
                          <Button
                            key={opcao.rotulo}
                            type="button"
                            variant={marcada ? 'default' : 'outline'}
                            aria-pressed={marcada}
                            className="h-auto min-h-11 whitespace-normal"
                            disabled={!podeMarcar || salvando}
                            onClick={() => {
                              setAviso(null)
                              setRascunho((atual) => ({ ...atual, [inscrito.inscricaoId]: { situacao: opcao.situacao, resultado: opcao.resultado } }))
                            }}
                          >
                            {opcao.rotulo}
                          </Button>
                        )
                      })}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {aviso ? (
        <p role={aviso.tipo === 'erro' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2.5 text-sm font-medium wrap-anywhere ${CLASSES_AVISO[aviso.tipo]}`}>
          {aviso.mensagem}
        </p>
      ) : null}
      {podeMarcar && inscritos.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          {mudaram.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {mudaram.length === 1 ? '1 marcação para salvar.' : `${mudaram.length.toLocaleString('pt-BR')} marcações para salvar.`}
            </p>
          ) : null}
          <Button type="button" className="min-h-12 w-full" disabled={salvando} onClick={() => void salvar()}>
            {salvando ? 'Salvando...' : 'Salvar'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
