import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  obterRotuloFormaContratoEquipe,
  obterRotuloFuncaoEquipe,
  type ContratoEquipeDto,
  type EntradaCadastrarEquipe,
  type FormaContratoEquipe,
  type FuncaoContratoEquipe,
  type RespostaListarEquipeDto,
} from '@/lib/equipe'
import { flexaoGenero } from '@/lib/implantacao'
import type { ItemListaPessoasDto, RespostaListaPessoasDto } from '@/lib/pessoas-busca'
import type { EspacoUsuario } from './espacos-api'
import { GruposDaPessoaEquipe } from './alocacoes'
import { useTermos } from './use-termos'

interface ErroApi {
  error?: {
    code?: string
    message?: string
    details?: Record<string, string[]>
  }
}

function formatarDataBr(dataIso: string): string {
  const [ano, mes, dia] = dataIso.split('-')
  if (!ano || !mes || !dia) return dataIso
  return `${dia}/${mes}/${ano}`
}

async function lerErroApi(resposta: Response, padrao: string): Promise<string> {
  const corpo = (await resposta.json().catch(() => null)) as ErroApi | null
  return corpo?.error?.message || padrao
}

async function buscarEquipe(signal?: AbortSignal): Promise<RespostaListarEquipeDto> {
  const resposta = await fetch('/api/equipe', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerErroApi(resposta, 'Não foi possível carregar a equipe.'))
  }
  return (await resposta.json()) as RespostaListarEquipeDto
}

