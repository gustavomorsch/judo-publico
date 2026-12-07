import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatarValorDesconto,
  interpretarPercentualParaCentesimos,
  interpretarValorReaisParaCentavos,
  LIMITE_NOME_DESCONTO,
  ROTULOS_MOTIVO_DESCONTO,
  type DescontoDto,
  type MotivoDesconto,
  type TipoDesconto,
} from '@/lib/dinheiro'
import { obterMotivosDescontoPacote, obterPacote } from '@/pacotes'
import type { EspacoUsuario } from './espacos-api'

interface ErroRespostaApi {
  error?: {
    message?: string
    details?: Record<string, string[]>
  }
}

class ErroApiDescontos extends Error {
  readonly details?: Record<string, string[]>

  constructor(message: string, details?: Record<string, string[]>) {
    super(message)
    this.details = details
  }
}

async function lerErroApi(resposta: Response, padrao: string): Promise<ErroApiDescontos> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const details = corpo.error?.details
    const primeiroDetalhe = details ? Object.values(details).flat()[0] : undefined
    return new ErroApiDescontos(primeiroDetalhe || corpo.error?.message || padrao, details)
  } catch {
    return new ErroApiDescontos(padrao)
  }
}

async function listarDescontosApi(signal?: AbortSignal): Promise<DescontoDto[]> {
  const resposta = await fetch('/api/descontos?incluirInativos=true', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível carregar os descontos.')
  }
  const dados = (await resposta.json()) as { descontos?: DescontoDto[] }
  return dados.descontos ?? []
}

async function criarDescontoApi(entrada: {
  nome: string
  tipo: TipoDesconto
  valor: number
  motivo: MotivoDesconto
}): Promise<DescontoDto> {
  const resposta = await fetch('/api/descontos', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível salvar o desconto.')
  }
  const dados = (await resposta.json()) as { desconto: DescontoDto }
  return dados.desconto
}

