import { gravarPresencaFila } from '../../src/blocos/presenca/index.ts'
import { sql } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { DEMO_IDS as D, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { listarAlocacoes, salvarAlocacao } from '../../src/blocos/equipe/index.ts'
import { criar, obter } from '../../src/blocos/pessoas/index.ts'
import { listarObservacoes } from '../../src/blocos/pessoas/index.ts'
import { montarFicha } from '../../src/encaixes/ficha.ts'
import { cancelarCompromisso, criarCompromissoExtra, remarcarCompromisso, ENCAIXES_AGENDA } from '../../src/blocos/agenda/index.ts'
import { criarTradutorDoEspaco, gerarId } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
let banco: BancoTeste
const dono:ContextoSessao={espacoId:D.espacoA,usuarioId:D.donoA,papel:'dono'}
const equipe:ContextoSessao={...dono,usuarioId:D.equipeA,papel:'equipe'}
afterEach(async()=>{await banco?.fechar()})
const executar=<T>(c:ContextoSessao,f:(tx:TransacaoNodePg)=>Promise<T>)=>comTransacaoNoBanco(banco.db,c,tx=>f(tx as unknown as TransacaoNodePg))
async function preparar(){banco=await prepararBanco();await semearEspacosDemo(banco.db)}
async function hoje(){return (await banco.db.execute<{dia:string}>(sql`select to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD') as dia`)).rows[0]!.dia}
async function negar(c:ContextoSessao,q:ReturnType<typeof sql>){let erro:unknown;try{await executar(c,tx=>tx.execute(q))}catch(e){erro=e}expect(extrairCodigoErroBanco(erro)).toBe('42501')}
it('CA1, CA3: dono define titular, auxiliar não lê saúde, titular lê e audita, sem conceder saúde pelo autor',async()=>{
 await preparar()
 await executar(dono,tx=>tx.execute(sql`insert into public.observacoes(id,espaco_id,pessoa_id,texto,saude,autor_id) values(${gerarId()}::uuid,${D.espacoA}::uuid,${D.filhoA1}::uuid,'Saúde sintética',true,${D.donoA}::uuid)`))
 const auxiliar=await listarObservacoes(executar,equipe,D.filhoA1,0)
 expect(auxiliar).toMatchObject({ok:true,dados:{restritas:1}})
 await banco.db.execute(sql`update public.alocacoes set fim_em='2026-02-01' where espaco_id=${D.espacoA}::uuid`)
 const criada=await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:'2026-02-01'})
 expect(criada.ok).toBe(true)
 expect((await listarAlocacoes(executar,dono)).alocacoes).toEqual(expect.arrayContaining([expect.objectContaining({nome:'Rodolfo',papel:'titular',grupoId:D.grupoA})]))
 const lista=await listarObservacoes(executar,equipe,D.filhoA1,0)
 expect(lista).toMatchObject({ok:true,dados:{restritas:0,observacoes:expect.arrayContaining([expect.objectContaining({saude:true})])}})
 expect((await banco.db.execute(sql`select id from public.leituras_saude where leitor_id=${D.equipeA}::uuid`)).rows).toHaveLength(1)
 expect(await salvarAlocacao(executar,equipe,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:'2026-02-01'})).toMatchObject({ok:false,status:403})
})
it('CA2, CA4, CA5: RLS e serviço isolam outra turma, ficha 404, alocação futura ou encerrada revoga tudo inclusive presenca_atual e contagem de saúde',async()=>{
 await preparar()
 const grupo=gerarId(),pessoa=gerarId(),aula=gerarId()
 await banco.db.execute(sql`insert into public.grupos(id,espaco_id,local_id,nome,dias_semana,hora_inicio,duracao_min,inicio_em) values(${grupo}::uuid,${D.espacoA}::uuid,${D.localA}::uuid,'Outra atividade',ARRAY[1], '17:00',60,'2026-01-01')`)
 await banco.db.execute(sql`insert into public.pessoas(id,espaco_id,nome) values(${pessoa}::uuid,${D.espacoA}::uuid,'Cadastro de outra atividade')`)
 await banco.db.execute(sql`insert into public.vinculos(id,espaco_id,pessoa_id,grupo_id,local_id,inicio_em) values(${gerarId()}::uuid,${D.espacoA}::uuid,${pessoa}::uuid,${grupo}::uuid,${D.localA}::uuid,'2026-01-01')`)
 await banco.db.execute(sql`insert into public.compromissos(id,espaco_id,grupo_id,local_id,dia,hora_inicio,duracao_min,tipo) values(${aula}::uuid,${D.espacoA}::uuid,${grupo}::uuid,${D.localA}::uuid,${await hoje()}::date,'17:00',60,'grupo')`)
 await executar(dono,tx=>tx.execute(sql`insert into public.presencas(id,espaco_id,compromisso_id,pessoa_id,situacao,marcado_em,marcado_por) values(${gerarId()}::uuid,${D.espacoA}::uuid,${aula}::uuid,${pessoa}::uuid,'presente',now(),${D.donoA}::uuid)`))
 for(const c of [equipe,{...dono,espacoId:D.espacoB,usuarioId:D.donoB},{...dono,espacoId:D.espacoB,usuarioId:D.membroAmbos,papel:'rahz' as const}]){
  expect(await obter(executar,c,pessoa)).toMatchObject({ok:false,status:404})
  await executar(c,async tx=>{
   for(const tabela of ['presencas','presenca_atual'])expect((await tx.execute(sql`select id from public.${sql.identifier(tabela)} where compromisso_id=${aula}::uuid`)).rows).toEqual([])
  })
 }
 await negar(equipe,sql`update public.relacoes set relacionada_id=${pessoa}::uuid where id=${D.relacaoA1}::uuid`)
 await negar(equipe,sql`insert into public.relacoes(id,espaco_id,pessoa_id,relacionada_id,tipo) values(${gerarId()}::uuid,${D.espacoA}::uuid,${D.filhoA1}::uuid,${pessoa}::uuid,'pai')`)
 expect(await executar(equipe,tx=>montarFicha({tx,contexto:equipe,espaco:{id:D.espacoA,blocosLigados:['pessoas','agenda']},pessoaId:pessoa,agora:new Date(),encaixes:[]}))).toBeNull()
 await negar(equipe,sql`insert into public.presencas(id,espaco_id,compromisso_id,pessoa_id,situacao,marcado_em,marcado_por) values(${gerarId()}::uuid,${D.espacoA}::uuid,${aula}::uuid,${pessoa}::uuid,'presente',now(),${D.equipeA}::uuid)`)
 await expect(executar(equipe,tx=>gravarPresencaFila(tx,equipe,{id:gerarId()},{compromissoId:aula,pessoaId:pessoa,situacao:'presente',marcadoEm:new Date().toISOString()}))).rejects.toMatchObject({codigo:'ITEM_RECUSADO'})
 const encaixe=ENCAIXES_AGENDA[0]!
 async function gruposHoje(){return executar(equipe,tx=>encaixe.carregar({tx,...equipe,fuso:'America/Sao_Paulo',dataHoje:'2099-01-01',blocosLigados:['agenda'],t:criarTradutorDoEspaco({pacoteId:'artes-marciais',dicionario:{}})},{agora:new Date()}))}
 expect(await gruposHoje()).toHaveLength(1)
 await banco.db.execute(sql`update public.alocacoes set fim_em=${await hoje()}::date where espaco_id=${D.espacoA}::uuid`)
 expect(await gruposHoje()).toEqual([])
 expect(await obter(executar,equipe,D.filhoA1)).toMatchObject({ok:false,status:404})
 await executar(equipe,async tx=>{
  for(const tabela of ['grupos','compromissos','pessoas','vinculos','presencas','presenca_atual','observacoes'])expect((await tx.execute(sql`select id from public.${sql.identifier(tabela)}`)).rows).toEqual([])
  expect((await tx.execute(sql`select privado.contar_saude_restrita(${D.filhoA1}::uuid) as n`)).rows).toEqual([{n:0}])
 })
})
it('períodos, sobreposição, contratos e espaço são validados no serviço e no banco; sem sessão não lê',async()=>{
 await preparar()
 expect(await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:'2026-01-10'})).toMatchObject({ok:false,status:409})
 expect(await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:'2026-01-10',fimEm:'2026-01-09'})).toMatchObject({ok:false,status:400})
 expect(await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeB,grupoId:D.grupoA,papel:'titular',inicioEm:'2026-01-10'})).toMatchObject({ok:false,status:409})
 await negar(equipe,sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values(${gerarId()}::uuid,${D.espacoA}::uuid,${D.pessoaEquipeA}::uuid,${D.grupoA}::uuid,'auxiliar','2099-01-01')`)
 await banco.db.transaction(async tx=>{await tx.execute(sql`set local role app_usuario`);expect((await tx.execute(sql`select * from public.alocacoes`)).rows).toEqual([]);expect((await tx.execute(sql`select * from privado.grupos_do_usuario()`)).rows).toEqual([])})
 let erro:unknown;try{await banco.db.execute(sql`update public.alocacoes set espaco_id=${D.espacoB}::uuid where espaco_id=${D.espacoA}::uuid`)}catch(e){erro=e}expect(extrairCodigoErroBanco(erro)).toBe('42501')
})

it('alocação futura não concede acesso; cadastro sem matrícula só é legível na transação criadora',async()=>{
 await preparar()
 const criada=await criar(executar,equipe,{nome:'Cadastro sintético sem matrícula',telefone:'+5521988887777'})
 expect(criada.ok).toBe(true)
 if(!criada.ok)throw new Error('Cadastro recusado')
 expect(await obter(executar,equipe,criada.dados.id)).toMatchObject({ok:false,status:404})
 await banco.db.execute(sql`update public.alocacoes set fim_em=(now() at time zone 'America/Sao_Paulo')::date where espaco_id=${D.espacoA}::uuid`)
 const amanha=(await banco.db.execute<{dia:string}>(sql`select to_char((now() at time zone 'America/Sao_Paulo')::date+1,'YYYY-MM-DD') as dia`)).rows[0]!.dia
 expect(await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:amanha})).toMatchObject({ok:true})
 expect(await obter(executar,equipe,D.filhoA1)).toMatchObject({ok:false,status:404})
 expect((await executar(equipe,tx=>tx.execute(sql`select * from privado.grupos_do_usuario()`))).rows).toEqual([])
})
it('titular cancela, remarca e cria aula extra; auxiliar não, nem altera outros campos direto no banco',async()=>{
 await preparar()
 const dia=await hoje()
 expect(await criarCompromissoExtra(executar,equipe,{grupoId:D.grupoA,dia,horaInicio:'13:00'})).toMatchObject({ok:false,status:403})
 await banco.db.execute(sql`update public.alocacoes set papel='titular' where espaco_id=${D.espacoA}::uuid`)
 const criada=await criarCompromissoExtra(executar,equipe,{grupoId:D.grupoA,dia,horaInicio:'13:00'})
 expect(criada.ok).toBe(true)
 if(!criada.ok)throw new Error('Aula extra recusada')
 await negar(equipe,sql`update public.compromissos set duracao_min=90 where id=${criada.dados.id}::uuid`)
 expect(await cancelarCompromisso(executar,equipe,criada.dados.id,{motivo:'chuva'})).toMatchObject({ok:true})
 const outra=await criarCompromissoExtra(executar,equipe,{grupoId:D.grupoA,dia,horaInicio:'14:00'})
 expect(outra.ok).toBe(true)
 if(!outra.ok)throw new Error('Aula extra recusada')
 expect(await remarcarCompromisso(executar,equipe,outra.dados.id,{dia,horaInicio:'15:00'})).toMatchObject({ok:true})
})

it('encerrar no próprio dia inicial cancela a alocação sem deixar um dia de acesso',async()=>{
 await preparar()
 const dia=await hoje()
 await banco.db.execute(sql`update public.alocacoes set fim_em=${dia}::date where espaco_id=${D.espacoA}::uuid`)
 const criada=await salvarAlocacao(executar,dono,{pessoaId:D.pessoaEquipeA,grupoId:D.grupoA,papel:'titular',inicioEm:dia})
 expect(criada.ok).toBe(true)
 if(!criada.ok)throw new Error('Alocação recusada')
 expect(await obter(executar,equipe,D.filhoA1)).toMatchObject({ok:true})
 expect(await salvarAlocacao(executar,dono,{fimEm:dia},criada.dados.id)).toMatchObject({ok:true})
 expect(await obter(executar,equipe,D.filhoA1)).toMatchObject({ok:false,status:404})
})
