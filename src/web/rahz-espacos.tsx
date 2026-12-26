import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Building2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  COR_PRINCIPAL_PADRAO,
  FUSO_PADRAO,
  FUSOS_DISPONIVEIS,
  type EntradaCriarEspacoRahz,
  type EspacoListaRahz,
  type RespostaCriarEspacoRahz,
} from '@/lib/rahz'
import { PACOTES_POR_ID } from '@/pacotes/index'
import {
  MENSAGEM_MOTIVO_OBRIGATORIO,
  TAMANHO_MAXIMO_MOTIVO_SUPORTE,
  type AcessoSuporteAbertoDto,
} from '@/lib/suporte'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import {
  CHAVE_ESPACOS,
  limparCacheDeEspacos,
  listarEspacosApi,
  selecionarEspacoAtivoApi,
} from './espacos-api'

export const CHAVE_RAHZ_ESPACOS = ['rahz-espacos'] as const

const PADRAO_COR_HEX = /^#[0-9A-Fa-f]{6}$/

export async function lerErroRahz(resposta: Response, mensagemPadrao: string): Promise<ErroApiAuth> {
  try {
    const corpo = (await resposta.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, string[]> }
    }
    return new ErroApiAuth(
      resposta.status,
      corpo.error?.code ?? 'INTERNAL',
      corpo.error?.message ?? mensagemPadrao,
      corpo.error?.details,
    )
  } catch {
    return new ErroApiAuth(resposta.status, 'INTERNAL', mensagemPadrao)
  }
}

export async function listarEspacosRahzApi(signal?: AbortSignal): Promise<EspacoListaRahz[]> {
  let resposta: Response
  try {
    resposta = await fetch('/api/rahz/espacos', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahz(resposta, 'Não foi possível carregar os espaços.')
  }

  const dados = (await resposta.json()) as { espacos: EspacoListaRahz[] }
  return dados.espacos
}

export async function criarEspacoRahzApi(
  entrada: EntradaCriarEspacoRahz,
): Promise<RespostaCriarEspacoRahz> {
  let resposta: Response
  try {
    resposta = await fetch('/api/rahz/espacos', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(entrada),
    })
  } catch {
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahz(resposta, 'Não foi possível criar o espaço.')
  }

  return (await resposta.json()) as RespostaCriarEspacoRahz
}

