import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  CODIGO_SUPORTE_NECESSARIO,
  descreverFalhaWhatsapp,
  type ConexaoWhatsappDto,
  type RespostaConexoesRahz,
} from '@/lib/whatsapp'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import { formatarDataCriacao, lerErroRahz } from './rahz-espacos'

const INTERVALO_ACOMPANHAR_MS = 5_000
const LIMITE_ACOMPANHAR_MS = 5 * 60 * 1000
const CLASSE_ERRO =
  'rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere'

type EntradaConectar = { numeroId: string; contaId: string; token: string }

async function pedirConexoes<T>(
  espacoId: string,
  caminho: string,
  mensagemErro: string,
  init: RequestInit = {},
): Promise<T> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/rahz/espacos/${encodeURIComponent(espacoId)}/conexoes${caminho}`, {
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...init,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }
  if (!resposta.ok) throw await lerErroRahz(resposta, mensagemErro)
  return (await resposta.json()) as T
}

// Acompanha sozinho só enquanto a Meta ainda pode mudar a situação do teste.
function intervaloAcompanhamento(dados: RespostaConexoesRahz | undefined): number | false {
  const teste = dados?.whatsapp?.teste
  if (!teste || (teste.situacao !== 'aceita' && teste.situacao !== 'enviada')) return false
  return Date.now() - new Date(teste.em).getTime() < LIMITE_ACOMPANHAR_MS ? INTERVALO_ACOMPANHAR_MS : false
}

function separarErro(erro: unknown): { geral: string; campos: Record<string, string> } {
  if (erro instanceof ErroSemRede) {
    return { geral: 'Sem conexão com a internet no momento. Tente novamente.', campos: {} }
  }
  if (!(erro instanceof ErroApiAuth)) {
    return { geral: 'Não foi possível concluir agora. Tente novamente.', campos: {} }
  }
  const campos: Record<string, string> = {}
  for (const [campo, mensagens] of Object.entries(erro.details ?? {})) {
    if (mensagens[0]) campos[campo] = mensagens[0]
  }
  return { geral: Object.keys(campos).length > 0 ? 'Verifique os dados informados.' : erro.message, campos }
}

function Campo({
  id,
  rotulo,
  ajuda,
  erro,
  ...props
}: { id: string; rotulo: string; ajuda?: string; erro?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {rotulo}
      </label>
      <Input
        id={id}
        autoComplete="off"
        aria-invalid={Boolean(erro)}
        aria-describedby={ajuda ? `${id}-ajuda` : undefined}
        {...props}
      />
      {ajuda ? (
        <p id={`${id}-ajuda`} className="text-sm text-muted-foreground">
          {ajuda}
        </p>
      ) : null}
      {erro ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erro}
        </p>
      ) : null}
    </div>
  )
}

function FormularioConectar({
  espacoId,
  atual,
  aoConectar,
  aoCancelar,
}: {
  espacoId: string
  atual: ConexaoWhatsappDto | null
  aoConectar: (whatsapp: ConexaoWhatsappDto) => void
  aoCancelar?: () => void
}) {
  const [numeroId, setNumeroId] = useState(atual?.numeroId ?? '')
  const [contaId, setContaId] = useState(atual?.contaId ?? '')
  const [token, setToken] = useState('')

  const mutacao = useMutation({
    mutationFn: (entrada: EntradaConectar) =>
      pedirConexoes<{ whatsapp: ConexaoWhatsappDto }>(
        espacoId,
        '/whatsapp',
        'Não foi possível ligar o WhatsApp agora.',
        { method: 'PUT', body: JSON.stringify(entrada) },
      ),
    // O token não fica guardado no navegador depois do envio.
    gcTime: 0,
    onSuccess: ({ whatsapp }) => {
      setToken('')
      aoConectar(whatsapp)
    },
  })
  const erro = mutacao.isError ? separarErro(mutacao.error) : null

  function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    mutacao.mutate({ numeroId: numeroId.trim(), contaId: contaId.trim(), token: token.trim() })
  }

  return (
    <form noValidate onSubmit={aoEnviar} className="flex min-w-0 flex-col gap-4">
      {erro ? (
        <p role="alert" className={CLASSE_ERRO}>
          {erro.geral}
        </p>
      ) : null}
      <Campo
        id="whatsapp-numero-id"
        rotulo="ID do número"
        ajuda="Na Meta, em Configuração da API: identificação do número de telefone."
        inputMode="numeric"
        value={numeroId}
        onChange={(e) => setNumeroId(e.target.value)}
        erro={erro?.campos.numeroId}
      />
      <Campo
        id="whatsapp-conta-id"
        rotulo="ID da conta"
        ajuda="Identificação da conta do WhatsApp Business."
        inputMode="numeric"
        value={contaId}
        onChange={(e) => setContaId(e.target.value)}
        erro={erro?.campos.contaId}
      />
      <Campo
        id="whatsapp-token"
        rotulo="Token"
        ajuda="Fica cifrado e não aparece de novo depois de salvo."
        type="password"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        erro={erro?.campos.token}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={mutacao.isPending}>
          {mutacao.isPending ? 'Conferindo com a Meta...' : 'Ligar WhatsApp'}
        </Button>
        {aoCancelar ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={mutacao.isPending}
            onClick={aoCancelar}
          >
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  )
}

const TEXTOS_TESTE = {
  aceita: 'A Meta aceitou a mensagem de teste. Falta a confirmação de entrega.',
  enviada: 'A mensagem de teste saiu. Falta a confirmação de entrega.',
  entregue: 'A mensagem de teste chegou ao celular.',
  lida: 'A mensagem de teste foi lida no celular.',
} as const

function ResultadoTeste({ teste, fuso }: { teste: NonNullable<ConexaoWhatsappDto['teste']>; fuso: string }) {
  const falhou = teste.situacao === 'falhou'
  return (
    <div
      role="status"
      className={falhou ? CLASSE_ERRO : 'rounded-md border border-border bg-muted p-3 text-sm wrap-anywhere'}
    >
      <p>
        {teste.situacao === 'falhou'
          ? `A mensagem de teste não foi entregue. ${descreverFalhaWhatsapp(teste.codigo)}${teste.codigo ? ` (código ${teste.codigo})` : ''}`
          : TEXTOS_TESTE[teste.situacao]}
      </p>
      <p className="pt-1">Último teste: {formatarDataCriacao(teste.em, fuso)}</p>
    </div>
  )
}

function FormularioTeste({
  espacoId,
  aoResponder,
}: {
  espacoId: string
  aoResponder: (dados: RespostaConexoesRahz) => void
}) {
  const [celular, setCelular] = useState('')
  // Repetir o mesmo pedido depois de uma queda de rede não manda a mensagem duas vezes.
  const [pedidoId, setPedidoId] = useState(() => crypto.randomUUID())

  const mutacao = useMutation({
    mutationFn: (entrada: { pedidoId: string; celular: string }) =>
      pedirConexoes<RespostaConexoesRahz>(
        espacoId,
        '/whatsapp/mensagem-teste',
        'Não foi possível enviar a mensagem de teste agora.',
        { method: 'POST', body: JSON.stringify(entrada) },
      ),
    gcTime: 0,
    onSuccess: (dados) => {
      setPedidoId(crypto.randomUUID())
      aoResponder(dados)
    },
  })
  const erro = mutacao.isError ? separarErro(mutacao.error) : null

  return (
    <form
      noValidate
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(evento) => {
        evento.preventDefault()
        mutacao.mutate({ pedidoId, celular: celular.trim() })
      }}
    >
      {erro ? (
        <p role="alert" className={CLASSE_ERRO}>
          {erro.geral}
        </p>
      ) : null}
      <Campo
        id="whatsapp-celular-teste"
        rotulo="Celular para o teste"
        ajuda="Com DDD. A Meta manda o modelo hello_world, em inglês."
        type="tel"
        value={celular}
        onChange={(e) => {
          setCelular(e.target.value)
          setPedidoId(crypto.randomUUID())
        }}
        erro={erro?.campos.celular}
      />
      <Button type="submit" variant="outline" className="min-h-11 self-start" disabled={mutacao.isPending}>
        {mutacao.isPending ? 'Enviando...' : 'Enviar mensagem de teste'}
      </Button>
    </form>
  )
}

function Moldura({ descricao, children }: { descricao?: string; children: ReactNode }) {
  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardHeader className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h1 className="text-2xl font-semibold">Conexões</h1>
          </CardTitle>
          <Link
            to="/rahz/espacos"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Voltar para espaços
          </Link>
        </div>
        {descricao ? <CardDescription>{descricao}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-6">{children}</CardContent>
    </Card>
  )
}

export default function TelaConexoesRahz({ espacoId }: { espacoId: string }) {
  const queryClient = useQueryClient()
  const [trocando, setTrocando] = useState(false)
  const chave = ['rahz-conexoes', espacoId] as const

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) =>
      pedirConexoes<RespostaConexoesRahz>(espacoId, '', 'Não foi possível carregar as conexões.', { signal }),
    retry: false,
    refetchInterval: (query) => intervaloAcompanhamento(query.state.data),
  })

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando conexões">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-44 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  // O acesso de suporte dura 2 horas: se vencer com a tela aberta, ela para de mostrar os dados.
  if (consulta.error instanceof ErroApiAuth && consulta.error.code === CODIGO_SUPORTE_NECESSARIO) {
    return (
      <Moldura>
        <p>Para ver e mudar as conexões, entre em suporte neste espaço. O dono verá este registro.</p>
        <Link
          to="/rahz/espacos/$id/suporte"
          params={{ id: espacoId }}
          className="inline-flex min-h-11 items-center self-start text-primary underline underline-offset-4"
        >
          Entrar em suporte
        </Link>
      </Moldura>
    )
  }

  if (!consulta.data) {
    return (
      <Moldura>
        <p role="alert" className={CLASSE_ERRO}>
          {consulta.error instanceof ErroSemRede
            ? 'Sem conexão com a internet no momento.'
            : 'Não foi possível carregar as conexões. Tente novamente em instantes.'}
        </p>
        <Button type="button" className="min-h-11 self-start" onClick={() => void consulta.refetch()}>
          Tentar de novo
        </Button>
      </Moldura>
    )
  }

  const { espaco, whatsapp } = consulta.data

  return (
    <Moldura descricao={`Serviços ligados a ${espaco.nome}.`}>
      <section aria-labelledby="conexao-whatsapp" className="flex min-w-0 flex-col gap-4">
        <h2 id="conexao-whatsapp" className="text-lg font-semibold">
          WhatsApp oficial
        </h2>
        {whatsapp ? (
          <div className="flex min-w-0 items-start gap-2 rounded-md border border-success/40 bg-success/10 p-3">
            <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
            <div className="min-w-0">
              <p className="font-medium">WhatsApp ligado</p>
              <p>{whatsapp.numeroExibicao}</p>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground">Nenhum número ligado. Cole os dados da Meta para ligar.</p>
        )}

        {!whatsapp || trocando ? (
          <FormularioConectar
            espacoId={espacoId}
            atual={whatsapp}
            aoConectar={(novo) => {
              setTrocando(false)
              queryClient.setQueryData<RespostaConexoesRahz>(chave, { espaco, whatsapp: novo })
            }}
            aoCancelar={whatsapp ? () => setTrocando(false) : undefined}
          />
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 self-start"
              onClick={() => setTrocando(true)}
            >
              Trocar número ou token
            </Button>
            {whatsapp.teste ? <ResultadoTeste teste={whatsapp.teste} fuso={espaco.fuso} /> : null}
            <FormularioTeste
              espacoId={espacoId}
              aoResponder={(dados) => queryClient.setQueryData<RespostaConexoesRahz>(chave, dados)}
            />
          </>
        )}
      </section>

      <section aria-labelledby="endereco-avisos" className="flex min-w-0 flex-col gap-1 text-sm">
        <h2 id="endereco-avisos" className="font-medium">
          Endereço dos avisos para cadastrar na Meta
        </h2>
        <p className="break-all text-muted-foreground">{`${window.location.origin}/webhooks/whatsapp`}</p>
      </section>
    </Moldura>
  )
}
