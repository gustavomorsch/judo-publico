import { eq } from 'drizzle-orm'
import { mensagens } from '../../src/blocos/comunicacao/index.ts'
import { eventos, tarefas } from '../../src/blocos/nucleo/index.ts'
import { execucoes, receitas, type SituacaoExecucao } from '../../src/blocos/automacoes/index.ts'
import { TIPOS_EVENTO_PESSOA } from '../../src/blocos/pessoas/index.ts'
import { TIPO_EVENTO_TESTE_AUTOMACOES } from '../../src/blocos/automacoes/index.ts'
import { receitaTeste } from '../../src/receitas/teste.ts'
import { DEMO_IDS, type DbInsercao, type SeedBloco } from './tipos.ts'

// A receita de teste nasce desligada nos dois espaços, com uma execução de exemplo no registro (AUT.2).
export const seedAutomacoes: SeedBloco = {
  nome: 'automacoes',

  async semear(db, ctx) {
    await db
      .insert(receitas)
      .values([
        { id: DEMO_IDS.receitaTesteA, espacoId: DEMO_IDS.espacoA, chave: receitaTeste.chave },
        { id: DEMO_IDS.receitaTesteB, espacoId: DEMO_IDS.espacoB, chave: receitaTeste.chave },
      ])
      .onConflictDoNothing()

    // Exemplos somente na receita de teste. Nenhuma receita real é ligada ou simulada.
    // O relógio injetado mantém os exemplos recentes e permite testes sem depender do dia real.
    const registros: { id: string; situacao: SituacaoExecucao; resultado: Record<string, string> }[] = [
      { id: DEMO_IDS.execucaoRegistroPreparada, situacao: 'executada', resultado: { mensagemId: DEMO_IDS.mensagemPreparadaA1 } },
      { id: DEMO_IDS.execucaoRegistroIgnorada, situacao: 'ignorada', resultado: { motivo: 'NAO_ELEGIVEL' } },
      { id: DEMO_IDS.execucaoRegistroCancelada, situacao: 'cancelada', resultado: { motivo: 'RECEITA_DESLIGADA' } },
      { id: DEMO_IDS.execucaoRegistroFalhou, situacao: 'falhou', resultado: { motivo: 'CONEXAO_BANCO_ERRO' } },
      { id: DEMO_IDS.execucaoRegistroAprovacao, situacao: 'aguardando_aprovacao', resultado: {} },
      { id: DEMO_IDS.execucaoRegistroAgendada, situacao: 'agendada', resultado: {} },
      { id: DEMO_IDS.execucaoRegistroBloqueada, situacao: 'bloqueada', resultado: { motivo: 'REGRA_FUTURA' } },
      { id: DEMO_IDS.execucaoRegistroRemovida, situacao: 'executada', resultado: {} },
    ]
    const dataRegistro = new Date(ctx.agora.getTime() - 24 * 60 * 60 * 1000)
    await db.insert(execucoes).values(registros.map((item) => ({
      ...item, espacoId: DEMO_IDS.espacoA, receitaId: DEMO_IDS.receitaTesteA,
      gatilhoTipo: 'horario', gatilhoId: DEMO_IDS.eventoA, chaveIdempotencia: `registro:${item.id}`,
      executarEm: dataRegistro, criadoEm: dataRegistro,
      concluidaEm: ['agendada', 'aguardando_aprovacao'].includes(item.situacao) ? null : dataRegistro,
    }))).onConflictDoNothing()

    // Exemplo de ajuste do dono: três faltas, nascendo desligada e em aprovação (disponível desde RET.1).
    await db.insert(receitas).values({
      id: DEMO_IDS.receitaCuidadoA, espacoId: DEMO_IDS.espacoA, chave: 'retencao.cuidado',
      ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 3 },
    }).onConflictDoNothing()

    const exemplo = {
      gatilhoTipo: TIPOS_EVENTO_PESSOA.criada,
      executarEm: ctx.momentoSeed,
      concluidaEm: ctx.momentoSeed,
      criadoEm: ctx.momentoSeed,
    }
    await db
      .insert(execucoes)
      .values([
        {
          ...exemplo,
          id: DEMO_IDS.execucaoTesteA,
          espacoId: DEMO_IDS.espacoA,
          receitaId: DEMO_IDS.receitaTesteA,
          gatilhoId: DEMO_IDS.eventoA,
          chaveIdempotencia: `evento:${DEMO_IDS.eventoA}`,
          situacao: 'executada',
          resultado: { mensagemId: DEMO_IDS.mensagemEnviadaA1 },
        },
        {
          ...exemplo,
          id: DEMO_IDS.execucaoTesteB,
          espacoId: DEMO_IDS.espacoB,
          receitaId: DEMO_IDS.receitaTesteB,
          gatilhoId: DEMO_IDS.eventoB,
          chaveIdempotencia: `evento:${DEMO_IDS.eventoB}`,
          situacao: 'ignorada',
          resultado: { motivo: 'NAO_ELEGIVEL' },
        },
      ])
      .onConflictDoNothing()
  },
}

