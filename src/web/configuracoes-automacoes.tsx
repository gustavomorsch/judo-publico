import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { esquemaParametrosReceita, type AjusteReceita, type ReceitaEspacoDto, type RespostaReceitasEspacoDto } from '@/lib/receitas'
import { Clock } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  formatarUltimaExecucaoRotina,
  ROTULOS_FREQUENCIA_ROTINA,
  type RespostaRotinasEspacoDto,
} from '@/lib/automacoes'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

export function chaveRotinasEspaco(espacoId: string) {
  return ['automacoes-rotinas', espacoId] as const
}

export async function consultarRotinasEspacoApi(
  signal?: AbortSignal,
): Promise<RespostaRotinasEspacoDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/automacoes/rotinas', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }

  if (resposta.status === 401) {
    await limparContextoLocal()
    throw new ErroApiAuth(401, 'UNAUTHENTICATED', 'Sessão expirada.')
  }

  if (!resposta.ok) {
    throw new ErroApiAuth(
      resposta.status,
      resposta.status === 403 ? 'FORBIDDEN' : 'SERVICO_INDISPONIVEL',
      resposta.status === 403
        ? 'Você não tem acesso a esta tela.'
        : 'Não foi possível carregar as automações.',
    )
  }

  return (await resposta.json()) as RespostaRotinasEspacoDto
}

