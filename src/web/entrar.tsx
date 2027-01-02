import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { esquemaPedirCodigo, esquemaVerificarCodigo } from '@/lib/validacao-auth'
import {
  CHAVE_SESSAO,
  consultarSessao,
  ErroApiAuth,
  pedirCodigoEmail,
  verificarCodigoEmail,
  verificarSegundoFatorLoginApi,
  type UsuarioSessao,
} from './autenticacao'
import { usarDestinoLogin } from './destino-login'
import { limparCacheDeEspacos } from './espacos-api'

type EtapaLogin = 'email' | 'codigo' | 'segundo_fator'
type ModoSegundoFator = 'totp' | 'recuperacao'

export function TelaEntrar() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [etapa, setEtapa] = useState<EtapaLogin>('email')
  const [modoSegundoFator, setModoSegundoFator] = useState<ModoSegundoFator>('totp')
  const [email, setEmail] = useState('')
  const [codigo, setCodigo] = useState('')
  const [codigoSegundoFator, setCodigoSegundoFator] = useState('')
  const [mensagemEnvio, setMensagemEnvio] = useState('')
  const [erroEmail, setErroEmail] = useState<string | null>(null)
  const [erroCodigo, setErroCodigo] = useState<string | null>(null)
  const [erroSegundoFator, setErroSegundoFator] = useState<string | null>(null)
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const refEmail = useRef<HTMLInputElement>(null)
  const refCodigo = useRef<HTMLInputElement>(null)
  const refSegundoFator = useRef<HTMLInputElement>(null)

  const sessao = useQuery({
    queryKey: CHAVE_SESSAO,
    queryFn: consultarSessao,
    retry: false,
    staleTime: 30_000,
  })

  // O efeito e a conclusão do login podem navegar os dois: o destino, lido uma vez só, tem de ser o mesmo.
  const destinoUsado = useRef<string | null>(null)
  const irParaDestino = useCallback(
    (usuario: UsuarioSessao) => {
      const destino =
        usuario.exigeSegundoFator && !usuario.segundoFatorVerificado
          ? '/seguranca/segundo-fator'
          : (destinoUsado.current ??= usarDestinoLogin())
      void navigate({ href: destino, replace: true })
    },
    [navigate],
  )

  useEffect(() => {
    if (sessao.data) irParaDestino(sessao.data)
  }, [sessao.data, irParaDestino])

  async function concluirEntrada(usuario: UsuarioSessao) {
    await limparCacheDeEspacos(queryClient)
    queryClient.setQueryData(CHAVE_SESSAO, usuario)
    irParaDestino(usuario)
  }

  const mutacaoPedir = useMutation({
    mutationFn: pedirCodigoEmail,
    onSuccess: (dados) => {
      setErroEmail(null)
      setErroCodigo(null)
      setErroSegundoFator(null)
      setErroGeral(null)
      setMensagemEnvio(dados.mensagem)
      setEtapa('codigo')
      setCodigo('')
    },
    onError: (erro) => {
      if (erro instanceof ErroApiAuth) {
        const detalheEmail = erro.details?.email?.[0]
        if (detalheEmail) {
          setErroEmail(detalheEmail)
          refEmail.current?.focus()
          return
        }
        setErroGeral(erro.message)
        return
      }
      setErroGeral('Não foi possível enviar o código. Verifique sua conexão e tente novamente.')
    },
  })

  const mutacaoVerificar = useMutation({
    mutationFn: ({ emailEnvio, codigoEnvio }: { emailEnvio: string; codigoEnvio: string }) =>
      verificarCodigoEmail(emailEnvio, codigoEnvio),
    onSuccess: async (dados) => {
      setErroCodigo(null)
      setErroSegundoFator(null)
      setErroGeral(null)
      if (dados.segundoFatorPendente) {
        setModoSegundoFator('totp')
        setCodigoSegundoFator('')
        setEtapa('segundo_fator')
        return
      }
      await concluirEntrada(dados.usuario)
    },
    onError: (erro) => {
      if (erro instanceof ErroApiAuth) {
        const detalheCodigo = erro.details?.codigo?.[0]
        if (detalheCodigo) {
          setErroCodigo(detalheCodigo)
          refCodigo.current?.focus()
          return
        }
        setErroGeral(erro.message)
        return
      }
      setErroGeral('Não foi possível validar o código. Verifique sua conexão e tente novamente.')
    },
  })

  const mutacaoSegundoFator = useMutation({
    mutationFn: ({ tipo, codigoEnvio }: { tipo: ModoSegundoFator; codigoEnvio: string }) =>
      verificarSegundoFatorLoginApi(tipo, codigoEnvio),
    onSuccess: async (dados) => {
      setErroSegundoFator(null)
      setErroGeral(null)
      await concluirEntrada(dados.usuario)
    },
    onError: (erro) => {
      if (erro instanceof ErroApiAuth) {
        const detalheCodigo = erro.details?.codigo?.[0]
        if (detalheCodigo) {
          setErroSegundoFator(detalheCodigo)
          refSegundoFator.current?.focus()
          return
        }
        setErroGeral(erro.message)
        return
      }
      setErroGeral('Não foi possível validar o código. Verifique sua conexão e tente novamente.')
    },
  })

  function aoEnviarEmail(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroEmail(null)
    setErroGeral(null)
    const validado = esquemaPedirCodigo.safeParse({ email })
    if (!validado.success) {
      setErroEmail(validado.error.issues[0]?.message ?? 'Informe um e-mail válido.')
      refEmail.current?.focus()
      return
    }
    setEmail(validado.data.email)
    mutacaoPedir.mutate(validado.data.email)
  }

  function aoEnviarCodigo(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroCodigo(null)
    setErroGeral(null)
    const validado = esquemaVerificarCodigo.safeParse({ email, codigo })
    if (!validado.success) {
      const problemaCodigo = validado.error.issues.find((item) => item.path[0] === 'codigo')
      setErroCodigo(problemaCodigo?.message ?? 'Informe o código de 6 dígitos.')
      refCodigo.current?.focus()
      return
    }
    mutacaoVerificar.mutate({
      emailEnvio: validado.data.email,
      codigoEnvio: validado.data.codigo,
    })
  }

  function aoEnviarSegundoFator(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroSegundoFator(null)
    setErroGeral(null)
    const limpo = codigoSegundoFator.trim()
    if (modoSegundoFator === 'totp' && !/^\d{6}$/.test(limpo)) {
      setErroSegundoFator('Informe o código de 6 dígitos do aplicativo.')
      refSegundoFator.current?.focus()
      return
    }
    if (modoSegundoFator === 'recuperacao' && limpo.length < 5) {
      setErroSegundoFator('Informe um código de recuperação válido.')
      refSegundoFator.current?.focus()
      return
    }
    mutacaoSegundoFator.mutate({ tipo: modoSegundoFator, codigoEnvio: limpo })
  }

  const descricao =
    etapa === 'email'
      ? 'Informe seu e-mail para receber um código de acesso.'
      : etapa === 'codigo'
        ? 'Digite o código de 6 dígitos enviado para o seu e-mail.'
        : modoSegundoFator === 'totp'
          ? 'Digite o código de 6 dígitos do seu aplicativo autenticador.'
          : 'Digite um dos seus códigos de recuperação de uso único.'

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardHeader>
        <CardTitle>
          <h1 className="text-2xl font-semibold">Entrar</h1>
        </CardTitle>
        <CardDescription>{descricao}</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {etapa === 'email' ? (
          <form onSubmit={aoEnviarEmail} noValidate className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">E-mail</Label>
              <Input
                ref={refEmail}
                id="email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="voce@escola.com.br"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={erroEmail ? true : undefined}
                aria-describedby={erroEmail ? 'erro-email' : undefined}
                disabled={mutacaoPedir.isPending}
              />
              {erroEmail ? (
                <p id="erro-email" role="alert" className="text-sm text-destructive">
                  {erroEmail}
                </p>
              ) : null}
            </div>

            {erroGeral ? (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {erroGeral}
              </p>
            ) : null}

            <Button type="submit" disabled={mutacaoPedir.isPending} className="w-full">
              {mutacaoPedir.isPending ? 'Enviando...' : 'Enviar código'}
            </Button>
          </form>
        ) : etapa === 'codigo' ? (
          <form onSubmit={aoEnviarCodigo} noValidate className="flex min-w-0 flex-col gap-4">
            <p
              role="status"
              className="rounded-md border border-border bg-secondary p-3 text-sm text-secondary-foreground"
            >
              {mensagemEnvio}
            </p>

            <div className="flex flex-col gap-2">
              <Label htmlFor="codigo">Código de 6 dígitos</Label>
              <Input
                ref={refCodigo}
                id="codigo"
                name="codigo"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={codigo}
                onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-invalid={erroCodigo ? true : undefined}
                aria-describedby={erroCodigo ? 'erro-codigo' : undefined}
                disabled={mutacaoVerificar.isPending}
              />
              {erroCodigo ? (
                <p id="erro-codigo" role="alert" className="text-sm text-destructive">
                  {erroCodigo}
                </p>
              ) : null}
            </div>

            {erroGeral ? (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {erroGeral}
              </p>
            ) : null}

            <Button type="submit" disabled={mutacaoVerificar.isPending} className="w-full">
              {mutacaoVerificar.isPending ? 'Entrando...' : 'Entrar'}
            </Button>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEtapa('email')
                  setErroCodigo(null)
                  setErroGeral(null)
                }}
                disabled={mutacaoVerificar.isPending || mutacaoPedir.isPending}
              >
                Usar outro e-mail
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setErroGeral(null)
                  mutacaoPedir.mutate(email)
                }}
                disabled={mutacaoVerificar.isPending || mutacaoPedir.isPending}
              >
                {mutacaoPedir.isPending ? 'Reenviando...' : 'Pedir novo código'}
              </Button>
            </div>
          </form>
        ) : (
          <form onSubmit={aoEnviarSegundoFator} noValidate className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="codigo-segundo-fator">
                {modoSegundoFator === 'totp' ? 'Código do aplicativo' : 'Código de recuperação'}
              </Label>
              <Input
                ref={refSegundoFator}
                id="codigo-segundo-fator"
                name="codigoSegundoFator"
                type="text"
                inputMode={modoSegundoFator === 'totp' ? 'numeric' : 'text'}
                autoComplete={modoSegundoFator === 'totp' ? 'one-time-code' : 'off'}
                maxLength={modoSegundoFator === 'totp' ? 6 : 32}
                placeholder={modoSegundoFator === 'totp' ? '000000' : 'XXXXX-XXXXX'}
                value={codigoSegundoFator}
                onChange={(e) =>
                  setCodigoSegundoFator(
                    modoSegundoFator === 'totp'
                      ? e.target.value.replace(/\D/g, '').slice(0, 6)
                      : e.target.value,
                  )
                }
                aria-invalid={erroSegundoFator ? true : undefined}
                aria-describedby={erroSegundoFator ? 'erro-segundo-fator' : undefined}
                disabled={mutacaoSegundoFator.isPending}
              />
              {erroSegundoFator ? (
                <p id="erro-segundo-fator" role="alert" className="text-sm text-destructive">
                  {erroSegundoFator}
                </p>
              ) : null}
            </div>

            {erroGeral ? (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {erroGeral}
              </p>
            ) : null}

            <Button type="submit" disabled={mutacaoSegundoFator.isPending} className="w-full">
              {mutacaoSegundoFator.isPending ? 'Verificando...' : 'Confirmar código'}
            </Button>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-w-full wrap-anywhere"
                onClick={() => {
                  setModoSegundoFator((atual) => (atual === 'totp' ? 'recuperacao' : 'totp'))
                  setCodigoSegundoFator('')
                  setErroSegundoFator(null)
                  setErroGeral(null)
                }}
                disabled={mutacaoSegundoFator.isPending}
              >
                {modoSegundoFator === 'totp'
                  ? 'Usar código de recuperação'
                  : 'Usar código do aplicativo'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 max-w-full wrap-anywhere"
                onClick={() => {
                  setEtapa('email')
                  setCodigoSegundoFator('')
                  setErroSegundoFator(null)
                  setErroGeral(null)
                }}
                disabled={mutacaoSegundoFator.isPending}
              >
                Voltar para o e-mail
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
