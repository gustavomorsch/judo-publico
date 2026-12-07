import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { alocacaoVigente, type AlocacaoDto } from '@/lib/alocacoes'
import type { RespostaListarEquipeDto } from '@/lib/equipe'
const formatarDataBr = (dia: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(new Date(`${dia}T12:00:00Z`))

export async function consultarAlocacoes(signal?: AbortSignal): Promise<{ alocacoes: AlocacaoDto[]; hoje: string }> {
 const r=await fetch('/api/equipe/alocacoes',{credentials:'same-origin',signal})
 if(!r.ok) throw new Error('Não foi possível carregar as alocações.')
 const d=await r.json() as {alocacoes?:AlocacaoDto[];hoje?:string}
 if(!Array.isArray(d.alocacoes)||typeof d.hoje!=='string')throw new Error('Não foi possível carregar as alocações.')
 return {alocacoes:d.alocacoes,hoje:d.hoje}
}
async function gravar(dados: unknown, id?:string) {
 const r=await fetch(id?`/api/equipe/alocacoes/${id}`:'/api/equipe/alocacoes',{method:id?'PATCH':'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(dados)})
 if(!r.ok) { const d=await r.json() as {error?:{message?:string}}; throw new Error(d.error?.message??'Não foi possível salvar.') }
}
export function ListaAlocacoes({ alocacoes, hoje }: { alocacoes: AlocacaoDto[]; hoje:string }) {
 const atuais=alocacoes.filter(a=>alocacaoVigente(a,hoje))
 return <div className="min-w-0 text-sm wrap-anywhere">
 <p>Titular: {atuais.filter(a=>a.papel==='titular').map(a=>a.nome).join(', ')||'Não definido'}</p>
 <p>Auxiliares: {atuais.filter(a=>a.papel==='auxiliar').map(a=>a.nome).join(', ')||'Nenhum'}</p>
 </div>
}
export function AlocacoesGrupo({ espacoId, grupoId, podeGerir }: {espacoId:string;grupoId:string;podeGerir:boolean}) {
 const id=useId(), qc=useQueryClient(), erroRef=useRef<HTMLParagraphElement>(null)
 const [aberto,setAberto]=useState(false), [pessoaId,setPessoaId]=useState(''), [papel,setPapel]=useState('titular'), [inicioEm,setInicio]=useState(''), [fimEm,setFim]=useState('')
 const [mensagem,setMensagem]=useState('')
 const q=useQuery({queryKey:['alocacoes',espacoId],queryFn:({signal})=>consultarAlocacoes(signal),retry:false})
 const equipe=useQuery({queryKey:['equipe',espacoId,'alocar'],enabled:aberto&&podeGerir,queryFn:async({signal})=>{
  const r=await fetch('/api/equipe',{credentials:'same-origin',signal});if(!r.ok)throw new Error('Não foi possível carregar a equipe.');return r.json() as Promise<RespostaListarEquipeDto>
 },retry:false})
 const salvar=useMutation({mutationFn:({dados,id:alocacaoId}:{dados:unknown;id?:string})=>gravar(dados,alocacaoId),onSuccess:async()=>{await qc.invalidateQueries({queryKey:['alocacoes',espacoId]});setMensagem('Alocação salva.');setAberto(false)}})
 useEffect(()=>{if(salvar.isError)erroRef.current?.focus()},[salvar.isError])
 function enviar(e:FormEvent<HTMLFormElement>){e.preventDefault();setMensagem('');salvar.mutate({dados:{pessoaId,grupoId,papel,inicioEm,fimEm:fimEm||null}})}
 if(q.isPending)return <div aria-busy="true" aria-label="Carregando alocações" className="h-12 animate-pulse rounded bg-muted" />
 if(q.isError)return <div role="alert"><p>Não foi possível carregar as alocações.</p><Button className="min-w-0 max-w-full whitespace-normal" variant="outline" onClick={()=>void q.refetch()}>Tentar de novo</Button></div>
 const lista=q.data.alocacoes.filter(a=>a.grupoId===grupoId)
 return <div className="flex min-w-0 flex-col gap-2 wrap-anywhere">
 <ListaAlocacoes alocacoes={lista} hoje={q.data.hoje}/>
 {mensagem&&<p role="status">{mensagem}</p>}
 {podeGerir&&<Button variant="outline" className="min-h-11 min-w-0 max-w-full self-start whitespace-normal" onClick={()=>setAberto(!aberto)}>Definir equipe</Button>}
 {aberto&&<form aria-label="Alocar equipe" onSubmit={enviar} className="flex min-w-0 flex-col gap-2 wrap-anywhere">
 {equipe.isPending?<p aria-busy="true">Carregando equipe...</p>:equipe.isError?<div role="alert"><p>Não foi possível carregar a equipe.</p><Button className="min-w-0 max-w-full whitespace-normal" type="button" onClick={()=>void equipe.refetch()}>Tentar de novo</Button></div>:<>
 <Label htmlFor={`${id}-pessoa`}>Pessoa da equipe</Label>
 <select id={`${id}-pessoa`} required value={pessoaId} onChange={e=>setPessoaId(e.target.value)} className="min-h-11 w-full min-w-0 rounded border bg-background p-2">
 <option value="">Escolha</option>{equipe.data?.contratos.filter(c=>c.ativo).map(c=><option key={c.id} value={c.pessoaId}>{c.nome}</option>)}
 </select>
 {!equipe.data?.contratos.some(c=>c.ativo)&&<p>Cadastre uma pessoa na equipe antes de alocar.</p>}
 </>}
 <Label htmlFor={`${id}-papel`}>Papel</Label><select id={`${id}-papel`} value={papel} onChange={e=>setPapel(e.target.value)} className="min-h-11 w-full rounded border bg-background p-2"><option value="titular">Titular</option><option value="auxiliar">Auxiliar</option></select>
 <Label htmlFor={`${id}-inicio`}>Início</Label><Input id={`${id}-inicio`} required type="date" value={inicioEm} onChange={e=>setInicio(e.target.value)}/>
 <Label htmlFor={`${id}-fim`}>Primeiro dia sem acesso (opcional)</Label><Input id={`${id}-fim`} type="date" value={fimEm} onChange={e=>setFim(e.target.value)}/>
 <Button className="min-w-0 max-w-full whitespace-normal" type="submit" disabled={salvar.isPending||!pessoaId||!inicioEm}>{salvar.isPending?'Salvando...':'Salvar alocação'}</Button>
 <Button className="min-w-0 max-w-full whitespace-normal" type="button" variant="outline" onClick={()=>setAberto(false)}>Cancelar</Button>
 </form>}
 {podeGerir&&lista.length>0&&<details className="min-w-0"><summary className="min-h-11 cursor-pointer">Períodos e encerramento</summary><ul className="flex min-w-0 flex-col gap-2 wrap-anywhere">{lista.map(a=><li key={a.id} className="wrap-anywhere">
 <p>{a.nome} ({a.papel==='titular'?'Titular':'Auxiliar'}): {formatarDataBr(a.inicioEm)}{a.fimEm?` até ${formatarDataBr(a.fimEm)} (fim exclusivo)`:' sem fim definido'}</p>
 {!a.fimEm&&<form onSubmit={e=>{e.preventDefault();const d=new FormData(e.currentTarget);salvar.mutate({id:a.id,dados:{fimEm:d.get('fimEm')}})}} className="flex min-w-0 flex-col gap-2 wrap-anywhere">
 <Label htmlFor={`${id}-${a.id}`}>Primeiro dia sem acesso de {a.nome}</Label><Input id={`${id}-${a.id}`} name="fimEm" type="date" min={a.inicioEm} required/>
 <Button className="min-w-0 max-w-full whitespace-normal" type="submit" variant="outline" disabled={salvar.isPending}>Encerrar alocação</Button></form>}
 </li>)}</ul></details>}
 {salvar.isError&&<p ref={erroRef} tabIndex={-1} role="alert" className="text-destructive">{salvar.error.message}</p>}
 </div>
}
export function GruposDaPessoaEquipe({espacoId,pessoaId,termo}:{espacoId:string;pessoaId:string;termo:string}) {
 const q=useQuery({queryKey:['alocacoes',espacoId],queryFn:({signal})=>consultarAlocacoes(signal),retry:false})
 if(q.isPending)return <p aria-busy="true">Carregando alocações...</p>
 if(q.isError)return <div role="alert"><p>Não foi possível carregar as alocações.</p><Button className="min-w-0 max-w-full whitespace-normal" onClick={()=>void q.refetch()}>Tentar de novo</Button></div>
 const lista=q.data.alocacoes.filter(a=>a.pessoaId===pessoaId&&alocacaoVigente(a,q.data.hoje))
 return <div className="min-w-0 text-sm wrap-anywhere"><p className="font-medium">{termo}</p>{lista.length?<ul>{lista.map(a=><li key={a.id}>{a.grupoNome}: {a.papel==='titular'?'Titular':'Auxiliar'}</li>)}</ul>:<p>Sem alocações vigentes. Defina a equipe na lista de {termo.toLocaleLowerCase('pt-BR')}.</p>}</div>
}
