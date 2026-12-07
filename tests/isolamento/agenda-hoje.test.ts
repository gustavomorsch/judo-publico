import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { sql } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { DEMO_IDS as D, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { ENCAIXES_AGENDA } from '../../src/blocos/agenda/index.ts'
import { executarEncaixesHoje } from '../../src/encaixes/index.ts'
import type { Cartao } from '../../src/encaixes/tipos.ts'
import { comTransacaoNoBanco, comTransacaoLeituraNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

let banco: BancoTeste
const agora = new Date('2026-12-02T02:30:00Z') // 01/12 no espaço.
afterEach(async () => { await banco?.fechar() })
async function preparar() {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora })
}
async function ler(usuarioId: string, espacoId = D.espacoA as string, papel: ContextoSessao['papel'] = 'dono', presenca = true, momento = agora) {
  return comTransacaoLeituraNoBanco(banco.db, { usuarioId, espacoId, papel }, tx => executarEncaixesHoje({
    tx: tx as unknown as TransacaoNodePg, contexto: { usuarioId, espacoId, papel },
    espaco: { id: espacoId, nome: 'Exemplo', pacoteId: 'artes-marciais', dicionario: {}, blocosLigados: presenca ? ['agenda', 'presenca'] : ['agenda'] },
    agora: momento, encaixes: ENCAIXES_AGENDA,
  }))
}
function registros(cartoes: Cartao[]) { return cartoes.filter(c => c.encaixeId === 'agenda.compromissos_hoje') }

it('CA1 e CA3: ordena horários, local e quantidade, RLS nos quatro usuários e espaço ativo', async () => {
  await preparar()
  const dono = await ler(D.donoA)
  expect(dono.data).toBe('2026-12-01')
  const todos = registros(dono.cartoes)
  expect(todos.map(c => c.horario)).toEqual(['09:00', '17:00', '18:30', '19:30'])
  expect(todos[0]).toMatchObject({ titulo: 'Infantil 6 a 9', subtitulo: 'Colégio X', conteudo: { itens: [expect.objectContaining({ detalhe: '2 alunos' })] } })
  const equipe = registros((await ler(D.equipeA, D.espacoA, 'equipe')).cartoes)
  expect(equipe).toHaveLength(3)
  expect(equipe.every(c => c.titulo === 'Infantil 6 a 9')).toBe(true)
  expect(JSON.stringify(equipe)).not.toContain('Iniciação')
  expect(JSON.stringify(equipe)).toContain('Próximo local: Sede Judô Exemplo, 18:30')
  expect(registros((await ler(D.membroAmbos, D.espacoA, 'rahz')).cartoes)).toEqual(todos)
  for (const usuario of [D.donoB, D.membroAmbos]) {
    const outro = await ler(usuario, D.espacoB, usuario === D.donoB ? 'dono' : 'rahz')
    expect(JSON.stringify(outro.cartoes)).not.toContain('Infantil 6 a 9')
    expect(JSON.stringify(outro.cartoes)).not.toContain('Colégio X')
  }
})

it('CA2 e CA4: situações, destino individual, cancelamento sem ação e bloco desligado', async () => {
  await preparar()
  await banco.db.execute(sql`update public.compromissos set situacao='cancelada', motivo_cancelamento='chuva'
    where espaco_id=${D.espacoA}::uuid and dia='2026-12-01' and hora_inicio='18:30'`)
  // A primeira presença altera a situação, como na agenda semanal.
  await comTransacaoNoBanco(banco.db, { usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' }, tx => tx.execute(sql`insert into public.presencas(id,espaco_id,compromisso_id,pessoa_id,situacao,marcado_em,marcado_por)
    select ${gerarId()}::uuid, ${D.espacoA}::uuid,id,${D.filhoA1}::uuid,'presente',now(),${D.donoA}::uuid from public.compromissos
    where espaco_id=${D.espacoA}::uuid and dia='2026-12-01' and hora_inicio='09:00'`))
  const itens = registros((await ler(D.donoA)).cartoes)
  expect(itens[0]!.conteudo).toMatchObject({ itens: [expect.objectContaining({ titulo: 'Chamada feita' })] })
  // Às 23:30 no espaço, a aula das 17:00 já terminou sem chamada (PRE.6: vira "Chamada pendente").
  expect(itens[1]!.conteudo).toMatchObject({ itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada pendente' })]) })
  expect(itens[0]!.acao).toMatchObject({ rotulo: 'Fazer chamada', destino: `/compromissos/${itens[0]!.id.split(':')[1]}/chamada` })
  expect(itens[2]).toMatchObject({ conteudo: { itens: [expect.objectContaining({ titulo: 'Cancelada' })] } })
  expect(itens[2]!.acao).toBeUndefined()
  // Antes do término (12:00 no espaço), a aula das 17:00 ainda aparece como "Chamada a fazer".
  const itensMeioDia = registros((await ler(D.donoA, D.espacoA, 'dono', true, new Date('2026-12-01T15:00:00Z'))).cartoes)
  expect(itensMeioDia[1]!.conteudo).toMatchObject({ itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada a fazer' })]) })
  expect(registros((await ler(D.donoA, D.espacoA, 'dono', false)).cartoes).every(c => !c.acao)).toBe(true)
  const amanha = registros((await ler(D.donoA, D.espacoA, 'dono', true, new Date('2026-12-02T03:01:00Z'))).cartoes)
  expect(amanha).toEqual([])
})

it('falha da consulta vira cartão de erro, sem parecer um dia vazio', async () => {
  await preparar()
  await banco.db.execute(sql`revoke select on public.locais from app_usuario`)
  const resultado = await ler(D.donoA)
  expect(resultado.cartoes).toEqual([expect.objectContaining({
    id: 'erro:agenda.compromissos_hoje', erro: true,
    conteudo: { tipo: 'erro', mensagem: 'Não foi possível carregar esta parte' },
  })])
})
