import {
  lerConfiguracaoNiveisPacote,
  montarNiveisDoPacote,
  niveis,
  progressoes,
} from '../../src/blocos/niveis/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// IDs determinísticos para a escala dos dois espaços de demonstração (o seed roda de novo sem duplicar).
export function idNivelDemo(espaco: 1 | 2, indice: number): string {
  return `019a0000-0000-7000-8000-0000001${espaco}${String(indice + 1).padStart(4, '0')}`
}

function idProgressaoDemo(espaco: 1 | 2, sequencia: number): string {
  return `019a0000-0000-7000-8000-0000002${espaco}${String(sequencia).padStart(4, '0')}`
}

export const seedNiveis: SeedBloco = {
  nome: 'niveis',

  async semear(db) {
    const configuracao = lerConfiguracaoNiveisPacote(PACOTE_ARTES_MARCIAIS)
    if (!configuracao) return

    await db
      .insert(niveis)
      .values([
        ...montarNiveisDoPacote(DEMO_IDS.espacoA, configuracao, (indice) => idNivelDemo(1, indice)),
        ...montarNiveisDoPacote(DEMO_IDS.espacoB, configuracao, (indice) => idNivelDemo(2, indice)),
      ])
      .onConflictDoNothing()

    // Índices na escala do pacote: 0 Branca, 1 Branca ponta cinza, 2 Cinza, 6 Amarela.
    await db
      .insert(progressoes)
      .values([
        {
          id: idProgressaoDemo(1, 1),
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA1,
          nivelId: idNivelDemo(1, 0),
          concedidaEm: '2025-03-10',
          concedidaPor: DEMO_IDS.donoA,
          origem: 'importacao',
          observacao: null,
        },
        {
          id: idProgressaoDemo(1, 2),
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA1,
          nivelId: idNivelDemo(1, 6),
          concedidaEm: '2026-06-20',
          concedidaPor: DEMO_IDS.donoA,
          origem: 'exame',
          observacao: null,
        },
        {
          id: idProgressaoDemo(1, 3),
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.pessoaA2,
          nivelId: idNivelDemo(1, 1),
          concedidaEm: '2026-02-14',
          concedidaPor: DEMO_IDS.donoA,
          origem: 'manual',
          observacao: null,
        },
        {
          id: idProgressaoDemo(2, 1),
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.pessoaB1,
          nivelId: idNivelDemo(2, 2),
          concedidaEm: '2026-04-05',
          concedidaPor: DEMO_IDS.donoB,
          origem: 'exame',
          observacao: null,
        },
      ])
      .onConflictDoNothing()
  },
}