export default function TelaConfiguracoesAutomacoes({ espaco }: { espaco: EspacoUsuario }) {
  const consulta = useQuery({
    queryKey: chaveRotinasEspaco(espaco.id),
    queryFn: ({ signal }) => consultarRotinasEspacoApi(signal),
    retry: false,
    networkMode: 'always',
  })

  if (consulta.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <Card aria-busy="true" aria-label="Carregando automações">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
            <div className="h-16 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      </div>
    )
  }

  const semAcesso = consulta.error instanceof ErroApiAuth && [401, 403].includes(consulta.error.status)
  if (consulta.isError && (!consulta.data || semAcesso)) {
    const semRede = consulta.error instanceof ErroSemRede
    const proibido = consulta.error instanceof ErroApiAuth && consulta.error.status === 403

    if (proibido) {
      return (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <h1 className="text-xl font-semibold">Você não tem acesso a esta tela</h1>
          </CardContent>
        </Card>
      )
    }

    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <Card className="min-w-0 wrap-anywhere">
          <CardContent role="alert" className="flex flex-col gap-3 pt-6">
            <h2 className="text-lg font-semibold">
              {semRede ? 'Sem conexão no momento' : 'Não foi possível carregar as automações'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {semRede
                ? 'Conecte-se à internet para consultar a última execução das rotinas.'
                : 'Ocorreu um problema no servidor. Tente novamente em instantes.'}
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
      </div>
    )
  }

  const dados = consulta.data!

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Automações</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Receitas do pacote, seus ajustes e últimas execuções das rotinas de {espaco.nome}.
        </p>
      </div>

      <a href="/aprovar" className="inline-flex min-h-11 items-center text-primary underline">Aprovar mensagens</a>
      <a href="/configuracoes/automacoes/registro" className="inline-flex min-h-11 items-center text-primary underline">Ver registro de automações</a>
      {consulta.isError && <Card><CardContent role="alert" className="flex flex-col gap-3 pt-6">
        <p>Não foi possível atualizar as rotinas. Os últimos dados continuam disponíveis.</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar atualizar rotinas de novo</Button>
      </CardContent></Card>}
      <SecaoReceitas key={espaco.id} espacoId={espaco.id} />
      <h2 className="text-xl font-semibold">Rotinas do sistema</h2>
      {dados.rotinas.length === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Nenhuma rotina automática ativa neste espaço.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ul aria-label="Lista de automações do espaço" className="flex min-w-0 flex-col gap-3">
          {dados.rotinas.map((rotina) => {
            const textoExecucao = formatarUltimaExecucaoRotina(
              rotina.ultimaExecucaoEm,
              dados.referenciaEm,
              dados.fuso,
            )
            return (
              <li key={rotina.tipo} className="min-w-0">
                <Card className="min-w-0 wrap-anywhere">
                  <CardContent className="flex min-w-0 flex-col gap-1.5 pt-6">
                    <div className="flex min-w-0 items-start gap-2">
                      <Clock
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-primary"
                      />
                      <p className="min-w-0 flex-1 text-base font-medium text-foreground wrap-anywhere">
                        {rotina.nome}: {textoExecucao}
                      </p>
                    </div>
                    <p className="pl-6 text-xs text-muted-foreground wrap-anywhere">
                      Frequência: {ROTULOS_FREQUENCIA_ROTINA[rotina.frequencia]}
                    </p>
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

export function chaveReceitasEspaco(espacoId: string) {
  return ['automacoes-receitas', espacoId] as const
}

class ErroAjusteReceita extends Error {
  constructor(message: string, readonly campos: Record<string, string> = {}) { super(message) }
}

function requisitarReceitas(chave: string, ajuste: AjusteReceita): Promise<{ chave: string }>
function requisitarReceitas(chave?: undefined, ajuste?: undefined, signal?: AbortSignal): Promise<RespostaReceitasEspacoDto>
async function requisitarReceitas(
  chave?: string,
  ajuste?: AjusteReceita,
  signal?: AbortSignal,
): Promise<RespostaReceitasEspacoDto | { chave: string }> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/automacoes/receitas${chave ? `/${encodeURIComponent(chave)}` : ''}`, {
      method: chave ? 'PATCH' : 'GET', credentials: 'same-origin', signal,
      headers: { Accept: 'application/json', ...(chave ? { 'Content-Type': 'application/json' } : {}) },
      ...(ajuste ? { body: JSON.stringify(ajuste) } : {}),
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }
  if (resposta.status === 401) {
    await limparContextoLocal()
    throw new ErroApiAuth(401, 'UNAUTHENTICATED', 'Sessão expirada.')
  }
  if (resposta.status === 403) throw new ErroApiAuth(403, 'FORBIDDEN', 'Você não tem acesso a esta tela.')
  if (!resposta.ok) {
    const corpo = await resposta.json().catch(() => ({})) as { error?: { message?: string; campos?: Record<string, string> } }
    throw new ErroAjusteReceita(corpo.error?.message ?? 'Não foi possível salvar as receitas.', corpo.error?.campos)
  }
  return await resposta.json() as RespostaReceitasEspacoDto | { chave: string }
}

function FormularioReceita({ receita, espacoId }: { receita: ReceitaEspacoDto; espacoId: string }) {
  const cache = useQueryClient()
  const formulario = useRef<HTMLFormElement>(null)
  const [valores, definirValores] = useState(() => Object.fromEntries(Object.entries(receita.parametros).map(([chave, valor]) => [chave, typeof valor === 'number' || typeof valor === 'string' ? String(valor) : ''])))
  const [erros, definirErros] = useState<Record<string, string>>(receita.revisaoParametros ?? {})
  const [ligada, definirLigada] = useState(receita.ligada)
  const [modo, definirModo] = useState(receita.modo)
  const [confirmado, definirConfirmado] = useState(false)
  const [erroConfirmacao, definirErroConfirmacao] = useState(false)
  const exigeConfirmacao = modo === 'automatico' && receita.modo !== 'automatico' && receita.exigeConfirmacaoAutomatico === true
  const [mensagem, definirMensagem] = useState('')
  const mutacao = useMutation({
    networkMode: 'always',
    mutationFn: (ajuste: AjusteReceita) => requisitarReceitas(receita.chave, ajuste),
    onSuccess: async () => {
      definirMensagem('Ajustes salvos.')
      await cache.invalidateQueries({ queryKey: chaveReceitasEspaco(espacoId) })
    },
    onError: (erro) => {
      definirMensagem('')
      if (erro instanceof ErroAjusteReceita) definirErros(erro.campos)
    },
  })
  useEffect(() => {
    if (Object.keys(erros).length > 0) formulario.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus()
  }, [erros])
  const enviar = (evento: FormEvent) => {
    evento.preventDefault()
    if (mutacao.isPending) return
    definirErroConfirmacao(false)
    definirMensagem('')
    const parametros = Object.fromEntries(Object.entries(valores).map(([chave, valor]) => [chave, valor.trim() === '' ? Number.NaN : Number(valor)]))
    const validacao = esquemaParametrosReceita(receita.campos).safeParse(parametros)
    if (!validacao.success) {
      definirErros(Object.fromEntries(receita.campos.filter((campo) => validacao.error.issues.some((erro) => erro.path[0] === campo.chave))
        .map((campo) => [campo.chave, `Informe um número inteiro de ${campo.minimo} a ${campo.maximo}.`])))
      return
    }
    definirErros({})
    if (exigeConfirmacao && !confirmado) { definirErroConfirmacao(true); return }
    mutacao.mutate({ ligada, modo, parametros: validacao.data, ...(exigeConfirmacao && confirmado ? { confirmarAutomatico: true } : {}) })
  }
  return <li className="min-w-0">
    <Card className="min-w-0 wrap-anywhere"><CardContent className="flex min-w-0 flex-col gap-3 pt-6">
      <h3 className="text-lg font-semibold">{receita.nome}</h3>
      <p className="text-sm text-muted-foreground">{receita.descricao}</p>
      {!receita.disponivel && <p className="text-sm font-medium text-warning">Disponível em breve</p>}
      {receita.revisaoParametros && <p role="alert" className="text-sm text-warning">Revise os parâmetros desta receita. Há valores salvos incompatíveis com os campos atuais. Corrija os campos indicados e salve os ajustes.</p>}
      <form ref={formulario} aria-label={`Ajustes de ${receita.nome}`} onSubmit={enviar} noValidate className="flex min-w-0 flex-col gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={ligada} disabled={(!receita.disponivel && !ligada) || mutacao.isPending}
            onChange={(evento) => definirLigada(evento.target.checked)} aria-label={`Ligar ${receita.nome}`} />
          {ligada ? 'Ligada' : 'Desligada'}
        </label>
        <Label htmlFor={`${receita.chave}-modo`}>Modo de {receita.nome}</Label>
        <select id={`${receita.chave}-modo`} value={modo} disabled={mutacao.isPending}
          onChange={(evento) => { definirModo(evento.target.value as AjusteReceita['modo']); definirConfirmado(false); definirErroConfirmacao(false); definirMensagem(''); mutacao.reset() }}
          className="min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground">
          <option value="aprovacao">Pedir aprovação</option><option value="automatico">Automático</option>
        </select>
        {modo === 'automatico' && <p className="text-sm">Novas execuções poderão preparar mensagens sem aprovação. As que já esperam continuam pendentes.</p>}
        {exigeConfirmacao && <div className="flex min-w-0 flex-col gap-2 rounded-md border border-warning p-3">
          <p>Esta receita envolve dinheiro ou envio em massa. Confirme que deseja preparar as próximas mensagens automaticamente.</p>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={confirmado} disabled={mutacao.isPending} onChange={(evento) => { definirConfirmado(evento.target.checked); definirErroConfirmacao(false) }} />Confirmo a mudança para automático</label>
        </div>}
        {receita.campos.map((campo) => {
          const id = `${receita.chave}-${campo.chave}`
          return <div key={campo.chave} className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={id}>{campo.rotulo}</Label>
            <Input id={id} type="number" inputMode="numeric" min={campo.minimo} max={campo.maximo} step={1}
              value={valores[campo.chave] ?? ''} disabled={mutacao.isPending} aria-invalid={Boolean(erros[campo.chave])}
              aria-describedby={`${id}-ajuda${erros[campo.chave] ? ` ${id}-erro` : ''}`}
              onChange={(evento) => { definirValores({ ...valores, [campo.chave]: evento.target.value }); definirMensagem(''); mutacao.reset() }}
              className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-foreground" />
            <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">De {campo.minimo} a {campo.maximo}.</p>
            {erros[campo.chave] && <p id={`${id}-erro`} className="text-sm text-destructive">{erros[campo.chave]}</p>}
          </div>
        })}
        {mutacao.isError && <p role="alert" className="text-sm text-destructive">{mutacao.error instanceof ErroSemRede ? 'Sem conexão. Seus ajustes continuam aqui. Tente salvar novamente.' : mutacao.error.message}</p>}
        {erroConfirmacao && <p role="alert" className="text-sm text-warning">Confirme a mudança para automático antes de salvar.</p>}
        {mensagem && <p role="status" className="text-sm text-success">{mensagem}</p>}
        <Button type="submit" disabled={mutacao.isPending} aria-label={`Salvar ajustes de ${receita.nome}`} className="min-h-11 w-full whitespace-normal">
          {mutacao.isPending ? 'Salvando...' : 'Salvar ajustes'}
        </Button>
      </form>
    </CardContent></Card>
  </li>
}

export function SecaoReceitas({ espacoId }: { espacoId: string }) {
  const consulta = useQuery({
    queryKey: chaveReceitasEspaco(espacoId), queryFn: ({ signal }) => requisitarReceitas(undefined, undefined, signal),
    retry: false, networkMode: 'always',
  })
  const receitas = consulta.data?.receitas ?? []
  const semAcesso = consulta.error instanceof ErroApiAuth && [401, 403].includes(consulta.error.status)
  return <section aria-label="Receitas do pacote" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-xl font-semibold">Receitas do pacote</h2>
    {consulta.isError && consulta.data && !semAcesso && <Card><CardContent role="alert" className="flex flex-col gap-3 pt-6">
      <p>Não foi possível atualizar as receitas. Seus ajustes continuam aqui.</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar carregar receitas de novo</Button>
    </CardContent></Card>}
    {consulta.isPending ? <Card aria-busy="true" aria-label="Carregando receitas"><CardContent className="flex flex-col gap-3 pt-6">
      <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" /><div className="h-32 animate-pulse rounded bg-muted" />
    </CardContent></Card> : consulta.isError && (!consulta.data || semAcesso) ? <Card><CardContent role="alert" className="flex flex-col gap-3 pt-6">
      <p>{consulta.error instanceof ErroSemRede ? 'Sem conexão para consultar as receitas.' : consulta.error instanceof ErroApiAuth && consulta.error.status === 403 ? 'Você não tem acesso a esta tela.' : 'Não foi possível carregar as receitas.'}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar carregar receitas de novo</Button>
    </CardContent></Card> : receitas.length === 0 ? <p className="text-sm text-muted-foreground">Este pacote ainda não tem receitas. Consulte as rotinas abaixo.</p> :
      <ul aria-label="Lista de receitas do pacote" className="flex min-w-0 flex-col gap-3">
        {receitas.map((receita) => <FormularioReceita key={`${espacoId}:${receita.chave}:${JSON.stringify(receita.campos)}`} receita={receita} espacoId={espacoId} />)}
      </ul>}
  </section>
}
