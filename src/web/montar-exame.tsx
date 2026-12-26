import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarDataHoraLocalBr } from '@/lib/automacoes'
import {
  descreverRequisitos,
  descreverSemAvaliacao,
  formatarDia,
  podeEntrarNaLista,
  type CandidatoElegibilidadeDto,
  type EntradaConfirmarElegibilidade,
  type ListaElegibilidadeDto,
  type ResultadoConfirmacaoDto,
  type SituacaoElegibilidade,
} from '@/lib/elegibilidade'
import type { EspacoUsuario } from './espacos-api'
import { requisitarGraduacao } from './graduacao'
import { useTermos } from './use-termos'

const SITUACOES: readonly SituacaoElegibilidade[] = ['apto', 'quase_apto', 'sem_avaliacao']

function resumirConfirmacao(resultado: ResultadoConfirmacaoDto, dataAvaliacao: string): string {
  const partes = [`${resultado.incluidos} na lista`]
  if (resultado.desmarcados > 0) {
    partes.push(`${resultado.desmarcados} ${resultado.desmarcados === 1 ? 'sugestão desmarcada' : 'sugestões desmarcadas'}`)
  }
  if (resultado.acrescentados > 0) partes.push(`${resultado.acrescentados} fora da sugestão`)
  return `Lista de ${formatarDia(dataAvaliacao)} confirmada: ${partes.join(', ')}.`
}

function Candidato({
  candidato,
  dataAvaliacao,
  marcado,
  desabilitado,
  aoMarcar,
  espaco,
}: {
  candidato: CandidatoElegibilidadeDto
  dataAvaliacao: string
  marcado: boolean
  desabilitado: boolean
  aoMarcar: (marcado: boolean) => void
  espaco: EspacoUsuario
}) {
  const { t, dicionario } = useTermos(espaco)
  const { nivel, proximoNivel, requisitos, motivoSemAvaliacao } = candidato
  return (
    <li className="flex min-w-0 flex-col gap-1 py-3">
      {podeEntrarNaLista(candidato) ? (
        <label className="flex min-h-11 min-w-0 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={marcado}
            disabled={desabilitado}
            onChange={(evento) => aoMarcar(evento.target.checked)}
          />
          <span className="min-w-0 text-base font-medium wrap-anywhere">{candidato.nome}</span>
        </label>
      ) : (
        <p className="min-w-0 text-base font-medium wrap-anywhere">{candidato.nome}</p>
      )}
      <p className="text-sm text-muted-foreground wrap-anywhere">
        {candidato.grupos.join(', ')}
        {nivel ? ` · ${nivel.nome}${proximoNivel ? ` para ${proximoNivel.nome}` : ''}` : ''}
      </p>
      {requisitos ? (
        <ul className="flex min-w-0 flex-col gap-1 text-sm">
          {descreverRequisitos(requisitos, dataAvaliacao, t, dicionario.compromisso.genero).map((motivo) => (
            <li
              key={motivo.chave}
              className={`min-w-0 wrap-anywhere ${motivo.atende ? 'text-muted-foreground' : 'rounded bg-warning/20 px-2 py-0.5 font-medium text-foreground'}`}
            >
              {motivo.texto}
            </li>
          ))}
        </ul>
      ) : null}
      {motivoSemAvaliacao ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {descreverSemAvaliacao(motivoSemAvaliacao, t, dicionario.nivel.genero)}
        </p>
      ) : null}
    </li>
  )
}

