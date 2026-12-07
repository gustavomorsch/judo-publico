import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ROTULOS_TIPO_LOCAL,
  TIPOS_LOCAL,
  type LocalDto,
  type OrganizacaoOpcaoLocal,
  type TipoLocal,
} from '@/lib/locais'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const primeiraDetalhe = corpo.error?.details
      ? Object.values(corpo.error.details).flat()[0]
      : undefined
    return primeiraDetalhe || corpo.error?.message || padrao
  } catch {
    return padrao
  }
}

async function listarLocaisApi(incluirInativos: boolean, signal?: AbortSignal): Promise<LocalDto[]> {
  const url = incluirInativos ? '/api/locais?incluirInativos=true' : '/api/locais'
  const resposta = await fetch(url, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os locais.'))
  }
  const dados = (await resposta.json()) as { locais?: LocalDto[] }
  return dados.locais ?? []
}

async function listarOrganizacoesLocaisApi(signal?: AbortSignal): Promise<OrganizacaoOpcaoLocal[]> {
  const resposta = await fetch('/api/locais/organizacoes', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar as organizações.'))
  }
  const dados = (await resposta.json()) as { organizacoes?: OrganizacaoOpcaoLocal[] }
  return dados.organizacoes ?? []
}

async function criarLocalApi(entrada: {
  nome: string
  tipo: TipoLocal
  endereco: string | null
  organizacaoId: string | null
}): Promise<LocalDto> {
  const resposta = await fetch('/api/locais', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível criar o local.'))
  }
  const dados = (await resposta.json()) as { local: LocalDto }
  return dados.local
}