async function alterarAtivoDescontoApi(id: string, ativo: boolean): Promise<DescontoDto> {
  const resposta = await fetch(`/api/descontos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ativo }),
  })
  if (!resposta.ok) {
    throw await lerErroApi(resposta, 'Não foi possível atualizar o desconto.')
  }
  const dados = (await resposta.json()) as { desconto: DescontoDto }
  return dados.desconto
}

interface ErrosCamposFormulario {
  nome?: string
  valor?: string
  motivo?: string
  geral?: string
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export default function TelaDescontos({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const chave = ['dinheiro', 'descontos', espaco.id, 'todos'] as const
  const motivosDisponiveis = obterMotivosDescontoPacote(obterPacote(espaco.pacoteId))
  const motivoPadrao: MotivoDesconto = motivosDisponiveis[0] ?? 'irmao'

  const [formularioAberto, setFormularioAberto] = useState(false)
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoDesconto>('percentual')
  const [valorTexto, setValorTexto] = useState('')
  const [motivo, setMotivo] = useState<MotivoDesconto>(motivoPadrao)
  const [erros, setErros] = useState<ErrosCamposFormulario>({})
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [mensagemStatus, setMensagemStatus] = useState<string | null>(null)
  const [idAlternando, setIdAlternando] = useState<string | null>(null)

  const refNome = useRef<HTMLInputElement>(null)
  const refValor = useRef<HTMLInputElement>(null)
  const refMotivo = useRef<HTMLSelectElement>(null)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => listarDescontosApi(signal),
    retry: false,
  })

  const mutacaoCriar = useMutation({
    mutationFn: (payload: {
      nome: string
      tipo: TipoDesconto
      valor: number
      motivo: MotivoDesconto
    }) => criarDescontoApi(payload),
    onMutate: () => {
      setErros({})
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (criado) => {
      setNome('')
      setTipo('percentual')
      setValorTexto('')
      setMotivo(motivoPadrao)
      setErros({})
      setFormularioAberto(false)
      setMensagemStatus(`Desconto "${criado.nome}" criado.`)
      queryClient.setQueryData<DescontoDto[]>(chave, (anterior) => {
        if (!anterior) return [criado]
        return [criado, ...anterior].sort((a, b) => {
          if (a.ativo !== b.ativo) return a.ativo ? -1 : 1
          return a.nome.localeCompare(b.nome, 'pt-BR')
        })
      })
      await queryClient.invalidateQueries({ queryKey: chave })
    },
    onError: (falha) => {
      if (falha instanceof ErroApiDescontos && falha.details) {
        const novos: ErrosCamposFormulario = {
          nome: falha.details.nome?.[0],
          valor: falha.details.valor?.[0],
          motivo: falha.details.motivo?.[0],
        }
        if (!novos.nome && !novos.valor && !novos.motivo) {
          novos.geral = falha.message
        }
        setErros(novos)
        if (novos.nome) refNome.current?.focus()
        else if (novos.valor) refValor.current?.focus()
        else if (novos.motivo) refMotivo.current?.focus()
        return
      }
      setErros({
        geral: falha instanceof Error ? falha.message : 'Não foi possível salvar o desconto.',
      })
    },
  })

  const mutacaoAlternarAtivo = useMutation({
    mutationFn: ({ id, ativo }: { id: string; ativo: boolean }) => alterarAtivoDescontoApi(id, ativo),
    onMutate: ({ id }) => {
      setIdAlternando(id)
      setErroAcao(null)
      setMensagemStatus(null)
    },
    onSuccess: async (atualizado) => {
      queryClient.setQueryData<DescontoDto[]>(chave, (anterior) =>
        anterior
          ?.map((item) => (item.id === atualizado.id ? atualizado : item))
          .sort((a, b) => {
            if (a.ativo !== b.ativo) return a.ativo ? -1 : 1
            return a.nome.localeCompare(b.nome, 'pt-BR')
          }),
      )
      setMensagemStatus(
        atualizado.ativo
          ? `Desconto "${atualizado.nome}" reativado.`
          : `Desconto "${atualizado.nome}" desativado.`,
      )
      await queryClient.invalidateQueries({ queryKey: chave })
    },
    onError: (falha) => {
      setErroAcao(falha instanceof Error ? falha.message : 'Não foi possível atualizar o desconto.')
    },
    onSettled: () => {
      setIdAlternando(null)
    },
  })

  function abrirFormulario() {
    setErros({})
    setErroAcao(null)
    setMensagemStatus(null)
    setFormularioAberto(true)
  }

  function cancelarFormulario() {
    setErros({})
    setFormularioAberto(false)
  }

  function enviarFormulario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (mutacaoCriar.isPending) return

    const novosErros: ErrosCamposFormulario = {}
    const nomeLimpo = nome.trim()
    if (!nomeLimpo) {
      novosErros.nome = 'Informe o nome do desconto.'
    } else if (nomeLimpo.length > LIMITE_NOME_DESCONTO) {
      novosErros.nome = `Use no máximo ${LIMITE_NOME_DESCONTO} caracteres.`
    }

    const valorConvertido =
      tipo === 'percentual'
        ? interpretarPercentualParaCentesimos(valorTexto)
        : interpretarValorReaisParaCentavos(valorTexto)

    if (valorConvertido === null) {
      novosErros.valor =
        tipo === 'percentual'
          ? 'Informe um percentual válido entre 0 e 100 (por exemplo, 10 ou 12,5).'
          : 'Informe um valor válido em reais (por exemplo, 50 ou 50,00).'
    }

    if (!motivosDisponiveis.includes(motivo)) {
      novosErros.motivo = 'Selecione um motivo válido.'
    }

    if (novosErros.nome || novosErros.valor || novosErros.motivo) {
      setErros(novosErros)
      if (novosErros.nome) refNome.current?.focus()
      else if (novosErros.valor) refValor.current?.focus()
      else if (novosErros.motivo) refMotivo.current?.focus()
      return
    }

    setErros({})
    mutacaoCriar.mutate({
      nome: nomeLimpo,
      tipo,
      valor: valorConvertido!,
      motivo,
    })
  }

  const ocupado = mutacaoCriar.isPending || mutacaoAlternarAtivo.isPending

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">Descontos</h1>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Cadastre descontos de irmão, bolsas e combinados com o motivo, para manter o histórico claro.
          </p>
        </div>
        {!formularioAberto ? (
          <Button type="button" className="min-h-11 shrink-0" onClick={abrirFormulario}>
            Novo desconto
          </Button>
        ) : null}
      </div>

      {mensagemStatus ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {mensagemStatus}
        </p>
      ) : null}
      {erroAcao ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erroAcao}
        </p>
      ) : null}

      {formularioAberto ? (
        <Card className="min-w-0">
          <CardContent className="pt-6">
            <form className="flex min-w-0 flex-col gap-4" noValidate onSubmit={enviarFormulario}>
              <h2 className="text-lg font-semibold wrap-anywhere">Novo desconto</h2>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="desconto-nome">Nome</Label>
                <Input
                  ref={refNome}
                  id="desconto-nome"
                  type="text"
                  maxLength={LIMITE_NOME_DESCONTO}
                  placeholder="Ex.: Bolsa 50%"
                  value={nome}
                  disabled={mutacaoCriar.isPending}
                  aria-invalid={erros.nome ? 'true' : undefined}
                  aria-describedby={erros.nome ? 'desconto-nome-erro' : undefined}
                  onChange={(e) => {
                    setNome(e.target.value)
                    if (erros.nome) setErros((atual) => ({ ...atual, nome: undefined }))
                  }}
                />
                {erros.nome ? (
                  <p id="desconto-nome-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.nome}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="desconto-tipo">Tipo</Label>
                <select
                  id="desconto-tipo"
                  className={CLASSE_SELECT}
                  value={tipo}
                  disabled={mutacaoCriar.isPending}
                  onChange={(e) => {
                    setTipo(e.target.value as TipoDesconto)
                    setErros((atual) => ({ ...atual, valor: undefined }))
                  }}
                >
                  <option value="percentual">Percentual (%)</option>
                  <option value="valor_fixo">Valor fixo (R$)</option>
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="desconto-valor">
                  {tipo === 'percentual' ? 'Percentual (%)' : 'Valor (R$)'}
                </Label>
                <Input
                  ref={refValor}
                  id="desconto-valor"
                  type="text"
                  inputMode="decimal"
                  placeholder={tipo === 'percentual' ? 'Ex.: 50' : 'Ex.: 50,00'}
                  value={valorTexto}
                  disabled={mutacaoCriar.isPending}
                  aria-invalid={erros.valor ? 'true' : undefined}
                  aria-describedby={erros.valor ? 'desconto-valor-erro' : 'desconto-valor-ajuda'}
                  onChange={(e) => {
                    setValorTexto(e.target.value)
                    if (erros.valor) setErros((atual) => ({ ...atual, valor: undefined }))
                  }}
                />
                <p id="desconto-valor-ajuda" className="text-xs text-muted-foreground wrap-anywhere">
                  {tipo === 'percentual'
                    ? 'Informe de 0 a 100 (aceita decimais, como 12,5).'
                    : 'Informe o abatimento em reais (como 50 ou 50,00).'}
                </p>
                {erros.valor ? (
                  <p id="desconto-valor-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.valor}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="desconto-motivo">Motivo</Label>
                <select
                  ref={refMotivo}
                  id="desconto-motivo"
                  className={CLASSE_SELECT}
                  value={motivo}
                  disabled={mutacaoCriar.isPending}
                  aria-invalid={erros.motivo ? 'true' : undefined}
                  aria-describedby={erros.motivo ? 'desconto-motivo-erro' : undefined}
                  onChange={(e) => {
                    setMotivo(e.target.value as MotivoDesconto)
                    if (erros.motivo) setErros((atual) => ({ ...atual, motivo: undefined }))
                  }}
                >
                  {motivosDisponiveis.map((chaveMotivo) => (
                    <option key={chaveMotivo} value={chaveMotivo}>
                      {ROTULOS_MOTIVO_DESCONTO[chaveMotivo]}
                    </option>
                  ))}
                </select>
                {erros.motivo ? (
                  <p id="desconto-motivo-erro" role="alert" className="text-sm text-destructive wrap-anywhere">
                    {erros.motivo}
                  </p>
                ) : null}
              </div>

              {erros.geral ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {erros.geral}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={mutacaoCriar.isPending}>
                  {mutacaoCriar.isPending ? 'Salvando...' : 'Salvar desconto'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={mutacaoCriar.isPending}
                  onClick={cancelarFormulario}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando os descontos">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar os descontos.'}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : consulta.data.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-semibold wrap-anywhere">Nenhum desconto cadastrado</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Crie descontos de irmão, bolsas ou combinados para registrar o motivo de cada abatimento.
            </p>
            {!formularioAberto ? (
              <div>
                <Button type="button" className="min-h-11" onClick={abrirFormulario}>
                  Criar primeiro desconto
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0">
          <CardContent className="flex min-w-0 flex-col pt-6">
            <ul aria-label="Lista de descontos" className="flex min-w-0 flex-col divide-y divide-border">
              {consulta.data.map((desconto) => {
                const alternandoEste = idAlternando === desconto.id
                return (
                  <li key={desconto.id} className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                      <span
                        className={`min-w-0 flex-1 text-base font-medium wrap-anywhere ${
                          desconto.ativo ? 'text-foreground' : 'text-muted-foreground line-through'
                        }`}
                      >
                        {desconto.nome}
                      </span>
                      <span className="shrink-0 text-base font-semibold text-foreground">
                        {formatarValorDesconto(desconto)}
                      </span>
                    </div>

                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground wrap-anywhere">
                          {ROTULOS_MOTIVO_DESCONTO[desconto.motivo]}
                        </span>
                        {!desconto.ativo ? (
                          <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
                            Desativado
                          </span>
                        ) : null}
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 shrink-0"
                        aria-label={`${desconto.ativo ? 'Desativar' : 'Reativar'} ${desconto.nome}`}
                        disabled={ocupado}
                        onClick={() =>
                          mutacaoAlternarAtivo.mutate({ id: desconto.id, ativo: !desconto.ativo })
                        }
                      >
                        {alternandoEste
                          ? 'Salvando...'
                          : desconto.ativo
                            ? 'Desativar'
                            : 'Reativar'}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
