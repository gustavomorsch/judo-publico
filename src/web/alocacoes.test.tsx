import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ALOCACOES_PIOR_CASO, NOME_EQUIPE_LIMITE } from '../../tests/fixtures/alocacoes.pior-caso'
import { AlocacoesGrupo, ListaAlocacoes } from './alocacoes'
afterEach(()=>vi.restoreAllMocks())
function montar(){return render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><AlocacoesGrupo espacoId="e" grupoId="g1" podeGerir/></QueryClientProvider>)}
it('pior caso: mostra titular com 200 caracteres, auxiliar curto, vazio e um sem texto inválido',()=>{
 const {rerender,container}=render(<ListaAlocacoes alocacoes={ALOCACOES_PIOR_CASO} hoje="2026-11-30"/>)
 expect(screen.getByText(`Titular: ${NOME_EQUIPE_LIMITE}`)).toBeVisible()
 expect(screen.getByText('Auxiliares: Lu')).toBeVisible()
 rerender(<ListaAlocacoes alocacoes={[]} hoje="2026-11-30"/>)
 expect(screen.getByText('Titular: Não definido')).toBeVisible()
 expect(screen.getByText('Auxiliares: Nenhum')).toBeVisible()
 rerender(<ListaAlocacoes alocacoes={ALOCACOES_PIOR_CASO.slice(0,1)} hoje="2026-11-30"/>)
 expect(container.textContent).not.toMatch(/undefined|null|NaN|Invalid Date/)
})
it('carregando, erro com tentar de novo, sucesso e período com fim exclusivo',async()=>{
 let resolver:(r:Response)=>void=()=>{}
 vi.spyOn(globalThis,'fetch').mockImplementationOnce(()=>new Promise(r=>{resolver=r})).mockResolvedValueOnce(new Response(JSON.stringify({alocacoes:[],hoje:'2026-11-30'})))
 montar()
 expect(screen.getByLabelText('Carregando alocações')).toBeVisible()
 resolver(new Response('{}',{status:500}))
 expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
 fireEvent.click(screen.getByRole('button',{name:'Tentar de novo'}))
 expect(await screen.findByText('Titular: Não definido')).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Definir equipe'}))
 expect(screen.getByLabelText('Primeiro dia sem acesso (opcional)')).toBeVisible()
})
it('salva a pessoa e o papel, mantém dados e mostra erro de negócio sem perder o formulário',async()=>{
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
  if(init?.method==='POST')return new Response(JSON.stringify({error:{message:'Já existe outro titular.'}}),{status:409})
  if(String(url)==='/api/equipe')return new Response(JSON.stringify({contratos:[{id:'c',pessoaId:'p1',nome:'Rodolfo',ativo:true}]}))
  return new Response(JSON.stringify({alocacoes:[],hoje:'2026-11-30'}))
 })
 montar();fireEvent.click(await screen.findByRole('button',{name:'Definir equipe'}))
 await screen.findByRole('option',{name:'Rodolfo'})
 fireEvent.change(screen.getByLabelText('Pessoa da equipe'),{target:{value:'p1'}})
 fireEvent.change(screen.getByLabelText('Início'),{target:{value:'2026-11-30'}})
 fireEvent.click(screen.getByRole('button',{name:'Salvar alocação'}))
 expect(await screen.findByRole('alert')).toHaveTextContent('Já existe outro titular.')
 expect(screen.getByLabelText('Início')).toHaveValue('2026-11-30')
 expect(fetch.mock.calls.find(([,i])=>i?.method==='POST')?.[1]?.body).toBe(JSON.stringify({pessoaId:'p1',grupoId:'g1',papel:'titular',inicioEm:'2026-11-30',fimEm:null}))
})
