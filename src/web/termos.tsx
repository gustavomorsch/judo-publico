import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LIMITE_TEXTO_TERMO, type TermoDto, type VersaoTermoDto } from '@/lib/documentos'
import type { EspacoUsuario } from './espacos-api'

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

export async function listarTermosApi(signal?: AbortSignal): Promise<TermoDto[]> {
  const resposta = await fetch('/api/documentos/termos', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os termos.'))
  return ((await resposta.json()) as { termos?: TermoDto[] }).termos ?? []
}

async function publicarVersaoApi(termoId: string, texto: string): Promise<VersaoTermoDto> {
  const resposta = await fetch(`/api/documentos/termos/${encodeURIComponent(termoId)}/versoes`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texto }),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível publicar a versão.'))
  return ((await resposta.json()) as { versao: VersaoTermoDto }).versao
}

function formatarData(iso: string): string {
  const data = new Date(iso)
  return Number.isNaN(data.getTime()) ? iso : data.toLocaleDateString('pt-BR')
}

const CLASSE_TEXTAREA =
  'min-h-64 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function CartaoTermo({
  termo,
  aoPublicar,
}: {
  termo: TermoDto
  aoPublicar: (termoId: string, versao: VersaoTermoDto) => void
}) {
  const [editando, setEditando] = useState(false)
  const [confirmando, setConfirmando] = useState(false)
  const [texto, setTexto] = useState(termo.versaoAtual.texto)
  const [erro, setErro] = useState<string | null>(null)
  const proxima = termo.versaoAtual.versao + 1
  const idTexto = `termo-texto-${termo.id}`

  const publicar = useMutation({
    mutationFn: () => publicarVersaoApi(termo.id, texto),
    onMutate: () => setErro(null),
    onSuccess: (versao) => {
      setEditando(false)
      setConfirmando(false)
      aoPublicar(termo.id, versao)
    },
    onError: (falha) => {
      setConfirmando(false)
      setErro(falha instanceof Error ? falha.message : 'Não foi possível publicar a versão.')
    },
  })

  function abrirEdicao() {
    setTexto(termo.versaoAtual.texto)
    setErro(null)
    setConfirmando(false)
    setEditando(true)
  }

  function pedirConfirmacao() {
    if (!texto.trim()) return setErro('Escreva o texto do termo.')
    if (texto.trim() === termo.versaoAtual.texto) {
      return setErro('O texto é igual ao da versão atual. Altere o texto para publicar uma versão nova.')
    }
    setErro(null)
    setConfirmando(true)
  }

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-semibold wrap-anywhere">{termo.titulo}</h2>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Versão {termo.versaoAtual.versao}, publicada em {formatarData(termo.versaoAtual.publicadaEm)}
            {termo.obrigatorio ? ' · Obrigatório' : ' · Opcional'}
            {termo.exigeConfirmacao ? ' · Exige confirmação' : ''}
          </p>
        </div>

        {editando ? (
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={idTexto}>Texto da versão {proxima}</Label>
              <textarea
                id={idTexto}
                className={CLASSE_TEXTAREA}
                maxLength={LIMITE_TEXTO_TERMO}
                value={texto}
                disabled={publicar.isPending}
                onChange={(e) => {
                  setTexto(e.target.value)
                  setConfirmando(false)
                }}
              />
            </div>
            {erro ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erro}
              </p>
            ) : null}
            {confirmando ? (
              <div role="group" aria-label="Confirmar publicação" className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
                <p className="text-sm text-foreground wrap-anywhere">
                  {termo.obrigatorio ? 'Todos os responsáveis vão precisar aceitar' : 'Os responsáveis poderão aceitar'} a versão {proxima}, inclusive quem já aceitou a{' '}
                  {termo.versaoAtual.versao}. A versão publicada não pode ser desfeita.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" className="min-h-11" disabled={publicar.isPending} onClick={() => publicar.mutate()}>
                    {publicar.isPending ? 'Publicando...' : `Sim, publicar a versão ${proxima}`}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={publicar.isPending}
                    onClick={() => setConfirmando(false)}
                  >
                    Voltar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" className="min-h-11" onClick={pedirConfirmacao}>
                  Publicar versão {proxima}
                </Button>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditando(false)}>
                  Cancelar
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
            <details className="min-w-0">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-primary">Ler o texto</summary>
              <p className="whitespace-pre-line pt-2 text-sm text-foreground wrap-anywhere">{termo.versaoAtual.texto}</p>
            </details>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={abrirEdicao}>
                Publicar nova versão
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function FormularioCriarTermo({ aoCriar }: { aoCriar: (termo: TermoDto) => void }) {
  const [aberto, setAberto] = useState(false)
  const [titulo, setTitulo] = useState('')
  const [texto, setTexto] = useState('')
  const [obrigatorio, setObrigatorio] = useState(true)
  const [erros, setErros] = useState<Record<string, string>>({})
  const focoErro = useRef<HTMLParagraphElement>(null)
  const enviando = useRef(false)
  const criar = useMutation({
    mutationFn: async () => {
      const resposta = await fetch('/api/documentos/termos', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titulo, texto, obrigatorio }),
      })
      if (!resposta.ok) {
        const corpo = await resposta.json() as ErroRespostaApi
        const detalhes = Object.fromEntries(Object.entries(corpo.error?.details ?? {}).map(([k, v]) => [k, v[0] ?? 'Verifique o campo.']))
        setErros(detalhes)
        throw new Error(corpo.error?.message ?? 'Não foi possível criar o termo.')
      }
      return (await resposta.json() as { termo: TermoDto }).termo
    },
    onSuccess: (termo) => { aoCriar(termo); setAberto(false); setTitulo(''); setTexto(''); setObrigatorio(true) },
    onSettled: () => { enviando.current = false },
  })
  useEffect(() => { if (criar.isError) focoErro.current?.focus() }, [criar.isError])
  if (!aberto) return <div><Button type="button" className="min-h-11" onClick={() => { criar.reset(); setErros({}); setAberto(true) }}>Criar termo</Button></div>
  return (
    <Card className="min-w-0"><CardContent className="pt-6">
      <form className="flex min-w-0 flex-col gap-3" onSubmit={(e) => {
        e.preventDefault()
        if (enviando.current) return
        enviando.current = true
        setErros({})
        criar.mutate()
      }}>
        <h2 className="text-lg font-semibold">Criar termo</h2>
        <Label htmlFor="novo-termo-titulo">Título do termo</Label>
        <Input id="novo-termo-titulo" required maxLength={200} value={titulo} disabled={criar.isPending}
          aria-invalid={Boolean(erros.titulo)} aria-describedby={erros.titulo ? 'erro-titulo' : undefined}
          onChange={(e) => setTitulo(e.target.value)} />
        {erros.titulo ? <p id="erro-titulo" className="text-sm text-destructive">{erros.titulo}</p> : null}
        <Label htmlFor="novo-termo-texto">Texto da versão 1</Label>
        <textarea id="novo-termo-texto" required maxLength={LIMITE_TEXTO_TERMO} className={CLASSE_TEXTAREA}
          value={texto} disabled={criar.isPending} onChange={(e) => setTexto(e.target.value)}
          aria-invalid={Boolean(erros.texto)} aria-describedby={erros.texto ? 'erro-texto' : undefined} />
        {erros.texto ? <p id="erro-texto" className="text-sm text-destructive">{erros.texto}</p> : null}
        <label className="flex min-h-11 items-center gap-2">
          <input id="novo-termo-obrigatorio" type="checkbox" checked={obrigatorio} disabled={criar.isPending} onChange={(e) => setObrigatorio(e.target.checked)} />
          Obrigatório para todas as famílias
        </label>
        <p className="text-sm text-muted-foreground">O termo e a versão 1 serão publicados juntos. Desmarque a opção acima para oferecer um aceite opcional.</p>
        {criar.isError ? <p ref={focoErro} tabIndex={-1} role="alert" className="text-sm text-destructive wrap-anywhere">{criar.error.message}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-11" disabled={criar.isPending}>{criar.isPending ? 'Publicando...' : 'Criar e publicar versão 1'}</Button>
          <Button type="button" variant="outline" className="min-h-11" disabled={criar.isPending} onClick={() => setAberto(false)}>Cancelar</Button>
        </div>
      </form>
    </CardContent></Card>
  )
}

