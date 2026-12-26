import { execucoes, receitas } from '../../src/blocos/automacoes/index.ts'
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

    // Exemplo de ajuste do dono: três faltas, sem ligar a receita indisponível.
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
