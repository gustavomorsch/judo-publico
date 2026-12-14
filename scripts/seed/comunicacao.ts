import { modelosMensagem } from '../../src/blocos/comunicacao/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Um modelo personalizado por espaço de demonstração (COM.1): os demais seguem o padrão do pacote.
// Usamos lembrete_depois para preservar o texto padrão de consentimento usado nas demonstrações do DOC.3
// e deixar lembrete_antes pronto para edição e restauração nos testes manuais.
export const seedComunicacao: SeedBloco = {
  nome: 'comunicacao',

  async semear(db) {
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
  },
}
