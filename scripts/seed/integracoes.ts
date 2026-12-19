import { conexoes, PROVEDOR_PAGAMENTO_FALSO_ID } from '../../src/blocos/integracoes/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedIntegracoes: SeedBloco = {
  nome: 'integracoes',
  async semear(tx) {
    // Conexões do provedor falso para demonstração e testes de isolamento; sem credencial real.
    await tx
      .insert(conexoes)
      .values([
        {
          id: DEMO_IDS.conexaoPagamentoFalsoA,
          espacoId: DEMO_IDS.espacoA,
          tipo: 'pagamento',
          provedor: PROVEDOR_PAGAMENTO_FALSO_ID,
          credencialCifrada: null,
          situacao: 'ativa',
        },
        {
          id: DEMO_IDS.conexaoPagamentoFalsoB,
          espacoId: DEMO_IDS.espacoB,
          tipo: 'pagamento',
          provedor: PROVEDOR_PAGAMENTO_FALSO_ID,
          credencialCifrada: null,
          situacao: 'ativa',
        },
      ])
      .onConflictDoNothing()
  },
}
