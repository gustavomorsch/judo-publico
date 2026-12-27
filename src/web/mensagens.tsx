import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  gerarPreviaModeloMensagem,
  LIMITE_TEXTO_MODELO,
  ROTULOS_CATEGORIA_META,
  type ModeloMensagemDto,
  type VariavelModeloMensagem,
} from '@/lib/comunicacao'
import type { EspacoUsuario } from './espacos-api'
import { ConfiguracoesRegrasMensagens } from './configuracoes-regras-mensagens'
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

async function listarModelosApi(signal?: AbortSignal): Promise<ModeloMensagemDto[]> {
  const resposta = await fetch('/api/comunicacao/modelos', { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os modelos de mensagem.'))
  }
  return ((await resposta.json()) as { modelos?: ModeloMensagemDto[] }).modelos ?? []
}

async function salvarModeloApi(chave: string, texto: string): Promise<ModeloMensagemDto> {
  const resposta = await fetch(`/api/comunicacao/modelos/${encodeURIComponent(chave)}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texto }),
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível salvar o modelo.'))
  }
  return ((await resposta.json()) as { modelo: ModeloMensagemDto }).modelo
}

async function restaurarModeloApi(chave: string): Promise<ModeloMensagemDto> {
  const resposta = await fetch(`/api/comunicacao/modelos/${encodeURIComponent(chave)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível restaurar o padrão.'))
  }
  return ((await resposta.json()) as { modelo: ModeloMensagemDto }).modelo
}

const CLASSE_TEXTAREA =
  'min-h-32 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function CartaoModeloMensagem({
  modelo,
  espaco,
  aoAtualizar,
}: {
  modelo: ModeloMensagemDto
  espaco: EspacoUsuario
  aoAtualizar: (atualizado: ModeloMensagemDto, mensagem: string) => void
}) {
  const { t } = useTermos(espaco)
  const [editando, setEditando] = useState(false)
  const [texto, setTexto] = useState(modelo.texto)
  const [erro, setErro] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const idTexto = `modelo-texto-${modelo.chave}`

  const salvar = useMutation({
    mutationFn: () => salvarModeloApi(modelo.chave, texto),
    onMutate: () => setErro(null),
    onSuccess: (atualizado) => {
      setTexto(atualizado.texto)
      setEditando(false)
      aoAtualizar(
        atualizado,
        atualizado.personalizado
          ? `Modelo "${atualizado.titulo}" salvo.`
          : `Modelo "${atualizado.titulo}" restaurado para o padrão.`,
      )
    },
    onError: (falha) => {
      setErro(falha instanceof Error ? falha.message : 'Não foi possível salvar o modelo.')
      textareaRef.current?.focus()
    },
  })

  const restaurar = useMutation({
    mutationFn: () => restaurarModeloApi(modelo.chave),
    onMutate: () => setErro(null),
    onSuccess: (atualizado) => {
      setTexto(atualizado.texto)
      setEditando(false)
      aoAtualizar(atualizado, `Modelo "${atualizado.titulo}" restaurado para o padrão.`)
    },
    onError: (falha) => {
      setErro(falha instanceof Error ? falha.message : 'Não foi possível restaurar o padrão.')
    },
  })

  const ocupado = salvar.isPending || restaurar.isPending
  const textoParaPrevia = editando ? texto : modelo.texto
  const previaAtual = gerarPreviaModeloMensagem(textoParaPrevia, t)

  function abrirEdicao() {
    setTexto(modelo.texto)
    setErro(null)
    setEditando(true)
  }

  function cancelarEdicao() {
    setTexto(modelo.texto)
    setErro(null)
    setEditando(false)
  }

  function inserirVariavel(variavel: VariavelModeloMensagem) {
    const marcador = `{{${variavel}}}`
    const campo = textareaRef.current
    if (!campo) {
      setTexto((anterior) => (anterior ? `${anterior} ${marcador}` : marcador))
      return
    }
    const inicio = campo.selectionStart ?? texto.length
    const fim = campo.selectionEnd ?? texto.length
    const proximo = `${texto.slice(0, inicio)}${marcador}${texto.slice(fim)}`
    setTexto(proximo)
    requestAnimationFrame(() => {
      campo.focus()
      const posicao = inicio + marcador.length
      campo.setSelectionRange(posicao, posicao)
    })
  }

  function submeter(evento: React.FormEvent) {
    evento.preventDefault()
    if (ocupado) return
    if (!texto.trim()) {
      setErro('Escreva o texto do modelo.')
      textareaRef.current?.focus()
      return
    }
    salvar.mutate()
  }

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-semibold wrap-anywhere">{modelo.titulo}</h2>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {ROTULOS_CATEGORIA_META[modelo.categoriaMeta]} ·{' '}
            {modelo.personalizado ? 'Personalizado' : 'Padrão do pacote'}
          </p>
        </div>

        {editando ? (
          <form onSubmit={submeter} className="flex min-w-0 flex-col gap-3" noValidate>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={idTexto}>Texto da mensagem</Label>
              <textarea
                ref={textareaRef}
                id={idTexto}
                className={CLASSE_TEXTAREA}
                maxLength={LIMITE_TEXTO_MODELO}
                value={texto}
                disabled={ocupado}
                aria-invalid={erro ? 'true' : undefined}
                onChange={(e) => {
                  setTexto(e.target.value)
                  if (erro) setErro(null)
                }}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <p className="text-xs font-medium text-muted-foreground">Variáveis permitidas</p>
              <div className="flex min-w-0 flex-wrap gap-2">
                {modelo.variaveis.map((variavel) => (
                  <Button
                    key={variavel.chave}
                    type="button"
                    variant="outline"
                    className="min-h-11 max-w-full whitespace-normal text-left text-xs wrap-anywhere"
                    disabled={ocupado}
                    onClick={() => inserirVariavel(variavel.chave)}
                  >
                    {`{{${variavel.chave}}}`} ({variavel.rotulo})
                  </Button>
                ))}
              </div>
            </div>

            <div
              aria-label={`Prévia de ${modelo.titulo}`}
              className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted/40 p-3"
            >
              <p className="text-xs font-medium text-muted-foreground">Prévia com dados de exemplo</p>
              <p className="whitespace-pre-wrap text-sm text-foreground wrap-anywhere">{previaAtual}</p>
            </div>

            {erro ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erro}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="min-h-11" disabled={ocupado}>
                {salvar.isPending ? 'Salvando...' : 'Salvar'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={ocupado}
                onClick={cancelarEdicao}
              >
                Cancelar
              </Button>
              {modelo.personalizado ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={ocupado}
                  onClick={() => restaurar.mutate()}
                >
                  {restaurar.isPending ? 'Restaurando...' : 'Restaurar padrão'}
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <>
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-xs font-medium text-muted-foreground">Texto atual</p>
              <p className="whitespace-pre-wrap text-sm text-foreground wrap-anywhere">{modelo.texto}</p>
            </div>

            <div
              aria-label={`Prévia de ${modelo.titulo}`}
              className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted/40 p-3"
            >
              <p className="text-xs font-medium text-muted-foreground">Prévia com dados de exemplo</p>
              <p className="whitespace-pre-wrap text-sm text-foreground wrap-anywhere">{previaAtual}</p>
            </div>

            {erro ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erro}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                aria-label={`Editar ${modelo.titulo}`}
                disabled={ocupado}
                onClick={abrirEdicao}
              >
                Editar
              </Button>
              {modelo.personalizado ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  aria-label={`Restaurar padrão de ${modelo.titulo}`}
                  disabled={ocupado}
                  onClick={() => restaurar.mutate()}
                >
                  {restaurar.isPending ? 'Restaurando...' : 'Restaurar padrão'}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default function TelaMensagens({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const chave = ['comunicacao', 'modelos', espaco.id] as const
  const [mensagem, setMensagem] = useState<string | null>(null)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => listarModelosApi(signal),
  })

  function aoAtualizar(atualizado: ModeloMensagemDto, textoStatus: string) {
    queryClient.setQueryData<ModeloMensagemDto[]>(chave, (anterior) =>
      anterior?.map((item) => (item.chave === atualizado.chave ? atualizado : item)),
    )
    setMensagem(textoStatus)
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Mensagens</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Ajuste os textos das mensagens no seu tom. Os dados da prévia são fictícios, só para conferir como o texto fica.
        </p>
      </div>

      <ConfiguracoesRegrasMensagens espacoId={espaco.id} />

      {mensagem ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagem}
        </p>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando os modelos de mensagem">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-44 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar os modelos de mensagem.'}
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
            <p className="text-base font-semibold wrap-anywhere">Nenhum modelo de mensagem disponível</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Os modelos padrão vêm configurados no pacote deste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        consulta.data.map((modelo) => (
          <CartaoModeloMensagem
            key={modelo.chave}
            modelo={modelo}
            espaco={espaco}
            aoAtualizar={aoAtualizar}
          />
        ))
      )}
    </div>
  )
}