async function buscarPessoasExistentes(
  termo: string,
  signal?: AbortSignal,
): Promise<ItemListaPessoasDto[]> {
  const params = new URLSearchParams({
    busca: termo,
    situacao: 'todos',
    limite: '10',
  })
  const resposta = await fetch(`/api/pessoas/lista?${params.toString()}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerErroApi(resposta, 'Não foi possível buscar pessoas cadastradas.'))
  }
  const corpo = (await resposta.json()) as RespostaListaPessoasDto
  return corpo.itens ?? []
}

async function enviarCadastroEquipe(entrada: EntradaCadastrarEquipe): Promise<ContratoEquipeDto> {
  const resposta = await fetch('/api/equipe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entrada),
  })
  if (!resposta.ok) {
    throw new Error(await lerErroApi(resposta, 'Não foi possível cadastrar na equipe.'))
  }
  const corpo = (await resposta.json()) as { contrato: ContratoEquipeDto }
  return corpo.contrato
}

async function enviarEncerramentoContrato(
  contratoId: string,
  fimEm?: string,
): Promise<ContratoEquipeDto> {
  const resposta = await fetch(`/api/equipe/${encodeURIComponent(contratoId)}/encerrar`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fimEm ? { fimEm } : {}),
  })
  if (!resposta.ok) {
    throw new Error(await lerErroApi(resposta, 'Não foi possível encerrar o contrato.'))
  }
  const corpo = (await resposta.json()) as { contrato: ContratoEquipeDto }
  return corpo.contrato
}

export default function TelaEquipe({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const { t } = useTermos(espaco)

  const termoPessoaEquipe = t('pessoa_equipe')
  const termoPessoaEquipePlural = t('pessoa_equipe', { plural: true })
  const termoCliente = t('cliente')
  const nenhumCadastrado = `${flexaoGenero(t, 'pessoa_equipe', 'Nenhum', 'Nenhuma')} ${termoPessoaEquipe} ${flexaoGenero(t, 'pessoa_equipe', 'cadastrado', 'cadastrada')} ainda.`

  const consultaEquipe = useQuery({
    queryKey: ['equipe', espaco.id],
    queryFn: ({ signal }) => buscarEquipe(signal),
    retry: false,
  })

  const [formularioAberto, setFormularioAberto] = useState(false)
  const [termoBusca, setTermoBusca] = useState('')
  const [termoBuscaAplicado, setTermoBuscaAplicado] = useState('')
  const [pessoaSelecionada, setPessoaSelecionada] = useState<ItemListaPessoasDto | null>(null)
  const [nome, setNome] = useState('')
  const [email, setEmail] = useState('')
  const [telefone, setTelefone] = useState('')
  const [funcao, setFuncao] = useState<FuncaoContratoEquipe>('principal')
  const [forma, setForma] = useState<FormaContratoEquipe>('clt')
  const [inicioEm, setInicioEm] = useState('')
  const [erroFormulario, setErroFormulario] = useState<string | null>(null)
  const [avisoSucesso, setAvisoSucesso] = useState<string | null>(null)

  const [encerrandoId, setEncerrandoId] = useState<string | null>(null)
  const [dataFimEncerramento, setDataFimEncerramento] = useState('')
  const [erroEncerramento, setErroEncerramento] = useState<string | null>(null)

  const hojeLocal = consultaEquipe.data?.hojeLocal ?? ''
  const funcoesPermitidas = consultaEquipe.data?.funcoesPermitidas ?? [...FUNCOES_CONTRATO_EQUIPE]
  const formasPermitidas = consultaEquipe.data?.formasPermitidas ?? [...FORMAS_CONTRATO_EQUIPE]

  useEffect(() => {
    const limpo = termoBusca.trim()
    const temporizador = setTimeout(() => {
      setTermoBuscaAplicado(limpo)
    }, limpo ? 200 : 0)
    return () => clearTimeout(temporizador)
  }, [termoBusca])

  const consultaBuscaPessoas = useQuery({
    queryKey: ['equipe-busca-pessoas', espaco.id, termoBuscaAplicado],
    enabled: formularioAberto && !pessoaSelecionada && termoBuscaAplicado.length >= 2,
    queryFn: ({ signal }) => buscarPessoasExistentes(termoBuscaAplicado, signal),
    retry: false,
  })

  const mutacaoCadastrar = useMutation({
    mutationFn: enviarCadastroEquipe,
    onSuccess: async (criado) => {
      setErroFormulario(null)
      setAvisoSucesso(`${criado.nome} cadastrado na equipe.`)
      setFormularioAberto(false)
      setPessoaSelecionada(null)
      setTermoBusca('')
      setTermoBuscaAplicado('')
      setNome('')
      setEmail('')
      setTelefone('')
      setFuncao(funcoesPermitidas[0] ?? 'principal')
      setForma(formasPermitidas[0] ?? 'clt')
      setInicioEm(hojeLocal)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['equipe', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] }),
        queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
      ])
    },
    onError: (erro) => {
      setErroFormulario(erro instanceof Error ? erro.message : 'Não foi possível cadastrar na equipe.')
    },
  })

  const mutacaoEncerrar = useMutation({
    mutationFn: ({ id, fimEm }: { id: string; fimEm?: string }) =>
      enviarEncerramentoContrato(id, fimEm),
    onSuccess: async (encerrado) => {
      setErroEncerramento(null)
      setEncerrandoId(null)
      setDataFimEncerramento('')
      setAvisoSucesso(
        encerrado.papelMembro === 'dono'
          ? `Contrato de ${encerrado.nome} encerrado. O acesso de dono foi mantido.`
          : `Contrato de ${encerrado.nome} encerrado e acesso revogado neste espaço.`,
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['equipe', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['espaco-ativo'] }),
        queryClient.invalidateQueries({ queryKey: ['implantacao', espaco.id] }),
        queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
      ])
    },
    onError: (erro) => {
      setErroEncerramento(
        erro instanceof Error ? erro.message : 'Não foi possível encerrar o contrato.',
      )
    },
  })

  function abrirFormulario() {
    setFormularioAberto(true)
    setAvisoSucesso(null)
    setErroFormulario(null)
    setPessoaSelecionada(null)
    setTermoBusca('')
    setTermoBuscaAplicado('')
    setNome('')
    setEmail('')
    setTelefone('')
    setFuncao(funcoesPermitidas[0] ?? 'principal')
    setForma(formasPermitidas[0] ?? 'clt')
    setInicioEm(hojeLocal)
  }

  function selecionarPessoaExistente(item: ItemListaPessoasDto) {
    setPessoaSelecionada(item)
    setNome(item.nome)
    setEmail(item.email ?? '')
    setTelefone(item.telefone ?? '')
    setTermoBusca('')
    setTermoBuscaAplicado('')
    setErroFormulario(null)
  }

  function limparPessoaSelecionada() {
    setPessoaSelecionada(null)
    setNome('')
    setEmail('')
    setTelefone('')
    setErroFormulario(null)
  }

  function aoEnviarCadastro(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErroFormulario(null)

    const nomeLimpo = (pessoaSelecionada?.nome ?? nome).trim()
    const emailLimpo = email.trim().toLowerCase()
    const telefoneLimpo = telefone.trim()

    if (!nomeLimpo) {
      setErroFormulario('Informe o nome.')
      return
    }
    if (!emailLimpo) {
      setErroFormulario('Informe o e-mail de acesso.')
      return
    }

    mutacaoCadastrar.mutate({
      pessoaId: pessoaSelecionada?.id ?? null,
      nome: nomeLimpo,
      email: emailLimpo,
      telefone: telefoneLimpo || null,
      funcao,
      forma,
      inicioEm: inicioEm || undefined,
    })
  }

  function abrirConfirmacaoEncerramento(contrato: ContratoEquipeDto) {
    setEncerrandoId(contrato.id)
    setDataFimEncerramento(hojeLocal || contrato.inicioEm)
    setErroEncerramento(null)
    setAvisoSucesso(null)
  }

  const contratos = consultaEquipe.data?.contratos ?? []

  return (
    <section className="flex min-w-0 max-w-full flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="wrap-anywhere text-2xl font-semibold">Equipe</h1>
          <p className="wrap-anywhere text-sm text-muted-foreground">
            Cadastre {termoPessoaEquipePlural} para entrar no app com acesso de equipe.
          </p>
        </div>
        {!formularioAberto && (
          <Button
            type="button"
            className="min-h-11 max-w-full shrink-0"
            onClick={abrirFormulario}
          >
            Cadastrar {termoPessoaEquipe}
          </Button>
        )}
      </div>

      {avisoSucesso && (
        <div
          role="status"
          className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          {avisoSucesso}
        </div>
      )}

      {formularioAberto && (
        <Card className="min-w-0 max-w-full">
          <CardHeader>
            <CardTitle className="wrap-anywhere">Novo cadastro de {termoPessoaEquipe}</CardTitle>
            <CardDescription className="wrap-anywhere">
              Busque uma pessoa já cadastrada (como um ex-{termoCliente}) ou preencha um cadastro novo.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={aoEnviarCadastro} className="flex min-w-0 flex-col gap-4" noValidate>
              {!pessoaSelecionada ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor="equipe-busca-pessoa">Buscar pessoa já cadastrada</Label>
                  <Input
                    id="equipe-busca-pessoa"
                    type="search"
                    value={termoBusca}
                    onChange={(e) => setTermoBusca(e.target.value)}
                    placeholder={`Digite o nome de um ex-${termoCliente} ou pessoa cadastrada`}
                    className="min-h-11"
                  />
                  {consultaBuscaPessoas.isLoading && (
                    <p className="text-xs text-muted-foreground" role="status">
                      Buscando pessoas cadastradas...
                    </p>
                  )}
                  {consultaBuscaPessoas.isError && (
                    <p className="text-xs text-destructive" role="alert">
                      {consultaBuscaPessoas.error instanceof Error
                        ? consultaBuscaPessoas.error.message
                        : 'Não foi possível buscar pessoas cadastradas.'}
                    </p>
                  )}
                  {termoBuscaAplicado.length >= 2 &&
                    !consultaBuscaPessoas.isLoading &&
                    !consultaBuscaPessoas.isError && (
                      <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2">
                        {(consultaBuscaPessoas.data ?? []).length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Nenhuma pessoa encontrada com esse nome. Continue preenchendo abaixo para criar um cadastro novo.
                          </p>
                        ) : (
                          <>
                            <p className="text-xs font-medium text-muted-foreground">
                              Selecione para reaproveitar a ficha existente:
                            </p>
                            <ul className="flex min-w-0 flex-col gap-1" aria-label="Pessoas encontradas">
                              {(consultaBuscaPessoas.data ?? []).map((item) => (
                                <li key={item.id} className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => selecionarPessoaExistente(item)}
                                    className="flex min-h-11 w-full min-w-0 flex-col items-start justify-center rounded-md border border-border bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                  >
                                    <span className="font-medium wrap-anywhere">{item.nome}</span>
                                    <span className="text-xs text-muted-foreground wrap-anywhere">
                                      {item.ativo ? `${t('cliente', { maiuscula: true })} ativo` : `Sem matrícula ativa`}
                                      {item.email ? ` · ${item.email}` : ''}
                                      {item.telefone ? ` · ${item.telefone}` : ''}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </div>
                    )}
                </div>
              ) : (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-secondary px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium wrap-anywhere">
                      Ficha reaproveitada: {pessoaSelecionada.nome}
                    </p>
                    <p className="text-xs text-muted-foreground wrap-anywhere">
                      O histórico anterior desta pessoa será preservado junto ao novo contrato.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 shrink-0"
                    onClick={limparPessoaSelecionada}
                  >
                    Trocar pessoa
                  </Button>
                </div>
              )}

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="equipe-nome">Nome</Label>
                <Input
                  id="equipe-nome"
                  type="text"
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  readOnly={pessoaSelecionada !== null}
                  required
                  maxLength={200}
                  className="min-h-11"
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="equipe-email">E-mail de acesso</Label>
                <Input
                  id="equipe-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  maxLength={254}
                  autoComplete="off"
                  className="min-h-11"
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="equipe-telefone">Telefone (opcional)</Label>
                <Input
                  id="equipe-telefone"
                  type="tel"
                  value={telefone}
                  onChange={(e) => setTelefone(e.target.value)}
                  placeholder="(11) 99999-9999"
                  maxLength={40}
                  className="min-h-11"
                />
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="equipe-funcao">Função</Label>
                  <select
                    id="equipe-funcao"
                    value={funcao}
                    onChange={(e) => setFuncao(e.target.value as FuncaoContratoEquipe)}
                    className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {funcoesPermitidas.map((opcao) => (
                      <option key={opcao} value={opcao}>
                        {obterRotuloFuncaoEquipe(opcao, t)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="equipe-forma">Forma</Label>
                  <select
                    id="equipe-forma"
                    value={forma}
                    onChange={(e) => setForma(e.target.value as FormaContratoEquipe)}
                    className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {formasPermitidas.map((opcao) => (
                      <option key={opcao} value={opcao}>
                        {obterRotuloFormaContratoEquipe(opcao)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="equipe-inicio">Início</Label>
                <Input
                  id="equipe-inicio"
                  type="date"
                  value={inicioEm}
                  onChange={(e) => setInicioEm(e.target.value)}
                  className="min-h-11"
                />
              </div>

              {erroFormulario && (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive wrap-anywhere"
                >
                  {erroFormulario}
                </div>
              )}

              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  type="submit"
                  className="min-h-11 max-w-full"
                  disabled={mutacaoCadastrar.isPending}
                >
                  {mutacaoCadastrar.isPending ? 'Salvando...' : `Salvar ${termoPessoaEquipe}`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full"
                  disabled={mutacaoCadastrar.isPending}
                  onClick={() => {
                    setFormularioAberto(false)
                    setErroFormulario(null)
                  }}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {consultaEquipe.isLoading && (
        <Card aria-busy="true" aria-label="Carregando equipe">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
            <div className="h-20 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      )}

      {consultaEquipe.isError && (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-col gap-3 pt-6">
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {consultaEquipe.error instanceof Error
                ? consultaEquipe.error.message
                : 'Não foi possível carregar a equipe.'}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consultaEquipe.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {consultaEquipe.isSuccess && contratos.length === 0 && (
        <Card>
          <CardContent className="flex flex-col gap-2 pt-6">
            <p className="text-sm font-medium wrap-anywhere">{nenhumCadastrado}</p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Cadastre a primeira pessoa da equipe para liberar o acesso pelo e-mail.
            </p>
          </CardContent>
        </Card>
      )}

      {consultaEquipe.isSuccess && contratos.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-3" aria-label="Lista de equipe">
          {contratos.map((contrato) => {
            const confirmando = encerrandoId === contrato.id
            return (
              <li key={contrato.id} className="min-w-0">
                <Card className="min-w-0 max-w-full">
                  <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold wrap-anywhere">{contrato.nome}</p>
                        <p className="text-sm text-muted-foreground wrap-anywhere">
                          {obterRotuloFuncaoEquipe(contrato.funcao, t)} ·{' '}
                          {obterRotuloFormaContratoEquipe(contrato.forma)}
                        </p>
                      </div>
                      <span
                        className={
                          contrato.ativo
                            ? 'inline-flex shrink-0 items-center rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success'
                            : 'inline-flex shrink-0 items-center rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground'
                        }
                      >
                        {contrato.ativo ? 'Ativo' : 'Encerrado'}
                      </span>
                    </div>

                    <GruposDaPessoaEquipe espacoId={espaco.id} pessoaId={contrato.pessoaId} termo={t('grupo', { plural: true, maiuscula: true })} />
                    <dl className="grid min-w-0 grid-cols-1 gap-1.5 text-sm sm:grid-cols-2">
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">E-mail</dt>
                        <dd className="wrap-anywhere">{contrato.email || 'Não informado'}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">Telefone</dt>
                        <dd className="wrap-anywhere">{contrato.telefone || 'Não informado'}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">Início</dt>
                        <dd>{formatarDataBr(contrato.inicioEm)}</dd>
                      </div>
                      {contrato.fimEm && (
                        <div className="min-w-0">
                          <dt className="text-xs text-muted-foreground">Encerrado em</dt>
                          <dd>{formatarDataBr(contrato.fimEm)}</dd>
                        </div>
                      )}
                    </dl>

                    {contrato.ativo && !confirmando && (
                      <div className="flex min-w-0 flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 max-w-full border-destructive/40 text-destructive hover:bg-destructive/10"
                          onClick={() => abrirConfirmacaoEncerramento(contrato)}
                        >
                          Encerrar contrato
                        </Button>
                      </div>
                    )}

                    {contrato.ativo && confirmando && (
                      <div className="flex min-w-0 flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                        <p className="text-sm wrap-anywhere">
                          {contrato.papelMembro === 'dono'
                            ? `Encerrar o contrato de ${contrato.nome}? O acesso de dono neste espaço continua ativo.`
                            : `Encerrar o contrato de ${contrato.nome}? O acesso de equipe será bloqueado imediatamente neste espaço.`}
                        </p>
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <Label htmlFor={`equipe-fim-${contrato.id}`}>Data de encerramento</Label>
                          <Input
                            id={`equipe-fim-${contrato.id}`}
                            type="date"
                            value={dataFimEncerramento}
                            min={contrato.inicioEm}
                            onChange={(e) => setDataFimEncerramento(e.target.value)}
                            className="min-h-11"
                          />
                        </div>
                        {erroEncerramento && (
                          <p role="alert" className="text-sm text-destructive wrap-anywhere">
                            {erroEncerramento}
                          </p>
                        )}
                        <div className="flex min-w-0 flex-wrap gap-2">
                          <Button
                            type="button"
                            className="min-h-11 max-w-full bg-destructive text-destructive-foreground hover:bg-destructive/90"
                            disabled={mutacaoEncerrar.isPending}
                            onClick={() =>
                              mutacaoEncerrar.mutate({
                                id: contrato.id,
                                fimEm: dataFimEncerramento || undefined,
                              })
                            }
                          >
                            {mutacaoEncerrar.isPending
                              ? 'Encerrando...'
                              : 'Confirmar encerramento'}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 max-w-full"
                            disabled={mutacaoEncerrar.isPending}
                            onClick={() => {
                              setEncerrandoId(null)
                              setErroEncerramento(null)
                            }}
                          >
                            Cancelar
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
