import { alocacoes, contratosEquipe } from '../../src/blocos/equipe/index.ts'
import { authUsers, membros } from '../../src/blocos/nucleo/index.ts'
import { pessoas } from '../../src/blocos/pessoas/index.ts'
import { DEMO_EMAILS, DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedEquipe: SeedBloco = {
  nome: 'equipe',

  async semear(db) {
    // Usuário de equipe histórica já encerrada em espacoB (amostra de isolamento sem alterar membros ativos de B).
    await db
      .insert(authUsers)
      .values([
        {
          id: DEMO_IDS.equipeB,
          name: 'Carlos Filial',
          email: DEMO_EMAILS.equipeB,
          emailVerified: true,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(membros)
      .values([
        {
          espacoId: DEMO_IDS.espacoB,
          usuarioId: DEMO_IDS.equipeB,
          nome: 'Carlos Filial',
          papel: 'equipe',
          somenteSuporte: false,
          encerradoEm: new Date('2026-06-30T23:59:59.000Z'),
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(pessoas)
      .values([
        {
          id: DEMO_IDS.pessoaEquipeA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Rodolfo',
          email: DEMO_EMAILS.equipeA,
          telefone: '+5521999990020',
          origem: 'equipe',
        },
        {
          id: DEMO_IDS.pessoaEquipeB,
          espacoId: DEMO_IDS.espacoB,
          organizacaoId: null,
          nome: 'Carlos Filial',
          email: DEMO_EMAILS.equipeB,
          telefone: '+5511999990021',
          origem: 'equipe',
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(contratosEquipe)
      .values([
        {
          id: DEMO_IDS.contratoEquipeA,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaEquipeA,
          usuarioId: DEMO_IDS.equipeA,
          funcao: 'principal',
          forma: 'clt',
          inicioEm: '2026-01-10',
          fimEm: null,
        },
        {
          id: DEMO_IDS.contratoEquipeB,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaEquipeB,
          usuarioId: DEMO_IDS.equipeB,
          funcao: 'instrutor',
          forma: 'autonomo',
          inicioEm: '2026-01-10',
          fimEm: '2026-06-30',
        },
      ])
      .onConflictDoNothing()
    await db.insert(alocacoes).values([
      { id: '019a0000-0000-7000-8000-000000001801', espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.pessoaEquipeA, grupoId: DEMO_IDS.grupoA, papel: 'auxiliar', inicioEm: '2026-01-11' },
      { id: '019a0000-0000-7000-8000-000000001802', espacoId: DEMO_IDS.espacoB, pessoaId: DEMO_IDS.pessoaEquipeB, grupoId: DEMO_IDS.grupoB, papel: 'titular', inicioEm: '2026-01-10', fimEm: '2026-06-30' },
    ]).onConflictDoNothing()
  },
}
