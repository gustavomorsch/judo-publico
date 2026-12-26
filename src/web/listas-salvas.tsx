import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { papelAtendeMinimo } from '@/lib/papeis'
import { LIMITE_NOME_SEGMENTO, type FiltrosSegmento, type SegmentoDto } from '@/lib/segmentos'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

const URL_SEGMENTOS = '/api/pessoas/segmentos'

async function pedir<T>(url: string, init: RequestInit, padrao: string): Promise<T> {
  const resposta = await fetch(url, { credentials: 'same-origin', ...init })
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(corpo?.error?.message || padrao)
  }
  return (await resposta.json()) as T
}

function mesmosFiltros(a: FiltrosSegmento, b: FiltrosSegmento): boolean {
  const chaves = Object.keys(a)
  return chaves.length === Object.keys(b).length && chaves.every((chave) => a[chave] === b[chave])
}

// Listas salvas da tela de pessoas (PES.10): abrir uma lista aplica os filtros dela, calculados na hora.
export function ListasSalvas({
  espaco,
  filtros,
  temBusca,
  filtrosInvalidos,
  aoAbrir,
}: {
  espaco: EspacoUsuario
  // Filtros da tela sem a busca e sem a página.
  filtros: FiltrosSegmento
  temBusca: boolean
  filtrosInvalidos: boolean
  aoAbrir: (filtros: FiltrosSegmento) => void
}) {
  const { t } = useTermos(espaco)
  const queryClient = useQueryClient()
  const chave = ['clientes-listas-salvas', espaco.id]
  const podeEditar = papelAtendeMinimo(espaco.papel, 'dono')

  const [escolhidaId, setEscolhidaId] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [nome, setNome] = useState('')
  const [confirmandoId, setConfirmandoId] = useState('')
  const [aviso, setAviso] = useState('')

  const consulta = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) =>
      pedir<{ segmentos: SegmentoDto[] }>(
        URL_SEGMENTOS,
        { signal },
        'Não foi possível carregar as listas salvas.',
      ).then((dados) => dados.segmentos),
  })

  const salvar = useMutation({
    mutationFn: () =>
      pedir<{ segmento: SegmentoDto }>(
        URL_SEGMENTOS,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nome: nome.trim(), filtros }),
        },
        'Não foi possível salvar a lista.',
      ),
    onSuccess: async ({ segmento }) => {
      await queryClient.invalidateQueries({ queryKey: chave })
      setEscolhidaId(segmento.id)
      setSalvando(false)
      setNome('')
      setAviso(`Lista "${segmento.nome}" salva.`)
    },
  })

  const apagar = useMutation({
    mutationFn: (lista: SegmentoDto) =>
      pedir(`${URL_SEGMENTOS}/${lista.id}`, { method: 'DELETE' }, 'Não foi possível apagar a lista.'),
    onSuccess: async (_resposta, lista) => {
      await queryClient.invalidateQueries({ queryKey: chave })
      setConfirmandoId('')
      setEscolhidaId('')
      setAviso(`Lista "${lista.nome}" apagada.`)
    },
  })

  const listas = consulta.data ?? []
  const semFiltro = Object.keys(filtros).length === 0
  const escolhida = listas.find((lista) => lista.id === escolhidaId)
  const combina = (lista: SegmentoDto) =>
    !temBusca && lista.problemas.length === 0 && mesmosFiltros(lista.filtros, filtros)
  // Uma lista com problema continua escolhida para mostrar o motivo; as demais só enquanto os filtros forem os dela.
  const aberta =
    escolhida && (escolhida.problemas.length > 0 || combina(escolhida))
      ? escolhida
      : listas.find(combina)

  function nomeFiltro(filtro: string): string {
    if (filtro === 'grupo' || filtro === 'local' || filtro === 'nivel') return t(filtro)
    return 'filtro que não existe mais'
  }

  function abrir(id: string) {
    setAviso('')
    setConfirmandoId('')
    setEscolhidaId(id)
    const lista = listas.find((item) => item.id === id)
    if (!lista) aoAbrir({})
    else if (lista.problemas.length === 0) aoAbrir(lista.filtros)
  }

  function aoSalvar(evento: FormEvent) {
    evento.preventDefault()
    if (nome.trim() && !salvar.isPending) salvar.mutate()
  }

  const podeSalvar = podeEditar && consulta.isSuccess && !semFiltro && !filtrosInvalidos && !aberta

  return (
    <Card>
      <CardContent className="flex min-w-0 flex-col gap-3 py-4">
        {consulta.isPending ? (
          <div aria-busy="true" aria-label="Carregando listas salvas" className="flex flex-col gap-2">
            <div className="h-4 w-28 animate-pulse rounded bg-muted" />
            <div className="h-11 w-full animate-pulse rounded bg-muted" />
          </div>
        ) : consulta.isError ? (
          <div role="alert" className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-foreground wrap-anywhere">
              Não foi possível carregar as listas salvas.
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
          </div>
        ) : listas.length === 0 ? (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            Nenhuma lista salva ainda.
            {podeEditar ? ' Escolha os filtros abaixo e toque em "Salvar como lista".' : ''}
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="listas-salvas">Listas salvas</Label>
            <select
              id="listas-salvas"
              value={aberta?.id ?? ''}
              onChange={(e) => abrir(e.target.value)}
              className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">Nenhuma lista aberta</option>
              {listas.map((lista) => (
                <option key={lista.id} value={lista.id}>
                  {lista.nome}
                </option>
              ))}
            </select>
          </div>
        )}

        {aviso ? (
          <p role="status" className="text-sm text-muted-foreground wrap-anywhere">
            {aviso}
          </p>
        ) : null}

        {aberta && aberta.problemas.length > 0 ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            Esta lista não foi aberta, porque usa um filtro que não está disponível:{' '}
            {[...new Set(aberta.problemas.map((p) => nomeFiltro(p.filtro)))].join(', ')}.
            {podeEditar ? ' Apague a lista e salve outra com os filtros de hoje.' : ''}
          </p>
        ) : null}

        {aberta && podeEditar ? (
          confirmandoId === aberta.id ? (
            <div role="group" aria-label="Confirmar exclusão da lista" className="flex min-w-0 flex-col gap-2">
              <p className="text-sm text-foreground wrap-anywhere">
                Apagar a lista "{aberta.nome}"? Só a lista é apagada. Nenhum cadastro de {t('cliente')} muda.
              </p>
              {apagar.isError ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {apagar.error.message}
                </p>
              ) : null}
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  type="button"
                  className="min-h-11"
                  disabled={apagar.isPending}
                  onClick={() => apagar.mutate(aberta)}
                >
                  {apagar.isPending ? 'Apagando...' : 'Apagar'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={apagar.isPending}
                  onClick={() => setConfirmandoId('')}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  apagar.reset()
                  setAviso('')
                  setConfirmandoId(aberta.id)
                }}
              >
                Apagar lista
              </Button>
            </div>
          )
        ) : null}

        {podeSalvar ? (
          temBusca ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Para salvar como lista, limpe a busca. A lista guarda só os filtros.
            </p>
          ) : salvando ? (
            <form onSubmit={aoSalvar} className="flex min-w-0 flex-col gap-2">
              <Label htmlFor="nome-lista">Nome da lista</Label>
              <Input
                id="nome-lista"
                value={nome}
                maxLength={LIMITE_NOME_SEGMENTO}
                onChange={(e) => setNome(e.target.value)}
                className="min-h-11"
              />
              {salvar.isError ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {salvar.error.message}
                </p>
              ) : null}
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button type="submit" className="min-h-11" disabled={!nome.trim() || salvar.isPending}>
                  {salvar.isPending ? 'Salvando...' : 'Salvar'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={salvar.isPending}
                  onClick={() => setSalvando(false)}
                >
                  Cancelar
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  salvar.reset()
                  setAviso('')
                  setNome('')
                  setSalvando(true)
                }}
              >
                Salvar como lista
              </Button>
            </div>
          )
        ) : null}
      </CardContent>
    </Card>
  )
}