// dataNoCampo: o que está escrito no campo agora. Se mudou depois de abrir a lista, ela não pode ser confirmada.
function ListaParaConferir({
  espaco,
  dataAvaliacao,
  dataNoCampo,
}: {
  espaco: EspacoUsuario
  dataAvaliacao: string
  dataNoCampo: string
}) {
  const { t, dicionario } = useTermos(espaco)
  const queryClient = useQueryClient()
  const chave = ['elegibilidade', espaco.id, dataAvaliacao] as const
  // Só o que a pessoa mudou nesta tela: atualizar a lista não desfaz as marcações dela.
  const [mudancas, setMudancas] = useState<Record<string, boolean>>({})
  const enviando = useRef(false)

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) =>
      requisitarGraduacao<ListaElegibilidadeDto>(`/api/niveis/elegibilidade?dataAvaliacao=${encodeURIComponent(dataAvaliacao)}`, { signal }),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const confirmar = useMutation({
    mutationFn: (entrada: EntradaConfirmarElegibilidade) =>
      requisitarGraduacao<ResultadoConfirmacaoDto>('/api/niveis/elegibilidade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entrada),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: chave })
    },
    onSettled: () => {
      enviando.current = false
    },
  })

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Montando a lista">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }
  if (consulta.isError) {
    return (
      <Card>
        <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
          <p className="text-sm text-destructive wrap-anywhere">{consulta.error.message}</p>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
              Tentar de novo
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  const lista = consulta.data
  const feminino = dicionario.cliente.genero === 'f'
  if (lista.candidatos.length === 0) {
    return (
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-2 pt-6">
          <p className="text-base font-semibold wrap-anywhere">
            {feminino ? 'Nenhuma' : 'Nenhum'} {t('cliente')} para avaliar em {formatarDia(dataAvaliacao)}
          </p>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {espaco.papel === 'equipe'
              ? `A lista mostra quem é ${dicionario.grupo.genero === 'f' ? 'das' : 'dos'} ${t('grupo', { plural: true })} em que você é titular.`
              : `Entra na lista quem tem ${t('vinculo')} ${dicionario.vinculo.genero === 'f' ? 'ativa' : 'ativo'} hoje e na data escolhida.`}
          </p>
        </CardContent>
      </Card>
    )
  }

  const anteriores = new Map(lista.ultimaConfirmacao?.decisoes.map((d) => [d.pessoaId, d.incluido]))
  const estaMarcado = (c: CandidatoElegibilidadeDto) =>
    podeEntrarNaLista(c) && (mudancas[c.pessoaId] ?? anteriores.get(c.pessoaId) ?? c.situacao === 'apto')
  const incluidos = lista.candidatos.filter(estaMarcado).map((c) => c.pessoaId)
  const titulos: Record<SituacaoElegibilidade, string> = {
    apto: feminino ? 'Aptas' : 'Aptos',
    quase_apto: feminino ? 'Quase aptas' : 'Quase aptos',
    sem_avaliacao: 'Sem avaliação',
  }
  const ocupado = confirmar.isPending || consulta.isFetching
  const outraData = dataNoCampo !== dataAvaliacao

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(evento) => {
        evento.preventDefault()
        if (enviando.current || outraData || incluidos.length === 0) return
        enviando.current = true
        confirmar.mutate({ dataAvaliacao, versao: lista.versao, incluidos })
      }}
    >
      <h2 className="text-xl font-semibold wrap-anywhere">Lista para {formatarDia(dataAvaliacao)}</h2>
      {espaco.papel === 'equipe' ? (
        <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground wrap-anywhere">
          A frequência considera só {dicionario.compromisso.genero === 'f' ? 'as' : 'os'} {t('compromisso', { plural: true })}{' '}
          {dicionario.grupo.genero === 'f' ? 'das' : 'dos'} {t('grupo', { plural: true })} a que você tem acesso e pode ser
          diferente da que o dono vê.
        </p>
      ) : null}
      {lista.criteriosIniciais ? (
        <p className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm text-foreground wrap-anywhere">
          Há critérios com o valor inicial, ainda não conferidos.{' '}
          {espaco.papel === 'equipe' ? (
            'Peça ao dono para conferir.'
          ) : (
            <Link to="/configuracoes/niveis" className="font-medium underline">
              Conferir em Configurações
            </Link>
          )}
        </p>
      ) : null}
      {lista.ultimaConfirmacao ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Você confirmou esta lista em {formatarDataHoraLocalBr(lista.ultimaConfirmacao.confirmadaEm, lista.fuso)}. As
          marcações começam como ficaram, e confirmar de novo substitui a anterior.
        </p>
      ) : null}

      {SITUACOES.map((situacao) => {
        const candidatos = lista.candidatos.filter((c) => c.situacao === situacao)
        // Aptos e quase aptos aparecem mesmo vazios: "nenhum apto" é uma resposta.
        if (candidatos.length === 0 && situacao === 'sem_avaliacao') return null
        return (
          <section key={situacao} aria-label={titulos[situacao]} className="min-w-0">
            <Card className="min-w-0">
              <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
                <h3 className="text-lg font-semibold">
                  {titulos[situacao]} ({candidatos.length.toLocaleString('pt-BR')})
                </h3>
                {candidatos.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Ninguém nesta situação.</p>
                ) : (
                  <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {candidatos.map((c) => (
                      <Candidato
                        key={c.pessoaId}
                        candidato={c}
                        dataAvaliacao={dataAvaliacao}
                        marcado={estaMarcado(c)}
                        desabilitado={ocupado}
                        aoMarcar={(marcado) => {
                          confirmar.reset()
                          setMudancas((atual) => ({ ...atual, [c.pessoaId]: marcado }))
                        }}
                        espaco={espaco}
                      />
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </section>
        )
      })}

      {confirmar.isError ? (
        <div role="alert" className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-destructive wrap-anywhere">{confirmar.error.message}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                confirmar.reset()
                void consulta.refetch()
              }}
            >
              Atualizar lista
            </Button>
          </div>
        </div>
      ) : null}
      {confirmar.isSuccess ? (
        <p role="status" className="text-sm font-medium text-primary wrap-anywhere">
          {resumirConfirmacao(confirmar.data, dataAvaliacao)}
        </p>
      ) : null}
      {outraData ? (
        <p role="alert" className="rounded-md border border-warning/60 bg-warning/15 px-3 py-2 text-sm text-foreground wrap-anywhere">
          Você mudou a data, e esta lista ainda é de {formatarDia(dataAvaliacao)}. Toque em Ver lista para abrir a da nova
          data antes de confirmar.
        </p>
      ) : null}
      {incluidos.length === 0 ? (
        <p className="text-sm text-muted-foreground">Marque pelo menos uma pessoa para confirmar.</p>
      ) : null}
      <Button type="submit" className="h-auto min-h-11 whitespace-normal" disabled={ocupado || outraData || incluidos.length === 0}>
        {confirmar.isPending ? 'Confirmando...' : `Confirmar lista (${incluidos.length.toLocaleString('pt-BR')})`}
      </Button>
    </form>
  )
}

