import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarCabecalhoDia } from '@/lib/agenda'
import { caminhoPresencaCompromisso } from '@/lib/agenda-hoje'
import { formatarDataHoraLocalBr } from '@/lib/automacoes'
import { flexaoGenero } from '@/lib/implantacao'
import {
  ETAPAS_ENCERRADAS,
  ETAPAS_QUE_MARCAM,
  ORIGENS_SUGERIDAS,
  podeMarcarNaoInteressado,
  ROTULOS_ETAPA_OPORTUNIDADE,
  ROTULOS_PROXIMA_ACAO,
  type AulaDisponivelDto,
  type EtapaOportunidade,
  type InteressadoDto,
  type ListaInteressadosDto,
  type SituacaoListaInteressados,
} from '@/lib/interessados'
import { ROTULOS_TIPO_RELACAO } from '@/lib/relacoes'
import { obterPacote, obterTiposRelacaoPacote } from '@/pacotes'
import type { TipoRelacao } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
const CLASSE_LINK = 'inline-flex min-h-11 items-center text-sm text-primary underline wrap-anywhere'

class ErroInteressados extends Error {
  readonly campos: Record<string, string>
  constructor(mensagem: string, campos: Record<string, string> = {}) {
    super(mensagem)
    this.campos = campos
  }
}

async function chamarApi<T>(caminho: string, opcoes: { metodo?: 'POST' | 'PATCH'; corpo?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/interessados${caminho}`, {
      method: opcoes.metodo ?? 'GET',
      credentials: 'same-origin',
      signal: opcoes.signal,
      ...(opcoes.corpo === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opcoes.corpo) }),
    })
  } catch (falha) {
    if (opcoes.signal?.aborted) throw falha
    throw new ErroInteressados('Sem conexão com o servidor. Confira o sinal e tente de novo.')
  }
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as {
      error?: { message?: string; details?: Record<string, string[]> }
    } | null
    const campos = Object.fromEntries(
      Object.entries(corpo?.error?.details ?? {}).map(([campo, mensagens]) => [campo, mensagens[0] ?? '']),
    )
    throw new ErroInteressados(corpo?.error?.message ?? 'Não foi possível concluir no momento. Tente de novo.', campos)
  }
  return (await resposta.json()) as T
}

function formatarTelefone(telefone: string): string {
  const partes = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(telefone)
  return partes ? `(${partes[1]}) ${partes[2]}-${partes[3]}` : telefone
}

const textoIdade = (idade: number) => (idade === 1 ? '1 ano' : `${idade} anos`)

function classeEtapa(etapa: EtapaOportunidade): string {
  if (etapa === 'compareceu' || etapa === 'matriculado') return 'bg-success/15 text-success'
  if (etapa === 'nao_compareceu') return 'bg-warning/20 text-foreground'
  if (etapa === 'experimental_marcada') return 'bg-primary/15 text-primary'
  return 'bg-secondary text-secondary-foreground'
}

// Turma e dia da experimental, no vocabulário do espaço: primeiro o grupo, depois as datas dele que estão na agenda.
function EscolhaExperimental({
  espaco,
  prefixo,
  valor,
  aoMudar,
}: {
  espaco: EspacoUsuario
  prefixo: string
  valor: string
  aoMudar: (compromissoId: string) => void
}) {
  const { t } = useTermos(espaco)
  const [grupoId, setGrupoId] = useState('')
  const consulta = useQuery({
    queryKey: ['interessados-datas', espaco.id],
    queryFn: ({ signal }) => chamarApi<AulaDisponivelDto[]>('/datas', { signal }),
    retry: false,
  })

  if (consulta.isPending) return <p className="text-sm text-muted-foreground">Carregando a agenda...</p>
  if (consulta.isError) {
    return (
      <div role="alert" className="flex min-w-0 flex-col items-start gap-2 text-sm text-destructive">
        <span className="wrap-anywhere">{consulta.error.message}</span>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
          Tentar de novo
        </Button>
      </div>
    )
  }
  if (consulta.data.length === 0) {
    return (
      <p className="text-sm text-muted-foreground wrap-anywhere">
        {flexaoGenero(t, 'compromisso', 'Nenhum', 'Nenhuma')} {t('compromisso')} na agenda dos próximos dias. Confira{' '}
        <Link to="/grupos" className="text-primary underline">
          {t('grupo', { artigo: true, plural: true })}
        </Link>
        .
      </p>
    )
  }
  const grupos = [...new Map(consulta.data.map((aula) => [aula.grupoId, aula.grupoNome]))]
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`${prefixo}-grupo`}>{t('grupo', { maiuscula: true })}</Label>
        <select
          id={`${prefixo}-grupo`}
          className={CLASSE_SELECT}
          value={grupoId}
          onChange={(e) => {
            setGrupoId(e.target.value)
            aoMudar('')
          }}
        >
          <option value="">Escolha {t('grupo', { artigo: true })}</option>
          {grupos.map(([id, nome]) => (
            <option key={id} value={id}>
              {nome}
            </option>
          ))}
        </select>
      </div>
      {grupoId ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-dia`}>Dia</Label>
          <select id={`${prefixo}-dia`} className={CLASSE_SELECT} value={valor} onChange={(e) => aoMudar(e.target.value)}>
            <option value="">Escolha o dia</option>
            {consulta.data
              .filter((aula) => aula.grupoId === grupoId)
              .map((aula) => (
                <option key={aula.compromissoId} value={aula.compromissoId}>
                  {formatarCabecalhoDia(aula.dia)} às {aula.horaInicio}
                </option>
              ))}
          </select>
        </div>
      ) : null}
    </div>
  )
}

