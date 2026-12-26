import { avaliacoes, pedidosAvaliacao } from '../../src/blocos/reputacao/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedReputacao: SeedBloco = {
  nome: 'reputacao',

  async semear() {},

  async semearDepois(db, { momentoSeed }) {
    await db
      .insert(pedidosAvaliacao)
      .values([
        {
          id: DEMO_IDS.pedidoAvaliacaoA,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.carlaA,
          motivo: 'manual',
          canal: 'link',
          linkId: null,
          enviadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.pedidoAvaliacaoB,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaB1,
          motivo: 'manual',
          canal: 'link',
          linkId: null,
          enviadoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(avaliacoes)
      .values([
        {
          id: DEMO_IDS.avaliacaoPessoalA,
          espacoId: DEMO_IDS.espacoA,
          pedidoId: DEMO_IDS.pedidoAvaliacaoA,
          pessoaId: DEMO_IDS.carlaA,
          nota: 5,
          comentario: 'Atendimento atencioso e ambiente acolhedor.',
          clicouGoogle: true,
          clicouGoogleEm: momentoSeed,
          cliqueTokenHash: null,
          respondidoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.avaliacaoGeralA,
          espacoId: DEMO_IDS.espacoA,
          pedidoId: null,
          pessoaId: null,
          nota: 4,
          comentario: 'Boa organização nos horários.',
          clicouGoogle: false,
          clicouGoogleEm: null,
          cliqueTokenHash: null,
          respondidoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.avaliacaoPessoalB,
          espacoId: DEMO_IDS.espacoB,
          pedidoId: DEMO_IDS.pedidoAvaliacaoB,
          pessoaId: DEMO_IDS.pessoaB1,
          nota: 5,
          comentario: 'Excelente acompanhamento na filial.',
          clicouGoogle: true,
          clicouGoogleEm: momentoSeed,
          cliqueTokenHash: null,
          respondidoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.avaliacaoGeralB,
          espacoId: DEMO_IDS.espacoB,
          pedidoId: null,
          pessoaId: null,
          nota: 3,
          comentario: null,
          clicouGoogle: false,
          clicouGoogleEm: null,
          cliqueTokenHash: null,
          respondidoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()
  },
}
