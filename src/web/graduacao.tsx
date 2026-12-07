import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { EntradaLoteGraduacao, PreparacaoGraduacaoDto } from '@/lib/niveis'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

export async function requisitarGraduacao<T>(url: string, init?: RequestInit): Promise<T> {
  const resposta = await fetch(url, { credentials: 'same-origin', ...init })
  if (!resposta.ok) {
    let mensagem = 'Não foi possível concluir. Tente de novo.'
    try { mensagem = ((await resposta.json()) as { error?: { message?: string } }).error?.message ?? mensagem } catch { /* Mensagem padrão. */ }
    throw new Error(mensagem)
  }
  return await resposta.json() as T
}

export function FormularioGraduacao({ espaco, dados, grupoId, aoSalvar }: { espaco: EspacoUsuario; dados: PreparacaoGraduacaoDto; grupoId?: string; aoSalvar?: () => void }) {
  const { t } = useTermos(espaco)
  const queryClient = useQueryClient()
  const [selecionados, setSelecionados] = useState<Record<string, string>>({})
  const [data, setData] = useState(dados.hoje)
  const enviando = useRef(false)
  const erroRef = useRef<HTMLParagraphElement>(null)
  const gravar = useMutation({
    mutationFn: async () => {
      const entrada: EntradaLoteGraduacao = { grupoId, concedidaEm: data, itens: dados.candidatos.filter((c) => c.pessoaId in selecionados).map((c) => ({ pessoaId: c.pessoaId, nivelId: selecionados[c.pessoaId]!, progressaoAtualId: c.progressaoAtualId })) }
      return requisitarGraduacao<{ ids: string[] }>('/api/niveis/graduacoes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entrada) })
    },
    onSuccess: async () => {
      setSelecionados({})
      await queryClient.invalidateQueries({ queryKey: ['graduacao', espaco.id] })
      await queryClient.invalidateQueries({ queryKey: ['progressoes', espaco.id] })
      await queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id] })
      aoSalvar?.()
    },
    onError: () => { requestAnimationFrame(() => erroRef.current?.focus()) },
    onSettled: () => { enviando.current = false },
  })
  const quantidade = Object.keys(selecionados).length
  if (espaco.papel === 'equipe') return <p className="text-sm text-muted-foreground">O registro de graduações está disponível ao dono.</p>
  if (!dados.candidatos.length) return <p className="text-sm text-muted-foreground">Nenhum {t('cliente')} ativo neste grupo. Confira as matrículas.</p>
  if (!dados.niveis.length) return <p className="text-sm text-muted-foreground">Nenhum nível ativo. Confira a configuração do espaço.</p>
  return <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!enviando.current && quantidade > 0) { enviando.current = true; gravar.mutate() } }}>
    <p className="text-sm text-muted-foreground">O padrão é o próximo nível de cada pessoa. Selecione até 50 por vez.</p>
    <label className="flex min-w-0 flex-col gap-1">Data da graduação
      <input aria-label="Data da graduação" type="date" required max={dados.hoje} value={data} disabled={gravar.isPending} onChange={(e) => setData(e.target.value)} className="min-h-11 min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground" />
    </label>
    <ul aria-label="Pessoas para graduação" className="flex min-w-0 flex-col divide-y divide-border">
      {dados.candidatos.map((c) => <li key={c.pessoaId} className="flex min-w-0 flex-col gap-2 py-3 wrap-anywhere">
        <label className="flex min-w-0 items-center gap-3 py-2">
          <input type="checkbox" checked={c.pessoaId in selecionados} disabled={gravar.isPending || (!(c.pessoaId in selecionados) && quantidade >= 50)} onChange={(e) => { setSelecionados((s) => { const novo = { ...s }; if (e.target.checked) novo[c.pessoaId] = c.proximoNivelId ?? ''; else delete novo[c.pessoaId]; return novo }) }} />
          <span className="min-w-0 wrap-anywhere">{c.nome}</span>
        </label>
        <p className="text-sm text-muted-foreground">Atual: {c.atual?.nivel.nome ?? 'Sem registro'}</p>
        {c.pessoaId in selecionados ? <label className="flex min-w-0 flex-col gap-1">{t('nivel', { maiuscula: true })} para {c.nome}
          <select required aria-label={`${t('nivel', { maiuscula: true })} para ${c.nome}`} value={selecionados[c.pessoaId]} disabled={gravar.isPending} onChange={(e) => setSelecionados((s) => ({ ...s, [c.pessoaId]: e.target.value }))} className="min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground">
            <option value="">Escolha um nível</option>
            {dados.niveis.filter((n) => n.id !== c.atual?.nivel.id).map((n) => <option key={n.id} value={n.id}>{n.nome}</option>)}
          </select>
        </label> : null}
      </li>)}
    </ul>
    {gravar.isError ? <p ref={erroRef} tabIndex={-1} role="alert" className="text-sm text-destructive wrap-anywhere">{gravar.error.message}</p> : null}
    {gravar.isSuccess ? <p role="status" className="text-sm text-primary">Graduação registrada. Confira o histórico na ficha.</p> : null}
    <Button type="submit" className="min-h-11 h-auto whitespace-normal" disabled={gravar.isPending || quantidade === 0}>{gravar.isPending ? 'Registrando...' : `Registrar graduação (${quantidade.toLocaleString('pt-BR')})`}</Button>
  </form>
}

