import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatarDataHoraLocalBr } from '@/lib/automacoes'
import { esquemaPeriodoAutomacoes, type RegistroAutomacoesDto } from '@/lib/registro-automacoes'
import { ErroApiAuth, ErroSemRede } from './autenticacao'
import type { EspacoUsuario } from './espacos-api'
import { limparContextoLocal } from './fila/banco'

async function consultarRegistro(query: Record<string, string>, signal?: AbortSignal): Promise<RegistroAutomacoesDto> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/automacoes/registro?${new URLSearchParams(query)}`, {
      credentials: 'same-origin', headers: { Accept: 'application/json' }, signal,
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new ErroSemRede()
  }
  if (resposta.status === 401) await limparContextoLocal()
  if (!resposta.ok) throw new ErroApiAuth(resposta.status, resposta.status === 403 ? 'FORBIDDEN' : 'SERVICO_INDISPONIVEL',
    [401, 403].includes(resposta.status) ? 'Você não tem acesso a esta tela.' : 'Não foi possível carregar o registro de automações.')
  return await resposta.json() as RegistroAutomacoesDto
}

export default function TelaRegistroAutomacoes({ espaco }: { espaco: EspacoUsuario }) {
  const [filtros, definirFiltros] = useState<Record<string, string>>({})
  const [pagina, definirPagina] = useState(0)
  const [erroFiltro, definirErroFiltro] = useState('')
  const consulta = useQuery({
    queryKey: ['automacoes-registro', espaco.id, filtros, pagina],
    queryFn: ({ signal }) => consultarRegistro({ ...filtros, pagina: String(pagina) }, signal),
    retry: false, networkMode: 'always',
  })
  const aplicar = (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault()
    const campos = new FormData(evento.currentTarget)
    const periodo = esquemaPeriodoAutomacoes.safeParse({ inicio: campos.get('inicio'), fim: campos.get('fim') })
    if (!periodo.success) { definirErroFiltro('Escolha um período válido de até 366 dias.'); return }
    definirErroFiltro('')
    const receita = String(campos.get('receita') ?? '')
    definirFiltros({ ...periodo.data, ...(receita ? { receita } : {}) })
    definirPagina(0)
  }
  const dados = consulta.isError ? undefined : consulta.data
  return <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
    <Link to="/configuracoes/automacoes" className="inline-flex min-h-11 items-center text-primary underline">Voltar às automações</Link>
    <h1 className="text-2xl font-semibold">Registro de automações</h1>
    <p className="text-sm text-muted-foreground">O que as receitas fizeram em {espaco.nome}. No envio assistido, o envio é confirmado pelo dono.</p>
    {consulta.isPending ? <Card aria-busy="true" aria-label="Carregando registro"><CardContent className="flex flex-col gap-3 pt-6">
      <div className="h-6 w-40 max-w-full animate-pulse rounded bg-muted" /><div className="h-32 animate-pulse rounded bg-muted" />
    </CardContent></Card> : consulta.isError ? <Card><CardContent role="alert" className="flex flex-col gap-3 pt-6">
      <p>{consulta.error instanceof ErroSemRede ? 'Sem conexão para consultar o registro.' : consulta.error.message}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>Tentar de novo</Button>
    </CardContent></Card> : dados && <>
      <form key={JSON.stringify(filtros)} onSubmit={aplicar} aria-label="Filtros do registro" className="flex min-w-0 flex-col gap-3" noValidate>
        <div className="flex min-w-0 flex-col gap-1"><Label htmlFor="receita-registro">Receita</Label>
          <select id="receita-registro" name="receita" defaultValue={filtros.receita ?? ''} className="min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground">
            <option value="">Todas as receitas</option>
            {dados.receitas.map((item) => <option key={item.chave} value={item.chave}>{item.nome}</option>)}
          </select>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1"><Label htmlFor="inicio-registro">De</Label><Input className="min-h-11 min-w-0 max-w-full" id="inicio-registro" name="inicio" type="date" defaultValue={dados.periodo.inicio} /></div>
          <div className="flex min-w-0 flex-col gap-1"><Label htmlFor="fim-registro">Até</Label><Input className="min-h-11 min-w-0 max-w-full" id="fim-registro" name="fim" type="date" defaultValue={dados.periodo.fim} /></div>
        </div>
        <p className="text-xs text-muted-foreground">Até 366 dias. Datas no fuso {dados.fuso}. A data é a conclusão da execução, ou a criação enquanto ela está pendente.</p>
        {erroFiltro && <p role="alert" className="text-sm text-destructive">{erroFiltro}</p>}
        <Button type="submit" className="min-h-11">Filtrar registro</Button>
      </form>
      {dados.execucoes.length === 0 ? <Card><CardContent className="flex flex-col gap-2 pt-6">
        <h2 className="font-semibold">Nenhuma execução neste período</h2>
        <p className="text-sm text-muted-foreground">Confira nas automações se há receitas disponíveis e ligadas. As execuções aparecerão aqui quando elas rodarem. Se você já tem registros, ajuste a receita ou o período.</p>
      </CardContent></Card> : <ul aria-label="Execuções das automações" className="flex min-w-0 flex-col gap-3">
        {dados.execucoes.map((item) => <li key={item.id} className="min-w-0"><Card><CardContent className="flex min-w-0 flex-col gap-2 pt-6">
          <h2 className="font-semibold">{item.receita}</h2>
          <p><span className="text-muted-foreground">Destinatário: </span><span>{item.destinatario ?? (item.situacaoDestinatario === 'dados_removidos' ? 'Dados removidos' : 'Destinatário não informado')}</span></p>
          <time dateTime={item.data}>{formatarDataHoraLocalBr(item.data, dados.fuso)}</time>
          <p>{item.resultado}</p>
        </CardContent></Card></li>)}
      </ul>}
      <nav aria-label="Páginas do registro" className="flex min-w-0 flex-wrap items-center gap-3">
        <Button type="button" variant="outline" className="min-h-11" disabled={pagina === 0} onClick={() => definirPagina(pagina - 1)}>Anterior</Button>
        <span>Página {pagina + 1}</span>
        <Button type="button" variant="outline" className="min-h-11" disabled={dados.proximaPagina === null} onClick={() => definirPagina(dados.proximaPagina!)}>Próxima</Button>
      </nav>
      <p className="text-xs text-muted-foreground">Até 20 execuções por página. Exclusões de dados do titular podem reduzir os registros e as contagens de períodos anteriores.</p>
    </>}
  </div>
}
