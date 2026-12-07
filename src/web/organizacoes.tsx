import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ROTULOS_TIPO_LOCAL, type LocalDto } from '@/lib/locais'
import {
  gerarLinkWhatsApp,
  ROTULOS_TIPO_ORGANIZACAO,
  type ContatoOrganizacaoDto,
  type OrganizacaoDetalheDto,
  type OrganizacaoResumoDto,
  type TipoOrganizacao,
} from '@/lib/organizacoes'
import { obterPacote, obterTiposOrganizacaoPacote } from '@/pacotes/index'
import type { EspacoUsuario } from './espacos-api'
import { useBloco } from './use-bloco'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroHttpOrganizacoes extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const primeiroDetalhe = corpo.error?.details
      ? Object.values(corpo.error.details).flat()[0]
      : undefined
    return primeiroDetalhe || corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarOrganizacoesApi(signal?: AbortSignal): Promise<OrganizacaoResumoDto[]> {
  const resposta = await fetch('/api/organizacoes', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'),
    )
  }
  const dados = (await resposta.json()) as { organizacoes?: OrganizacaoResumoDto[] }
  return dados.organizacoes ?? []
}

async function obterOrganizacaoApi(
  id: string,
  signal?: AbortSignal,
): Promise<OrganizacaoDetalheDto> {
  const resposta = await fetch(`/api/organizacoes/${encodeURIComponent(id)}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível carregar o cadastro.'),
    )
  }
  const dados = (await resposta.json()) as { organizacao: OrganizacaoDetalheDto }
  return dados.organizacao
}

async function listarLocaisDaOrganizacaoApi(
  organizacaoId: string,
  signal?: AbortSignal,
): Promise<LocalDto[]> {
  const url = `/api/locais?organizacaoId=${encodeURIComponent(organizacaoId)}&incluirInativos=true`
  const resposta = await fetch(url, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível carregar os locais ligados.'),
    )
  }
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

async function criarOrganizacaoApi(entrada: {
  nome: string
  tipo: TipoOrganizacao
  observacao: string | null
}): Promise<OrganizacaoResumoDto> {
  const resposta = await fetch('/api/organizacoes', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível salvar o cadastro.'),
    )
  }
  const dados = (await resposta.json()) as { organizacao: OrganizacaoResumoDto }
  return dados.organizacao
}

async function atualizarOrganizacaoApi(
  id: string,
  entrada: {
    nome?: string
    tipo?: TipoOrganizacao
    observacao?: string | null
  },
): Promise<OrganizacaoResumoDto> {
  const resposta = await fetch(`/api/organizacoes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível atualizar o cadastro.'),
    )
  }
  const dados = (await resposta.json()) as { organizacao: OrganizacaoResumoDto }
  return dados.organizacao
}

async function criarContatoOrganizacaoApi(
  organizacaoId: string,
  entrada: {
    nome: string
    telefone: string | null
    email: string | null
  },
): Promise<ContatoOrganizacaoDto> {
  const resposta = await fetch(
    `/api/organizacoes/${encodeURIComponent(organizacaoId)}/contatos`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entrada),
    },
  )
  if (!resposta.ok) {
    throw new ErroHttpOrganizacoes(
      resposta.status,
      await lerMensagemErro(resposta, 'Não foi possível salvar o contato.'),
    )
  }
  const dados = (await resposta.json()) as { contato: ContatoOrganizacaoDto }
  return dados.contato
}

const CLASSE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

const CLASSE_TEXTAREA =
  'flex min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function textoContagemContatos(total: number): string {
  if (total === 1) return '1 contato'
  return `${total} contatos`
}