// Demonstração isolada do AUT.6. A carga comum preserva as quantidades dos outros cenários.
export async function semearFalhasAutomacoes(db: DbInsercao, agora: Date) {
  const espacoId = DEMO_IDS.espacoA
  const receitaId = DEMO_IDS.receitaTesteA
  const gatilhoId = '019a0000-0000-7000-8000-000000003601'
  const execucaoId = '019a0000-0000-7000-8000-000000003602'
  const mensagemId = '019a0000-0000-7000-8000-000000003603'
  const semRespostaId = execucaoId.slice(0, -1) + '4'
  const pessoaId = DEMO_IDS.carlaA
  const criadoEm = new Date(agora.getTime() - 30 * 60_000)
  await db.update(receitas).set({ ligada: true, modo: 'automatico' }).where(eq(receitas.id, receitaId))
  await db.update(receitas).set({ ligadaEm: new Date(criadoEm.getTime() - 60_000) }).where(eq(receitas.id, receitaId))
  await db.insert(eventos).values({ id: gatilhoId, espacoId, tipo: TIPO_EVENTO_TESTE_AUTOMACOES, pessoaId, alvoTipo: 'pessoa', alvoId: pessoaId,
    dados: { elegivel: true }, ocorridoEm: criadoEm.toISOString() }).onConflictDoNothing()
  await db.insert(mensagens).values({
    id: mensagemId, espacoId, pessoaId, telefone: '+5511999990000', modeloChave: 'hello_world', textoFinal: 'Teste de entrega.',
    origemBloco: 'automacoes', origemId: semRespostaId, chaveIdempotencia: 'demo:api:incerta', situacao: 'sem_confirmacao', canal: 'api',
    tentativaEm: criadoEm, falhaCodigo: 'SEM_RESPOSTA', preparadaEm: criadoEm, atualizadoEm: criadoEm,
  }).onConflictDoNothing()
  const base = { espacoId, receitaId, gatilhoTipo: 'automacoes.evento_teste', gatilhoId,
    executarEm: criadoEm, concluidaEm: criadoEm, criadoEm }
  await db.insert(execucoes).values([
    { ...base, id: execucaoId, chaveIdempotencia: `evento:${gatilhoId}`, situacao: 'falhou', resultado: { motivo: 'CONEXAO_BANCO_ERRO' } },
    { ...base, id: semRespostaId, chaveIdempotencia: 'demo:sem_confirmacao', situacao: 'executada', resultado: { mensagemId } },
  ]).onConflictDoNothing()
  await db.insert(tarefas).values({
    id: '019a0000-0000-7000-8000-000000003605', tipo: 'automacoes.executar_receita', espacoId,
    chaveIdempotencia: `automacoes.executar_receita:${execucaoId}`, dados: { execucaoId },
    tentativas: 4, situacao: 'desistiu', ultimoErro: 'CONEXAO_BANCO_ERRO',
    criadoEm, concluidaEm: criadoEm, proximaTentativaEm: criadoEm,
  }).onConflictDoNothing()
}
