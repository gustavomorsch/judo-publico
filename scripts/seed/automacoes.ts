import { execucoes, receitas, type SituacaoExecucao } from '../../src/blocos/automacoes/index.ts'
import { TIPOS_EVENTO_PESSOA } from '../../src/blocos/pessoas/index.ts'
import { receitaTeste } from '../../src/receitas/teste.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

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
