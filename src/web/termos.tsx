import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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

async function listarTermosApi(signal?: AbortSignal): Promise<TermoDto[]> {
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
            {termo.obrigatorio ? ' · Obrigatório' : ''}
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
                  Todos os responsáveis vão precisar aceitar a versão {proxima}, inclusive quem já aceitou a{' '}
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
              Os termos vêm do pacote na criação do espaço. Fale com a Rahz para carregar os termos neste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        consulta.data.map((termo) => <CartaoTermo key={termo.id} termo={termo} aoPublicar={aoPublicar} />)
      )}
    </div>
  )
}
