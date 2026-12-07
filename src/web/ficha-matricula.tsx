import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { FichaDto, VinculoFichaDto } from '@/lib/ficha'
import type { GrupoListadoDto } from '@/lib/grupos'
import { ROTULOS_MOTIVO_SAIDA } from '@/lib/vinculos'
import { obterMotivosSaidaPacote, obterPacote } from '@/pacotes'
import type { MotivoSaidaVinculo } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

type Acao = { tipo: 'trocar'; vinculo: VinculoFichaDto } | { tipo: 'encerrar'; vinculo: VinculoFichaDto } | { tipo: 'reabrir' }

const CLASSE_CAMPO =
  'flex h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

// Dia local do aparelho no formato AAAA-MM-DD, como padrão das datas; o servidor confere no fuso do espaço.
function hojeLocal(): string {
  const agora = new Date()
  return `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}`
}

function mesAno(data: string): string {
  const [ano, mes] = data.split('-')
  return ano && mes ? `${mes}/${ano}` : data
}

async function listarGruposApi(signal?: AbortSignal): Promise<GrupoListadoDto[]> {
  const resposta = await fetch('/api/grupos', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error('Não foi possível carregar a lista.')
  return ((await resposta.json()) as { grupos?: GrupoListadoDto[] }).grupos ?? []
}

async function enviar(url: string, corpo: Record<string, unknown>): Promise<void> {
  const resposta = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  if (resposta.ok) return
  let mensagem = 'Não foi possível salvar.'
  try {
    const dados = (await resposta.json()) as { error?: { message?: string; details?: Record<string, string[]> } }
    const detalhe = dados.error?.details ? Object.values(dados.error.details).flat()[0] : undefined
    mensagem = detalhe || dados.error?.message || mensagem
  } catch {
    // Mantém a mensagem padrão.
  }
  throw new Error(mensagem)
}

// Seção "Matrícula" da ficha (PES.8): trocar de grupo, encerrar e reabrir, pelos serviços do PES.3.
// Só o dono (e a Rahz) vê os botões; a API recusa a equipe com 403 de qualquer forma.
export function SecaoMatricula({ espaco, ficha }: { espaco: EspacoUsuario; ficha: FichaDto }) {
  const { t, dicionario } = useTermos(espaco)
  const feminino = dicionario.vinculo.genero === 'f'
  const { pode } = usePapel(espaco)
  const queryClient = useQueryClient()
  const podeAlterar = pode('dono')
  const motivos = obterMotivosSaidaPacote(obterPacote(espaco.pacoteId)).filter((m) => m !== 'troca_de_grupo')

  const [acao, setAcao] = useState<Acao | null>(null)
  const [grupoId, setGrupoId] = useState('')
  const [data, setData] = useState(hojeLocal())
  const [motivo, setMotivo] = useState<MotivoSaidaVinculo | ''>('')
  const [observacao, setObservacao] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)

  const consultaGrupos = useQuery({
    queryKey: ['grupos', espaco.id, 'matricula'],
    queryFn: ({ signal }) => listarGruposApi(signal),
    enabled: podeAlterar && acao !== null && acao.tipo !== 'encerrar',
    retry: false,
  })

  const grupo = t('grupo')
  const vinculoTermo = t('vinculo')
  const pessoaId = ficha.pessoa.id

  function abrir(nova: Acao) {
    setAcao(nova)
    setErro(null)
    setMensagem(null)
    setData(hojeLocal())
    setMotivo('')
    setObservacao('')
    setGrupoId(nova.tipo === 'reabrir' ? (ficha.ultimoGrupoId ?? '') : '')
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (!acao) return
    setErro(null)
    if (acao.tipo !== 'encerrar' && !grupoId) return setErro(`Escolha ${t('grupo', { artigo: true })}.`)
    if (acao.tipo === 'encerrar' && !motivo) return setErro('Escolha o motivo da saída.')
    if (!data) return setErro('Informe a data.')

    setEnviando(true)
    try {
      const base = `/api/pessoas/${encodeURIComponent(pessoaId)}/vinculos`
      if (acao.tipo === 'trocar') {
        await enviar(`${base}/${encodeURIComponent(acao.vinculo.id)}/trocar-grupo`, { novoGrupoId: grupoId, data })
        setMensagem(`Mudou de ${grupo}.`)
      } else if (acao.tipo === 'encerrar') {
        await enviar(`${base}/${encodeURIComponent(acao.vinculo.id)}/encerrar`, {
          motivoSaida: motivo,
          fimEm: data,
          ...(observacao.trim() ? { observacaoSaida: observacao.trim() } : {}),
        })
        setMensagem(`${t('vinculo', { maiuscula: true })} ${feminino ? 'encerrada' : 'encerrado'}.`)
      } else {
        await enviar(`${base}/reabrir`, { grupoId, inicioEm: data })
        setMensagem(`${t('vinculo', { maiuscula: true })} ${feminino ? 'reaberta' : 'reaberto'}.`)
      }
      setAcao(null)
      await queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id, pessoaId] })
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : 'Não foi possível salvar.')
    } finally {
      setEnviando(false)
    }
  }

  const gruposParaEscolher = (consultaGrupos.data ?? []).filter(
    (g) => !(acao?.tipo === 'trocar' && g.id === acao.vinculo.grupoId),
  )

  const formulario = acao ? (
    <form
      aria-label={
        acao.tipo === 'trocar' ? `Trocar de ${grupo}` : acao.tipo === 'encerrar' ? `Encerrar ${vinculoTermo}` : `Reabrir ${vinculoTermo}`
      }
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
      onSubmit={aoEnviar}
      noValidate
    >
      {acao.tipo !== 'encerrar' ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="matricula-grupo">{t('grupo', { maiuscula: true })}</Label>
          {consultaGrupos.isError ? (
            <p role="alert" className="text-sm text-destructive">
              Não foi possível carregar a lista.
            </p>
          ) : (
            <select
              id="matricula-grupo"
              className={CLASSE_CAMPO}
              value={grupoId}
              disabled={consultaGrupos.isPending || enviando}
              onChange={(e) => setGrupoId(e.target.value)}
            >
              <option value="">{consultaGrupos.isPending ? 'Carregando...' : `Escolha ${t('grupo', { artigo: true })}`}</option>
              {gruposParaEscolher.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.nome} ({g.localNome})
                </option>
              ))}
            </select>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="matricula-motivo">Motivo da saída</Label>
          <select
            id="matricula-motivo"
            className={CLASSE_CAMPO}
            value={motivo}
            disabled={enviando}
            onChange={(e) => setMotivo(e.target.value as MotivoSaidaVinculo | '')}
          >
            <option value="">Escolha o motivo</option>
            {motivos.map((m) => (
              <option key={m} value={m}>
                {ROTULOS_MOTIVO_SAIDA[m]}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor="matricula-data">{acao.tipo === 'encerrar' ? 'Data de saída' : 'A partir de'}</Label>
        <Input id="matricula-data" type="date" value={data} disabled={enviando} onChange={(e) => setData(e.target.value)} />
      </div>

      {acao.tipo === 'encerrar' ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="matricula-observacao">Observação (opcional)</Label>
          <Input
            id="matricula-observacao"
            maxLength={500}
            value={observacao}
            disabled={enviando}
            onChange={(e) => setObservacao(e.target.value)}
          />
        </div>
      ) : null}

      {erro ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {erro}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={enviando}>
          {enviando ? 'Salvando...' : acao.tipo === 'encerrar' ? 'Confirmar saída' : 'Salvar'}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={enviando} onClick={() => setAcao(null)}>
          Cancelar
        </Button>
      </div>
    </form>
  ) : null

  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <h2 className="text-lg font-semibold">{t('vinculo', { maiuscula: true })}</h2>

        {mensagem ? (
          <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
            {mensagem}
          </p>
        ) : null}

        {ficha.vinculos.length === 0 ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {!ficha.situacao.ativo && ficha.situacao.saiuEm ? `Inativo desde ${mesAno(ficha.situacao.saiuEm)}.` : `Sem ${vinculoTermo} no momento.`}
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-border">
            {ficha.vinculos.map((vinculo) => (
              <li key={vinculo.id} className="flex min-w-0 flex-col gap-2 py-3">
                <span className="text-base text-foreground wrap-anywhere">
                  {vinculo.grupoNome} ({vinculo.localNome})
                </span>
                <span className="text-sm text-muted-foreground">Desde {mesAno(vinculo.inicioEm)}</span>
                {podeAlterar ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      aria-label={`Trocar de ${grupo}: ${vinculo.grupoNome}`}
                      onClick={() => abrir({ tipo: 'trocar', vinculo })}
                    >
                      Trocar de {grupo}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      aria-label={`Encerrar ${vinculoTermo}: ${vinculo.grupoNome}`}
                      onClick={() => abrir({ tipo: 'encerrar', vinculo })}
                    >
                      Encerrar
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {podeAlterar && ficha.vinculos.length === 0 ? (
          <div>
            <Button type="button" className="min-h-11" onClick={() => abrir({ tipo: 'reabrir' })}>
              Reabrir {vinculoTermo}
            </Button>
          </div>
        ) : null}

        {formulario}
      </CardContent>
    </Card>
  )
}
