import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatarTermo,
  LIMITE_TAMANHO_TERMO,
  ROTULOS_GENERICOS_TERMO,
  TERMOS_CHAVE,
  type GeneroTermo,
  type TermoChave,
} from '@/lib/dicionario'
import {
  alterarDicionarioApi,
  chaveEspacoAtivo,
  type EntradaAlterarDicionario,
  type EspacoUsuario,
  type RespostaEspacoAtivo,
} from './espacos-api'
import { useTermos } from './use-termos'

interface EstadoEdicaoTermo {
  chave: TermoChave
  singular: string
  plural: string
  genero: GeneroTermo
}

const CLASSE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function ConfiguracoesNomes({
  espaco,
  aoAtualizar,
}: {
  espaco: EspacoUsuario
  aoAtualizar: (espaco: EspacoUsuario) => void
}) {
  const queryClient = useQueryClient()
  const { t, dicionario, dicionarioPacote, personalizado } = useTermos(espaco)
  const [edicao, setEdicao] = useState<EstadoEdicaoTermo | null>(null)
  const [erroFormulario, setErroFormulario] = useState('')
  const [confirmacao, setConfirmacao] = useState('')
  const montado = useRef(false)

  useEffect(() => {
    montado.current = true
    return () => {
      montado.current = false
    }
  }, [])

  const mutacao = useMutation({
    mutationFn: ({ chave, dados }: { chave: TermoChave; dados: EntradaAlterarDicionario }) =>
      alterarDicionarioApi(chave, dados),
    onMutate: () => {
      setConfirmacao('')
      setErroFormulario('')
    },
    onSuccess: async (resposta, { chave, dados }) => {
      if (!montado.current) return
      await queryClient.cancelQueries({ queryKey: ['espaco-ativo'] })
      if (!montado.current) return
      const atualizado: EspacoUsuario = { ...espaco, dicionario: resposta.dicionario }
      queryClient.setQueriesData<RespostaEspacoAtivo>({ queryKey: ['espaco-ativo'] }, (anterior) =>
        anterior?.espaco.id === espaco.id ? { ...anterior, espaco: atualizado } : anterior,
      )
      aoAtualizar(atualizado)
      const definicaoFinal = 'restaurar' in dados ? dicionarioPacote[chave] : dados
      const tituloFinal = formatarTermo(definicaoFinal, { plural: true, maiuscula: true })
      setConfirmacao(
        'restaurar' in dados
          ? `${ROTULOS_GENERICOS_TERMO[chave]} voltou para o padrão do pacote (${tituloFinal}).`
          : `${ROTULOS_GENERICOS_TERMO[chave]} agora aparece como ${tituloFinal}.`,
      )
      setEdicao(null)
      await queryClient.invalidateQueries({ queryKey: chaveEspacoAtivo(espaco.id) })
    },
  })

  function abrirEdicao(chave: TermoChave) {
    const atual = dicionario[chave]
    setConfirmacao('')
    setErroFormulario('')
    mutacao.reset()
    setEdicao({
      chave,
      singular: atual.singular,
      plural: atual.plural,
      genero: atual.genero,
    })
  }

  function aoSalvar(evento: FormEvent) {
    evento.preventDefault()
    if (!edicao) return
    const singular = edicao.singular.trim()
    const plural = edicao.plural.trim()
    if (!singular || !plural) {
      setErroFormulario('Preencha o singular e o plural.')
      return
    }
    if (singular.length > LIMITE_TAMANHO_TERMO || plural.length > LIMITE_TAMANHO_TERMO) {
      setErroFormulario(`Use no máximo ${LIMITE_TAMANHO_TERMO} caracteres em cada campo.`)
      return
    }
    mutacao.mutate({
      chave: edicao.chave,
      dados: { singular, plural, genero: edicao.genero },
    })
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Configurações de nomes</h1>
          <p className="text-sm text-muted-foreground">
            Ajuste como o sistema chama cada termo em {espaco.nome}. As trocas valem só para este espaço.
          </p>
        </div>

        {confirmacao ? (
          <p role="status" className="rounded-md border border-success/40 bg-success/10 p-3 text-sm text-success">
            {confirmacao}
          </p>
        ) : null}

        {mutacao.isError ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <p>
              {mutacao.error instanceof Error
                ? mutacao.error.message
                : 'Não foi possível salvar a alteração. O nome anterior foi mantido.'}
            </p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 self-start"
              onClick={() => mutacao.variables && mutacao.mutate(mutacao.variables)}
            >
              Tentar de novo
            </Button>
          </div>
        ) : null}

        <ul aria-label="Nomes do espaço" className="flex flex-col gap-3">
          {TERMOS_CHAVE.map((chave) => {
            const emEdicao = edicao?.chave === chave
            const ehPersonalizado = personalizado(chave)
            const rotuloGenerico = ROTULOS_GENERICOS_TERMO[chave]
            const pluralTela = t(chave, { plural: true, maiuscula: true })
            const exemploArtigo = `${t(chave, { artigo: true })} / ${t(chave, { plural: true, artigo: true })}`
            const salvandoEste = mutacao.isPending && mutacao.variables?.chave === chave

            return (
              <li
                key={chave}
                data-termo={chave}
                className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
              >
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-xs font-medium text-muted-foreground">
                      {rotuloGenerico} · {ehPersonalizado ? 'Personalizado' : 'Padrão do pacote'}
                    </span>
                    <span className="text-base font-semibold text-foreground wrap-anywhere">
                      {pluralTela}
                    </span>
                    <span className="text-sm text-muted-foreground wrap-anywhere">
                      Nas telas: {exemploArtigo}
                    </span>
                  </div>

                  {!emEdicao ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={mutacao.isPending}
                        aria-label={`Editar ${rotuloGenerico}`}
                        onClick={() => abrirEdicao(chave)}
                      >
                        Editar
                      </Button>
                      {ehPersonalizado ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          disabled={mutacao.isPending}
                          aria-label={`Voltar ao padrão para ${rotuloGenerico}`}
                          onClick={() => mutacao.mutate({ chave, dados: { restaurar: true } })}
                        >
                          {salvandoEste ? 'Salvando...' : 'Voltar ao padrão'}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {emEdicao ? (
                  <form onSubmit={aoSalvar} className="flex flex-col gap-3 border-t border-border pt-3">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`singular-${chave}`}>Singular</Label>
                      <Input
                        id={`singular-${chave}`}
                        name="singular"
                        maxLength={LIMITE_TAMANHO_TERMO}
                        value={edicao.singular}
                        disabled={mutacao.isPending}
                        onChange={(e) => setEdicao({ ...edicao, singular: e.target.value })}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`plural-${chave}`}>Plural</Label>
                      <Input
                        id={`plural-${chave}`}
                        name="plural"
                        maxLength={LIMITE_TAMANHO_TERMO}
                        value={edicao.plural}
                        disabled={mutacao.isPending}
                        onChange={(e) => setEdicao({ ...edicao, plural: e.target.value })}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`genero-${chave}`}>Gênero</Label>
                      <select
                        id={`genero-${chave}`}
                        name="genero"
                        className={CLASSE_SELECT}
                        value={edicao.genero}
                        disabled={mutacao.isPending}
                        onChange={(e) =>
                          setEdicao({ ...edicao, genero: e.target.value as GeneroTermo })
                        }
                      >
                        <option value="m">Masculino (o / os)</option>
                        <option value="f">Feminino (a / as)</option>
                      </select>
                    </div>

                    {edicao.singular.trim() && edicao.plural.trim() ? (
                      <p className="text-xs text-muted-foreground wrap-anywhere">
                        Prévia:{' '}
                        {formatarTermo(
                          {
                            singular: edicao.singular.trim(),
                            plural: edicao.plural.trim(),
                            genero: edicao.genero,
                          },
                          { plural: true, maiuscula: true },
                        )}{' '}
                        (
                        {formatarTermo(
                          {
                            singular: edicao.singular.trim(),
                            plural: edicao.plural.trim(),
                            genero: edicao.genero,
                          },
                          { artigo: true },
                        )}
                        {' / '}
                        {formatarTermo(
                          {
                            singular: edicao.singular.trim(),
                            plural: edicao.plural.trim(),
                            genero: edicao.genero,
                          },
                          { plural: true, artigo: true },
                        )}
                        )
                      </p>
                    ) : null}

                    {erroFormulario ? (
                      <p role="alert" className="text-sm text-destructive">
                        {erroFormulario}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" className="min-h-11" disabled={mutacao.isPending}>
                        {salvandoEste ? 'Salvando...' : 'Salvar'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={mutacao.isPending}
                        onClick={() => {
                          setEdicao(null)
                          setErroFormulario('')
                        }}
                      >
                        Cancelar
                      </Button>
                    </div>
                  </form>
                ) : null}
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

export default ConfiguracoesNomes