export function TelaOrganizacoes({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t, dicionario } = useTermos(espaco)
  const tiposPermitidos = obterTiposOrganizacaoPacote(obterPacote(espaco.pacoteId))
  const tipoPadrao: TipoOrganizacao = tiposPermitidos[0] ?? 'parceira'

  const tituloPlural = t('organizacao', { plural: true, maiuscula: true })
  const termoSingular = t('organizacao')
  const termoSingularMaiusculo = t('organizacao', { maiuscula: true })
  const feminino = dicionario.organizacao.genero === 'f'
  const rotuloNovo = `${feminino ? 'Nova' : 'Novo'} ${termoSingular}`

  const [formularioAberto, setFormularioAberto] = useState(false)
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoOrganizacao>(tipoPadrao)
  const [observacao, setObservacao] = useState('')
  const [erroForm, setErroForm] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: ['organizacoes', espaco.id],
    queryFn: ({ signal }) => listarOrganizacoesApi(signal),
    retry: false,
  })

  const mutacaoCriar = useMutation({
    mutationFn: criarOrganizacaoApi,
    onSuccess: async () => {
      setErroForm(null)
      setFormularioAberto(false)
      setNome('')
      setTipo(tipoPadrao)
      setObservacao('')
      setMensagemStatus(`${termoSingularMaiusculo} cadastrado.`)
      await queryClient.invalidateQueries({ queryKey: ['organizacoes', espaco.id] })
      await queryClient.invalidateQueries({ queryKey: ['locais-organizacoes', espaco.id] })
    },
    onError: (erro) => {
      setErroForm(erro instanceof Error ? erro.message : 'Não foi possível salvar o cadastro.')
    },
  })

  function abrirFormulario() {
    setErroForm(null)
    setMensagemStatus(null)
    setNome('')
    setTipo(tipoPadrao)
    setObservacao('')
    setFormularioAberto(true)
  }

  function enviarFormulario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      setErroForm('Informe o nome.')
      return
    }
    const observacaoLimpa = observacao.trim()
    if (observacaoLimpa.length > 1000) {
      setErroForm('A observação pode ter no máximo 1000 caracteres.')
      return
    }
    setErroForm(null)
    mutacaoCriar.mutate({
      nome: nomeLimpo,
      tipo,
      observacao: observacaoLimpa || null,
    })
  }

  const lista = consulta.data ?? []

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
            Voltar para início
          </Link>
          <h1 className="text-2xl font-semibold wrap-anywhere">{tituloPlural}</h1>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Contatos e locais ligados a cada {termoSingular}.
          </p>
        </div>
        <Button type="button" className="min-h-11 shrink-0" onClick={abrirFormulario}>
          {rotuloNovo}
        </Button>
      </div>

      {mensagemStatus ? (
        <p role="status" className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-foreground">
          {mensagemStatus}
        </p>
      ) : null}

      {formularioAberto ? (
        <Card>
          <CardContent className="pt-6">
            <form onSubmit={enviarFormulario} className="flex min-w-0 flex-col gap-4" noValidate>
              <h2 className="text-lg font-semibold wrap-anywhere">{rotuloNovo}</h2>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="org-nome">Nome</Label>
                <Input
                  id="org-nome"
                  type="text"
                  maxLength={200}
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  disabled={mutacaoCriar.isPending}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="org-tipo">Tipo</Label>
                <select
                  id="org-tipo"
                  className={CLASSE_SELECT}
                  value={tipo}
                  onChange={(e) => setTipo(e.target.value as TipoOrganizacao)}
                  disabled={mutacaoCriar.isPending}
                >
                  {tiposPermitidos.map((item) => (
                    <option key={item} value={item}>
                      {ROTULOS_TIPO_ORGANIZACAO[item]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="org-observacao">Observação (opcional)</Label>
                <textarea
                  id="org-observacao"
                  className={CLASSE_TEXTAREA}
                  maxLength={1000}
                  value={observacao}
                  onChange={(e) => setObservacao(e.target.value)}
                  disabled={mutacaoCriar.isPending}
                />
              </div>

              {erroForm ? (
                <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere">
                  {erroForm}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={mutacaoCriar.isPending}>
                  {mutacaoCriar.isPending ? 'Salvando...' : 'Salvar'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    setErroForm(null)
                    setFormularioAberto(false)
                  }}
                  disabled={mutacaoCriar.isPending}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label={`Carregando ${tituloPlural.toLowerCase()}`}>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-44 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold wrap-anywhere">
              Não foi possível carregar {t('organizacao', { plural: true, artigo: true })}
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consulta.error instanceof Error ? consulta.error.message : 'Tente novamente em instantes.'}
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : lista.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {feminino ? 'Nenhuma' : 'Nenhum'} {termoSingular} cadastrado.
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={abrirFormulario}>
                {rotuloNovo}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label={tituloPlural} className="flex min-w-0 flex-col gap-3">
          {lista.map((org) => (
            <li key={org.id} className="min-w-0">
              <Card className="min-w-0 wrap-anywhere">
                <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <Link
                      to="/organizacoes/$id"
                      params={{ id: org.id }}
                      className="inline-flex min-h-11 min-w-0 flex-1 items-center text-base font-semibold text-primary underline underline-offset-4 wrap-anywhere"
                    >
                      {org.nome}
                    </Link>
                    <span className="shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                      {ROTULOS_TIPO_ORGANIZACAO[org.tipo]}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {textoContagemContatos(org.totalContatos)}
                  </p>
                  {org.observacao ? (
                    <p className="text-sm text-muted-foreground wrap-anywhere">{org.observacao}</p>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function TelaDetalheOrganizacao({
  espaco,
  organizacaoId,
}: {
  espaco: EspacoUsuario
  organizacaoId: string
}) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)
  const { ligado } = useBloco(espaco)
  const agendaLigada = ligado('agenda')
  const tiposPermitidos = obterTiposOrganizacaoPacote(obterPacote(espaco.pacoteId))

  const tituloPlural = t('organizacao', { plural: true, maiuscula: true })
  const termoSingular = t('organizacao')
  const termoSingularMaiusculo = t('organizacao', { maiuscula: true })

  const [editando, setEditando] = useState(false)
  const [nomeEdicao, setNomeEdicao] = useState('')
  const [tipoEdicao, setTipoEdicao] = useState<TipoOrganizacao>('parceira')
  const [observacaoEdicao, setObservacaoEdicao] = useState('')
  const [erroEdicao, setErroEdicao] = useState<string | null>(null)
  const [statusEdicao, setStatusEdicao] = useState<string | null>(null)

  const [formContatoAberto, setFormContatoAberto] = useState(false)
  const [nomeContato, setNomeContato] = useState('')
  const [telefoneContato, setTelefoneContato] = useState('')
  const [emailContato, setEmailContato] = useState('')
  const [erroContato, setErroContato] = useState<string | null>(null)
  const [statusContato, setStatusContato] = useState<string | null>(null)

  const consultaOrg = useQuery({
    queryKey: ['organizacao', espaco.id, organizacaoId],
    queryFn: ({ signal }) => obterOrganizacaoApi(organizacaoId, signal),
    retry: false,
  })

  const consultaLocais = useQuery({
    queryKey: ['locais-organizacao', espaco.id, organizacaoId],
    queryFn: ({ signal }) => listarLocaisDaOrganizacaoApi(organizacaoId, signal),
    enabled: agendaLigada && consultaOrg.isSuccess,
    retry: false,
  })

  const mutacaoEditar = useMutation({
    mutationFn: (entrada: { nome: string; tipo: TipoOrganizacao; observacao: string | null }) =>
      atualizarOrganizacaoApi(organizacaoId, entrada),
    onSuccess: async () => {
      setErroEdicao(null)
      setEditando(false)
      setStatusEdicao(`${termoSingularMaiusculo} atualizado.`)
      await queryClient.invalidateQueries({ queryKey: ['organizacao', espaco.id, organizacaoId] })
      await queryClient.invalidateQueries({ queryKey: ['organizacoes', espaco.id] })
      await queryClient.invalidateQueries({ queryKey: ['locais-organizacoes', espaco.id] })
    },
    onError: (erro) => {
      setErroEdicao(erro instanceof Error ? erro.message : 'Não foi possível atualizar o cadastro.')
    },
  })

  const mutacaoCriarContato = useMutation({
    mutationFn: (entrada: { nome: string; telefone: string | null; email: string | null }) =>
      criarContatoOrganizacaoApi(organizacaoId, entrada),
    onSuccess: async () => {
      setErroContato(null)
      setFormContatoAberto(false)
      setNomeContato('')
      setTelefoneContato('')
      setEmailContato('')
      setStatusContato('Contato adicionado.')
      await queryClient.invalidateQueries({ queryKey: ['organizacao', espaco.id, organizacaoId] })
      await queryClient.invalidateQueries({ queryKey: ['organizacoes', espaco.id] })
    },
    onError: (erro) => {
      setErroContato(erro instanceof Error ? erro.message : 'Não foi possível salvar o contato.')
    },
  })

  function abrirEdicao(org: OrganizacaoDetalheDto) {
    setErroEdicao(null)
    setStatusEdicao(null)
    setNomeEdicao(org.nome)
    setTipoEdicao(org.tipo)
    setObservacaoEdicao(org.observacao ?? '')
    setEditando(true)
  }

  function enviarEdicao(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const nomeLimpo = nomeEdicao.trim()
    if (!nomeLimpo) {
      setErroEdicao('Informe o nome.')
      return
    }
    const obsLimpa = observacaoEdicao.trim()
    if (obsLimpa.length > 1000) {
      setErroEdicao('A observação pode ter no máximo 1000 caracteres.')
      return
    }
    setErroEdicao(null)
    mutacaoEditar.mutate({
      nome: nomeLimpo,
      tipo: tipoEdicao,
      observacao: obsLimpa || null,
    })
  }

  function enviarContato(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const nomeLimpo = nomeContato.trim()
    if (!nomeLimpo) {
      setErroContato('Informe o nome do contato.')
      return
    }
    setErroContato(null)
    setStatusContato(null)
    mutacaoCriarContato.mutate({
      nome: nomeLimpo,
      telefone: telefoneContato.trim() || null,
      email: emailContato.trim() || null,
    })
  }

  if (consultaOrg.isPending) {
    return (
      <Card aria-busy="true" aria-label={`Carregando ${termoSingular}`}>
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-20 w-full animate-pulse rounded bg-muted" />
          <div className="h-20 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consultaOrg.isError) {
    const naoEncontrado =
      consultaOrg.error instanceof ErroHttpOrganizacoes && consultaOrg.error.status === 404
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Link to="/organizacoes" className="inline-flex min-h-11 items-center text-sm text-primary underline">
          Voltar para {tituloPlural.toLowerCase()}
        </Link>
        <Card>
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h1 className="text-xl font-semibold wrap-anywhere">
              {naoEncontrado ? `${termoSingularMaiusculo} não encontrado` : `Não foi possível carregar ${t('organizacao', { artigo: true })}`}
            </h1>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {consultaOrg.error instanceof Error ? consultaOrg.error.message : 'Tente novamente em instantes.'}
            </p>
            {!naoEncontrado ? (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => void consultaOrg.refetch()}>
                  Tentar de novo
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    )
  }

  const org = consultaOrg.data
  const locaisLigados = consultaLocais.data ?? []

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-2">
        <Link to="/organizacoes" className="inline-flex min-h-11 items-center text-sm text-primary underline">
          Voltar para {tituloPlural.toLowerCase()}
        </Link>

        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold wrap-anywhere">{org.nome}</h1>
              <span className="shrink-0 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                {ROTULOS_TIPO_ORGANIZACAO[org.tipo]}
              </span>
            </div>
            {org.observacao ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">{org.observacao}</p>
            ) : null}
          </div>
          <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => abrirEdicao(org)}>
            Editar
          </Button>
        </div>
      </div>

      {statusEdicao ? (
        <p role="status" className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-foreground">
          {statusEdicao}
        </p>
      ) : null}

      {editando ? (
        <Card>
          <CardContent className="pt-6">
            <form onSubmit={enviarEdicao} className="flex min-w-0 flex-col gap-4" noValidate>
              <h2 className="text-lg font-semibold wrap-anywhere">Editar {termoSingular}</h2>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editar-org-nome">Nome</Label>
                <Input
                  id="editar-org-nome"
                  type="text"
                  maxLength={200}
                  value={nomeEdicao}
                  onChange={(e) => setNomeEdicao(e.target.value)}
                  disabled={mutacaoEditar.isPending}
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editar-org-tipo">Tipo</Label>
                <select
                  id="editar-org-tipo"
                  className={CLASSE_SELECT}
                  value={tipoEdicao}
                  onChange={(e) => setTipoEdicao(e.target.value as TipoOrganizacao)}
                  disabled={mutacaoEditar.isPending}
                >
                  {tiposPermitidos.map((item) => (
                    <option key={item} value={item}>
                      {ROTULOS_TIPO_ORGANIZACAO[item]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editar-org-observacao">Observação (opcional)</Label>
                <textarea
                  id="editar-org-observacao"
                  className={CLASSE_TEXTAREA}
                  maxLength={1000}
                  value={observacaoEdicao}
                  onChange={(e) => setObservacaoEdicao(e.target.value)}
                  disabled={mutacaoEditar.isPending}
                />
              </div>

              {erroEdicao ? (
                <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere">
                  {erroEdicao}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={mutacaoEditar.isPending}>
                  {mutacaoEditar.isPending ? 'Salvando...' : 'Salvar'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    setErroEdicao(null)
                    setEditando(false)
                  }}
                  disabled={mutacaoEditar.isPending}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <section aria-label="Contatos" className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-lg font-semibold wrap-anywhere">Contatos</h2>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 max-w-full whitespace-normal"
            onClick={() => {
              setErroContato(null)
              setStatusContato(null)
              setFormContatoAberto(true)
            }}
          >
            Novo contato
          </Button>
        </div>

        {statusContato ? (
          <p role="status" className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-foreground">
            {statusContato}
          </p>
        ) : null}

        {formContatoAberto ? (
          <Card>
            <CardContent className="pt-6">
              <form onSubmit={enviarContato} className="flex min-w-0 flex-col gap-4" noValidate>
                <h3 className="text-base font-semibold">Novo contato</h3>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="contato-nome">Nome do contato</Label>
                  <Input
                    id="contato-nome"
                    type="text"
                    maxLength={200}
                    value={nomeContato}
                    onChange={(e) => setNomeContato(e.target.value)}
                    disabled={mutacaoCriarContato.isPending}
                    required
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="contato-telefone">Telefone</Label>
                  <Input
                    id="contato-telefone"
                    type="tel"
                    placeholder="(21) 99999-0000"
                    value={telefoneContato}
                    onChange={(e) => setTelefoneContato(e.target.value)}
                    disabled={mutacaoCriarContato.isPending}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="contato-email">E-mail (opcional)</Label>
                  <Input
                    id="contato-email"
                    type="email"
                    value={emailContato}
                    onChange={(e) => setEmailContato(e.target.value)}
                    disabled={mutacaoCriarContato.isPending}
                  />
                </div>

                {erroContato ? (
                  <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere">
                    {erroContato}
                  </p>
                ) : null}

                <div className="flex flex-wrap gap-2">
                  <Button type="submit" className="min-h-11" disabled={mutacaoCriarContato.isPending}>
                    {mutacaoCriarContato.isPending ? 'Salvando...' : 'Salvar contato'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => {
                      setErroContato(null)
                      setFormContatoAberto(false)
                    }}
                    disabled={mutacaoCriarContato.isPending}
                  >
                    Cancelar
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        ) : null}

        {org.contatos.length === 0 ? (
          <Card>
            <CardContent className="pt-6">
              <p className="text-sm text-muted-foreground">Nenhum contato cadastrado.</p>
            </CardContent>
          </Card>
        ) : (
          <ul aria-label="Lista de contatos" className="flex min-w-0 flex-col gap-3">
            {org.contatos.map((contato) => {
              const linkWhatsApp = gerarLinkWhatsApp(contato.telefone)
              return (
                <li key={contato.id} className="min-w-0">
                  <Card className="min-w-0 wrap-anywhere">
                    <CardContent className="flex min-w-0 flex-wrap items-center justify-between gap-3 pt-6">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <p className="font-medium text-foreground wrap-anywhere">{contato.nome}</p>
                        {contato.telefone ? (
                          <p className="text-sm text-muted-foreground break-all">{contato.telefone}</p>
                        ) : null}
                        {contato.email ? (
                          <p className="text-sm text-muted-foreground break-all">{contato.email}</p>
                        ) : null}
                      </div>
                      {linkWhatsApp ? (
                        <a
                          href={linkWhatsApp}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Abrir WhatsApp de ${contato.nome}`}
                          className="inline-flex min-h-11 max-w-full items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-primary underline underline-offset-4 hover:bg-secondary"
                        >
                          WhatsApp
                        </a>
                      ) : null}
                    </CardContent>
                  </Card>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {agendaLigada ? (
        <section aria-label="Locais ligados" className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t('local', { plural: true, maiuscula: true })}</h2>
            <Link to="/locais" className="inline-flex min-h-11 items-center text-sm text-primary underline">
              Gerir locais
            </Link>
          </div>

          {consultaLocais.isPending ? (
            <Card aria-busy="true" aria-label="Carregando locais ligados">
              <CardContent className="flex flex-col gap-2 pt-6">
                <div className="h-5 w-40 max-w-full animate-pulse rounded bg-muted" />
                <div className="h-12 w-full animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          ) : consultaLocais.isError ? (
            <Card>
              <CardContent role="alert" className="flex flex-col gap-3 pt-6">
                <p className="text-sm text-destructive wrap-anywhere">
                  {consultaLocais.error instanceof Error
                    ? consultaLocais.error.message
                    : 'Não foi possível carregar os locais ligados.'}
                </p>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => void consultaLocais.refetch()}
                  >
                    Tentar de novo
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : locaisLigados.length === 0 ? (
            <Card>
              <CardContent className="pt-6">
                <p className="text-sm text-muted-foreground">Nenhum local ligado a este cadastro.</p>
              </CardContent>
            </Card>
          ) : (
            <ul aria-label="Lista de locais ligados" className="flex min-w-0 flex-col gap-3">
              {locaisLigados.map((local) => (
                <li key={local.id} className="min-w-0">
                  <Card className="min-w-0 wrap-anywhere">
                    <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 flex-1 font-medium text-foreground wrap-anywhere">{local.nome}</p>
                        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                          <span className="max-w-full rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground wrap-anywhere">
                            {ROTULOS_TIPO_LOCAL[local.tipo]}
                          </span>
                          {!local.ativo ? (
                            <span className="max-w-full rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground wrap-anywhere">
                              Inativo
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {local.endereco ? (
                        <p className="text-sm text-muted-foreground wrap-anywhere">{local.endereco}</p>
                      ) : null}
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  )
}

export default TelaOrganizacoes
