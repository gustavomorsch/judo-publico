import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { HistoricoGraduacaoDto, NivelDto } from '@/lib/niveis'
import type { EspacoUsuario } from './espacos-api'
import { PrepararGraduacao, requisitarGraduacao } from './graduacao'
import { useTermos } from './use-termos'

// A cor do catálogo nunca entra como CSS livre. O tema controla a representação visual.
export function MarcaNivel({ nivel }: { nivel: NivelDto }) {
  const classes: Record<string, string> = { '#f5f5f5': 'bg-background', '#9e9e9e': 'bg-muted', '#1e40af': 'bg-primary', '#facc15': 'bg-warning', '#f97316': 'bg-warning', '#16a34a': 'bg-success', '#7e22ce': 'bg-accent', '#78350f': 'bg-muted', '#111111': 'bg-foreground', '#ffffff': 'bg-background', '#ffff00': 'bg-warning', '#ffa500': 'bg-warning', '#008000': 'bg-success', '#0000ff': 'bg-primary', '#800080': 'bg-accent', '#a52a2a': 'bg-muted', '#000000': 'bg-foreground' }
  return <span className="inline-flex min-w-0 max-w-full items-start gap-2"><span aria-hidden="true" className={`mt-1 h-4 w-4 shrink-0 rounded border border-border ${classes[nivel.cor?.toLowerCase() ?? ''] ?? 'bg-secondary'}`} /><span className="min-w-0 wrap-anywhere">{nivel.nome}</span></span>
}
const formatarData = (data: string) => data.split('-').reverse().join('/')
export function SecaoNiveis({ espaco, pessoaId }: { espaco: EspacoUsuario; pessoaId: string }) {
  const { t } = useTermos(espaco)
  const [pagina, setPagina] = useState(0)
  const [registrar, setRegistrar] = useState(false)
  const queryClient = useQueryClient()
  const consulta = useQuery({ queryKey: ['progressoes', espaco.id, pessoaId, pagina], queryFn: ({ signal }) => requisitarGraduacao<HistoricoGraduacaoDto>(`/api/niveis/pessoas/${encodeURIComponent(pessoaId)}/progressoes?pagina=${pagina}`, { signal }), retry: false })
  const desfazer = useMutation({ mutationFn: (id: string) => requisitarGraduacao(`/api/niveis/progressoes/${encodeURIComponent(id)}/desfazer`, { method: 'POST' }), onSuccess: async () => {
    await queryClient.invalidateQueries({ queryKey: ['progressoes', espaco.id, pessoaId] })
    await queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id, pessoaId] })
    await queryClient.invalidateQueries({ queryKey: ['graduacao', espaco.id] })
  } })
  return <Card className="min-w-0"><CardContent className="flex min-w-0 flex-col gap-3 pt-6">
    <h2 className="text-lg font-semibold">{t('nivel', { maiuscula: true })}</h2>
    {consulta.isPending ? <div aria-busy="true" aria-label="Carregando histórico de níveis" className="h-24 animate-pulse rounded bg-muted" /> : consulta.isError ? <div role="alert"><p>{consulta.error.message}</p><Button variant="outline" onClick={() => void consulta.refetch()}>Tentar de novo</Button></div> : <>
      {consulta.data.atual ? <div className="flex min-w-0 flex-col gap-1"><MarcaNivel nivel={consulta.data.atual.nivel} /><p className="text-sm text-muted-foreground">desde {consulta.data.atual.concedidaEm.slice(0, 7).split('-').reverse().join('/')} ({consulta.data.atual.meses.toLocaleString('pt-BR')} {consulta.data.atual.meses === 1 ? 'mês' : 'meses'})</p></div> : <p className="text-sm text-muted-foreground">Nenhum nível registrado. Registre a primeira graduação.</p>}
      <ol aria-label="Histórico de graduações" className="flex min-w-0 flex-col divide-y divide-border">
        {consulta.data.historico.map((p) => <li key={p.id} className="flex min-w-0 flex-col gap-2 py-3 wrap-anywhere"><MarcaNivel nivel={p.nivel} /><span className="text-sm text-muted-foreground">{formatarData(p.concedidaEm)}{p.origem === 'correcao' ? ' · Correção' : ''}</span>{p.podeDesfazer ? <Button type="button" variant="outline" disabled={desfazer.isPending} onClick={() => desfazer.mutate(p.id)} className="min-h-11 h-auto whitespace-normal">{desfazer.isPending ? 'Desfazendo...' : 'Desfazer graduação de hoje'}</Button> : null}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">{pagina > 0 ? <Button variant="outline" onClick={() => setPagina(pagina - 1)}>Anteriores</Button> : null}{consulta.data.proximaPagina !== null ? <Button variant="outline" onClick={() => setPagina(consulta.data.proximaPagina!)}>Mais antigas</Button> : null}</div>
    </>}
    {desfazer.isError ? <p role="alert" className="text-sm text-destructive">{desfazer.error.message}</p> : null}
    {desfazer.isSuccess ? <p role="status">Graduação desfeita. A correção foi registrada no histórico.</p> : null}
    {espaco.papel !== 'equipe' ? <Button type="button" variant="outline" className="min-h-11" onClick={() => setRegistrar(!registrar)}>{registrar ? 'Fechar registro de graduação' : 'Registrar graduação individual'}</Button> : null}
    {registrar ? <PrepararGraduacao espaco={espaco} pessoaId={pessoaId} /> : null}
  </CardContent></Card>
}
