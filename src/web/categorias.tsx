import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarMoedaCentavos, interpretarValorReaisParaCentavos } from '@/lib/dinheiro'
import type { CategoriaDto, ListaMovimentosDto, TipoMovimento } from '@/lib/lancamentos'
import type { EspacoUsuario } from './espacos-api'

async function api<T>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const resposta = await fetch(url, { method, credentials: 'same-origin', signal,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!resposta.ok) {
    const erro = await resposta.json().catch(() => ({})) as { error?: { message?: string } }
    throw new Error(erro.error?.message ?? 'Não foi possível concluir a operação.')
  }
  return resposta.json() as Promise<T>
}
const select = 'h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-foreground focus-visible:ring-2 focus-visible:ring-ring'
export default function TelaCategorias({ espaco }: { espaco: EspacoUsuario }) {
  const cliente = useQueryClient()
  const [mesEscolhido, setMes] = useState('')
  const [pagina, setPagina] = useState(0)
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoMovimento>('despesa')
  const [categoriaId, setCategoriaId] = useState('')
  const [valor, setValor] = useState('')
  const [dataEscolhida, setData] = useState('')
  const [aberto, setAberto] = useState(false)
  const [mensagem, setMensagem] = useState('')
  const chave = ['dinheiro', 'categorias', espaco.id]
  const chaveMovimentos = ['dinheiro', 'lancamentos', espaco.id]
  const categorias = useQuery({ queryKey: chave, queryFn: ({ signal }) => api<{ categorias: CategoriaDto[]; hoje: string }>('/api/categorias', 'GET', undefined, signal), retry: false })
  const hoje = categorias.data?.hoje ?? ''
  const mes = mesEscolhido || hoje.slice(0, 7)
  const data = dataEscolhida || hoje
  const movimentos = useQuery({ queryKey: [...chaveMovimentos, mes, pagina], queryFn: ({ signal }) => api<ListaMovimentosDto>(`/api/lancamentos?mes=${mes}&pagina=${pagina}`, 'GET', undefined, signal), retry: false, enabled: /^\d{4}-\d{2}$/.test(mes) })
  const mutacao = useMutation({
    mutationFn: ({ url, method, body }: { url: string; method: string; body?: unknown }) => api(url, method, body),
    onSuccess: async () => {
      setMensagem('Alteração salva.')
      await Promise.all([cliente.invalidateQueries({ queryKey: chave }), cliente.invalidateQueries({ queryKey: chaveMovimentos })])
    },
  })
  function criarCategoria(evento: FormEvent) {
    evento.preventDefault()
    setMensagem('')
    mutacao.mutate({ url: '/api/categorias', method: 'POST', body: { nome, tipo } }, { onSuccess: () => setNome('') })
  }
  function criarLancamento(evento: FormEvent) {
    evento.preventDefault()
    const valorCentavos = interpretarValorReaisParaCentavos(valor)
    if (valorCentavos === null || valorCentavos <= 0) { setMensagem('Informe um valor positivo.'); return }
    setMensagem('')
    mutacao.mutate({ url: '/api/lancamentos', method: 'POST', body: { categoriaId, valorCentavos, data } }, {
      onSuccess: () => { setMes(data.slice(0, 7)); setPagina(0); setValor(''); setAberto(false) },
    })
  }
  const lista = categorias.data?.categorias ?? []
  const erroCategorias = categorias.isError
  return <section className="flex min-w-0 flex-col gap-6">
    <h1 className="text-2xl font-semibold">Categorias e lançamentos</h1>
    {mensagem && <p role="status">{mensagem}</p>}
    {mutacao.isError && <p role="alert">{mutacao.error.message}</p>}
    <section aria-label="Categorias" className="flex min-w-0 flex-col gap-4">
      <h2 className="text-xl font-semibold">Categorias</h2>
      {categorias.isPending ? <p role="status">Carregando categorias...</p> : erroCategorias ? <div role="alert">Não foi possível carregar as categorias. <Button onClick={() => void categorias.refetch()}>Tentar de novo</Button></div> : <>
        {lista.length === 0 && <p>Nenhuma categoria cadastrada.</p>}
        {(['receita', 'despesa'] as const).map((grupo) => <section key={grupo} aria-label={grupo === 'receita' ? 'Receitas' : 'Despesas'}>
          <h3 className="font-semibold">{grupo === 'receita' ? 'Receitas' : 'Despesas'}</h3>
          <ul className="flex flex-col gap-2">{lista.filter((c) => c.tipo === grupo).map((c) => <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3">
            <span className="min-w-0 break-words">{c.nome}{!c.ativa && ' (desativada)'}</span>
            <div className="flex flex-wrap gap-2">
              {c.ativa ? <Button variant="outline" disabled={mutacao.isPending} aria-label={`Desativar ${c.nome}`} onClick={() => mutacao.mutate({ url: `/api/categorias/${c.id}`, method: 'PATCH', body: { ativa: false } })}>Desativar</Button> : <Button variant="outline" disabled={mutacao.isPending} aria-label={`Reativar ${c.nome}`} onClick={() => mutacao.mutate({ url: `/api/categorias/${c.id}`, method: 'PATCH', body: { ativa: true } })}>Reativar</Button>}
              {c.podeExcluir && <Button variant="outline" disabled={mutacao.isPending} aria-label={`Excluir ${c.nome}`} onClick={() => mutacao.mutate({ url: `/api/categorias/${c.id}`, method: 'DELETE' })}>Excluir</Button>}
            </div>
          </li>)}</ul>
        </section>)}
      </>}
      <form onSubmit={criarCategoria} className="flex min-w-0 flex-col gap-3 rounded-md border p-4" aria-label="Nova categoria">
        <h3 className="font-semibold">Nova categoria</h3>
        <Label htmlFor="categoria-nome">Nome</Label><Input id="categoria-nome" value={nome} maxLength={80} required onChange={(e) => setNome(e.target.value)} />
        <Label htmlFor="categoria-tipo">Tipo</Label><select id="categoria-tipo" className={select} value={tipo} onChange={(e) => setTipo(e.target.value as TipoMovimento)}><option value="receita">Receita</option><option value="despesa">Despesa</option></select>
        <Button disabled={mutacao.isPending || erroCategorias} type="submit">Criar categoria</Button>
      </form>
    </section>
    <section aria-label="Lançamentos" className="flex min-w-0 flex-col gap-3">
      <h2 className="text-xl font-semibold">Lançamentos do mês</h2>
      <Label htmlFor="movimentos-mes">Mês</Label><Input id="movimentos-mes" type="month" required value={mes} onChange={(e) => { if (e.target.value) { setMes(e.target.value); setPagina(0) } }} />
      <Button onClick={() => setAberto(!aberto)} aria-expanded={aberto}>+ Lançamento</Button>
      {aberto && <form onSubmit={criarLancamento} aria-label="Novo lançamento" className="flex min-w-0 flex-col gap-3 rounded-md border p-4">
        <Label htmlFor="movimento-valor">Valor (R$)</Label><Input id="movimento-valor" inputMode="decimal" required value={valor} onChange={(e) => setValor(e.target.value)} />
        <Label htmlFor="movimento-categoria">Categoria</Label>
        {categorias.isPending ? <p role="status">Carregando categorias...</p> : erroCategorias ? <p role="alert">Carregue as categorias para lançar.</p> : lista.some((c) => c.ativa) ? <select id="movimento-categoria" className={select} required value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)}><option value="">Escolha uma categoria</option>{(['receita', 'despesa'] as const).map((grupo) => <optgroup key={grupo} label={grupo === 'receita' ? 'Receitas' : 'Despesas'}>{lista.filter((c) => c.ativa && c.tipo === grupo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</optgroup>)}</select> : <p>Crie ou reative uma categoria para lançar.</p>}
        <Label htmlFor="movimento-data">Data</Label><Input id="movimento-data" type="date" required value={data} onChange={(e) => setData(e.target.value)} />
        <Button type="submit" disabled={mutacao.isPending || categorias.isPending || erroCategorias || !lista.some((c) => c.id === categoriaId && c.ativa)}>Salvar lançamento</Button>
      </form>}
      {categorias.isError && !mes ? <p role="alert">Carregue o calendário do espaço para listar os lançamentos.</p> : movimentos.isPending ? <p role="status">Carregando lançamentos...</p> : movimentos.isError ? <div role="alert">Não foi possível carregar os lançamentos. <Button onClick={() => void movimentos.refetch()}>Tentar de novo</Button></div> : <>
        {movimentos.data?.movimentos.length === 0 ? <p>Nenhum lançamento neste mês.</p> : <ul className="flex flex-col gap-2">{movimentos.data?.movimentos.map((m) => <li key={`${m.origem}:${m.id}`} className="min-w-0 break-words rounded-md border p-3">
          <p className="font-semibold">{m.categoriaNome}: {formatarMoedaCentavos(m.valorCentavos)}</p>
          <p>{m.tipo === 'despesa' ? 'Despesa' : 'Receita'} · {m.data.split('-').reverse().join('/')}{m.origem === 'recebimento' && ' · Recebimento'}</p>
          {m.descricao && <p>{m.descricao}</p>}
        </li>)}</ul>}
        <div className="flex flex-wrap gap-2">{pagina > 0 && <Button onClick={() => setPagina(pagina - 1)}>Anterior</Button>}{movimentos.data?.proximaPagina !== null && movimentos.data?.proximaPagina !== undefined && <Button onClick={() => setPagina(movimentos.data!.proximaPagina!)}>Próxima</Button>}</div>
      </>}
    </section>
  </section>
}