export default function TelaMontarExame({ espaco }: { espaco: EspacoUsuario }) {
  const { t, dicionario } = useTermos(espaco)
  const [data, setData] = useState('')
  const [dataEscolhida, setDataEscolhida] = useState('')
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">Montar {t('avaliacao_progressao')}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          Escolha a data para ver quem cumpre os critérios e quem está perto. Você decide quem fica na lista.
        </p>
      </div>
      <form
        className="flex min-w-0 flex-col gap-2"
        onSubmit={(evento) => {
          evento.preventDefault()
          setDataEscolhida(data)
        }}
      >
        <Label htmlFor="data-avaliacao">Data {dicionario.avaliacao_progressao.genero === 'f' ? 'da' : 'do'} {t('avaliacao_progressao')}</Label>
        <Input
          id="data-avaliacao"
          type="date"
          required
          value={data}
          onChange={(evento) => setData(evento.target.value)}
          className="min-h-11 min-w-0 max-w-full"
        />
        <Button type="submit" className="min-h-11" disabled={data === ''}>
          Ver lista
        </Button>
      </form>
      {dataEscolhida ? <ListaParaConferir key={dataEscolhida} espaco={espaco} dataAvaliacao={dataEscolhida} dataNoCampo={data} /> : null}
    </div>
  )
}
