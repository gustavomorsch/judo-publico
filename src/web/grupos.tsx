import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { FuncaoTradutorTermos } from '@/lib/dicionario'
import { formatarFrequenciaMediaGrupo, type FrequenciaGrupoDto } from '@/lib/frequencia'
import {
  DIAS_SEMANA,
  formatarFaixaEtaria,
  formatarHoraComH,
  formatarHoraCurta,
  formatarHorarioGrupo,
  ROTULOS_CURTOS_DIA_SEMANA,
  ROTULOS_DIA_SEMANA,
  type DiaSemana,
  type GrupoListadoDto,
} from '@/lib/grupos'
import type { LocalDto } from '@/lib/locais'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'
import { AlocacoesGrupo } from './alocacoes'
import { useTermos } from './use-termos'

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

async function listarGruposApi(signal?: AbortSignal): Promise<GrupoListadoDto[]> {
  const resposta = await fetch('/api/grupos', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'))
  const dados = (await resposta.json()) as { grupos?: GrupoListadoDto[] }
  return dados.grupos ?? []
}

async function listarLocaisAtivosApi(signal?: AbortSignal): Promise<LocalDto[]> {
  const resposta = await fetch('/api/locais', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os locais.'))
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

async function listarFrequenciaGruposApi(signal?: AbortSignal): Promise<FrequenciaGrupoDto[]> {
  const resposta = await fetch('/api/presencas/grupos/frequencia', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a frequência do mês.'))
  const dados = (await resposta.json()) as { grupos?: FrequenciaGrupoDto[] }
  if (!Array.isArray(dados.grupos)) {
    throw new Error('Não foi possível carregar a frequência do mês.')
  }
  return dados.grupos
}

interface DadosFormularioGrupo {
  localId: string
  nome: string
  diasSemana: number[]
  horaInicio: string
  duracaoMin: number
  idadeMin: number | null
  idadeMax: number | null
  capacidade: number | null
}

async function salvarGrupoApi(id: string | null, dados: DadosFormularioGrupo): Promise<void> {
  const resposta = await fetch(id ? `/api/grupos/${encodeURIComponent(id)}` : '/api/grupos', {
    method: id ? 'PATCH' : 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dados),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível salvar.'))
}

const HORAS_RAPIDAS = ['07:00', '08:00', '09:00', '17:00', '18:00', '19:00', '20:00'] as const
const DURACOES_RAPIDAS = [45, 60, 90] as const
const IDADES_RAPIDAS: ReadonlyArray<{ min: number | null; max: number | null }> = [
  { min: 4, max: 5 },
  { min: 6, max: 9 },
  { min: 10, max: 13 },
  { min: 14, max: 17 },
  { min: 18, max: null },
  { min: null, max: null },
]

const CLASSE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
const CLASSE_CHIP =
  'inline-flex min-h-11 items-center rounded-md border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function classeChip(ativo: boolean): string {
  return `${CLASSE_CHIP} ${ativo ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground'}`
}

function lerInteiroOpcional(texto: string): number | null {
  const limpo = texto.trim()
  if (!limpo) return null
  const numero = Number(limpo)
  return Number.isInteger(numero) ? numero : Number.NaN
}

export function formatarOcupacao(ativos: number, capacidade: number | null, t: FuncaoTradutorTermos): string {
  const referencia = capacidade ?? ativos
  const termo = t('cliente', { plural: referencia !== 1 })
  return capacidade === null ? `${ativos} ${termo}` : `${ativos} de ${capacidade} ${termo}`
}

function ordenarPorHorario(a: GrupoListadoDto, b: GrupoListadoDto): number {
  const hora = formatarHoraCurta(a.horaInicio).localeCompare(formatarHoraCurta(b.horaInicio))
  return hora !== 0 ? hora : a.nome.localeCompare(b.nome, 'pt-BR')
}

function FormularioGrupo({
  espaco,
  grupo,
  aoConcluir,
  aoCancelar,
}: {
  espaco: EspacoUsuario
  grupo: GrupoListadoDto | null
  aoConcluir: (mensagem: string) => void
  aoCancelar: () => void
}) {
  const queryClient = useQueryClient()
  const { t, dicionario } = useTermos(espaco)
  const feminino = dicionario.grupo.genero === 'f'
  const termo = t('grupo')

  const [localId, setLocalId] = useState(grupo?.localId ?? '')
  const [nome, setNome] = useState(grupo?.nome ?? '')
  const [diasSemana, setDiasSemana] = useState<number[]>(grupo?.diasSemana ?? [])
  const [horaInicio, setHoraInicio] = useState(grupo ? formatarHoraCurta(grupo.horaInicio) : '17:00')
  const [duracaoMin, setDuracaoMin] = useState(String(grupo?.duracaoMin ?? 60))
  const [idadeMin, setIdadeMin] = useState(grupo?.idadeMin === null || grupo === null ? '' : String(grupo.idadeMin))
  const [idadeMax, setIdadeMax] = useState(grupo?.idadeMax === null || grupo === null ? '' : String(grupo.idadeMax))
  const [capacidade, setCapacidade] = useState(grupo?.capacidade === null || grupo === null ? '' : String(grupo.capacidade))
  const [erro, setErro] = useState<string | null>(null)

  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, false],
    queryFn: ({ signal }) => listarLocaisAtivosApi(signal),
    retry: false,
  })
  const locaisAtivos = consultaLocais.data ?? []
  const localSelecionado = localId || locaisAtivos[0]?.id || ''

  const salvar = useMutation({
    mutationFn: (dados: DadosFormularioGrupo) => salvarGrupoApi(grupo?.id ?? null, dados),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['grupos', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['locais', espaco.id] }),
      ])
      const salvo = grupo ? (feminino ? 'atualizada' : 'atualizado') : feminino ? 'criada' : 'criado'
      aoConcluir(`${t('grupo', { maiuscula: true })} ${salvo}.`)
    },
    onError: (falha) => setErro(falha instanceof Error ? falha.message : 'Não foi possível salvar.'),
  })

  function alternarDia(dia: DiaSemana) {
    setDiasSemana((atuais) =>
      atuais.includes(dia) ? atuais.filter((item) => item !== dia) : [...atuais, dia].sort((a, b) => a - b),
    )
  }

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErro(null)
    if (!localSelecionado) return setErro('Cadastre um local ativo antes.')
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) return setErro('Informe o nome.')
    if (diasSemana.length === 0) return setErro('Escolha pelo menos um dia')
    const duracao = Number(duracaoMin)
    const minIdade = lerInteiroOpcional(idadeMin)
    const maxIdade = lerInteiroOpcional(idadeMax)
    const cap = lerInteiroOpcional(capacidade)
    if (!Number.isInteger(duracao)) return setErro('Informe a duração em minutos inteiros.')
    if (Number.isNaN(minIdade) || Number.isNaN(maxIdade) || Number.isNaN(cap)) {
      return setErro('Informe números inteiros nas idades e na capacidade.')
    }
    salvar.mutate({
      localId: localSelecionado,
      nome: nomeLimpo,
      diasSemana,
      horaInicio,
      duracaoMin: duracao,
      idadeMin: minIdade,
      idadeMax: maxIdade,
      capacidade: cap,
    })
  }

  const titulo = grupo ? `Editar ${grupo.nome}` : `${feminino ? 'Nova' : 'Novo'} ${termo}`

  return (
    <Card className="min-w-0">
      <CardContent className="pt-6">
        <form aria-label={titulo} className="flex min-w-0 flex-col gap-4" onSubmit={aoEnviar} noValidate>
          <h2 className="text-lg font-semibold wrap-anywhere">{titulo}</h2>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="grupo-local">Local</Label>
            <select
              id="grupo-local"
              className={CLASSE_SELECT}
              value={localSelecionado}
              onChange={(e) => setLocalId(e.target.value)}
              disabled={consultaLocais.isPending || locaisAtivos.length === 0}
            >
              {locaisAtivos.length === 0 ? (
                <option value="">{consultaLocais.isPending ? 'Carregando...' : 'Nenhum local ativo'}</option>
              ) : (
                locaisAtivos.map((local) => (
                  <option key={local.id} value={local.id}>
                    {local.nome}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="grupo-nome">Nome</Label>
            <Input id="grupo-nome" type="text" maxLength={120} value={nome} onChange={(e) => setNome(e.target.value)} />
          </div>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium text-foreground">Dias</legend>
            <div className="flex flex-wrap gap-2">
              {DIAS_SEMANA.map((dia) => (
                <button
                  key={dia}
                  type="button"
                  aria-pressed={diasSemana.includes(dia)}
                  aria-label={ROTULOS_DIA_SEMANA[dia]}
                  className={classeChip(diasSemana.includes(dia))}
                  onClick={() => alternarDia(dia)}
                >
                  {ROTULOS_CURTOS_DIA_SEMANA[dia]}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium text-foreground">Horário</legend>
            <div className="flex flex-wrap gap-2">
              {HORAS_RAPIDAS.map((hora) => (
                <button
                  key={hora}
                  type="button"
                  aria-pressed={horaInicio === hora}
                  className={classeChip(horaInicio === hora)}
                  onClick={() => setHoraInicio(hora)}
                >
                  {formatarHoraComH(hora)}
                </button>
              ))}
            </div>
            <Label htmlFor="grupo-hora" className="text-sm text-muted-foreground">
              Outro horário
            </Label>
            <Input id="grupo-hora" type="time" value={horaInicio} onChange={(e) => setHoraInicio(e.target.value)} />
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium text-foreground">Duração</legend>
            <div className="flex flex-wrap gap-2">
              {DURACOES_RAPIDAS.map((minutos) => (
                <button
                  key={minutos}
                  type="button"
                  aria-pressed={duracaoMin === String(minutos)}
                  className={classeChip(duracaoMin === String(minutos))}
                  onClick={() => setDuracaoMin(String(minutos))}
                >
                  {minutos} min
                </button>
              ))}
            </div>
            <Label htmlFor="grupo-duracao" className="text-sm text-muted-foreground">
              Duração em minutos
            </Label>
            <Input
              id="grupo-duracao"
              type="number"
              inputMode="numeric"
              min={15}
              max={480}
              value={duracaoMin}
              onChange={(e) => setDuracaoMin(e.target.value)}
            />
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium text-foreground">Idade</legend>
            <div className="flex flex-wrap gap-2">
              {IDADES_RAPIDAS.map((faixa) => {
                const rotulo = formatarFaixaEtaria(faixa.min, faixa.max) ?? 'Qualquer idade'
                const ativo = idadeMin === (faixa.min === null ? '' : String(faixa.min))
                  && idadeMax === (faixa.max === null ? '' : String(faixa.max))
                return (
                  <button
                    key={rotulo}
                    type="button"
                    aria-pressed={ativo}
                    className={classeChip(ativo)}
                    onClick={() => {
                      setIdadeMin(faixa.min === null ? '' : String(faixa.min))
                      setIdadeMax(faixa.max === null ? '' : String(faixa.max))
                    }}
                  >
                    {rotulo}
                  </button>
                )
              })}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="grupo-idade-min" className="text-sm text-muted-foreground">
                  Idade mínima
                </Label>
                <Input
                  id="grupo-idade-min"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={120}
                  value={idadeMin}
                  onChange={(e) => setIdadeMin(e.target.value)}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="grupo-idade-max" className="text-sm text-muted-foreground">
                  Idade máxima
                </Label>
                <Input
                  id="grupo-idade-max"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={120}
                  value={idadeMax}
                  onChange={(e) => setIdadeMax(e.target.value)}
                />
              </div>
            </div>
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="grupo-capacidade">Capacidade (opcional)</Label>
            <Input
              id="grupo-capacidade"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              value={capacidade}
              onChange={(e) => setCapacidade(e.target.value)}
            />
          </div>

          {erro ? (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {erro}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={salvar.isPending}>
              {salvar.isPending ? 'Salvando...' : 'Salvar'}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={aoCancelar} disabled={salvar.isPending}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

export default function TelaGrupos({ espaco }: { espaco: EspacoUsuario }) {
  const { pode } = usePapel(espaco)
  const { t, dicionario } = useTermos(espaco)
  const podeGerir = pode('dono')
  const feminino = dicionario.grupo.genero === 'f'
  const termo = t('grupo')
  const termoPlural = t('grupo', { plural: true })

  const [visao, setVisao] = useState<'lista' | 'semana'>('lista')
  const [formulario, setFormulario] = useState<{ grupo: GrupoListadoDto | null } | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['grupos', espaco.id, 'tela'],
    queryFn: ({ signal }) => listarGruposApi(signal),
    retry: false,
  })
  const presencaLigada = espaco.blocosLigados?.includes('presenca') ?? false
  const consultaFrequencia = useQuery({
    queryKey: ['presenca-grupos-frequencia', espaco.id],
    enabled: presencaLigada,
    queryFn: ({ signal }) => listarFrequenciaGruposApi(signal),
    retry: false,
  })
  const frequenciaPorGrupo = new Map(
    (consultaFrequencia.data ?? []).map((item) => [item.grupoId, item]),
  )

  const grupos = consulta.data ?? []
  const porLocal = new Map<string, { nome: string; grupos: GrupoListadoDto[] }>()
  for (const grupo of grupos) {
    const atual = porLocal.get(grupo.localId) ?? { nome: grupo.localNome, grupos: [] }
    atual.grupos.push(grupo)
    porLocal.set(grupo.localId, atual)
  }
  const locaisOrdenados = [...porLocal.entries()].sort(([, a], [, b]) => a.nome.localeCompare(b.nome, 'pt-BR'))

  function abrirFormulario(grupo: GrupoListadoDto | null) {
    setMensagem(null)
    setFormulario({ grupo })
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold wrap-anywhere">{t('grupo', { plural: true, maiuscula: true })}</h1>
        {podeGerir && !formulario ? (
          <Button type="button" className="min-h-11" onClick={() => abrirFormulario(null)}>
            {feminino ? 'Nova' : 'Novo'} {termo}
          </Button>
        ) : null}
      </div>

      {mensagem ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagem}
        </p>
      ) : null}

      {formulario ? (
        <FormularioGrupo
          key={formulario.grupo?.id ?? 'novo'}
          espaco={espaco}
          grupo={formulario.grupo}
          aoConcluir={(texto) => {
            setFormulario(null)
            setMensagem(texto)
          }}
          aoCancelar={() => setFormulario(null)}
        />
      ) : null}

      <div role="group" aria-label="Visão" className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={visao === 'lista' ? 'default' : 'outline'}
          className="min-h-11"
          aria-pressed={visao === 'lista'}
          onClick={() => setVisao('lista')}
        >
          Por local
        </Button>
        <Button
          type="button"
          variant={visao === 'semana' ? 'default' : 'outline'}
          className="min-h-11"
          aria-pressed={visao === 'semana'}
          onClick={() => setVisao('semana')}
        >
          Semana
        </Button>
      </div>

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${termoPlural}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error ? consulta.error.message : 'Não foi possível carregar a lista.'}
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : grupos.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {feminino ? 'Nenhuma' : 'Nenhum'} {termo} {feminino ? 'cadastrada' : 'cadastrado'}
            </p>
            {podeGerir ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Toque em {feminino ? 'Nova' : 'Novo'} {termo} para montar a grade da semana.
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : visao === 'lista' ? (
        <>
          {presencaLigada && consultaFrequencia.isError ? (
            <Card>
              <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
                <p className="text-sm text-destructive wrap-anywhere">
                  {consultaFrequencia.error instanceof Error
                    ? consultaFrequencia.error.message
                    : 'Não foi possível carregar a frequência do mês.'}
                </p>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => void consultaFrequencia.refetch()}
                  >
                    Tentar de novo
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}
          {locaisOrdenados.map(([localIdAtual, local]) => (
            <section key={localIdAtual} aria-label={local.nome} className="flex min-w-0 flex-col gap-2">
              <h2 className="text-lg font-semibold wrap-anywhere">{local.nome}</h2>
              <ul className="flex min-w-0 flex-col gap-2">
                {[...local.grupos].sort(ordenarPorHorario).map((grupo) => {
                  const idade = formatarFaixaEtaria(grupo.idadeMin, grupo.idadeMax)
                  const frequenciaGrupoAtual = frequenciaPorGrupo.get(grupo.id)
                  return (
                    <li key={grupo.id} className="min-w-0">
                      <Card className="min-w-0">
                        <CardContent className="flex min-w-0 flex-col gap-1 pt-4 pb-4">
                          <h3 className="text-base font-semibold wrap-anywhere">{grupo.nome}</h3>
                          <p className="text-sm text-foreground wrap-anywhere">
                            {formatarHorarioGrupo(grupo.diasSemana, grupo.horaInicio)}
                          </p>
                          <p className="text-sm text-muted-foreground wrap-anywhere">
                            {[idade, formatarOcupacao(grupo.ativos, grupo.capacidade, t)].filter(Boolean).join(' · ')}
                          </p>
                          {presencaLigada && consultaFrequencia.isPending ? (
                            <div
                              aria-busy="true"
                              aria-label="Carregando frequência"
                              className="h-5 w-44 max-w-full animate-pulse rounded bg-muted"
                            />
                          ) : presencaLigada && consultaFrequencia.isSuccess ? (
                            <p className="text-sm text-muted-foreground wrap-anywhere">
                              {formatarFrequenciaMediaGrupo(
                                frequenciaGrupoAtual?.percentual ?? null,
                                t,
                                dicionario.compromisso.genero,
                              )}
                            </p>
                          ) : null}
                          <AlocacoesGrupo espacoId={espaco.id} grupoId={grupo.id} podeGerir={podeGerir} />
                          {podeGerir ? (
                            <div className="pt-2">
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-11"
                                aria-label={`Editar ${grupo.nome}`}
                                onClick={() => abrirFormulario(grupo)}
                              >
                                Editar
                              </Button>
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </>
      ) : (
        DIAS_SEMANA.map((dia) => {
          const doDia = grupos.filter((grupo) => grupo.diasSemana.includes(dia)).sort(ordenarPorHorario)
          return (
            <section key={dia} aria-label={ROTULOS_DIA_SEMANA[dia]} className="flex min-w-0 flex-col gap-1">
              <h2 className="text-base font-semibold">{ROTULOS_DIA_SEMANA[dia]}</h2>
              {doDia.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Sem {termoPlural}
                </p>
              ) : (
                <ol className="flex min-w-0 flex-col gap-1">
                  {doDia.map((grupo) => (
                    <li key={grupo.id} className="flex min-w-0 gap-2 text-sm">
                      <span className="w-12 shrink-0 font-medium">{formatarHoraComH(grupo.horaInicio)}</span>
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        {grupo.nome} · <span className="text-muted-foreground">{grupo.localNome}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )
        })
      )}
    </div>
  )
}
