import { useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { encode as encodeQr } from 'uqr'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { EstadoSegundoFatorDto, InicioSegundoFatorDto } from '@/lib/segundo-fator'
import { CHAVE_SESSAO, ErroApiAuth, ErroSemRede, type UsuarioSessao } from './autenticacao'
import { lerDestinoLogin, usarDestinoLogin } from './destino-login'
import { limparCacheDeEspacos } from './espacos-api'

const CHAVE_ESTADO_SEGUNDO_FATOR = ['segundo-fator-estado'] as const

async function lerErroSegundoFator(resposta: Response, padrao: string): Promise<ErroApiAuth> {
  try {
    const corpo = (await resposta.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, string[]> }
    }
    return new ErroApiAuth(
      resposta.status,
      corpo.error?.code ?? 'INTERNAL',
      corpo.error?.message ?? padrao,
      corpo.error?.details,
    )
  } catch {
    return new ErroApiAuth(resposta.status, 'INTERNAL', padrao)
  }
}

async function consultarEstadoSegundoFatorApi(signal?: AbortSignal): Promise<EstadoSegundoFatorDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/segundo-fator/estado', {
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
    throw await lerErroSegundoFator(resposta, 'Não foi possível carregar o estado do segundo fator.')
  }
  return (await resposta.json()) as EstadoSegundoFatorDto
}

async function iniciarSegundoFatorApi(): Promise<InicioSegundoFatorDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/segundo-fator/iniciar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ErroSemRede()
  }
  if (!resposta.ok) {
    throw await lerErroSegundoFator(resposta, 'Não foi possível iniciar a configuração do segundo fator.')
  }
  return (await resposta.json()) as InicioSegundoFatorDto
}

async function confirmarSegundoFatorApi(codigo: string): Promise<{ ok: true; usuario: UsuarioSessao }> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/segundo-fator/confirmar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ codigo }),
    })
  } catch {
    throw new ErroSemRede()
  }
  if (!resposta.ok) {
    throw await lerErroSegundoFator(resposta, 'Não foi possível confirmar o código do aplicativo.')
  }
  return (await resposta.json()) as { ok: true; usuario: UsuarioSessao }
}

async function regenerarCodigosRecuperacaoApi(codigo: string): Promise<{ codigosRecuperacao: string[] }> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/segundo-fator/codigos-recuperacao', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ codigo }),
    })
  } catch {
    throw new ErroSemRede()
  }
  if (!resposta.ok) {
    throw await lerErroSegundoFator(resposta, 'Não foi possível gerar novos códigos de recuperação.')
  }
  return (await resposta.json()) as { codigosRecuperacao: string[] }
}

async function desativarSegundoFatorApi(codigo: string): Promise<{ ok: true }> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/segundo-fator/desativar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ codigo }),
    })
  } catch {
    throw new ErroSemRede()
  }
  if (!resposta.ok) {
    throw await lerErroSegundoFator(resposta, 'Não foi possível desativar o segundo fator.')
  }
  return (await resposta.json()) as { ok: true }
}

function QrCodeSvg({ valor }: { valor: string }) {
  const matriz = useMemo(() => {
    const resultado = encodeQr(valor, { ecc: 'M', border: 2 })
    return resultado.data
  }, [valor])

  const tamanho = matriz.length
  const caminhos = useMemo(() => {
    const partes: string[] = []
    for (let y = 0; y < matriz.length; y += 1) {
      const linha = matriz[y]
      if (!linha) continue
      for (let x = 0; x < linha.length; x += 1) {
        if (linha[x]) {
          partes.push(`M${x} ${y}h1v1h-1z`)
        }
      }
    }
    return partes.join('')
  }, [matriz])

  return (
    <div className="flex justify-center rounded-md border border-border bg-white p-3">
      <svg
        role="img"
        aria-label="QR code para o aplicativo autenticador"
        viewBox={`0 0 ${tamanho} ${tamanho}`}
        className="h-auto w-full max-w-[220px]"
        shapeRendering="crispEdges"
      >
        <rect width={tamanho} height={tamanho} fill="#FFFFFF" />
        <path d={caminhos} fill="#000000" />
      </svg>
    </div>
  )
}

