import {
  criteriosNivel,
  lerConfiguracaoNiveisPacote,
  listasElegibilidade,
  listasElegibilidadeItens,
  montarNiveisDoPacote,
  niveis,
  progressoes,
} from '../../src/blocos/niveis/index.ts'
import { diaNoFuso } from '../../src/blocos/pessoas/index.ts'
import { somarDiasIso } from '../../src/lib/dinheiro.ts'
import { somarMesesIso } from '../../src/lib/elegibilidade.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// IDs determinísticos para a escala dos dois espaços de demonstração (o seed roda de novo sem duplicar).
export function idNivelDemo(espaco: 1 | 2, indice: number): string {
  return `019a0000-0000-7000-8000-0000001${espaco}${String(indice + 1).padStart(4, '0')}`
}

function idProgressaoDemo(espaco: 1 | 2, sequencia: number): string {
  return `019a0000-0000-7000-8000-0000002${espaco}${String(sequencia).padStart(4, '0')}`
}

// NIV.3: 1x critérios, 2x listas confirmadas, 3x itens das listas.
function idElegibilidadeDemo(espaco: 1 | 2, sequencia: number): string {
  return `019a0000-0000-7000-8000-0000003${espaco}${String(sequencia).padStart(4, '0')}`
}

export const seedNiveis: SeedBloco = {
  nome: 'niveis',

  async semear(db, { agora, momentoSeed }) {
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

    // NIV.3: Ana e Bento têm 4 meses de presença (retencao.ts). Com 80% de mínimo na faixa cinza, Bento fica apto e
    // Ana quase apta. As datas acompanham o dia do seed para a lista continuar fazendo sentido.
    const hoje = diaNoFuso(agora, 'America/Sao_Paulo')
    await db
      .insert(progressoes)
      .values(
        [DEMO_IDS.anaA, DEMO_IDS.bentoA].map((pessoaId, indice) => ({
          id: idProgressaoDemo(1, 11 + indice),
          espacoId: DEMO_IDS.espacoA,
          pessoaId,
          nivelId: idNivelDemo(1, 2),
          concedidaEm: somarMesesIso(hoje, -5),
          concedidaPor: DEMO_IDS.donoA,
          origem: 'exame' as const,
          observacao: null,
        })),
      )
      .onConflictDoNothing()
    await db
      .insert(criteriosNivel)
      .values([
        { id: idElegibilidadeDemo(1, 11), espacoId: DEMO_IDS.espacoA, nivelId: idNivelDemo(1, 2), mesesMinimos: 4, frequenciaMinima: 80, periodoFrequenciaMeses: 3, idadeMinima: 6 },
        { id: idElegibilidadeDemo(2, 11), espacoId: DEMO_IDS.espacoB, nivelId: idNivelDemo(2, 2), mesesMinimos: 6, frequenciaMinima: 75, periodoFrequenciaMeses: 3, idadeMinima: null },
      ])
      .onConflictDoNothing()
    const dataAvaliacao = somarDiasIso(hoje, -30)
    await db
      .insert(listasElegibilidade)
      .values([
        { id: idElegibilidadeDemo(1, 21), espacoId: DEMO_IDS.espacoA, dataAvaliacao, confirmadaPor: DEMO_IDS.donoA, confirmadaEm: momentoSeed },
        { id: idElegibilidadeDemo(2, 21), espacoId: DEMO_IDS.espacoB, dataAvaliacao, confirmadaPor: DEMO_IDS.donoB, confirmadaEm: momentoSeed },
      ])
      .onConflictDoNothing()
    await db
      .insert(listasElegibilidadeItens)
      .values([
        { id: idElegibilidadeDemo(1, 31), espacoId: DEMO_IDS.espacoA, listaId: idElegibilidadeDemo(1, 21), pessoaId: DEMO_IDS.bentoA, nivelId: idNivelDemo(1, 2), proximoNivelId: idNivelDemo(1, 3), sugerido: true, incluido: true },
        { id: idElegibilidadeDemo(2, 31), espacoId: DEMO_IDS.espacoB, listaId: idElegibilidadeDemo(2, 21), pessoaId: DEMO_IDS.pessoaB1, nivelId: idNivelDemo(2, 2), proximoNivelId: idNivelDemo(2, 3), sugerido: true, incluido: true },
      ])
      .onConflictDoNothing()
  },
}