// Cadastro novo ou edição. Na edição, a experimental é marcada pelo próprio cartão.
function FormularioInteressado({
  espaco,
  interessado,
  aoSalvar,
  aoCancelar,
}: {
  espaco: EspacoUsuario
  interessado?: InteressadoDto
  aoSalvar: (mensagem: string) => Promise<void>
  aoCancelar: () => void
}) {
  const { t } = useTermos(espaco)
  const tiposRelacao = obterTiposRelacaoPacote(obterPacote(espaco.pacoteId))
  const [form, setForm] = useState({
    responsavelNome: interessado?.responsavelNome ?? '',
    telefone: interessado?.telefone ? formatarTelefone(interessado.telefone) : '',
    tipoRelacao: (interessado?.tipoRelacao ?? '') as TipoRelacao | '',
    criancaNome: interessado?.criancaNome ?? '',
    criancaIdade: interessado?.criancaIdade?.toString() ?? '',
    origem: interessado?.origem ?? '',
  })
  const [compromissoId, setCompromissoId] = useState('')
  const [erros, setErros] = useState<Record<string, string>>({})
  const formularioRef = useRef<HTMLFormElement>(null)
  const prefixo = interessado ? `interessado-${interessado.id}` : 'interessado-novo'
  const criancaObrigatoria = !interessado || interessado.etapa !== 'novo'

  const salvar = useMutation({
    mutationFn: () => {
      if (interessado) {
        const corpo: Record<string, unknown> = {}
        const responsavelNomeLimpo = form.responsavelNome.trim()
        if (responsavelNomeLimpo !== (interessado.responsavelNome ?? '')) {
          corpo.responsavelNome = responsavelNomeLimpo
        }
        const telefoneLimpo = form.telefone.trim()
        if (telefoneLimpo !== formatarTelefone(interessado.telefone)) {
          corpo.telefone = telefoneLimpo
        }
        const relacaoAtual = form.tipoRelacao || null
        if (relacaoAtual !== (interessado.tipoRelacao ?? null)) {
          corpo.tipoRelacao = relacaoAtual
        }
        const origemLimpa = form.origem.trim()
        if (origemLimpa !== interessado.origem) {
          corpo.origem = origemLimpa
        }
        const criancaNomeLimpo = form.criancaNome.trim()
        if (criancaNomeLimpo && criancaNomeLimpo !== (interessado.criancaNome ?? '')) {
          corpo.criancaNome = criancaNomeLimpo
        }
        if (form.criancaIdade.trim()) {
          const idadeNumero = Number(form.criancaIdade)
          if (idadeNumero !== interessado.criancaIdade) {
            corpo.criancaIdade = idadeNumero
          }
        }
        if (Object.keys(corpo).length === 0) {
          return Promise.resolve(interessado)
        }
        return chamarApi<InteressadoDto>(`/${interessado.id}`, { metodo: 'PATCH', corpo })
      }
      const corpo = {
        ...form,
        tipoRelacao: form.tipoRelacao || null,
        criancaIdade: Number(form.criancaIdade),
        ...(compromissoId ? { compromissoId } : {}),
      }
      return chamarApi<InteressadoDto>('', { metodo: 'POST', corpo })
    },
    onSuccess: (salvo) =>
      aoSalvar(
        interessado
          ? 'Dados atualizados.'
          : salvo.experimental
            ? `${salvo.criancaNome}: experimental marcada para ${formatarCabecalhoDia(salvo.experimental.dia)}.`
            : `${salvo.criancaNome} entrou na lista.`,
      ),
    onError: (falha) => setErros(falha instanceof ErroInteressados ? falha.campos : {}),
  })

  useEffect(() => {
    if (Object.keys(erros).length > 0) {
      formularioRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    }
  }, [erros])

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (salvar.isPending) return
    const novos: Record<string, string> = {}
    if (!form.responsavelNome.trim()) novos.responsavelNome = 'Informe o nome.'
    if (!form.telefone.trim()) novos.telefone = 'Informe o telefone.'
    if (criancaObrigatoria && !form.criancaNome.trim()) novos.criancaNome = 'Informe o nome.'
    if (
      (criancaObrigatoria || form.criancaIdade.trim() !== '') &&
      !/^\d{1,3}$/.test(form.criancaIdade.trim())
    ) {
      novos.criancaIdade = 'Informe a idade em anos.'
    }
    if (!form.origem.trim()) novos.origem = 'Informe de onde veio.'
    setErros(novos)
    if (Object.keys(novos).length === 0) salvar.mutate()
  }

  function campo(chave: 'responsavelNome' | 'telefone' | 'criancaNome' | 'criancaIdade' | 'origem') {
    const id = `${prefixo}-${chave}`
    return {
      id,
      value: form[chave],
      autoComplete: 'off',
      'aria-invalid': Boolean(erros[chave]),
      'aria-describedby': erros[chave] ? `${id}-erro` : undefined,
      onChange: (e: { target: { value: string } }) => {
        const valor = e.target.value
        setForm((atual) => ({ ...atual, [chave]: valor }))
      },
    }
  }
  const mensagemErro = (chave: string) =>
    erros[chave] ? (
      <p id={`${prefixo}-${chave}-erro`} className="text-sm text-destructive wrap-anywhere">
        {erros[chave]}
      </p>
    ) : null

  return (
    <form
      ref={formularioRef}
      noValidate
      aria-label={interessado ? 'Editar dados' : `${flexaoGenero(t, 'oportunidade', 'Novo', 'Nova')} ${t('oportunidade')}`}
      className="flex min-w-0 flex-col gap-4"
      onSubmit={aoEnviar}
    >
      <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
        <legend className="px-1 text-sm font-medium text-foreground">
          {t('contato_relacionado', { maiuscula: true })}
        </legend>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-responsavelNome`}>Nome {flexaoGenero(t, 'contato_relacionado', 'do', 'da')} {t('contato_relacionado')}</Label>
          <Input {...campo('responsavelNome')} maxLength={200} />
          {mensagemErro('responsavelNome')}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-telefone`}>Telefone</Label>
          <Input {...campo('telefone')} type="tel" inputMode="tel" />
          {mensagemErro('telefone')}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-relacao`}>Relação (opcional)</Label>
          <select
            id={`${prefixo}-relacao`}
            className={CLASSE_SELECT}
            value={form.tipoRelacao}
            onChange={(e) => {
              const valor = e.target.value as TipoRelacao | ''
              setForm((atual) => ({ ...atual, tipoRelacao: valor }))
            }}
          >
            <option value="">Não informada</option>
            {tiposRelacao.map((tipo) => (
              <option key={tipo} value={tipo}>
                {ROTULOS_TIPO_RELACAO[tipo]}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
        <legend className="px-1 text-sm font-medium text-foreground">
          Criança{criancaObrigatoria ? '' : ' (opcional)'}
        </legend>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-criancaNome`}>Nome da criança</Label>
          <Input {...campo('criancaNome')} maxLength={120} />
          {mensagemErro('criancaNome')}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${prefixo}-criancaIdade`}>Idade (anos)</Label>
          <Input {...campo('criancaIdade')} inputMode="numeric" maxLength={3} />
          {mensagemErro('criancaIdade')}
        </div>
      </fieldset>

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`${prefixo}-origem`}>Origem</Label>
        <Input {...campo('origem')} maxLength={80} list={`${prefixo}-origens`} placeholder="De onde veio o contato" />
        <datalist id={`${prefixo}-origens`}>
          {ORIGENS_SUGERIDAS.map((origem) => (
            <option key={origem} value={origem} />
          ))}
        </datalist>
        {mensagemErro('origem')}
      </div>

      {interessado ? null : (
        <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium text-foreground">
            {t('experiencia', { maiuscula: true })} (opcional)
          </legend>
          <EscolhaExperimental espaco={espaco} prefixo={prefixo} valor={compromissoId} aoMudar={setCompromissoId} />
        </fieldset>
      )}

      {salvar.isError ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {salvar.error.message}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando...' : 'Salvar'}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" disabled={salvar.isPending} onClick={aoCancelar}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}

interface OpcoesAtualizacaoInteressados {
  desfazerId?: string
  focarAviso?: boolean
}

function CartaoInteressado({
  espaco,
  fuso,
  interessado,
  aoAtualizar,
}: {
  espaco: EspacoUsuario
  fuso: string
  interessado: InteressadoDto
  aoAtualizar: (mensagem: string, opcoes?: OpcoesAtualizacaoInteressados) => Promise<void>
}) {
  const { t } = useTermos(espaco)
  const plural = t('oportunidade', { plural: true })
  const [aberto, setAberto] = useState<'marcar' | 'editar' | 'apagar' | null>(null)
  const [compromissoId, setCompromissoId] = useState('')
  const [criancaNomeExperimental, setCriancaNomeExperimental] = useState('')
  const telefoneFormatado = formatarTelefone(interessado.telefone)
  const nome = interessado.criancaNome ?? interessado.responsavelNome ?? telefoneFormatado
  const nomeResponsavelNoTitulo = !interessado.criancaNome && Boolean(interessado.responsavelNome)
  const { experimental } = interessado
  const marcadoNaoInteressado = interessado.naoInteressadoEm !== null
  const encerrado = ETAPAS_ENCERRADAS.includes(interessado.etapa)
  const podeMarcar = ETAPAS_QUE_MARCAM.includes(interessado.etapa) && !marcadoNaoInteressado
  const podeDescartar = podeMarcarNaoInteressado(interessado)

  const acao = useMutation({
    mutationFn: ({
      caminho,
      metodo = 'POST',
      corpo,
    }: {
      caminho: string
      metodo?: 'POST' | 'PATCH'
      corpo?: unknown
      mensagem: string
      desfazerId?: string
      focarAviso?: boolean
    }) => chamarApi<unknown>(caminho ? `/${interessado.id}/${caminho}` : `/${interessado.id}`, { metodo, corpo }),
    onSuccess: async (_, { mensagem, desfazerId, focarAviso }) => {
      setAberto(null)
      setCompromissoId('')
      setCriancaNomeExperimental('')
      await aoAtualizar(mensagem, { desfazerId, focarAviso })
    },
  })

  if (marcadoNaoInteressado) {
    return (
      <Card className="min-w-0">
        <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <h2 className="min-w-0 flex-1 basis-40 text-lg font-semibold wrap-anywhere">
              <a
                href={`tel:${interessado.telefone}`}
                className="inline-flex min-h-11 items-center text-primary underline"
              >
                {telefoneFormatado}
              </a>
            </h2>
            <span className="shrink-0 rounded-full bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
              Não é interessado
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1 text-sm text-muted-foreground">
            <p className="wrap-anywhere">Origem: {interessado.origem}</p>
            <p className="wrap-anywhere">
              Marcado em: {formatarDataHoraLocalBr(interessado.naoInteressadoEm!, fuso)}
            </p>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="default"
              className="min-h-11"
              disabled={acao.isPending}
              onClick={() =>
                acao.mutate({
                  caminho: 'voltar',
                  mensagem: 'Contato voltou para a lista. Nome, relação e idade anteriores não são restaurados.',
                  focarAviso: true,
                })
              }
            >
              Voltar para a lista
            </Button>
            {espaco.papel === 'dono' ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                aria-expanded={aberto === 'apagar'}
                disabled={acao.isPending}
                onClick={() => setAberto(aberto === 'apagar' ? null : 'apagar')}
              >
                Apagar dados
              </Button>
            ) : null}
          </div>

          {aberto === 'apagar' ? (
            <div
              role="group"
              aria-label={`Apagar dados de ${telefoneFormatado}`}
              className="flex min-w-0 flex-col gap-3 rounded-md border border-destructive/40 p-3"
            >
              <p className="text-sm text-foreground wrap-anywhere">
                Apagar os dados de {telefoneFormatado}? Se este número escrever de novo no WhatsApp, ele poderá voltar para a lista de {plural}. Não dá para desfazer.
              </p>
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 border-destructive/50 text-destructive"
                  disabled={acao.isPending}
                  onClick={() => acao.mutate({ caminho: 'apagar', mensagem: 'Dados apagados.', focarAviso: true })}
                >
                  {acao.isPending ? 'Apagando...' : 'Apagar'}
                </Button>
                <Button type="button" variant="ghost" className="min-h-11" onClick={() => setAberto(null)}>
                  Cancelar
                </Button>
              </div>
            </div>
          ) : null}
          {acao.isError ? (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {acao.error.message}
            </p>
          ) : null}
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 flex-1 basis-40 text-lg font-semibold wrap-anywhere">
            {nome}
            {interessado.criancaIdade !== null ? (
              <span className="font-normal text-muted-foreground">, {textoIdade(interessado.criancaIdade)}</span>
            ) : null}
            {nomeResponsavelNoTitulo && interessado.responsavelNomeAConfirmar ? (
              <span className="ml-2 inline-block rounded-full border border-warning/60 bg-warning/15 px-2 py-0.5 align-middle text-xs font-medium text-foreground">
                a confirmar
              </span>
            ) : null}
          </h2>
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${classeEtapa(interessado.etapa)}`}>
            {ROTULOS_ETAPA_OPORTUNIDADE[interessado.etapa]}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 text-sm text-muted-foreground">
          <p className="wrap-anywhere">
            {nomeResponsavelNoTitulo
              ? t('contato_relacionado', { maiuscula: true })
              : (interessado.responsavelNome ?? `${t('contato_relacionado', { maiuscula: true })} sem nome`)}
            {!nomeResponsavelNoTitulo && interessado.responsavelNome && interessado.responsavelNomeAConfirmar ? (
              <span className="ml-1.5 inline-block rounded-full border border-warning/60 bg-warning/15 px-2 py-0.5 align-middle text-xs font-medium text-foreground">
                a confirmar
              </span>
            ) : null}
            {interessado.tipoRelacao ? ` (${ROTULOS_TIPO_RELACAO[interessado.tipoRelacao]})` : ''} ·{' '}
            <a href={`tel:${interessado.telefone}`} className="inline-flex min-h-11 items-center text-primary underline">
              {formatarTelefone(interessado.telefone)}
            </a>
          </p>
          <p className="wrap-anywhere">Origem: {interessado.origem}</p>
          {experimental ? (
            <p className="text-foreground wrap-anywhere">
              {t('experiencia', { maiuscula: true })}: {experimental.grupoNome ? `${experimental.grupoNome}, ` : ''}
              {formatarCabecalhoDia(experimental.dia)} às {experimental.horaInicio}
            </p>
          ) : null}
          {interessado.proximaAcao ? (
            <p className="font-medium text-foreground wrap-anywhere">
              Próxima ação: {ROTULOS_PROXIMA_ACAO[interessado.proximaAcao]}
            </p>
          ) : null}
        </div>
        {experimental?.semRegistro ? (
          <p className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm text-foreground wrap-anywhere">
            O dia passou e ainda não há registro de presença.{' '}
            <Link to={caminhoPresencaCompromisso(experimental.compromissoId)} className="text-primary underline">
              Abrir {t('presenca', { artigo: true })}
            </Link>
          </p>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {interessado.proximaAcao === 'responder' ? (
            <Button
              type="button"
              variant="default"
              className="min-h-11"
              disabled={acao.isPending}
              onClick={() => acao.mutate({ caminho: 'respondido', mensagem: 'Resposta anotada como feita.' })}
            >
              Já respondi
            </Button>
          ) : null}
          {interessado.responsavelNomeAConfirmar && interessado.responsavelNome && !interessado.pessoaId ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={acao.isPending}
              onClick={() =>
                acao.mutate({
                  caminho: '',
                  metodo: 'PATCH',
                  corpo: { responsavelNomeAConfirmar: false },
                  mensagem: 'Nome confirmado.',
                })
              }
            >
              Confirmar nome
            </Button>
          ) : null}
          {podeMarcar ? (
            <Button
              type="button"
              variant={
                interessado.proximaAcao === 'responder' || (interessado.etapa === 'experimental_marcada' && experimental)
                  ? 'outline'
                  : 'default'
              }
              className="min-h-11"
              aria-expanded={aberto === 'marcar'}
              onClick={() => setAberto(aberto === 'marcar' ? null : 'marcar')}
            >
              {interessado.etapa === 'experimental_marcada' || interessado.etapa === 'nao_compareceu'
                ? 'Remarcar'
                : 'Marcar experimental'}
            </Button>
          ) : null}
          {interessado.proximaAcao === 'perguntar_como_foi' ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={acao.isPending}
              onClick={() => acao.mutate({ caminho: 'pergunta-feita', mensagem: 'Pergunta anotada como feita.' })}
            >
              Já perguntei
            </Button>
          ) : null}
          {interessado.pessoaId ? (
            <Link to="/clientes/$id" params={{ id: interessado.pessoaId }} className={CLASSE_LINK}>
              Abrir ficha
            </Link>
          ) : (
            <Link to="/clientes/novo" search={{ oportunidadeId: interessado.id }} className={`${CLASSE_LINK} px-1`}>
              Matricular
            </Link>
          )}
          {podeDescartar ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={acao.isPending}
              onClick={() =>
                acao.mutate({
                  caminho: 'nao-interessado',
                  mensagem: `Contato tirado da lista de ${plural}.`,
                  desfazerId: interessado.id,
                  focarAviso: true,
                })
              }
            >
              Não é interessado
            </Button>
          ) : null}
        </div>

        {interessado.pessoaId ? null : (
          <details className="min-w-0">
            <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-primary">Mais opções</summary>
            <div className="flex min-w-0 flex-wrap gap-2 pt-1">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setAberto('editar')}>
                Editar
              </Button>
              {encerrado ? null : (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={acao.isPending}
                  onClick={() => acao.mutate({ caminho: 'perder', mensagem: `${nome} foi para os encerrados.` })}
                >
                  Marcar como perdido
                </Button>
              )}
              {espaco.papel === 'dono' ? (
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setAberto('apagar')}>
                  Apagar dados
                </Button>
              ) : null}
            </div>
          </details>
        )}

        {aberto === 'marcar' ? (
          <form
            aria-label={`${t('experiencia', { maiuscula: true })} de ${nome}`}
            className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
            onSubmit={(e) => {
              e.preventDefault()
              const nomeCrianca = criancaNomeExperimental.trim()
              if (!compromissoId || (!interessado.criancaNome && !nomeCrianca) || acao.isPending) return
              acao.mutate({
                caminho: 'experimental',
                corpo: { compromissoId, ...(!interessado.criancaNome ? { criancaNome: nomeCrianca } : {}) },
                mensagem: `${interessado.criancaNome ?? nomeCrianca}: experimental marcada.`,
              })
            }}
          >
            {interessado.criancaNome ? null : (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor={`marcar-${interessado.id}-criancaNome`}>Nome da criança</Label>
                <Input
                  id={`marcar-${interessado.id}-criancaNome`}
                  value={criancaNomeExperimental}
                  maxLength={120}
                  autoComplete="off"
                  onChange={(e) => setCriancaNomeExperimental(e.target.value)}
                />
              </div>
            )}
            <EscolhaExperimental
              espaco={espaco}
              prefixo={`marcar-${interessado.id}`}
              valor={compromissoId}
              aoMudar={setCompromissoId}
            />
            <div>
              <Button
                type="submit"
                className="min-h-11"
                disabled={!compromissoId || (!interessado.criancaNome && !criancaNomeExperimental.trim()) || acao.isPending}
              >
                {acao.isPending ? 'Salvando...' : 'Salvar data'}
              </Button>
            </div>
          </form>
        ) : null}
        {aberto === 'editar' ? (
          <FormularioInteressado
            espaco={espaco}
            interessado={interessado}
            aoCancelar={() => setAberto(null)}
            aoSalvar={async (mensagem) => {
              setAberto(null)
              await aoAtualizar(mensagem)
            }}
          />
        ) : null}
        {aberto === 'apagar' ? (
          <div
            role="group"
            aria-label={`Apagar dados de ${nome}`}
            className="flex min-w-0 flex-col gap-3 rounded-md border border-destructive/40 p-3"
          >
            <p className="text-sm text-foreground wrap-anywhere">
              Apagar os dados de {nome} e do contato? O registro na lista de presença também sai. Não dá para desfazer.
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 border-destructive/50 text-destructive"
                disabled={acao.isPending}
                onClick={() => acao.mutate({ caminho: 'apagar', mensagem: 'Dados apagados.' })}
              >
                {acao.isPending ? 'Apagando...' : 'Apagar'}
              </Button>
              <Button type="button" variant="ghost" className="min-h-11" onClick={() => setAberto(null)}>
                Cancelar
              </Button>
            </div>
          </div>
        ) : null}
        {acao.isError ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {acao.error.message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default function TelaInteressados({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const [situacao, setSituacao] = useState<SituacaoListaInteressados>('abertos')
  const [cadastrando, setCadastrando] = useState(false)
  const [aviso, setAviso] = useState<{ mensagem: string; desfazerId?: string; focar?: boolean } | null>(null)
  const [erroDesfazer, setErroDesfazer] = useState<string | null>(null)
  const avisoRef = useRef<HTMLDivElement>(null)
  const plural = t('oportunidade', { plural: true })

  const consulta = useQuery({
    queryKey: ['interessados', espaco.id, situacao],
    queryFn: ({ signal }) => chamarApi<ListaInteressadosDto>(`?situacao=${situacao}`, { signal }),
    retry: false,
  })

  useEffect(() => {
    if (aviso?.focar) {
      avisoRef.current?.focus()
    }
  }, [aviso])

  async function aoAtualizar(mensagem: string, opcoes: OpcoesAtualizacaoInteressados = {}) {
    setErroDesfazer(null)
    setAviso({ mensagem, desfazerId: opcoes.desfazerId, focar: opcoes.focarAviso })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['interessados', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['interessado', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['presenca-compromisso', espaco.id] }),
    ])
  }

  const desfazer = useMutation({
    mutationFn: (id: string) => chamarApi<InteressadoDto>(`/${id}/voltar`, { metodo: 'POST' }),
    onSuccess: async () => {
      await aoAtualizar('Contato voltou para a lista. Nome, relação e idade anteriores não são restaurados.', {
        focarAviso: true,
      })
    },
    onError: (falha) => {
      setErroDesfazer(falha instanceof Error ? falha.message : 'Não foi possível desfazer agora.')
    },
  })

  const contagens = consulta.data?.contagens
  const fuso = consulta.data?.fuso ?? 'America/Sao_Paulo'

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold wrap-anywhere">{t('oportunidade', { plural: true, maiuscula: true })}</h1>
        {cadastrando ? null : (
          <Button
            type="button"
            className="min-h-11"
            onClick={() => {
              setAviso(null)
              setErroDesfazer(null)
              setCadastrando(true)
            }}
          >
            {flexaoGenero(t, 'oportunidade', 'Novo', 'Nova')} {t('oportunidade')}
          </Button>
        )}
      </div>

      {aviso ? (
        <div
          ref={avisoRef}
          tabIndex={-1}
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2.5 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{aviso.mensagem}</span>
          {aviso.desfazerId ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11 shrink-0"
              disabled={desfazer.isPending}
              onClick={() => {
                if (aviso.desfazerId && !desfazer.isPending) desfazer.mutate(aviso.desfazerId)
              }}
            >
              {desfazer.isPending ? 'Desfazendo...' : 'Desfazer'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {erroDesfazer ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive wrap-anywhere"
        >
          {erroDesfazer}
        </p>
      ) : null}

      {cadastrando ? (
        <Card className="min-w-0">
          <CardContent className="pt-6">
            <FormularioInteressado
              espaco={espaco}
              aoCancelar={() => setCadastrando(false)}
              aoSalvar={async (mensagem) => {
                setCadastrando(false)
                setSituacao('abertos')
                await aoAtualizar(mensagem)
              }}
            />
          </CardContent>
        </Card>
      ) : null}

      <div role="group" aria-label="Mostrar" className="flex min-w-0 flex-wrap gap-2">
        {(
          [
            { chave: 'abertos', rotulo: 'Em andamento', total: contagens?.abertos },
            { chave: 'encerrados', rotulo: 'Encerrados', total: contagens?.encerrados },
            { chave: 'nao_interessados', rotulo: 'Não são interessados', total: contagens?.naoInteressados },
          ] as const
        ).map((opcao) => (
          <Button
            key={opcao.chave}
            type="button"
            variant={situacao === opcao.chave ? 'default' : 'outline'}
            className="min-h-11"
            aria-pressed={situacao === opcao.chave}
            onClick={() => {
              setSituacao(opcao.chave)
              setErroDesfazer(null)
            }}
          >
            {opcao.total === undefined ? opcao.rotulo : `${opcao.rotulo} (${opcao.total})`}
          </Button>
        ))}
      </div>

      {consulta.isPending ? (
        <Card
          aria-busy="true"
          aria-label={situacao === 'nao_interessados' ? 'Carregando contatos descartados' : `Carregando ${plural}`}
        >
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col items-start gap-3 pt-6">
            <p className="font-medium wrap-anywhere">
              {situacao === 'nao_interessados'
                ? 'Não foi possível carregar os contatos descartados.'
                : `Não foi possível carregar ${t('oportunidade', { artigo: true, plural: true })}.`}
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">{consulta.error.message}</p>
            <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
              Tentar de novo
            </Button>
          </CardContent>
        </Card>
      ) : consulta.data.itens.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="font-medium wrap-anywhere">
              {situacao === 'nao_interessados'
                ? 'Nenhum contato marcado como não interessado.'
                : `${flexaoGenero(t, 'oportunidade', 'Nenhum', 'Nenhuma')} ${t('oportunidade')} ${
                    situacao === 'abertos' ? 'em andamento' : 'com atendimento encerrado'
                  }.`}
            </p>
            {situacao === 'abertos' ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Anote quem procurou {t('espaco', { artigo: true })} e marque {t('experiencia', { artigo: true })}.
              </p>
            ) : situacao === 'nao_interessados' ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Contatos do WhatsApp descartados ficam aqui para não voltarem à lista de {plural}.
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <>
          <ul
            aria-label={
              situacao === 'nao_interessados'
                ? 'Não são interessados'
                : t('oportunidade', { plural: true, maiuscula: true })
            }
            className="flex min-w-0 flex-col gap-3"
          >
            {consulta.data.itens.map((interessado) => (
              <li key={interessado.id} className="min-w-0">
                <CartaoInteressado espaco={espaco} fuso={fuso} interessado={interessado} aoAtualizar={aoAtualizar} />
              </li>
            ))}
          </ul>
          {consulta.data.temMais ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {situacao === 'nao_interessados'
                ? `A lista mostra os ${consulta.data.itens.length} mais recentes.`
                : `A lista mostra ${consulta.data.itens.length}. Encerre os que já terminaram para ver os demais.`}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}