function PainelCodigosRecuperacao({
  codigos,
  rotuloConcluir,
  aoConcluir,
}: {
  codigos: string[]
  rotuloConcluir: string
  aoConcluir: () => void
}) {
  const [copiado, setCopiado] = useState(false)

  async function copiarTodos() {
    try {
      await navigator.clipboard.writeText(codigos.join('\n'))
      setCopiado(true)
    } catch {
      setCopiado(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div
        role="status"
        className="rounded-md border border-warning/60 bg-warning/15 p-3 text-sm text-foreground wrap-anywhere"
      >
        <p className="font-semibold">Guarde estes 10 códigos de recuperação agora.</p>
        <p className="mt-1">
          Eles aparecem uma única vez. Cada código funciona só uma vez caso você fique sem o aplicativo autenticador.
        </p>
      </div>

      <ol
        aria-label="Códigos de recuperação"
        className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {codigos.map((codigo) => (
          <li
            key={codigo}
            className="min-w-0 rounded-md border border-border bg-secondary px-3 py-2 text-center font-mono text-sm text-secondary-foreground wrap-anywhere"
          >
            {codigo}
          </li>
        ))}
      </ol>

      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 max-w-full wrap-anywhere"
          onClick={() => void copiarTodos()}
        >
          {copiado ? 'Códigos copiados' : 'Copiar códigos'}
        </Button>
        <Button
          type="button"
          className="min-h-11 max-w-full wrap-anywhere"
          onClick={aoConcluir}
        >
          {rotuloConcluir}
        </Button>
      </div>
    </div>
  )
}

function FluxoConfiguracaoSegundoFator({
  titulo,
  descricao,
  rotuloConcluir,
  aoConcluirPosCodigos,
}: {
  titulo: string
  descricao: string
  rotuloConcluir: string
  aoConcluirPosCodigos: () => void
}) {
  const queryClient = useQueryClient()
  const [configuracao, setConfiguracao] = useState<InicioSegundoFatorDto | null>(null)
  const [codigosConfirmados, setCodigosConfirmados] = useState<string[] | null>(null)
  const [codigo, setCodigo] = useState('')
  const [chaveCopiada, setChaveCopiada] = useState(false)
  const [erroCampo, setErroCampo] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)

  const mutacaoIniciar = useMutation({
    mutationFn: iniciarSegundoFatorApi,
    onSuccess: (dados) => {
      setErroGeral(null)
      setErroCampo(null)
      setChaveCopiada(false)
      setCodigo('')
      setConfiguracao(dados)
    },
    onError: (erro) => {
      setErroGeral(
        erro instanceof ErroSemRede
          ? 'Sem conexão com a internet no momento.'
          : erro instanceof Error
            ? erro.message
            : 'Não foi possível iniciar a configuração.',
      )
    },
  })

  const mutacaoConfirmar = useMutation({
    mutationFn: confirmarSegundoFatorApi,
    onSuccess: (dados) => {
      setErroCampo(null)
      setErroGeral(null)
      queryClient.setQueryData(CHAVE_SESSAO, dados.usuario)
      setCodigosConfirmados(configuracao?.codigosRecuperacao ?? [])
    },
    onError: (erro) => {
      if (erro instanceof ErroApiAuth) {
        const detalhe = erro.details?.codigo?.[0]
        if (detalhe) {
          setErroCampo(detalhe)
          return
        }
        setErroGeral(erro.message)
        return
      }
      setErroGeral('Não foi possível confirmar o código. Verifique sua conexão e tente novamente.')
    },
  })

  function aoEnviarConfirmacao(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroGeral(null)
    const limpo = codigo.trim()
    if (!/^\d{6}$/.test(limpo)) {
      setErroCampo('Informe o código de 6 dígitos do aplicativo.')
      return
    }
    setErroCampo(null)
    mutacaoConfirmar.mutate(limpo)
  }

  async function copiarChave() {
    if (!configuracao?.chaveManual) return
    try {
      await navigator.clipboard.writeText(configuracao.chaveManual)
      setChaveCopiada(true)
    } catch {
      setChaveCopiada(false)
    }
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardHeader>
        <CardTitle>
          <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        </CardTitle>
        <CardDescription className="wrap-anywhere">{descricao}</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {erroGeral ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
          >
            {erroGeral}
          </p>
        ) : null}

        {codigosConfirmados ? (
          <PainelCodigosRecuperacao
            codigos={codigosConfirmados}
            rotuloConcluir={rotuloConcluir}
            aoConcluir={aoConcluirPosCodigos}
          />
        ) : !configuracao ? (
          <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Use um aplicativo autenticador (como Google Authenticator, Authy ou 1Password) para gerar códigos de 6 dígitos a cada entrada.
            </p>
            <div>
              <Button
                type="button"
                className="min-h-11 max-w-full wrap-anywhere"
                disabled={mutacaoIniciar.isPending}
                onClick={() => mutacaoIniciar.mutate()}
              >
                {mutacaoIniciar.isPending
                  ? 'Preparando...'
                  : 'Configurar aplicativo autenticador'}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-sm font-medium text-foreground">
                1. Escaneie o QR code no aplicativo autenticador
              </p>
              <QrCodeSvg valor={configuracao.totpURI} />
            </div>

            <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-secondary/50 p-3">
              <p className="text-sm font-medium text-foreground">
                Ou digite esta chave manualmente:
              </p>
              <code className="block break-all font-mono text-sm text-foreground">
                {configuracao.chaveManual}
              </code>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full wrap-anywhere"
                  onClick={() => void copiarChave()}
                >
                  {chaveCopiada ? 'Chave copiada' : 'Copiar chave'}
                </Button>
              </div>
            </div>

            <form onSubmit={aoEnviarConfirmacao} noValidate className="flex min-w-0 flex-col gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="confirmar-codigo-totp">
                  2. Digite o código de 6 dígitos gerado pelo aplicativo
                </Label>
                <Input
                  id="confirmar-codigo-totp"
                  name="codigo"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={codigo}
                  onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  aria-invalid={erroCampo ? true : undefined}
                  disabled={mutacaoConfirmar.isPending}
                />
                {erroCampo ? (
                  <p role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erroCampo}
                  </p>
                ) : null}
              </div>

              <div>
                <Button
                  type="submit"
                  className="min-h-11 max-w-full wrap-anywhere"
                  disabled={mutacaoConfirmar.isPending}
                >
                  {mutacaoConfirmar.isPending ? 'Ativando...' : 'Ativar segundo fator'}
                </Button>
              </div>
            </form>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export default function TelaSegundoFatorObrigatorio() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const consulta = useQuery({
    queryKey: CHAVE_ESTADO_SEGUNDO_FATOR,
    queryFn: ({ signal }) => consultarEstadoSegundoFatorApi(signal),
    retry: false,
  })

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando configuração do segundo fator">
        <CardHeader>
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-64 max-w-full animate-pulse rounded bg-muted" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardContent role="alert" className="flex flex-col gap-3 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível carregar o segundo fator</h1>
          <p className="text-sm text-muted-foreground">
            {consulta.error instanceof ErroSemRede
              ? 'Sem conexão com a internet no momento.'
              : 'Ocorreu um problema no servidor. Tente novamente em instantes.'}
          </p>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  const destinoPadrao = consulta.data.obrigatorio ? '/rahz/espacos' : '/hoje'

  if (consulta.data.ativo && consulta.data.verificadoNestaSessao) {
    return (
      <Card className="min-w-0 wrap-anywhere">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl font-semibold">Segundo fator ativo</h1>
          </CardTitle>
          <CardDescription>Sua sessão já está protegida com o segundo fator.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            type="button"
            className="min-h-11 max-w-full wrap-anywhere"
            onClick={() => void navigate({ href: usarDestinoLogin(destinoPadrao) })}
          >
            {lerDestinoLogin()
              ? 'Ir para o resumo da semana'
              : consulta.data.obrigatorio
                ? 'Ir para espaços da Rahz'
                : 'Ir para Hoje'}
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <FluxoConfiguracaoSegundoFator
      titulo="Configurar segundo fator"
      descricao="A equipe da Rahz precisa ativar um aplicativo autenticador antes de acessar os espaços."
      rotuloConcluir="Já guardei os códigos, continuar"
      aoConcluirPosCodigos={() => {
        void limparCacheDeEspacos(queryClient)
        void queryClient.invalidateQueries({ queryKey: CHAVE_ESTADO_SEGUNDO_FATOR })
        void navigate({ href: usarDestinoLogin(destinoPadrao), replace: true })
      }}
    />
  )
}

export function TelaConfiguracoesSeguranca() {
  const queryClient = useQueryClient()
  const [novosCodigos, setNovosCodigos] = useState<string[] | null>(null)
  const [codigoRegenerar, setCodigoRegenerar] = useState('')
  const [codigoDesativar, setCodigoDesativar] = useState('')
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: CHAVE_ESTADO_SEGUNDO_FATOR,
    queryFn: ({ signal }) => consultarEstadoSegundoFatorApi(signal),
    retry: false,
    networkMode: 'always',
  })

  const mutacaoRegenerar = useMutation({
    mutationFn: regenerarCodigosRecuperacaoApi,
    onSuccess: async (dados) => {
      setErroAcao(null)
      setMensagemSucesso(null)
      setCodigoRegenerar('')
      setNovosCodigos(dados.codigosRecuperacao)
      await queryClient.invalidateQueries({ queryKey: CHAVE_ESTADO_SEGUNDO_FATOR })
    },
    onError: (erro) => {
      setErroAcao(
        erro instanceof ErroSemRede
          ? 'Sem conexão com a internet no momento.'
          : erro instanceof Error
            ? erro.message
            : 'Não foi possível gerar novos códigos.',
      )
    },
  })

  const mutacaoDesativar = useMutation({
    mutationFn: desativarSegundoFatorApi,
    onSuccess: async () => {
      setErroAcao(null)
      setCodigoDesativar('')
      setMensagemSucesso('Segundo fator desativado.')
      await queryClient.invalidateQueries({ queryKey: CHAVE_SESSAO })
      await queryClient.invalidateQueries({ queryKey: CHAVE_ESTADO_SEGUNDO_FATOR })
    },
    onError: (erro) => {
      setErroAcao(
        erro instanceof ErroSemRede
          ? 'Sem conexão com a internet no momento.'
          : erro instanceof Error
            ? erro.message
            : 'Não foi possível desativar o segundo fator.',
      )
    },
  })

  if (consulta.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Segurança</h1>
        <Card aria-busy="true" aria-label="Carregando configurações de segurança">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      </div>
    )
  }

  if (consulta.isError) {
    const semRede = consulta.error instanceof ErroSemRede
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Segurança</h1>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">
              {semRede ? 'Sem conexão no momento' : 'Não foi possível carregar as configurações de segurança'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {semRede
                ? 'Conecte-se à internet para gerenciar o segundo fator.'
                : 'Ocorreu um problema no servidor. Tente novamente em instantes.'}
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const estado = consulta.data

  if (!estado.ativo) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {mensagemSucesso ? (
          <p role="status" className="rounded-md border border-border bg-secondary p-3 text-sm text-secondary-foreground">
            {mensagemSucesso}
          </p>
        ) : null}
        <FluxoConfiguracaoSegundoFator
          titulo="Segurança"
          descricao="Ative o segundo fator (opcional para donos) para pedir um código do aplicativo autenticador além do código por e-mail."
          rotuloConcluir="Já guardei os códigos"
          aoConcluirPosCodigos={() => {
            setMensagemSucesso('Segundo fator ativado com sucesso.')
            void queryClient.invalidateQueries({ queryKey: CHAVE_ESTADO_SEGUNDO_FATOR })
          }}
        />
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Segurança</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Segundo fator ativo nesta conta. Códigos de recuperação restantes: {estado.codigosRecuperacaoRestantes}.
        </p>
      </div>

      {mensagemSucesso ? (
        <p role="status" className="rounded-md border border-border bg-secondary p-3 text-sm text-secondary-foreground">
          {mensagemSucesso}
        </p>
      ) : null}

      {erroAcao ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere"
        >
          {erroAcao}
        </p>
      ) : null}

      {novosCodigos ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <PainelCodigosRecuperacao
              codigos={novosCodigos}
              rotuloConcluir="Já guardei os novos códigos"
              aoConcluir={() => setNovosCodigos(null)}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card className="min-w-0 wrap-anywhere">
        <CardHeader>
          <CardTitle>
            <h2 className="text-lg font-semibold">Gerar novos códigos de recuperação</h2>
          </CardTitle>
          <CardDescription>
            Os códigos anteriores deixam de funcionar assim que novos forem gerados.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            noValidate
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              setErroAcao(null)
              const limpo = codigoRegenerar.trim()
              if (!/^\d{6}$/.test(limpo)) {
                setErroAcao('Informe o código de 6 dígitos do aplicativo.')
                return
              }
              mutacaoRegenerar.mutate(limpo)
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="codigo-regenerar-2fa">Código do aplicativo (6 dígitos)</Label>
              <Input
                id="codigo-regenerar-2fa"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={codigoRegenerar}
                onChange={(e) => setCodigoRegenerar(e.target.value.replace(/\D/g, '').slice(0, 6))}
                disabled={mutacaoRegenerar.isPending}
              />
            </div>
            <div>
              <Button
                type="submit"
                variant="outline"
                className="min-h-11 max-w-full wrap-anywhere"
                disabled={mutacaoRegenerar.isPending}
              >
                {mutacaoRegenerar.isPending ? 'Gerando...' : 'Gerar novos códigos'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {estado.obrigatorio ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6 text-sm text-muted-foreground">
            O segundo fator é obrigatório para operadores da Rahz e não pode ser desativado por aqui.
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0 wrap-anywhere">
          <CardHeader>
            <CardTitle>
              <h2 className="text-lg font-semibold">Desativar segundo fator</h2>
            </CardTitle>
            <CardDescription>
              Confirme com o código atual do aplicativo para desligar a verificação em duas etapas.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              noValidate
              className="flex min-w-0 flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                setErroAcao(null)
                const limpo = codigoDesativar.trim()
                if (!/^\d{6}$/.test(limpo)) {
                  setErroAcao('Informe o código de 6 dígitos do aplicativo.')
                  return
                }
                mutacaoDesativar.mutate(limpo)
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="codigo-desativar-2fa">Código do aplicativo (6 dígitos)</Label>
                <Input
                  id="codigo-desativar-2fa"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={codigoDesativar}
                  onChange={(e) => setCodigoDesativar(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  disabled={mutacaoDesativar.isPending}
                />
              </div>
              <div>
                <Button
                  type="submit"
                  variant="outline"
                  className="min-h-11 max-w-full border-destructive/50 text-destructive hover:bg-destructive/10 wrap-anywhere"
                  disabled={mutacaoDesativar.isPending}
                >
                  {mutacaoDesativar.isPending ? 'Desativando...' : 'Desativar segundo fator'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
