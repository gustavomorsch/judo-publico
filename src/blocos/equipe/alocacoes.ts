import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { esquemaAlocacao, esquemaFimAlocacao, type AlocacaoDto } from '../../lib/alocacoes.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao } from '../../servidor/transacao.ts'
import { gerarId, registrarEvento } from '../nucleo/index.ts'
import type { ExecutorTransacaoEquipe, ResultadoServicoEquipe } from './servico.ts'

export async function listarAlocacoes(executar: ExecutorTransacaoEquipe, contexto: ContextoSessao) {
 return executar(contexto, async (tx) => {
  const res = await tx.execute<AlocacaoDto & Record<string, unknown>>(sql`
   select a.id::text, a.pessoa_id::text as "pessoaId", a.grupo_id::text as "grupoId", a.nome,
   a.grupo_nome as "grupoNome", a.papel, to_char(a.inicio_em,'YYYY-MM-DD') as "inicioEm",
   to_char(a.fim_em,'YYYY-MM-DD') as "fimEm"
   from privado.listar_alocacoes() a join public.espacos e on e.id=${contexto.espacoId}::uuid
   where privado.pode_acessar_grupo(a.grupo_id)`)
  const dia = await tx.execute<{ hoje: string }>(sql`select to_char(now() at time zone fuso,'YYYY-MM-DD') as hoje from public.espacos where id=${contexto.espacoId}::uuid`)
  return { alocacoes: res.rows, hoje: dia.rows[0]!.hoje }
 })
}
export async function salvarAlocacao(executar: ExecutorTransacaoEquipe, contexto: ContextoSessao,
 entrada: z.input<typeof esquemaAlocacao> | z.input<typeof esquemaFimAlocacao>, id?: string): Promise<ResultadoServicoEquipe<{ id: string }>> {
 if (contexto.papel === 'equipe') return { ok:false,status:403,code:'FORBIDDEN',message:'Você não tem permissão para esta ação.' }
 const v = id ? esquemaFimAlocacao.safeParse(entrada) : esquemaAlocacao.safeParse(entrada)
 if (!v.success) return { ok:false,status:400,code:'VALIDATION_FAILED',message:v.error.issues[0]!.message,details:Object.fromEntries(v.error.issues.map(i=>[i.path.join('.'),[i.message]])) }
 try {
  return await executar(contexto, async tx => {
   const novoId = id ?? gerarId()
   if (id) {
    const result = await tx.execute(sql`update public.alocacoes set fim_em=${v.data.fimEm}::date where espaco_id=${contexto.espacoId}::uuid and id=${id}::uuid returning id`)
    if (!result.rows.length) return {ok:false,status:404,code:'NOT_FOUND',message:'Alocação não encontrada.'} as const
   } else {
    const d=esquemaAlocacao.parse(entrada)
    await tx.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em,fim_em)
     values (${novoId}::uuid,${contexto.espacoId}::uuid,${d.pessoaId}::uuid,${d.grupoId}::uuid,${d.papel},${d.inicioEm}::date,${d.fimEm}::date)`)
   }
   await registrarEvento(tx,contexto,{tipo:id?'equipe.alocacao_encerrada':'equipe.alocacao_criada',pessoaId:null,alvoTipo:'alocacao',alvoId:novoId,dados:{alocacaoId:novoId}})
   return {ok:true,dados:{id:novoId}} as const
  })
 } catch (e) {
  const code=extrairCodigoErroBanco(e)
  if (['EQP01','EQP02','23514','23503','42501'].includes(code)) return {ok:false,status:code==='42501'?403:409,code:code==='42501'?'FORBIDDEN':'CONFLICT',message:code==='EQP02'?'Já existe uma alocação neste período para esta pessoa ou outro titular.':code==='EQP01'?'O contrato precisa cobrir todo o período da alocação.':'Verifique o cadastro e o período da alocação.'}
  throw e
 }
}
