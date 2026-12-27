import { diaNoFuso } from '../../src/blocos/pessoas/index.ts'
import { oportunidades } from '../../src/blocos/vendas/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Dois interessados no espaço A (um para marcar a experimental e um encerrado) e um no espaço B. Nomes e telefones fictícios.
export const seedVendas: SeedBloco = {
  nome: 'vendas',

  async semear() {},

  async semearDepois(db, { agora }) {
    const hoje = diaNoFuso(agora, 'America/Sao_Paulo')
    await db
      .insert(oportunidades)
      .values([
        {
          id: DEMO_IDS.oportunidadeA1,
          espacoId: DEMO_IDS.espacoA,
          responsavelNome: 'Marina Exemplo',
          telefone: '+5521999990291',
          tipoRelacao: 'mae',
          criancaNome: 'Lucas',
          criancaIdade: 7,
          origem: 'Indicação',
          proximaAcao: 'marcar_experimental',
          proximaAcaoEm: hoje,
        },
        {
          id: DEMO_IDS.oportunidadeA2,
          espacoId: DEMO_IDS.espacoA,
          etapa: 'perdido',
          responsavelNome: 'Sérgio Exemplo',
          telefone: '+5521999990292',
          tipoRelacao: 'pai',
          criancaNome: 'Clara',
          criancaIdade: 9,
          origem: 'Instagram',
        },
        {
          id: DEMO_IDS.oportunidadeB1,
          espacoId: DEMO_IDS.espacoB,
          responsavelNome: 'Paula Filial',
          telefone: '+5521999990293',
          criancaNome: 'Tomás',
          criancaIdade: 12,
          origem: 'Passou na porta',
          proximaAcao: 'marcar_experimental',
          proximaAcaoEm: hoje,
        },
      ])
      .onConflictDoNothing()
  },
}
