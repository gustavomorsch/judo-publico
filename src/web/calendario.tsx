import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarCabecalhoDia } from '@/lib/agenda'
import {
  ANO_MAX_CALENDARIO,
  ANO_MIN_CALENDARIO,
  excecoesDoLocal,
  excecoesSobrepostas,
  LIMITE_DESCRICAO_EXCECAO,
  MUNICIPIOS_COM_FERIADOS,
  TIPOS_EXCECAO_LOCAL,
  UFS,
  UFS_COM_FERIADOS,
  type AbrangenciaFeriado,
  type CalendarioDto,
  type EfeitoCriarExcecaoDto,
  type ExcecaoLocalDto,
  type FeriadoDiaDto,
  type TipoExcecaoLocal,
} from '@/lib/calendario'
import { formatarDataIsoBr } from '@/lib/dinheiro'
import { flexaoGenero } from '@/lib/implantacao'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

interface LocalOpcao {
  id: string
  nome: string
  ativo: boolean
}

type Localizacao = CalendarioDto['localizacao']
type NovaExcecao = Omit<ExcecaoLocalDto, 'id' | 'localNome'>
type CampoExcecao = 'descricao' | 'inicio' | 'fim'
type ErrosExcecao = Partial<Record<CampoExcecao | 'geral', string>>

class ErroApiCalendario extends Error {
  readonly details?: Record<string, string[]>

  constructor(message: string, details?: Record<string, string[]>) {
    super(message)
    this.details = details
  }
}

