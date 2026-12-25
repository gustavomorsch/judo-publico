import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { esquemaAlocacao, esquemaFimAlocacao, type AlocacaoDto } from '../../lib/alocacoes.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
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

export interface AlocacaoPeriodoGrupoBanco {
  grupoId: string
  papel: 'titular' | 'auxiliar'
  inicioEm: string
  fimEm: string | null
}

const PADRAO_UUID_ALOCACAO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_DATA_ISO_ALOCACAO = /^\d{4}-\d{2}-\d{2}$/

/**
 * Lista os períodos de alocação (titular ou auxiliar) de uma pessoa no espaço ativo
 * que intersectam o intervalo de datas [diaInicio, diaFim], sob RLS da transação atual.
 *
 * A transação precisa enxergar public.alocacoes: hoje funciona para papéis dono e rahz
 * (app_sistema só terá leitura após a liberação prevista no ATD.3). Para sessão com papel
 * equipe, a política RLS alocacoes_select consulta public.contratos_equipe (restrita a
 * dono e rahz), fazendo esta consulta devolver lista vazia.
 */
export async function listarAlocacoesPessoaNoPeriodoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  intervalo: { diaInicio: string; diaFim: string },
): Promise<AlocacaoPeriodoGrupoBanco[]> {
  if (!PADRAO_UUID_ALOCACAO.test(espacoId)) {
    throw new Error('Identificador de espaço inválido.')
  }
  if (!PADRAO_UUID_ALOCACAO.test(pessoaId)) {
    throw new Error('Identificador de pessoa inválido.')
  }
  if (
    !PADRAO_DATA_ISO_ALOCACAO.test(intervalo.diaInicio) ||
    !PADRAO_DATA_ISO_ALOCACAO.test(intervalo.diaFim)
  ) {
    throw new Error('Intervalo de datas inválido.')
  }

  const res = await tx.execute<AlocacaoPeriodoGrupoBanco & Record<string, unknown>>(sql`
    select
      a.grupo_id::text as "grupoId",
      a.papel,
      to_char(a.inicio_em, 'YYYY-MM-DD') as "inicioEm",
      to_char(a.fim_em, 'YYYY-MM-DD') as "fimEm"
    from public.alocacoes a
    where a.espaco_id = ${espacoId}::uuid
      and a.pessoa_id = ${pessoaId}::uuid
      and a.inicio_em <= ${intervalo.diaFim}::date
      and (a.fim_em is null or (a.fim_em > ${intervalo.diaInicio}::date and a.fim_em > a.inicio_em))
  `)
  return res.rows.map((linha) => ({
    grupoId: linha.grupoId,
    papel: linha.papel,
    inicioEm: linha.inicioEm,
    fimEm: linha.fimEm,
  }))
}
