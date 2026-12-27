import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarDataIsoBr, formatarMoedaCentavos } from '@/lib/dinheiro'
import {
  mensagemInativos,
  resumirPainelEvento,
  type EventoCriadoDto,
  type EventoResumoDto,
  type ListaEventosDto,
  type OpcoesEventoDto,
  type PublicoEvento,
} from '@/lib/eventos'
import { obterPacote, obterTiposEventoPacote } from '@/pacotes'
import type { EspacoUsuario } from './espacos-api'
import { chaveEventos, ErroEventos, requisitarEventos } from './eventos-api'
import { useTermos } from './use-termos'

const CLASSE_SELECT =
  'min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const CLASSE_AVISO = 'rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm text-foreground wrap-anywhere'
const OUTRO_LOCAL = 'outro'

function Campo({ id, rotulo, erros, children }: { id: string; rotulo: string; erros?: string[]; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{rotulo}</Label>
      {children}
      {erros?.length ? <p id={`${id}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">{erros.join(' ')}</p> : null}
    </div>
  )
}

const TIPOS_PUBLICO_VAZIO = { lista_avaliacao: '', grupo: '', segmento: '' }

function FormularioEvento({ espaco, opcoes, aoCriar, aoFechar }: {
  espaco: EspacoUsuario
  opcoes: OpcoesEventoDto
  aoCriar: (evento: EventoCriadoDto) => void
  aoFechar: () => void
}) {
  const { t, dicionario } = useTermos(espaco)
  const queryClient = useQueryClient()
  const formulario = useRef<HTMLFormElement>(null)
  const enviando = useRef(false)
  const [dados, setDados] = useState({
    tipo: opcoes.tipos[0]?.chave ?? '',
    nome: '',
    data: '',
    hora: '',
    local: opcoes.locais[0]?.id ?? OUTRO_LOCAL,
    localTexto: '',
    prazoInscricao: '',
    ofertaTaxaId: '',
    termoExigidoId: '',
  })
  const [tipoPublico, setTipoPublico] = useState<PublicoEvento['tipo'] | ''>('')
  const [alvos, setAlvos] = useState<Record<PublicoEvento['tipo'], string>>(TIPOS_PUBLICO_VAZIO)
  const mudar = (campo: keyof typeof dados) => (evento: { target: { value: string } }) =>
    setDados((atual) => ({ ...atual, [campo]: evento.target.value }))

  const alvo = tipoPublico ? alvos[tipoPublico] : ''
  const publico = (): PublicoEvento | null => {
    if (!tipoPublico || !alvo) return null
    if (tipoPublico === 'segmento') return { tipo: 'segmento', segmentoId: alvo }
    if (tipoPublico === 'grupo') return { tipo: 'grupo', grupoId: alvo }
    return { tipo: 'lista_avaliacao', dataAvaliacao: alvo }
  }

  const criar = useMutation({
    mutationFn: () =>
      requisitarEventos<EventoCriadoDto>('/api/eventos', {
        corpo: {
          tipo: dados.tipo,
          nome: dados.nome,
          data: dados.data,
          hora: dados.hora || null,
          ...(dados.local === OUTRO_LOCAL ? { localTexto: dados.localTexto } : { localId: dados.local }),
          publico: publico(),
          prazoInscricao: dados.prazoInscricao || null,
          ofertaTaxaId: dados.ofertaTaxaId || null,
          termoExigidoId: dados.termoExigidoId || null,
        },
      }),
    onSuccess: async (evento) => {
      aoCriar(evento)
      await queryClient.invalidateQueries({ queryKey: chaveEventos(espaco.id) })
    },
    onError: () => {
      requestAnimationFrame(() => formulario.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
    },
    onSettled: () => { enviando.current = false },
  })
  const campos = criar.error instanceof ErroEventos ? criar.error.campos : {}
  const erroDe = (campo: string, id: string) =>
    campos[campo]?.length ? ({ 'aria-invalid': true, 'aria-describedby': `${id}-erro` } as const) : {}

  const avaliacao = t('avaliacao_progressao')
  const daAvaliacao = `${dicionario.avaliacao_progressao.genero === 'f' ? 'da' : 'do'} ${avaliacao}`
  const listaEscolhida = opcoes.listasAvaliacao.find((lista) => lista.dataAvaliacao === alvos.lista_avaliacao)
  const alternativas: Record<PublicoEvento['tipo'], { rotulo: string; itens: { valor: string; texto: string }[]; vazio: string }> = {
    lista_avaliacao: {
      rotulo: 'Lista confirmada',
      itens: opcoes.listasAvaliacao.map((lista) => ({
        valor: lista.dataAvaliacao,
        texto: `${formatarDataIsoBr(lista.dataAvaliacao)} (${lista.incluidos === 0 ? 'vazia' : lista.incluidos === 1 ? '1 pessoa' : `${lista.incluidos} pessoas`})`,
      })),
      vazio: 'Ainda não há lista confirmada para hoje ou para os próximos dias.',
    },
    grupo: {
      rotulo: t('grupo', { maiuscula: true }),
      itens: opcoes.grupos.map((grupo) => ({ valor: grupo.id, texto: grupo.nome })),
      vazio: `Cadastre ${t('grupo', { plural: true })} para convidar por aqui.`,
    },
    segmento: {
      rotulo: 'Lista salva',
      itens: opcoes.segmentos.map((lista) => ({ valor: lista.id, texto: lista.nome })),
      vazio: `Salve uma lista na tela de ${t('cliente', { plural: true })} para convidar por aqui.`,
    },
  }
  const alternativa = tipoPublico ? alternativas[tipoPublico] : null

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form
          ref={formulario}
          aria-label={`Criar ${t('evento')}`}
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(evento) => {
            evento.preventDefault()
            if (enviando.current) return
            enviando.current = true
            criar.mutate()
          }}
        >
          <Campo id="evento-tipo" rotulo="Tipo" erros={campos.tipo}>
            <select id="evento-tipo" required value={dados.tipo} onChange={mudar('tipo')} className={CLASSE_SELECT} {...erroDe('tipo', 'evento-tipo')}>
              {opcoes.tipos.map((tipo) => <option key={tipo.chave} value={tipo.chave}>{tipo.rotulo}</option>)}
            </select>
          </Campo>
          <Campo id="evento-nome" rotulo="Nome" erros={campos.nome}>
            <Input id="evento-nome" required maxLength={200} value={dados.nome} onChange={mudar('nome')} className="min-h-11" {...erroDe('nome', 'evento-nome')} />
          </Campo>

          <Campo id="evento-publico" rotulo="Quem convidar" erros={campos.publico}>
            <select
              id="evento-publico"
              required
              value={tipoPublico}
              onChange={(evento) => setTipoPublico(evento.target.value as PublicoEvento['tipo'] | '')}
              className={CLASSE_SELECT}
              {...erroDe('publico', 'evento-publico')}
            >
              <option value="">Escolha</option>
              <option value="lista_avaliacao">Usar a lista {daAvaliacao}</option>
              <option value="grupo">{t('grupo', { maiuscula: true })}</option>
              <option value="segmento">Lista salva</option>
            </select>
          </Campo>
          {tipoPublico && alternativa ? (
            alternativa.itens.length === 0 ? (
              <p role="status" className={CLASSE_AVISO}>
                {alternativa.vazio}{' '}
                {tipoPublico === 'lista_avaliacao' && espaco.blocosLigados?.includes('niveis') ? (
                  <Link to="/graduacoes/montar-exame" className="font-medium underline">Montar {avaliacao}</Link>
                ) : null}
              </p>
            ) : (
              <Campo id="evento-alvo" rotulo={alternativa.rotulo}>
                <select
                  id="evento-alvo"
                  required
                  value={alvo}
                  onChange={(evento) => {
                    const valor = evento.target.value
                    setAlvos((atual) => ({ ...atual, [tipoPublico]: valor }))
                    // A lista já diz o dia: evita digitar a data duas vezes.
                    if (tipoPublico === 'lista_avaliacao') setDados((atual) => ({ ...atual, data: atual.data || valor }))
                  }}
                  className={CLASSE_SELECT}
                >
                  <option value="">Escolha</option>
                  {alternativa.itens.map((item) => <option key={item.valor} value={item.valor}>{item.texto}</option>)}
                </select>
              </Campo>
            )
          ) : null}
          {tipoPublico === 'lista_avaliacao' && listaEscolhida?.incluidos === 0 ? (
            <p role="status" className={CLASSE_AVISO}>
              A lista de {formatarDataIsoBr(listaEscolhida.dataAvaliacao)} está vazia: ninguém ficou marcado. Se criar agora,
              não haverá convidados.
            </p>
          ) : null}

          <Campo id="evento-data" rotulo="Data" erros={campos.data}>
            <Input id="evento-data" type="date" required min={opcoes.hoje} value={dados.data} onChange={mudar('data')} className="min-h-11 min-w-0 max-w-full" {...erroDe('data', 'evento-data')} />
          </Campo>
          <Campo id="evento-hora" rotulo="Horário (opcional)" erros={campos.hora}>
            <Input id="evento-hora" type="time" value={dados.hora} onChange={mudar('hora')} className="min-h-11 min-w-0 max-w-full" {...erroDe('hora', 'evento-hora')} />
          </Campo>
          <Campo id="evento-local" rotulo="Local" erros={campos.localId}>
            <select id="evento-local" value={dados.local} onChange={mudar('local')} className={CLASSE_SELECT} {...erroDe('localId', 'evento-local')}>
              {opcoes.locais.map((local) => <option key={local.id} value={local.id}>{local.nome}</option>)}
              <option value={OUTRO_LOCAL}>Outro lugar</option>
            </select>
          </Campo>
          {dados.local === OUTRO_LOCAL ? (
            <Campo id="evento-local-texto" rotulo="Onde será" erros={campos.localTexto}>
              <Input id="evento-local-texto" required maxLength={200} value={dados.localTexto} onChange={mudar('localTexto')} className="min-h-11" {...erroDe('localTexto', 'evento-local-texto')} />
            </Campo>
          ) : null}
          <Campo id="evento-prazo" rotulo="Inscrições até (opcional)" erros={campos.prazoInscricao}>
            <Input id="evento-prazo" type="date" min={opcoes.hoje} max={dados.data || undefined} value={dados.prazoInscricao} onChange={mudar('prazoInscricao')} className="min-h-11 min-w-0 max-w-full" {...erroDe('prazoInscricao', 'evento-prazo')} />
            <p className="text-sm text-muted-foreground">Sem prazo, vale o próprio dia.</p>
          </Campo>
          <Campo id="evento-taxa" rotulo="Taxa" erros={campos.ofertaTaxaId}>
            <select id="evento-taxa" value={dados.ofertaTaxaId} onChange={mudar('ofertaTaxaId')} className={CLASSE_SELECT} {...erroDe('ofertaTaxaId', 'evento-taxa')}>
              <option value="">Sem taxa</option>
              {opcoes.taxas.map((taxa) => (
                <option key={taxa.id} value={taxa.id}>
                  {taxa.nome} ({taxa.precoCentavos === null ? 'Valor não informado' : formatarMoedaCentavos(taxa.precoCentavos)})
                </option>
              ))}
            </select>
          </Campo>
          <Campo id="evento-termo" rotulo="Autorização" erros={campos.termoExigidoId}>
            <select id="evento-termo" value={dados.termoExigidoId} onChange={mudar('termoExigidoId')} className={CLASSE_SELECT} {...erroDe('termoExigidoId', 'evento-termo')}>
              <option value="">Não exige</option>
              {opcoes.termos.map((termo) => <option key={termo.id} value={termo.id}>{termo.titulo}</option>)}
            </select>
          </Campo>

          <p className="text-sm text-muted-foreground">Os convidados ficam registrados aqui. O convite ainda não é enviado pelo aplicativo.</p>
          {criar.isError ? <p role="alert" className="text-sm text-destructive wrap-anywhere">{criar.error.message}</p> : null}
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={criar.isPending || !alvo}>
              {criar.isPending ? 'Criando...' : `Criar ${t('evento')}`}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={criar.isPending} onClick={aoFechar}>Fechar</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function NovoEvento({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [aberto, setAberto] = useState(false)
  const [criado, setCriado] = useState<EventoCriadoDto | null>(null)
  const opcoes = useQuery({
    queryKey: [...chaveEventos(espaco.id), 'opcoes'],
    queryFn: ({ signal }) => requisitarEventos<OpcoesEventoDto>('/api/eventos/opcoes', { signal }),
    enabled: aberto,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const semConvidados = criado !== null && !criado.convidados

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {criado ? (
        <p role="status" className={semConvidados || criado?.inativos ? CLASSE_AVISO : 'text-sm font-medium text-primary wrap-anywhere'}>
          {criado.nome}:{' '}
          {semConvidados
            ? criado.inativos ? 'criado sem convidados.' : 'criado sem convidados, porque a lista escolhida está vazia ou o prazo já passou.'
            : criado.convidados === 1 ? 'criado com 1 convidado.' : `criado com ${criado.convidados!.toLocaleString('pt-BR')} convidados.`}{' '}
          {criado.inativos ? `${mensagemInativos(criado.inativos)} ` : null}
          <Link to="/eventos/$id" params={{ id: criado.id }} className="font-medium underline">Abrir</Link>
        </p>
      ) : null}
      {!aberto ? (
        <div>
          <Button type="button" className="h-auto min-h-11 whitespace-normal" onClick={() => { setCriado(null); setAberto(true) }}>Criar {t('evento')}</Button>
        </div>
      ) : opcoes.isPending ? (
        <div aria-busy="true" aria-label="Carregando o formulário" className="h-40 w-full animate-pulse rounded bg-muted" />
      ) : opcoes.isError ? (
        <div role="alert" className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-destructive wrap-anywhere">{opcoes.error.message}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void opcoes.refetch()}>Tentar de novo</Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setAberto(false)}>Fechar</Button>
          </div>
        </div>
      ) : (
        <FormularioEvento
          espaco={espaco}
          opcoes={opcoes.data}
          aoFechar={() => setAberto(false)}
          aoCriar={(evento) => { setCriado(evento); setAberto(false) }}
        />
      )}
    </div>
  )
}

function ListaDeEventos({ titulo, vazio, eventos, espaco }: { titulo: string; vazio: string; eventos: EventoResumoDto[]; espaco: EspacoUsuario }) {
  const tipos = new Map(obterTiposEventoPacote(obterPacote(espaco.pacoteId)).map((tipo) => [tipo.chave, tipo.rotulo]))
  return (
    <section aria-label={titulo} className="flex min-w-0 flex-col gap-2">
      <h2 className="text-xl font-semibold">{titulo}</h2>
      {eventos.length === 0 ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">{vazio}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-3">
          {eventos.map((evento) => (
            <li key={evento.id} className="min-w-0">
              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
                  <Link to="/eventos/$id" params={{ id: evento.id }} className="flex min-h-11 min-w-0 items-center text-lg font-semibold underline wrap-anywhere">
                    <span className="min-w-0">{evento.nome}</span>
                  </Link>
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    {[formatarDataIsoBr(evento.data) + (evento.hora ? ` ${evento.hora}` : ''), tipos.get(evento.tipo), evento.situacao === 'cancelado' ? 'cancelado' : null].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-sm wrap-anywhere">{resumirPainelEvento(evento.painel)}</p>
                  {evento.devolucoes ? (
                    <p className={CLASSE_AVISO}>
                      {evento.devolucoes === 1 ? '1 taxa paga: decidir devolução' : `${evento.devolucoes} taxas pagas: decidir devolução`}
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default function TelaEventos({ espaco }: { espaco: EspacoUsuario }) {
  const { t, dicionario } = useTermos(espaco)
  const consulta = useQuery({
    queryKey: chaveEventos(espaco.id),
    queryFn: ({ signal }) => requisitarEventos<ListaEventosDto>('/api/eventos', { signal }),
    retry: false,
  })
  const feminino = dicionario.evento.genero === 'f'
  const eventos = t('evento', { plural: true })
  const nenhum = `${feminino ? 'Nenhuma' : 'Nenhum'} ${t('evento')}`

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{t('evento', { plural: true, maiuscula: true })}</h1>
        {espaco.papel === 'equipe' ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            As contagens mostram só quem é {dicionario.grupo.genero === 'f' ? 'das' : 'dos'} {t('grupo', { plural: true })} em que você é titular.
          </p>
        ) : null}
      </div>
      {espaco.papel === 'equipe' ? null : <NovoEvento espaco={espaco} />}
      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${eventos}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">{consulta.error.message}</p>
            <div><Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar de novo</Button></div>
          </CardContent>
        </Card>
      ) : (
        <>
          <ListaDeEventos
            espaco={espaco}
            titulo={feminino ? 'Próximas' : 'Próximos'}
            vazio={espaco.papel === 'equipe' ? `${nenhum} por vir.` : `${nenhum} por vir. Toque em Criar ${t('evento')} para começar.`}
            eventos={consulta.data.proximos}
          />
          <ListaDeEventos espaco={espaco} titulo={feminino ? 'Passadas' : 'Passados'} vazio={`${nenhum} no histórico.`} eventos={consulta.data.passados} />
          {consulta.data.haMaisPassados ? (
            <p className="text-sm text-muted-foreground">Aqui aparecem só {feminino ? 'as' : 'os'} {consulta.data.passados.length} mais recentes.</p>
          ) : null}
        </>
      )}
    </div>
  )
}