const ROTULOS_ABRANGENCIA: Record<AbrangenciaFeriado, string> = {
  nacional: 'nacional',
  estadual: 'estadual',
  municipal: 'municipal',
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

async function pedirApi<T>(caminho: string, padrao: string, opcoes: RequestInit = {}): Promise<T> {
  const resposta = await fetch(caminho, {
    credentials: 'same-origin',
    ...(opcoes.body ? { headers: { 'Content-Type': 'application/json' } } : {}),
    ...opcoes,
  })
  if (resposta.ok) return (await resposta.json()) as T
  let erro: { message?: string; details?: Record<string, string[]> } | undefined
  try {
    erro = ((await resposta.json()) as { error?: typeof erro }).error
  } catch {
    erro = undefined
  }
  const primeiroDetalhe = erro?.details ? Object.values(erro.details).flat()[0] : undefined
  throw new ErroApiCalendario(primeiroDetalhe || erro?.message || padrao, erro?.details)
}

function mensagemDe(falha: unknown, padrao: string): string {
  return falha instanceof Error ? falha.message : padrao
}

export default function TelaCalendario({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const rotuloTipo: Record<TipoExcecaoLocal, string> = {
    sem_aula: `Sem ${t('compromisso')}`,
    horario_especial: 'Horário especial',
  }
  const generoCompromisso = flexaoGenero(t, 'compromisso', 'o', 'a')
  const avisoSemCompromisso =
    `Ao salvar, ${generoCompromisso}s ${t('compromisso', { plural: true })} previst${generoCompromisso}s no período são cancelad${generoCompromisso}s, menos ${generoCompromisso}s que já têm ${t('presenca')}.`

  const [ano, setAno] = useState<number | null>(null)
  const [localFiltro, setLocalFiltro] = useState('')
  const [formularioAberto, setFormularioAberto] = useState(false)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [avisoPresenca, setAvisoPresenca] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)

  const chaveCalendario = ['calendario', espaco.id] as const
  const consulta = useQuery({
    queryKey: [...chaveCalendario, ano],
    queryFn: async ({ signal }) =>
      (await pedirApi<{ calendario: CalendarioDto }>(
        ano === null ? '/api/calendario' : `/api/calendario?ano=${ano}`,
        'Não foi possível carregar o calendário.',
        { signal },
      )).calendario,
    retry: false,
  })
  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, 'calendario'],
    queryFn: async ({ signal }) =>
      (await pedirApi<{ locais: LocalOpcao[] }>(
        '/api/locais?incluirInativos=true',
        'Não foi possível carregar os locais.',
        { signal },
      )).locais,
    retry: false,
  })
  const locais = consultaLocais.data ?? []
  const atualizar = () => queryClient.invalidateQueries({ queryKey: chaveCalendario })

  function aoIniciarAcao() {
    setMensagemStatus(null)
    setAvisoPresenca(null)
    setErroAcao(null)
  }

  const mutacaoFeriado = useMutation({
    mutationFn: ({ data, comAtividade }: { data: string; comAtividade: boolean }) =>
      pedirApi(`/api/calendario/feriados-ignorados/${data}`, 'Não foi possível salvar.', {
        method: comAtividade ? 'PUT' : 'DELETE',
      }),
    onMutate: aoIniciarAcao,
    onSuccess: async (_, { data, comAtividade }) => {
      setMensagemStatus(
        comAtividade
          ? `${formatarDataIsoBr(data)} saiu dos feriados deste calendário.`
          : `${formatarDataIsoBr(data)} voltou a ser feriado neste calendário.`,
      )
      await atualizar()
    },
    onError: (falha) => setErroAcao(mensagemDe(falha, 'Não foi possível salvar.')),
  })

  const mutacaoApagar = useMutation({
    mutationFn: (id: string) =>
      pedirApi<{ devolvidos: number }>(`/api/calendario/excecoes/${id}`, 'Não foi possível apagar o período.', { method: 'DELETE' }),
    onMutate: aoIniciarAcao,
    onSuccess: async ({ devolvidos }) => {
      setMensagemStatus(
        devolvidos > 0
          ? `Período apagado. ${contar(devolvidos)} ${devolvidos === 1 ? 'voltou' : 'voltaram'} para a agenda.`
          : 'Período apagado.',
      )
      await atualizar()
    },
    onError: (falha) => setErroAcao(mensagemDe(falha, 'Não foi possível apagar o período.')),
  })

  const contar = (total: number) => `${total} ${t('compromisso', { plural: total !== 1 })}`

  async function aoCriar(criada: ExcecaoLocalDto, { cancelados, comPresenca }: EfeitoCriarExcecaoDto) {
    setFormularioAberto(false)
    setMensagemStatus(
      [
        `Período "${criada.descricao}" cadastrado.`,
        cancelados > 0 ? `${contar(cancelados)} ${cancelados === 1 ? `cancelad${generoCompromisso}` : `cancelad${generoCompromisso}s`}.` : '',
      ].filter(Boolean).join(' '),
    )
    setAvisoPresenca(
      comPresenca > 0
        ? `${contar(comPresenca)} com ${t('presenca')} ${comPresenca === 1 ? 'ficou' : 'ficaram'} fora do recesso`
        : null,
    )
    // Mostra o ano e o local do período novo, para ele nunca sumir atrás de um filtro.
    const [anoInicio, anoFim] = [Number(criada.inicio.slice(0, 4)), Number(criada.fim.slice(0, 4))]
    const exibido = consulta.data?.ano
    if (exibido === undefined || exibido < anoInicio || exibido > anoFim) setAno(anoInicio)
    if (localFiltro && criada.localId && criada.localId !== localFiltro) setLocalFiltro('')
    await atualizar()
  }

  const dados = consulta.data
  const vigentes = dados?.feriados.filter((dia) => !dia.ignorado) ?? []
  const ignorados = dados?.feriados.filter((dia) => dia.ignorado) ?? []
  const excecoes = dados ? (localFiltro ? excecoesDoLocal(dados.excecoes, localFiltro) : dados.excecoes) : []
  const ocupado = mutacaoFeriado.isPending || mutacaoApagar.isPending

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">Calendário</h1>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Feriados, férias e recessos de cada {t('local')}.
          </p>
        </div>
        {!formularioAberto ? (
          <Button
            type="button"
            className="min-h-11 shrink-0"
            onClick={() => {
              aoIniciarAcao()
              setFormularioAberto(true)
            }}
          >
            Novo período
          </Button>
        ) : null}
      </div>

      {mensagemStatus ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">{mensagemStatus}</p>
      ) : null}
      {avisoPresenca ? (
        <p role="status" className="rounded-md border border-warning px-3 py-2 text-sm font-medium text-foreground wrap-anywhere">
          {avisoPresenca}
        </p>
      ) : null}
      {erroAcao ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">{erroAcao}</p>
      ) : null}

      {consultaLocais.isError ? (
        <CartaoErro
          mensagem={mensagemDe(consultaLocais.error, 'Não foi possível carregar os locais.')}
          aoTentar={() => void consultaLocais.refetch()}
        />
      ) : null}

      {formularioAberto ? (
        <FormularioExcecao
          locais={locais.filter((local) => local.ativo)}
          locaisProntos={consultaLocais.isSuccess}
          localInicial={locais.some((local) => local.ativo && local.id === localFiltro) ? localFiltro : ''}
          rotuloTipo={rotuloTipo}
          avisoSemCompromisso={avisoSemCompromisso}
          aoCriar={aoCriar}
          aoCancelar={() => setFormularioAberto(false)}
        />
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando calendário">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-44 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError || !dados ? (
        <CartaoErro
          mensagem={mensagemDe(consulta.error, 'Não foi possível carregar o calendário.')}
          aoTentar={() => void consulta.refetch()}
        />
      ) : (
        <>
          <nav aria-label="Ano do calendário" className="flex min-w-0 items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              aria-label={`Ver ${dados.ano - 1}`}
              disabled={dados.ano <= ANO_MIN_CALENDARIO}
              onClick={() => setAno(dados.ano - 1)}
            >
              {dados.ano - 1}
            </Button>
            <span className="text-lg font-semibold" aria-current="date">{dados.ano}</span>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              aria-label={`Ver ${dados.ano + 1}`}
              disabled={dados.ano >= ANO_MAX_CALENDARIO}
              onClick={() => setAno(dados.ano + 1)}
            >
              {dados.ano + 1}
            </Button>
          </nav>

          <section aria-labelledby="titulo-periodos" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-periodos" className="text-lg font-semibold wrap-anywhere">Férias, recessos e horários especiais</h2>
            {locais.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="calendario-local">Ver calendário de</Label>
                <select
                  id="calendario-local"
                  className={CLASSE_SELECT}
                  value={localFiltro}
                  onChange={(evento) => setLocalFiltro(evento.target.value)}
                >
                  <option value="">Todos os locais</option>
                  {locais.map((local) => (
                    <option key={local.id} value={local.id}>
                      {local.ativo ? local.nome : `${local.nome} (inativo)`}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <Card className="min-w-0">
              <CardContent className="pt-6">
                {excecoes.length === 0 ? (
                  <p className="text-sm text-muted-foreground wrap-anywhere">Nenhum período cadastrado em {dados.ano}.</p>
                ) : (
                  <ul aria-label="Períodos cadastrados" className="flex min-w-0 flex-col divide-y divide-border">
                    {excecoes.map((item) => (
                      <ItemExcecao
                        key={item.id}
                        item={item}
                        rotuloTipo={rotuloTipo[item.tipo]}
                        coincidentes={excecoesSobrepostas(item, dados.excecoes).map((outra) => outra.descricao)}
                        ocupado={ocupado}
                        aoApagar={() => mutacaoApagar.mutate(item.id)}
                      />
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="titulo-feriados" className="flex min-w-0 flex-col gap-3">
            <h2 id="titulo-feriados" className="text-lg font-semibold wrap-anywhere">Feriados</h2>
            <FormularioLocalizacao
              key={`${dados.localizacao.uf}-${dados.localizacao.municipioIbge}`}
              atual={dados.localizacao}
              aoIniciar={aoIniciarAcao}
              aoSalvar={async () => {
                setMensagemStatus('Localização salva.')
                await atualizar()
              }}
              aoFalhar={setErroAcao}
            />
            <Card className="min-w-0">
              <CardContent className="pt-6">
                {dados.feriados.length === 0 ? (
                  <p className="text-sm text-muted-foreground wrap-anywhere">
                    Os feriados de {dados.ano} ainda não foram carregados no sistema. Isso não quer dizer que não haja feriados.
                  </p>
                ) : (
                  <ListaFeriados
                    rotulo="Feriados do ano"
                    dias={vigentes}
                    textoAcao={`Temos ${t('compromisso')} neste feriado`}
                    ocupado={ocupado}
                    aoAcionar={(data) => mutacaoFeriado.mutate({ data, comAtividade: true })}
                  />
                )}
              </CardContent>
            </Card>
            {ignorados.length > 0 ? (
              <Card className="min-w-0">
                <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                  <h3 className="text-base font-semibold wrap-anywhere">Datas em que vocês têm {t('compromisso')}</h3>
                  <ListaFeriados
                    rotulo={`Feriados com ${t('compromisso')}`}
                    dias={ignorados}
                    textoAcao="Voltar a ser feriado"
                    ocupado={ocupado}
                    aoAcionar={(data) => mutacaoFeriado.mutate({ data, comAtividade: false })}
                  />
                </CardContent>
              </Card>
            ) : null}
          </section>
        </>
      )}
    </div>
  )
}

function CartaoErro({ mensagem, aoTentar }: { mensagem: string; aoTentar: () => void }) {
  return (
    <Card>
      <CardContent role="alert" className="flex min-w-0 flex-col items-start gap-3 pt-6">
        <p className="text-sm text-destructive wrap-anywhere">{mensagem}</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={aoTentar}>Tentar de novo</Button>
      </CardContent>
    </Card>
  )
}

function ListaFeriados({ rotulo, dias, textoAcao, ocupado, aoAcionar }: {
  rotulo: string
  dias: readonly FeriadoDiaDto[]
  textoAcao: string
  ocupado: boolean
  aoAcionar: (data: string) => void
}) {
  return (
    <ul aria-label={rotulo} className="flex min-w-0 flex-col divide-y divide-border">
      {dias.map((dia) => (
        <li key={dia.data} className="flex min-w-0 flex-col items-start gap-2 py-3 first:pt-0 last:pb-0">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold text-foreground">{formatarCabecalhoDia(dia.data)}</span>
            {dia.itens.map((item) => (
              <span key={`${item.abrangencia}-${item.nome}`} className="text-sm text-foreground wrap-anywhere">
                {item.nome} <span className="text-muted-foreground">({ROTULOS_ABRANGENCIA[item.abrangencia]})</span>
              </span>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 max-w-full"
            aria-label={`${textoAcao}: ${formatarDataIsoBr(dia.data)}`}
            disabled={ocupado}
            onClick={() => aoAcionar(dia.data)}
          >
            {textoAcao}
          </Button>
        </li>
      ))}
    </ul>
  )
}

function ItemExcecao({ item, rotuloTipo, coincidentes, ocupado, aoApagar }: {
  item: ExcecaoLocalDto
  rotuloTipo: string
  coincidentes: readonly string[]
  ocupado: boolean
  aoApagar: () => void
}) {
  const [confirmando, setConfirmando] = useState(false)
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <span className="text-base font-medium text-foreground wrap-anywhere">{item.descricao}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {item.inicio === item.fim
            ? formatarDataIsoBr(item.inicio)
            : `${formatarDataIsoBr(item.inicio)} a ${formatarDataIsoBr(item.fim)}`}
        </span>
        <span className="rounded-md border border-border px-2 py-0.5 wrap-anywhere">{item.localNome ?? 'Todos os locais'}</span>
        <span className="rounded-md border border-border px-2 py-0.5">{rotuloTipo}</span>
      </div>
      {coincidentes.length > 0 ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">Coincide com: {coincidentes.join(', ')}.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {confirmando ? (
          <>
            <Button
              type="button"
              className="min-h-11"
              aria-label={`Confirmar e apagar ${item.descricao}`}
              disabled={ocupado}
              onClick={aoApagar}
            >
              Confirmar e apagar
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={ocupado} onClick={() => setConfirmando(false)}>
              Manter
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            aria-label={`Apagar ${item.descricao}`}
            disabled={ocupado}
            onClick={() => setConfirmando(true)}
          >
            Apagar
          </Button>
        )}
      </div>
    </li>
  )
}

function FormularioLocalizacao({ atual, aoIniciar, aoSalvar, aoFalhar }: {
  atual: Localizacao
  aoIniciar: () => void
  aoSalvar: () => Promise<void>
  aoFalhar: (mensagem: string) => void
}) {
  const [uf, setUf] = useState(atual.uf ?? '')
  const [municipio, setMunicipio] = useState(atual.municipioIbge ?? '')
  const cidades = MUNICIPIOS_COM_FERIADOS.filter((cidade) => cidade.uf === uf)
  const mudou = uf !== (atual.uf ?? '') || municipio !== (atual.municipioIbge ?? '')

  const mutacao = useMutation({
    mutationFn: () =>
      pedirApi('/api/calendario/localizacao', 'Não foi possível salvar a localização.', {
        method: 'PUT',
        body: JSON.stringify({ uf: uf || null, municipioIbge: municipio || null }),
      }),
    onMutate: aoIniciar,
    onSuccess: aoSalvar,
    onError: (falha) => aoFalhar(mensagemDe(falha, 'Não foi possível salvar a localização.')),
  })

  const aviso = !atual.uf
    ? 'Escolha o estado para ver também os feriados estaduais e municipais. Por enquanto, só os nacionais aparecem.'
    : !(UFS_COM_FERIADOS as readonly string[]).includes(atual.uf)
      ? 'Ainda não temos os feriados do seu estado e da sua cidade. Só os nacionais aparecem.'
      : !atual.municipioIbge
        ? 'Os feriados da sua cidade não aparecem. Só os nacionais e os do estado.'
        : null

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(evento) => {
            evento.preventDefault()
            if (!mutacao.isPending) mutacao.mutate()
          }}
        >
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="calendario-uf">Estado</Label>
              <select
                id="calendario-uf"
                className={CLASSE_SELECT}
                value={uf}
                disabled={mutacao.isPending}
                onChange={(evento) => {
                  setUf(evento.target.value)
                  setMunicipio('')
                }}
              >
                <option value="">Não informado</option>
                {UFS.map((sigla) => <option key={sigla} value={sigla}>{sigla}</option>)}
              </select>
            </div>
            {cidades.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="calendario-cidade">Cidade</Label>
                <select
                  id="calendario-cidade"
                  className={CLASSE_SELECT}
                  value={municipio}
                  disabled={mutacao.isPending}
                  onChange={(evento) => setMunicipio(evento.target.value)}
                >
                  <option value="">Outra cidade</option>
                  {cidades.map((cidade) => <option key={cidade.ibge} value={cidade.ibge}>{cidade.nome}</option>)}
                </select>
              </div>
            ) : null}
          </div>
          {aviso ? <p className="text-sm text-muted-foreground wrap-anywhere">{aviso}</p> : null}
          {mudou ? (
            <div>
              <Button type="submit" className="min-h-11" disabled={mutacao.isPending}>
                {mutacao.isPending ? 'Salvando...' : 'Salvar localização'}
              </Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  )
}

function FormularioExcecao({ locais, locaisProntos, localInicial, rotuloTipo, avisoSemCompromisso, aoCriar, aoCancelar }: {
  locais: readonly LocalOpcao[]
  locaisProntos: boolean
  localInicial: string
  rotuloTipo: Record<TipoExcecaoLocal, string>
  avisoSemCompromisso: string
  aoCriar: (criada: ExcecaoLocalDto, efeito: EfeitoCriarExcecaoDto) => Promise<void>
  aoCancelar: () => void
}) {
  const [descricao, setDescricao] = useState('')
  const [localId, setLocalId] = useState(localInicial)
  const [inicio, setInicio] = useState('')
  const [fim, setFim] = useState('')
  const [tipo, setTipo] = useState<TipoExcecaoLocal>('sem_aula')
  const [erros, setErros] = useState<ErrosExcecao>({})
  const refs = {
    descricao: useRef<HTMLInputElement>(null),
    inicio: useRef<HTMLInputElement>(null),
    fim: useRef<HTMLInputElement>(null),
  }

  function mostrarErros(novos: ErrosExcecao) {
    setErros(novos)
    const primeiro = (['descricao', 'inicio', 'fim'] as const).find((campo) => novos[campo])
    if (primeiro) refs[primeiro].current?.focus()
  }

  const mutacao = useMutation({
    mutationFn: (entrada: NovaExcecao) =>
      pedirApi<{ excecao: ExcecaoLocalDto; compromissos: EfeitoCriarExcecaoDto }>(
        '/api/calendario/excecoes',
        'Não foi possível salvar o período.',
        { method: 'POST', body: JSON.stringify(entrada) },
      ),
    onSuccess: ({ excecao, compromissos }) => aoCriar(excecao, compromissos),
    onError: (falha) => {
      const detalhes = falha instanceof ErroApiCalendario ? falha.details : undefined
      const novos: ErrosExcecao = {
        descricao: detalhes?.descricao?.[0],
        inicio: detalhes?.inicio?.[0],
        fim: detalhes?.fim?.[0],
      }
      if (!novos.descricao && !novos.inicio && !novos.fim) {
        novos.geral = mensagemDe(falha, 'Não foi possível salvar o período.')
      }
      mostrarErros(novos)
    },
  })

  function aoSubmeter(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (mutacao.isPending || !locaisProntos) return
    const novos: ErrosExcecao = {}
    if (!descricao.trim()) novos.descricao = 'Informe uma descrição.'
    if (!inicio) novos.inicio = 'Informe a data inicial.'
    if (!fim) novos.fim = 'Informe a data final.'
    else if (inicio && fim < inicio) novos.fim = 'A data final não pode ser antes da inicial.'
    mostrarErros(novos)
    if (Object.keys(novos).length > 0) return
    mutacao.mutate({ localId: localId || null, inicio, fim, tipo, descricao: descricao.trim() })
  }

  const campo = (nome: CampoExcecao, rotulo: string, valor: string, aoMudar: (valor: string) => void, extras: object) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`periodo-${nome}`}>{rotulo}</Label>
      <Input
        ref={refs[nome]}
        id={`periodo-${nome}`}
        value={valor}
        disabled={mutacao.isPending}
        aria-invalid={erros[nome] ? 'true' : undefined}
        aria-describedby={erros[nome] ? `periodo-${nome}-erro` : undefined}
        onChange={(evento) => {
          aoMudar(evento.target.value)
          setErros((atuais) => ({ ...atuais, [nome]: undefined }))
        }}
        {...extras}
      />
      {erros[nome] ? (
        <p id={`periodo-${nome}-erro`} role="alert" className="text-sm text-destructive wrap-anywhere">{erros[nome]}</p>
      ) : null}
    </div>
  )

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form className="flex min-w-0 flex-col gap-4" noValidate onSubmit={aoSubmeter}>
          <h2 className="text-lg font-semibold wrap-anywhere">Novo período</h2>
          {campo('descricao', 'Descrição', descricao, setDescricao, {
            type: 'text', maxLength: LIMITE_DESCRICAO_EXCECAO, placeholder: 'Ex.: Férias de julho',
          })}
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="periodo-local">Vale para</Label>
            <select
              id="periodo-local"
              className={CLASSE_SELECT}
              value={localId}
              disabled={mutacao.isPending || !locaisProntos}
              onChange={(evento) => setLocalId(evento.target.value)}
            >
              <option value="">Todos os locais</option>
              {locais.map((local) => <option key={local.id} value={local.id}>{local.nome}</option>)}
            </select>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {campo('inicio', 'Início', inicio, setInicio, { type: 'date' })}
            {campo('fim', 'Fim', fim, setFim, { type: 'date' })}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="periodo-tipo">Tipo</Label>
            <select
              id="periodo-tipo"
              className={CLASSE_SELECT}
              value={tipo}
              disabled={mutacao.isPending}
              aria-describedby={tipo === 'sem_aula' ? 'periodo-tipo-aviso' : undefined}
              onChange={(evento) => setTipo(evento.target.value as TipoExcecaoLocal)}
            >
              {TIPOS_EXCECAO_LOCAL.map((opcao) => <option key={opcao} value={opcao}>{rotuloTipo[opcao]}</option>)}
            </select>
            {tipo === 'sem_aula' ? (
              <p id="periodo-tipo-aviso" className="text-sm text-muted-foreground wrap-anywhere">{avisoSemCompromisso}</p>
            ) : null}
          </div>
          {erros.geral ? (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">{erros.geral}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={mutacao.isPending || !locaisProntos}>
              {mutacao.isPending ? 'Salvando...' : 'Salvar período'}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={mutacao.isPending} onClick={aoCancelar}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