export function PrepararGraduacao({ espaco, pessoaId, grupoId }: { espaco: EspacoUsuario; pessoaId?: string; grupoId?: string }) {
  const [pagina, setPagina] = useState(0)
  const params = new URLSearchParams(pessoaId ? { pessoaId } : grupoId ? { grupoId } : {})
  params.set('pagina', String(pagina))
  const consulta = useQuery({ queryKey: ['graduacao', espaco.id, pessoaId ?? grupoId ?? 'inicio', pagina], queryFn: ({ signal }) => requisitarGraduacao<PreparacaoGraduacaoDto>(`/api/niveis/graduacoes?${params}`, { signal }), retry: false })
  if (consulta.isPending) return <div aria-busy="true" aria-label="Carregando graduação" className="h-24 w-full animate-pulse rounded bg-muted" />
  if (consulta.isError) return <div role="alert"><p>{consulta.error.message}</p><Button variant="outline" onClick={() => void consulta.refetch()}>Tentar de novo</Button></div>
  return <><FormularioGraduacao key={pagina} espaco={espaco} dados={consulta.data} grupoId={grupoId} /><div className="flex flex-wrap gap-2">{pagina > 0 ? <Button variant="outline" onClick={() => setPagina(pagina - 1)}>Página anterior</Button> : null}{consulta.data.proximaPagina !== null ? <Button variant="outline" onClick={() => setPagina(consulta.data.proximaPagina!)}>Próxima página</Button> : null}</div></>
}

export default function TelaGraduacao({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [grupoId, setGrupoId] = useState('')
  const consulta = useQuery({ queryKey: ['graduacao', espaco.id, 'inicio'], queryFn: ({ signal }) => requisitarGraduacao<PreparacaoGraduacaoDto>('/api/niveis/graduacoes', { signal }), retry: false })
  return <Card className="min-w-0"><CardContent className="flex min-w-0 flex-col gap-4 pt-6">
    <h1 className="min-w-0 text-2xl font-semibold wrap-anywhere">Registrar graduação</h1>
    {consulta.isPending ? <div aria-busy="true" aria-label="Carregando grupos" className="h-24 animate-pulse rounded bg-muted" /> : consulta.isError ? <div role="alert"><p>{consulta.error.message}</p><Button onClick={() => void consulta.refetch()}>Tentar de novo</Button></div> : !consulta.data.grupos.length ? <p>Nenhum {t('grupo')} disponível. Cadastre um grupo e suas matrículas.</p> : <>
      <label className="flex min-w-0 flex-col gap-1">{t('grupo', { maiuscula: true })}<select value={grupoId} onChange={(e) => setGrupoId(e.target.value)} className="min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-foreground"><option value="">Escolha um grupo</option>{consulta.data.grupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select></label>
      {grupoId ? <PrepararGraduacao key={grupoId} espaco={espaco} grupoId={grupoId} /> : <p className="text-sm text-muted-foreground">Escolha um grupo para selecionar as pessoas.</p>}
    </>}
  </CardContent></Card>
}
