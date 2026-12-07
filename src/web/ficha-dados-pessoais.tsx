import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { gerarCsvTitular, ROTULOS_CONTAGENS_TITULAR, type ExportacaoTitular, type PaginaPedidosTitular, type PreviaTitular } from '@/lib/dados-titular'
import { limparCacheDeEspacos, type EspacoUsuario } from './espacos-api'

async function chamarApi<T>(url: string, init?: RequestInit): Promise<T> {
  const resposta = await fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (!resposta.ok) {
    const corpo = await resposta.json().catch(() => ({})) as { error?: { message?: string } }
    throw new Error(corpo.error?.message ?? 'Não foi possível concluir. Tente de novo.')
  }
  return resposta.json() as Promise<T>
}

function baixar(dados: ExportacaoTitular, formato: 'json' | 'csv') {
  const conteudo = formato === 'json' ? JSON.stringify(dados, null, 2) : gerarCsvTitular(dados)
  const url = URL.createObjectURL(new Blob([conteudo], { type: formato === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `dados-pessoais-${dados.pedidoId}.${formato}`
  link.click()
  // O navegador já recebeu o clique e a URL não deve sobreviver à operação.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function SecaoDadosPessoais(props: { espaco: EspacoUsuario; pessoaId: string }) {
  if (props.espaco.papel !== 'dono') return null
  return <DadosPessoais key={`${props.espaco.id}:${props.pessoaId}`} {...props} />
}
function DadosPessoais({ espaco, pessoaId }: { espaco: EspacoUsuario; pessoaId: string }) {
  const [aberto, setAberto] = useState(false)
  const [nome, setNome] = useState('')
  const [pagina, setPagina] = useState<number | null>(null)
  const [exportacao, setExportacao] = useState<ExportacaoTitular | null>(null)
  const [apagado, setApagado] = useState(false)
  const enviando = useRef(false)
  const campo = useRef<HTMLInputElement>(null)
  const cliente = useQueryClient()
  const navegar = useNavigate()
  const url = `/api/dados-titular/${encodeURIComponent(pessoaId)}`
  const previa = useQuery({
    queryKey: ['dados-titular', espaco.id, pessoaId], enabled: aberto && !apagado,
    queryFn: ({ signal }) => chamarApi<PreviaTitular>(url, { signal }),
    retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false,
  })
  const pedidos = useQuery({
    queryKey: ['pedidos-titular', espaco.id, pagina], enabled: pagina !== null && !apagado,
    queryFn: ({ signal }) => chamarApi<PaginaPedidosTitular>(`/api/dados-titular/pedidos?pagina=${pagina ?? 0}`, { signal }), retry: false,
  })
  const exportar = useMutation({
    mutationFn: () => chamarApi<ExportacaoTitular>(`${url}/exportar`, { method: 'POST' }),
    onSuccess: (dados) => {
      setExportacao(dados)
      baixar(dados, 'json')
      void cliente.invalidateQueries({ queryKey: ['pedidos-titular', espaco.id] })
    },
  })
  const apagar = useMutation({
    mutationFn: () => chamarApi<{ pedidoId: string }>(`${url}/apagar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome }) }),
    onSuccess: async () => {
      setApagado(true)
      setExportacao(null)
      await limparCacheDeEspacos(cliente)
      await navegar({ to: '/clientes' })
    },
    onError: () => { campo.current?.focus(); void previa.refetch() },
  })
  const ocupada = exportar.isPending || apagar.isPending
  async function executar(acao: () => Promise<unknown>) {
    if (enviando.current) return
    enviando.current = true
    try { await acao() } catch { /* Erro exibido pela mutação, preservando a confirmação. */ } finally { enviando.current = false }
  }
  if (apagado) return <p role="status">Dados pessoais apagados.</p>
  return <Card className="min-w-0">
    <CardContent className="flex min-w-0 flex-col gap-3 pt-6 wrap-anywhere">
      <h2 className="text-lg font-semibold">Dados pessoais</h2>
      <p className="text-sm text-muted-foreground">Exporte ou apague os dados deste cadastro a pedido do titular.</p>
      {!aberto ? <div><Button variant="outline" onClick={() => setAberto(true)}>Gerenciar dados pessoais</Button></div> : <>
        {previa.isPending ? <div aria-busy="true" aria-label="Carregando dados pessoais" className="h-24 animate-pulse rounded bg-muted" /> : previa.isError ? <div role="alert">
          <p>{previa.error.message}</p><Button variant="outline" onClick={() => void previa.refetch()}>Tentar de novo</Button>
        </div> : <>
          <h3 className="font-semibold">{previa.data.nome}</h3>
          <p className="text-sm">A exclusão remove os registros abaixo, inclusive dos blocos desligados. Os eventos ficam sem os dados da pessoa.</p>
          <ul aria-label="Registros afetados" className="flex flex-col gap-1 text-sm">
            {Object.entries(previa.data.contagens).filter(([, total]) => total > 0).map(([tipo, total]) => <li key={tipo}>
              {ROTULOS_CONTAGENS_TITULAR[tipo] ?? tipo}: {total.toLocaleString('pt-BR')}
            </li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button disabled={ocupada} onClick={() => void executar(() => exportar.mutateAsync())}>{exportar.isPending ? 'Exportando...' : 'Exportar'}</Button>
            {exportacao ? <Button variant="outline" disabled={ocupada} onClick={() => baixar(exportacao, 'csv')}>Baixar CSV</Button> : null}
          </div>
          {exportacao ? <p role="status" className="text-sm">Exportação registrada. O JSON foi baixado; o CSV também está disponível.</p> : null}
          {exportar.isError ? <p role="alert" className="text-destructive">{exportar.error.message}</p> : null}
          {previa.data.impedimento ? <p role="alert" className="text-sm">{previa.data.impedimento}</p> : null}
          <p id="aviso-apagar-titular" className="text-sm text-destructive">Esta ação é definitiva. Digite o nome completo mostrado acima para apagar.</p>
          <label htmlFor="confirmar-nome-titular" className="text-sm font-medium">Nome para confirmar a exclusão</label>
          <input ref={campo} id="confirmar-nome-titular" value={nome} maxLength={200} disabled={ocupada} onChange={(e) => setNome(e.target.value)}
            aria-describedby="aviso-apagar-titular" aria-invalid={apagar.isError}
            className="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring" />
          <div><Button variant="outline" className="border-destructive text-destructive" disabled={ocupada || nome !== previa.data.nome || !!previa.data.impedimento}
            onClick={() => void executar(() => apagar.mutateAsync())}>{apagar.isPending ? 'Apagando...' : 'Apagar dados pessoais'}</Button></div>
          {apagar.isError ? <p role="alert" className="text-destructive">{apagar.error.message}</p> : null}
        </>}
        <div><Button variant="ghost" disabled={ocupada} onClick={() => setPagina(pagina === null ? 0 : null)}>{pagina === null ? 'Ver registro de pedidos' : 'Ocultar registro de pedidos'}</Button></div>
        {pagina !== null ? <section aria-label="Registro de pedidos" className="flex min-w-0 flex-col gap-2">
          <h3 className="font-semibold">Registro de pedidos do espaço</h3>
          {pedidos.isPending ? <div aria-busy="true" className="h-16 animate-pulse rounded bg-muted" /> : pedidos.isError ? <div role="alert"><p>{pedidos.error.message}</p><Button variant="outline" onClick={() => void pedidos.refetch()}>Tentar carregar pedidos de novo</Button></div> : <>
            {pedidos.data.pedidos.length === 0 ? <p className="text-sm">Nenhum pedido registrado. Use Exportar para registrar uma exportação.</p> : <ul className="flex min-w-0 flex-col gap-2 text-sm">{pedidos.data.pedidos.map((pedido) => <li key={pedido.id} className="wrap-anywhere">
              {pedido.tipo === 'exportacao' ? 'Exportação' : 'Exclusão'}: {new Intl.DateTimeFormat('pt-BR', { timeZone: pedidos.data.fuso, dateStyle: 'short', timeStyle: 'short' }).format(new Date(pedido.feitoEm))}, por {pedido.autor}
            </li>)}</ul>}
            <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={pagina === 0} onClick={() => setPagina(Math.max(0, pagina - 1))}>Anteriores</Button><Button variant="outline" disabled={pedidos.data.proximaPagina === null} onClick={() => setPagina(pedidos.data.proximaPagina)}>Próximos</Button></div>
          </>}
        </section> : null}
      </>}
    </CardContent>
  </Card>
}
