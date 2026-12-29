import { semearPaginaResponsavel } from './pagina-responsavel.ts'
import { janelasWhatsapp, mensagens, modelosMensagem, preferenciasEnvio } from '../../src/blocos/comunicacao/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Um modelo personalizado por espaço de demonstração (COM.1) e mensagens de envio assistido (COM.2).
// Usamos lembrete_depois para preservar o texto padrão de consentimento usado nas demonstrações do DOC.3
// e deixar lembrete_antes pronto para edição e restauração nos testes manuais.
export const seedComunicacao: SeedBloco = {
  nome: 'comunicacao',

  async semear(db, ctx) {
    await db
      .insert(modelosMensagem)
      .values([
        {
          id: DEMO_IDS.modeloLembreteDepoisA,
          espacoId: DEMO_IDS.espacoA,
          chave: 'lembrete_depois',
          titulo: 'Lembrete após o vencimento',
          texto:
            'Oi, {{responsavel}}! Tudo bem? A mensalidade de {{aluno}} ({{valor}}), que venceu dia {{vencimento}}, ainda aparece em aberto aqui na {{escola}}. Se já pagou, pode avisar por aqui.',
          categoriaMeta: 'utilidade',
        },
        {
          id: DEMO_IDS.modeloLembreteDepoisB,
          espacoId: DEMO_IDS.espacoB,
          chave: 'lembrete_depois',
          titulo: 'Lembrete após o vencimento',
          texto:
            'Olá, {{responsavel}}! Lembrando da mensalidade de {{aluno}} ({{valor}}) vencida em {{vencimento}} na {{escola}}.',
          categoriaMeta: 'utilidade',
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(mensagens)
      .values([
        {
          id: DEMO_IDS.mensagemPreparadaA1,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.carlaA,
          telefone: '+5521999990020',
          modeloChave: 'lembrete_antes',
          textoFinal:
            'Oi, Carla! Passando para lembrar que a mensalidade de Ana (R$ 162,00) vence dia 10. Qualquer dúvida, fale com a Judô Exemplo.',
          origemBloco: 'dinheiro',
          origemId: DEMO_IDS.cobrancaParcialA,
          canal: 'whatsapp_assistido',
          situacao: 'preparada',
          chaveIdempotencia: 'demo:com2:a1',
          preparadaEm: ctx.momentoSeed,
          enviadaEm: null,
        },
        {
          id: DEMO_IDS.mensagemEnviadaA1,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.maeA,
          telefone: '+5521999990010',
          modeloChave: 'boas_vindas',
          textoFinal:
            'Olá, Clara! Que alegria receber Gabriel na Judô Exemplo. Qualquer dúvida sobre os horários, é só chamar por aqui.',
          origemBloco: 'pessoas',
          origemId: null,
          canal: 'whatsapp_assistido',
          situacao: 'enviada',
          chaveIdempotencia: 'demo:com2:a2',
          preparadaEm: ctx.momentoSeed,
          enviadaEm: ctx.momentoSeed,
        },
        {
          id: DEMO_IDS.mensagemPreparadaB1,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaB1,
          telefone: '+5511999990002',
          modeloChave: 'lembrete_antes',
          textoFinal:
            'Oi, Pedro! Passando para lembrar que a mensalidade de Sofia (R$ 180,00) vence dia 10. Qualquer dúvida, fale com a Judô Filial Demo.',
          origemBloco: 'dinheiro',
          origemId: null,
          canal: 'whatsapp_assistido',
          situacao: 'preparada',
          chaveIdempotencia: 'demo:com2:b1',
          preparadaEm: ctx.momentoSeed,
          enviadaEm: null,
        },
      ])
      .onConflictDoNothing()

    // Janelas já vencidas (COM.4): na demonstração, texto livre pela API é recusado até a pessoa escrever de verdade.
    await db
      .insert(janelasWhatsapp)
      .values([
        {
          id: DEMO_IDS.janelaWhatsappA1,
          espacoId: DEMO_IDS.espacoA,
          telefone: '+5521999990020',
          abertaAte: new Date('2026-12-02T12:00:00.000Z'),
        },
        {
          id: DEMO_IDS.janelaWhatsappB1,
          espacoId: DEMO_IDS.espacoB,
          telefone: '+5511999990002',
          abertaAte: new Date('2026-12-02T12:00:00.000Z'),
        },
      ])
      .onConflictDoNothing()

    // Preferência de exemplo por espaço (COM.7): mantém os fluxos principais de demonstração recebendo.
    await db
      .insert(preferenciasEnvio)
      .values([
        {
          id: DEMO_IDS.preferenciaEnvioA1,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA2,
          tipo: 'avaliacao',
          recebe: false,
          alteradoEm: ctx.momentoSeed,
          canal: 'whatsapp',
        },
        {
          id: DEMO_IDS.preferenciaEnvioB1,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaB1,
          tipo: 'avaliacao',
          recebe: false,
          alteradoEm: ctx.momentoSeed,
          canal: 'whatsapp',
        },
      ])
      .onConflictDoNothing()
  },
  async semearDepois(db, ctx) {
    await semearPaginaResponsavel(db, ctx)
  },
}
