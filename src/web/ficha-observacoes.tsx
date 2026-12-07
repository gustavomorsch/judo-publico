import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { flexaoGenero } from '@/lib/implantacao'
import {
  esquemaCriarObservacao,
  formatarDiaIsoBr,
  type EntradaObservacao,
  type PaginaObservacoesDto,
} from '@/lib/observacoes'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

class ErroObservacao extends Error {
  constructor(mensagem: string, readonly details?: Record<string, string[]>) { super(mensagem) }
}
async function chamarApi(url: string, init?: RequestInit) {
  const resposta = await fetch(url, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (!resposta.ok) {
    const corpo = await resposta.json().catch(() => ({})) as { error?: { message?: string; details?: Record<string, string[]> } }
    throw new ErroObservacao(corpo.error?.message ?? 'Não foi possível concluir. Tente de novo.', corpo.error?.details)
  }
  return resposta
}
function formatarMomento(iso: string, fuso: string) {
  const data = new Date(iso)
  return `${data.toLocaleDateString('pt-BR', { timeZone: fuso })} ${data.toLocaleTimeString('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit' })}`
}

export function SecaoObservacoes(props: { espaco: EspacoUsuario; pessoaId: string }) {
  return <Observacoes key={`${props.espaco.id}:${props.pessoaId}`} {...props} />
}
function Observacoes({ espaco, pessoaId }: { espaco: EspacoUsuario; pessoaId: string }) {
  const { t } = useTermos(espaco)
  const [pagina, setPagina] = useState(0)
  const [texto, setTexto] = useState('')
  const [saude, setSaude] = useState(false)
  const [erroTexto, setErroTexto] = useState('')
  const [mensagem, setMensagem] = useState('')
  const campo = useRef<HTMLTextAreaElement>(null)
  const enviando = useRef(false)
  const cliente = useQueryClient()
  const url = `/api/pessoas/${encodeURIComponent(pessoaId)}/observacoes`
  const consulta = useQuery({
    queryKey: ['observacoes', espaco.id, pessoaId, pagina],
    queryFn: async ({ signal }) => (await chamarApi(`${url}?pagina=${pagina}`, { signal })).json() as Promise<PaginaObservacoesDto>,
    retry: false, staleTime: 0, gcTime: 0,
    // Saúde é auditada a cada abertura/página, nunca por um refetch invisível ao voltar à aba.
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const salvar = useMutation({
    mutationFn: async (entrada: EntradaObservacao) => chamarApi(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entrada) }),
    onSuccess: async () => {
      setTexto(''); setSaude(false); setMensagem('Observação salva. Para corrigir, escreva outra observação.')
      if (pagina === 0) await consulta.refetch()
      else setPagina(0)
      await cliente.invalidateQueries({ queryKey: ['ficha', espaco.id, pessoaId] })
    },
    onError: (erro) => {
      if (erro instanceof ErroObservacao && erro.details?.texto?.[0]) setErroTexto(erro.details.texto[0])
      campo.current?.focus()
    },
    onSettled: () => { enviando.current = false },
  })
  const dados = consulta.data
  return (
    <Card className="min-w-0">
      <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
        <h2 className="text-lg font-semibold">Observações</h2>
        <form aria-label="Escrever observação" className="flex min-w-0 flex-col gap-3" onSubmit={(e) => {
          e.preventDefault()
          if (enviando.current) return
          setErroTexto(''); setMensagem(''); salvar.reset()
          const validado = esquemaCriarObservacao.safeParse({ texto, saude })
          if (!validado.success) { setErroTexto(validado.error.issues[0]?.message ?? 'Verifique o texto.'); campo.current?.focus(); return }
          enviando.current = true
          salvar.mutate(validado.data)
        }}>
          <label htmlFor="observacao-texto" className="text-sm font-medium">Observação</label>
          <textarea id="observacao-texto" ref={campo} value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={1000} rows={4} aria-invalid={Boolean(erroTexto)} aria-describedby={erroTexto ? 'observacao-erro observacao-ajuda' : 'observacao-ajuda'} className="w-full min-w-0 rounded-md border border-input bg-background p-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring" />
          <p id="observacao-ajuda" className="text-sm text-muted-foreground">Até 1.000 caracteres. Use o ditado do teclado se preferir. Depois de salvar, não é possível editar ou apagar.</p>
          {erroTexto ? <p id="observacao-erro" role="alert" className="text-sm text-destructive">{erroTexto}</p> : null}
          <label htmlFor="observacao-saude" className="flex min-h-11 items-center gap-2 text-sm"><input id="observacao-saude" type="checkbox" checked={saude} onChange={(e) => setSaude(e.target.checked)} />É sobre saúde</label>
          <p className="text-sm text-muted-foreground">Saúde tem acesso restrito. A equipe não pode reler, nem quando escreveu.</p>
          <div><Button type="submit" disabled={salvar.isPending} className="min-h-11">{salvar.isPending ? 'Salvando...' : 'Salvar observação'}</Button></div>
          {salvar.isError ? <p role="alert" className="text-sm text-destructive">{salvar.error instanceof ErroObservacao ? salvar.error.message : 'Não foi possível salvar. Tente de novo.'}</p> : null}
          {mensagem ? <p role="status" className="text-sm text-foreground">{mensagem}</p> : null}
        </form>
        {consulta.isPending ? <div aria-busy="true" aria-label="Carregando observações" className="h-24 animate-pulse rounded bg-muted" /> : consulta.isError ? (
          <div role="alert" className="flex flex-col items-start gap-2"><p>Não foi possível carregar as observações.</p><Button variant="outline" onClick={() => void consulta.refetch()}>Tentar de novo</Button></div>
        ) : dados ? <>
          {dados.restritas > 0 ? <p className="text-sm text-muted-foreground">{dados.restritas.toLocaleString('pt-BR')} {dados.restritas === 1 ? 'observação' : 'observações'} de saúde (acesso restrito)</p> : null}
          {dados.observacoes.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma observação disponível. Escreva a primeira.</p> : (
            <ol aria-label="Observações registradas" className="flex min-w-0 flex-col divide-y divide-border">
              {dados.observacoes.map((o) => <li key={o.id} className="flex min-w-0 flex-col items-start gap-2 py-3">
                {o.saude ? <span className="text-sm font-semibold text-foreground">Saúde (acesso restrito)</span> : null}
                <p className="max-w-full whitespace-pre-wrap text-base wrap-anywhere">{o.texto}</p>
                {o.compromisso ? (
                  <p className="max-w-full text-sm text-muted-foreground wrap-anywhere">
                    {flexaoGenero(t, 'compromisso', 'No', 'Na')} {t('compromisso')} de{' '}
                    {formatarDiaIsoBr(o.compromisso.dia)} {o.compromisso.horaInicio}
                  </p>
                ) : null}
                <p className="max-w-full text-sm text-muted-foreground wrap-anywhere">{o.autorNome} · {formatarMomento(o.criadoEm, dados.fuso)}</p>
                <Button type="button" variant="outline" className="min-h-11" disabled={salvar.isPending} onClick={() => { setTexto('Correção: '); setSaude(o.saude); setMensagem('Escreva a correção como uma nova observação. A anterior será preservada.'); campo.current?.focus() }}>Escrever correção</Button>
              </li>)}
            </ol>
          )}
          {dados.total > 0 ? <p className="text-sm text-muted-foreground">Mostrando {dados.observacoes.length.toLocaleString('pt-BR')} de {dados.total.toLocaleString('pt-BR')} {dados.total === 1 ? 'observação' : 'observações'}</p> : null}
          <div className="flex flex-wrap gap-2">
            {pagina > 0 ? <Button variant="outline" onClick={() => setPagina(pagina - 1)}>Anteriores</Button> : null}
            {dados.proximaPagina !== null ? <Button variant="outline" onClick={() => setPagina(dados.proximaPagina!)}>Próximas</Button> : null}
          </div>
        </> : null}
      </CardContent>
    </Card>
  )
}