export async function abrirAcessoSuporteRahzApi(
  espacoId: string,
  motivo: string,
): Promise<{ acesso: AcessoSuporteAbertoDto }> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/rahz/espacos/${encodeURIComponent(espacoId)}/suporte`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ motivo }),
    })
  } catch {
    throw new ErroSemRede()
  }

  if (!resposta.ok) {
    throw await lerErroRahz(resposta, 'Não foi possível abrir o acesso de suporte.')
  }

  return (await resposta.json()) as { acesso: AcessoSuporteAbertoDto }
}

export function formatarDataCriacao(iso: string, fuso: string): string {
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return iso
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: fuso,
    })
      .format(data)
      .replace(',', '')
  } catch {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    })
      .format(data)
      .replace(',', '')
  }
}

export default function TelaListaEspacosRahz() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [erroAbrir, setErroAbrir] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: CHAVE_RAHZ_ESPACOS,
    queryFn: ({ signal }) => listarEspacosRahzApi(signal),
    retry: false,
  })

  const consultaMeusEspacos = useQuery({
    queryKey: CHAVE_ESPACOS,
    queryFn: listarEspacosApi,
    retry: false,
  })

  const mutacaoAbrir = useMutation({
    mutationFn: selecionarEspacoAtivoApi,
    onSuccess: async () => {
      setErroAbrir(null)
      await limparCacheDeEspacos(queryClient)
      void navigate({ to: '/hoje' })
    },
    onError: (erro) => {
      setErroAbrir(erro instanceof Error ? erro.message : 'Não foi possível abrir o espaço.')
    },
  })

  const meusEspacosIds = new Set((consultaMeusEspacos.data ?? []).map((e) => e.id))

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando espaços da Rahz">
        <CardHeader>
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-64 max-w-full animate-pulse rounded bg-muted" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="h-16 w-full animate-pulse rounded-md bg-muted" />
          <div className="h-16 w-full animate-pulse rounded-md bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    if (consulta.error instanceof ErroApiAuth && consulta.error.status === 403) {
      return (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6">
            <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
            <Link to="/hoje" className="inline-flex min-h-11 items-center text-primary underline">
              Voltar para Hoje
            </Link>
          </CardContent>
        </Card>
      )
    }

    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl font-semibold">Não foi possível carregar os espaços</h1>
          </CardTitle>
          <CardDescription>
            {consulta.error instanceof ErroSemRede
              ? 'Sem conexão com a internet no momento.'
              : 'Ocorreu um problema ao falar com o servidor. Tente novamente em instantes.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" className="min-h-11" onClick={() => void consulta.refetch()}>
            Tentar de novo
          </Button>
        </CardContent>
      </Card>
    )
  }

  const espacos = consulta.data ?? []

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>
              <h1 className="text-2xl font-semibold">Espaços da Rahz</h1>
            </CardTitle>
            <CardDescription>
              Crie novos espaços a partir de um pacote configurado.
            </CardDescription>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Link
              to="/rahz/rotinas"
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-primary underline underline-offset-4 hover:bg-secondary"
            >
              Rotinas
            </Link>
            <Link
              to="/rahz/espacos/novo"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Plus aria-hidden="true" className="size-4 shrink-0" />
              <span>Novo espaço</span>
            </Link>
          </div>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {erroAbrir ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {erroAbrir}
          </p>
        ) : null}
        {espacos.length === 0 ? (
          <div className="flex flex-col gap-3 rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
            <p>Nenhum espaço criado ainda.</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {espacos.map((espaco) => {
              const pacoteNome = PACOTES_POR_ID[espaco.pacoteId]?.nome ?? espaco.pacoteId
              const jaAcessivel = meusEspacosIds.has(espaco.id)
              return (
                <li
                  key={espaco.id}
                  className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-3"
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <Building2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 break-words font-medium text-foreground">
                      {espaco.nome}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 pl-7 text-sm text-muted-foreground">
                    <span className="min-w-0 break-words">Pacote: {pacoteNome}</span>
                    <span className="min-w-0 break-all">Fuso: {espaco.fuso}</span>
                    <span className="min-w-0">
                      Criado em: {formatarDataCriacao(espaco.criadoEm, espaco.fuso)}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-2 pl-7 pt-1">
                    {jaAcessivel ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={mutacaoAbrir.isPending}
                        onClick={() => mutacaoAbrir.mutate(espaco.id)}
                      >
                        Abrir espaço
                      </Button>
                    ) : (
                      <Link
                        to="/rahz/espacos/$id/suporte"
                        params={{ id: espaco.id }}
                        className="inline-flex min-h-11 max-w-full items-center justify-center rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-primary underline underline-offset-4 hover:bg-secondary wrap-anywhere"
                      >
                        Entrar em suporte
                      </Link>
                    )}
                    <Link
                      to="/rahz/espacos/$id/conexoes"
                      params={{ id: espaco.id }}
                      aria-label={`Conexões de ${espaco.nome}`}
                      className="inline-flex min-h-11 items-center justify-center rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-primary underline underline-offset-4 hover:bg-secondary"
                    >
                      Conexões
                    </Link>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export function TelaNovoEspacoRahz() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pacotesDisponiveis = Object.values(PACOTES_POR_ID)

  const [nome, setNome] = useState('')
  const [pacoteId, setPacoteId] = useState(pacotesDisponiveis[0]?.id ?? 'artes-marciais')
  const [corPrincipal, setCorPrincipal] = useState(COR_PRINCIPAL_PADRAO)
  const [telefone, setTelefone] = useState('')
  const [donoEmail, setDonoEmail] = useState('')
  const [donoNome, setDonoNome] = useState('')
  const [fuso, setFuso] = useState(FUSO_PADRAO)
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const [errosCampo, setErrosCampo] = useState<Record<string, string>>({})

  const mutacao = useMutation({
    mutationFn: criarEspacoRahzApi,
    onSuccess: async () => {
      setErroGeral(null)
      setErrosCampo({})
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CHAVE_RAHZ_ESPACOS }),
        queryClient.invalidateQueries({ queryKey: CHAVE_ESPACOS }),
      ])
      void navigate({ to: '/rahz/espacos' })
    },
    onError: (erro) => {
      if (erro instanceof ErroSemRede) {
        setErroGeral('Sem conexão com a internet no momento. Tente novamente.')
        return
      }
      if (erro instanceof ErroApiAuth) {
        setErroGeral(erro.message)
        if (erro.details) {
          const porCampo: Record<string, string> = {}
          for (const [campo, msgs] of Object.entries(erro.details)) {
            if (msgs[0]) porCampo[campo] = msgs[0]
          }
          setErrosCampo(porCampo)
        }
        return
      }
      setErroGeral('Não foi possível criar o espaço agora. Tente novamente.')
    },
  })

  const aoEnviar = (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault()
    setErroGeral(null)

    const novosErros: Record<string, string> = {}
    const nomeLimpo = nome.trim()
    const corLimpa = corPrincipal.trim() || COR_PRINCIPAL_PADRAO
    const emailLimpo = donoEmail.trim().toLowerCase()
    const donoNomeLimpo = donoNome.trim()

    if (!nomeLimpo) {
      novosErros.nome = 'Informe o nome do espaço.'
    } else if (nomeLimpo.length > 120) {
      novosErros.nome = 'O nome do espaço pode ter no máximo 120 caracteres.'
    }

    if (!PADRAO_COR_HEX.test(corLimpa)) {
      novosErros.corPrincipal = 'Informe uma cor principal válida no formato #RRGGBB.'
    }

    if (!emailLimpo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailLimpo)) {
      novosErros.donoEmail = 'Informe um e-mail válido para o dono.'
    }

    if (donoNomeLimpo.length > 200) {
      novosErros.donoNome = 'O nome do dono pode ter no máximo 200 caracteres.'
    }

    if (Object.keys(novosErros).length > 0) {
      setErrosCampo(novosErros)
      return
    }

    setErrosCampo({})
    mutacao.mutate({
      nome: nomeLimpo,
      pacoteId,
      corPrincipal: corLimpa.toUpperCase(),
      telefone: telefone.trim() || null,
      donoEmail: emailLimpo,
      donoNome: donoNomeLimpo || null,
      fuso,
    })
  }

  const corSeletor = PADRAO_COR_HEX.test(corPrincipal.trim())
    ? corPrincipal.trim()
    : COR_PRINCIPAL_PADRAO

  return (
    <Card>
      <CardHeader className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h1 className="text-2xl font-semibold">Novo espaço</h1>
          </CardTitle>
          <Link
            to="/rahz/espacos"
            className="inline-flex min-h-11 items-center text-sm text-primary underline-offset-4 hover:underline"
          >
            Voltar para espaços
          </Link>
        </div>
        <CardDescription>
          Preencha os dados iniciais para criar o espaço a partir do pacote.
        </CardDescription>
      </CardHeader>

      <CardContent>
        <form noValidate onSubmit={aoEnviar} className="flex min-w-0 flex-col gap-4">
          {erroGeral ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              {erroGeral}
            </p>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-nome" className="text-sm font-medium text-foreground">
              Nome do espaço
            </label>
            <Input
              id="rahz-espaco-nome"
              name="nome"
              type="text"
              maxLength={120}
              required
              placeholder="Ex.: Judô Teste"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              aria-invalid={Boolean(errosCampo.nome)}
            />
            {errosCampo.nome ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.nome}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-pacote" className="text-sm font-medium text-foreground">
              Pacote
            </label>
            <select
              id="rahz-espaco-pacote"
              name="pacoteId"
              value={pacoteId}
              onChange={(e) => setPacoteId(e.target.value)}
              className="flex min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {pacotesDisponiveis.map((pacote) => (
                <option key={pacote.id} value={pacote.id}>
                  {pacote.nome}
                </option>
              ))}
            </select>
            {errosCampo.pacoteId ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.pacoteId}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-cor" className="text-sm font-medium text-foreground">
              Cor principal
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                id="rahz-espaco-cor-picker"
                type="color"
                aria-label="Seletor de cor principal"
                value={corSeletor}
                onChange={(e) => setCorPrincipal(e.target.value.toUpperCase())}
                className="h-11 w-14 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1"
              />
              <Input
                id="rahz-espaco-cor"
                name="corPrincipal"
                type="text"
                maxLength={7}
                value={corPrincipal}
                onChange={(e) => setCorPrincipal(e.target.value)}
                aria-invalid={Boolean(errosCampo.corPrincipal)}
                className="min-w-0 flex-1"
              />
            </div>
            {errosCampo.corPrincipal ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.corPrincipal}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-telefone" className="text-sm font-medium text-foreground">
              Telefone (opcional)
            </label>
            <Input
              id="rahz-espaco-telefone"
              name="telefone"
              type="tel"
              placeholder="(11) 99999-9999"
              value={telefone}
              onChange={(e) => setTelefone(e.target.value)}
              aria-invalid={Boolean(errosCampo.telefone)}
            />
            {errosCampo.telefone ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.telefone}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-dono-email" className="text-sm font-medium text-foreground">
              E-mail do dono
            </label>
            <Input
              id="rahz-espaco-dono-email"
              name="donoEmail"
              type="email"
              required
              placeholder="dono@escola.com.br"
              value={donoEmail}
              onChange={(e) => setDonoEmail(e.target.value)}
              aria-invalid={Boolean(errosCampo.donoEmail)}
            />
            {errosCampo.donoEmail ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.donoEmail}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-dono-nome" className="text-sm font-medium text-foreground">
              Nome do dono (opcional)
            </label>
            <Input
              id="rahz-espaco-dono-nome"
              name="donoNome"
              type="text"
              maxLength={200}
              placeholder="Dono"
              value={donoNome}
              onChange={(e) => setDonoNome(e.target.value)}
              aria-invalid={Boolean(errosCampo.donoNome)}
            />
            {errosCampo.donoNome ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.donoNome}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="rahz-espaco-fuso" className="text-sm font-medium text-foreground">
              Fuso horário
            </label>
            <select
              id="rahz-espaco-fuso"
              name="fuso"
              value={fuso}
              onChange={(e) => setFuso(e.target.value)}
              className="flex min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {FUSOS_DISPONIVEIS.map((opcao) => (
                <option key={opcao.valor} value={opcao.valor}>
                  {opcao.rotulo}
                </option>
              ))}
            </select>
            {errosCampo.fuso ? (
              <p role="alert" className="text-sm text-destructive">
                {errosCampo.fuso}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <Button type="submit" className="min-h-11" disabled={mutacao.isPending}>
              {mutacao.isPending ? 'Criando espaço...' : 'Criar espaço'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

export function TelaSuporteEspacoRahz({ espacoId }: { espacoId: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [motivo, setMotivo] = useState('')
  const [erroCampo, setErroCampo] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)

  const consultaEspacos = useQuery({
    queryKey: CHAVE_RAHZ_ESPACOS,
    queryFn: ({ signal }) => listarEspacosRahzApi(signal),
    retry: false,
  })
  const espacoAlvo = consultaEspacos.data?.find((item) => item.id === espacoId)

  const mutacao = useMutation({
    mutationFn: (textoMotivo: string) => abrirAcessoSuporteRahzApi(espacoId, textoMotivo),
    onSuccess: async () => {
      setErroCampo(null)
      setErroGeral(null)
      await limparCacheDeEspacos(queryClient)
      await queryClient.invalidateQueries({ queryKey: CHAVE_ESPACOS })
      void navigate({ to: '/hoje' })
    },
    onError: (erro) => {
      if (erro instanceof ErroSemRede) {
        setErroGeral('Sem conexão com a internet no momento. Tente novamente.')
        return
      }
      if (erro instanceof ErroApiAuth) {
        const erroMotivo = erro.details?.motivo?.[0]
        if (erroMotivo) {
          setErroCampo(erroMotivo)
          setErroGeral(null)
          return
        }
        setErroGeral(erro.message)
        return
      }
      setErroGeral('Não foi possível abrir o acesso de suporte.')
    },
  })

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroGeral(null)
    const limpo = motivo.trim()
    if (!limpo) {
      setErroCampo(MENSAGEM_MOTIVO_OBRIGATORIO)
      return
    }
    if (limpo.length > TAMANHO_MAXIMO_MOTIVO_SUPORTE) {
      setErroCampo(`Use no máximo ${TAMANHO_MAXIMO_MOTIVO_SUPORTE} caracteres no motivo do acesso.`)
      return
    }
    setErroCampo(null)
    mutacao.mutate(limpo)
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardHeader className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h1 className="text-2xl font-semibold wrap-anywhere">Acesso de suporte</h1>
          </CardTitle>
          <Link
            to="/rahz/espacos"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Voltar para espaços
          </Link>
        </div>
        <CardDescription className="wrap-anywhere">
          {espacoAlvo
            ? `Você entrará em modo suporte em ${espacoAlvo.nome} por 2 horas. O dono verá este registro.`
            : 'Você entrará em modo suporte por 2 horas. O dono do espaço verá este registro.'}
        </CardDescription>
      </CardHeader>

      <CardContent>
        <form onSubmit={aoEnviar} noValidate className="flex min-w-0 flex-col gap-4">
          {erroGeral ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
            >
              {erroGeral}
            </p>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="motivo-acesso-suporte" className="text-sm font-medium text-foreground">
              Motivo do acesso
            </label>
            <textarea
              id="motivo-acesso-suporte"
              name="motivo"
              rows={3}
              maxLength={TAMANHO_MAXIMO_MOTIVO_SUPORTE}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              aria-invalid={Boolean(erroCampo)}
              placeholder="Ex.: Ajudar a conferir os horários das turmas"
              className="min-h-24 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
            {erroCampo ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erroCampo}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button type="submit" className="min-h-11 max-w-full wrap-anywhere" disabled={mutacao.isPending}>
              {mutacao.isPending ? 'Entrando em suporte...' : 'Entrar em modo suporte'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