async function atualizarLocalApi(
  id: string,
  entrada: {
    nome?: string
    tipo?: TipoLocal
    endereco?: string | null
    organizacaoId?: string | null
    ativo?: boolean
  },
): Promise<LocalDto> {
  const resposta = await fetch(`/api/locais/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível atualizar o local.'))
  }
  const dados = (await resposta.json()) as { local: LocalDto }
  return dados.local
}

interface EstadoFormulario {
  idEdicao: string | null
  nome: string
  tipo: TipoLocal
  organizacaoId: string
  endereco: string
}

const FORMULARIO_INICIAL: EstadoFormulario = {
  idEdicao: null,
  nome: '',
  tipo: 'sede',
  organizacaoId: '',
  endereco: '',
}

const CLASSE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function TelaLocais({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { pode } = usePapel(espaco)
  const { t, dicionario } = useTermos(espaco)
  const podeGerir = pode('dono')

  function rotuloDesativar(gruposAtivos: number): string {
    if (gruposAtivos <= 0) return 'Desativar'
    const plural = gruposAtivos !== 1
    const termo = t('grupo', { plural })
    const feminino = dicionario.grupo.genero === 'f'
    const estado = plural ? (feminino ? 'ativas' : 'ativos') : feminino ? 'ativa' : 'ativo'
    return `Desativar (${gruposAtivos} ${termo} ${estado})`
  }

  const [incluirInativos, setIncluirInativos] = useState(false)
  const [formularioAberto, setFormularioAberto] = useState(false)
  const [form, setForm] = useState<EstadoFormulario>(FORMULARIO_INICIAL)
  const [erroForm, setErroForm] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [idAlternando, setIdAlternando] = useState<string | null>(null)

  const consultaLocais = useQuery({
    queryKey: ['locais', espaco.id, incluirInativos],
    queryFn: ({ signal }) => listarLocaisApi(incluirInativos, signal),
    retry: false,
  })

  const consultaOrganizacoes = useQuery({
    queryKey: ['locais-organizacoes', espaco.id],
    queryFn: ({ signal }) => listarOrganizacoesLocaisApi(signal),
    enabled: podeGerir && formularioAberto,
    retry: false,
  })

  const mutacaoSalvar = useMutation({
    mutationFn: async (dados: EstadoFormulario) => {
      const payload = {
        nome: dados.nome.trim(),
        tipo: dados.tipo,
        endereco: dados.endereco.trim() || null,
        organizacaoId: dados.organizacaoId || null,
      }
      if (dados.idEdicao) {
        return atualizarLocalApi(dados.idEdicao, payload)
      }
      return criarLocalApi(payload)
    },
    onSuccess: async (_local, variaveis) => {
      setErroForm(null)
      setErroAcao(null)
      setFormularioAberto(false)
      setForm(FORMULARIO_INICIAL)
      setMensagemStatus(variaveis.idEdicao ? 'Local atualizado.' : 'Local criado.')
      await queryClient.invalidateQueries({ queryKey: ['locais', espaco.id] })
    },
    onError: (erro) => {
      setErroForm(erro instanceof Error ? erro.message : 'Não foi possível salvar o local.')
    },
  })

  const mutacaoAlternarAtivo = useMutation({
    mutationFn: ({ id, ativo }: { id: string; ativo: boolean }) => atualizarLocalApi(id, { ativo }),
    onMutate: ({ id }) => {
      setIdAlternando(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (_local, { ativo }) => {
      setMensagemStatus(ativo ? 'Local reativado.' : 'Local desativado.')
      await queryClient.invalidateQueries({ queryKey: ['locais', espaco.id] })
    },
    onError: (erro) => {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível alterar o local.')
    },
    onSettled: () => {
      setIdAlternando(null)
    },
  })

  function abrirNovo() {
    setErroForm(null)
    setErroAcao(null)
    setMensagemStatus(null)
    setForm(FORMULARIO_INICIAL)
    setFormularioAberto(true)
  }

  function abrirEdicao(local: LocalDto) {
    setErroForm(null)
    setErroAcao(null)
    setMensagemStatus(null)
    setForm({
      idEdicao: local.id,
      nome: local.nome,
      tipo: local.tipo,
      organizacaoId: local.organizacaoId ?? '',
      endereco: local.endereco ?? '',
    })
    setFormularioAberto(true)
  }

  function fecharFormulario() {
    setErroForm(null)
    setFormularioAberto(false)
    setForm(FORMULARIO_INICIAL)
  }

  function enviarFormulario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const nomeLimpo = form.nome.trim()
    if (!nomeLimpo) {
      setErroForm('Informe o nome do local.')
      return
    }
    setErroForm(null)
    mutacaoSalvar.mutate({ ...form, nome: nomeLimpo })
  }

  const locais = consultaLocais.data ?? []
  const organizacoes = consultaOrganizacoes.data ?? []

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
            Voltar para início
          </Link>
          <h1 className="text-2xl font-semibold">Locais</h1>
          <p className="text-sm text-muted-foreground">
            Onde acontecem as aulas de {espaco.nome}.
          </p>
        </div>
        {podeGerir && !formularioAberto ? (
          <Button type="button" className="min-h-11 shrink-0" onClick={abrirNovo}>
            Novo local
          </Button>
        ) : null}
      </div>

      {mensagemStatus ? (
        <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
          {mensagemStatus}
        </p>
      ) : null}

      {erroAcao ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {erroAcao}
        </p>
      ) : null}

      {podeGerir && formularioAberto ? (
        <Card className="min-w-0">
          <CardContent className="pt-6">
            <form className="flex min-w-0 flex-col gap-4" onSubmit={enviarFormulario} noValidate>
              <h2 className="text-lg font-semibold">
                {form.idEdicao ? 'Editar local' : 'Novo local'}
              </h2>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="local-nome">Nome</Label>
                <Input
                  id="local-nome"
                  name="nome"
                  type="text"
                  maxLength={200}
                  required
                  value={form.nome}
                  onChange={(e) => setForm((atual) => ({ ...atual, nome: e.target.value }))}
                  placeholder="Ex.: Colégio X, unidade Tijuca"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="local-tipo">Tipo</Label>
                <select
                  id="local-tipo"
                  name="tipo"
                  className={CLASSE_SELECT}
                  value={form.tipo}
                  onChange={(e) => setForm((atual) => ({ ...atual, tipo: e.target.value as TipoLocal }))}
                >
                  {TIPOS_LOCAL.map((tipo) => (
                    <option key={tipo} value={tipo}>
                      {ROTULOS_TIPO_LOCAL[tipo]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="local-organizacao">Organização (opcional)</Label>
                <select
                  id="local-organizacao"
                  name="organizacaoId"
                  className={CLASSE_SELECT}
                  value={form.organizacaoId}
                  onChange={(e) => setForm((atual) => ({ ...atual, organizacaoId: e.target.value }))}
                  disabled={consultaOrganizacoes.isPending}
                >
                  <option value="">Nenhuma</option>
                  {organizacoes.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.nome}
                    </option>
                  ))}
                </select>
                {consultaOrganizacoes.isError ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                    <span>Não foi possível carregar as organizações.</span>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void consultaOrganizacoes.refetch()}
                    >
                      Tentar de novo
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="local-endereco">Endereço (opcional)</Label>
                <Input
                  id="local-endereco"
                  name="endereco"
                  type="text"
                  maxLength={300}
                  value={form.endereco}
                  onChange={(e) => setForm((atual) => ({ ...atual, endereco: e.target.value }))}
                  placeholder="Rua, número e bairro"
                />
              </div>

              {erroForm ? (
                <p role="alert" className="text-sm text-destructive">
                  {erroForm}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={mutacaoSalvar.isPending}>
                  {mutacaoSalvar.isPending ? 'Salvando...' : 'Salvar'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={fecharFormulario}
                  disabled={mutacaoSalvar.isPending}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <div className="flex min-w-0 items-center justify-between gap-2">
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={incluirInativos}
            onChange={(e) => setIncluirInativos(e.target.checked)}
          />
          <span>Mostrar inativos</span>
        </label>
      </div>

      {consultaLocais.isPending ? (
        <Card aria-busy="true" aria-label="Carregando locais">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-14 w-full animate-pulse rounded bg-muted" />
            <div className="h-14 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consultaLocais.isError ? (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <h2 className="text-lg font-semibold">Não foi possível carregar os locais</h2>
            <p className="text-sm text-muted-foreground">
              {consultaLocais.error instanceof Error
                ? consultaLocais.error.message
                : 'Ocorreu um problema ao consultar o servidor.'}
            </p>
            <div>
              <Button type="button" className="min-h-11" onClick={() => void consultaLocais.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : locais.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <p className="text-sm text-muted-foreground">
              {incluirInativos
                ? 'Nenhum local cadastrado neste espaço.'
                : 'Nenhum local ativo cadastrado neste espaço.'}
            </p>
            {podeGerir && !formularioAberto ? (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={abrirNovo}>
                  Cadastrar primeiro local
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Locais cadastrados" className="flex min-w-0 flex-col gap-3">
          {locais.map((local) => {
            const alternandoEste = idAlternando === local.id && mutacaoAlternarAtivo.isPending
            return (
              <li key={local.id} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold text-foreground wrap-anywhere">
                            {local.nome}
                          </h2>
                          {!local.ativo ? (
                            <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                              Inativo
                            </span>
                          ) : null}
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {ROTULOS_TIPO_LOCAL[local.tipo]}
                          {local.organizacaoNome ? ` · ${local.organizacaoNome}` : ''}
                        </p>
                        {local.endereco ? (
                          <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">
                            {local.endereco}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {podeGerir ? (
                      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          onClick={() => abrirEdicao(local)}
                          disabled={alternandoEste}
                        >
                          Editar
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          disabled={alternandoEste}
                          onClick={() =>
                            mutacaoAlternarAtivo.mutate({ id: local.id, ativo: !local.ativo })
                          }
                        >
                          {alternandoEste
                            ? 'Salvando...'
                            : local.ativo
                              ? rotuloDesativar(local.gruposAtivos ?? 0)
                              : 'Reativar'}
                        </Button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default TelaLocais