export default function TelaTermos({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const chave = ['documentos', 'termos', espaco.id] as const
  const [mensagem, setMensagem] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => listarTermosApi(signal),
  })

  function aoPublicar(termoId: string, versao: VersaoTermoDto) {
    queryClient.setQueryData<TermoDto[]>(chave, (anterior) =>
      anterior?.map((termo) => (termo.id === termoId ? { ...termo, versaoAtual: versao } : termo)),
    )
    void queryClient.invalidateQueries({ queryKey: ['documentos-pendentes', espaco.id] })
    setMensagem(`Versão ${versao.versao} publicada.`)
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Termos</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Os responsáveis leem e aceitam pelo link que recebem no celular. Cada aceite guarda a versão, quem aceitou e a hora.
        </p>
      </div>

      <FormularioCriarTermo aoCriar={(termo) => {
        queryClient.setQueryData<TermoDto[]>(chave, (antes) => [...(antes ?? []), termo])
        void queryClient.invalidateQueries({ queryKey: ['documentos-pendentes', espaco.id] })
        setMensagem('Termo criado com a versão 1 publicada.')
      }} />

      {mensagem ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagem}
        </p>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando os termos">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error ? consulta.error.message : 'Não foi possível carregar os termos.'}
            </p>
            <div>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : consulta.data.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold wrap-anywhere">Nenhum termo cadastrado</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Crie um termo pelo botão acima para as famílias lerem e aceitarem.
            </p>
          </CardContent>
        </Card>
      ) : (
        consulta.data.map((termo) => <CartaoTermo key={termo.id} termo={termo} aoPublicar={aoPublicar} />)
      )}
    </div>
  )
}
