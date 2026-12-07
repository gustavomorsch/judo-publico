import { compromissos } from '../../src/blocos/agenda/index.ts'
import { demoMarcacoes } from '../../src/blocos/nucleo/index.ts'
import { presencas, presencasLigacoes } from '../../src/blocos/presenca/index.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

function formatarDiaSaoPaulo(data: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(data)
}

function deslocarDiaIso(diaIso: string, deslocamento: number): string {
  const [ano, mes, dia] = diaIso.split('-').map(Number)
  const dt = new Date(Date.UTC(ano!, mes! - 1, dia! + deslocamento))
  return dt.toISOString().slice(0, 10)
}

// IDs de presenças semeadas no espaço A (4 semanas de presença para Gabriel Exemplo com 1 falta justificada,
// Davi Exemplo com 2 faltas seguidas nas últimas aulas, e 1 visitante na última aula).
export const DEMO_IDS_PRESENCAS_A = [
  DEMO_IDS.presencaA,
  DEMO_IDS.presencaFreqA1_2,
  DEMO_IDS.presencaFreqA1_3,
  DEMO_IDS.presencaFreqA1_4,
  DEMO_IDS.presencaFreqA1_5,
  DEMO_IDS.presencaFreqA1_6,
  DEMO_IDS.presencaFreqA1_7,
  DEMO_IDS.presencaFreqA1_8,
  DEMO_IDS.presencaFreqA2_1,
  DEMO_IDS.presencaFreqA2_2,
  DEMO_IDS.presencaFreqA2_3,
  DEMO_IDS.presencaFreqA2_4,
  DEMO_IDS.presencaFreqA2_5,
  DEMO_IDS.presencaFreqA2_6,
  DEMO_IDS.presencaFreqA2_7,
  DEMO_IDS.presencaFreqA2_8,
  DEMO_IDS.presencaVisitanteA8,
] as const

export const seedPresenca: SeedBloco = {
  nome: 'presenca',

  async semear(db, { momentoSeed }) {
    await db
      .insert(demoMarcacoes)
      .values([
        {
          id: DEMO_IDS.demoMarcacaoA,
          espacoId: DEMO_IDS.espacoA,
          itemCodigo: 'demo-seed',
          marcado: true,
          marcadoEm: momentoSeed,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.demoMarcacaoB,
          espacoId: DEMO_IDS.espacoB,
          itemCodigo: 'demo-seed',
          marcado: true,
          marcadoEm: momentoSeed,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()
  },

  // Depois dos vínculos (pessoas): 4 semanas (8 aulas extras) no espaço A com datas calculadas a partir de agora,
  // e 1 aula passada no espaço B. Usa tipo 'extra' para não colidir com a rotina de geração da agenda.
  async semearDepois(db, { agora, momentoSeed }) {
    const hoje = formatarDiaSaoPaulo(agora)
    // Mantém todas as aulas semeadas estritamente antes de hoje para não interferir nos compromissos do dia.
    const deslocamentosA = [-25, -22, -18, -15, -11, -8, -4, -1]

    const idsAulasA = [
      DEMO_IDS.aulaPassadaA,
      DEMO_IDS.aulaFreqA2,
      DEMO_IDS.aulaFreqA3,
      DEMO_IDS.aulaFreqA4,
      DEMO_IDS.aulaFreqA5,
      DEMO_IDS.aulaFreqA6,
      DEMO_IDS.aulaFreqA7,
      DEMO_IDS.aulaFreqA8,
    ] as const

    const compromissosA = idsAulasA.map((id, indice) => ({
      id,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: deslocarDiaIso(hoje, deslocamentosA[indice]!),
      horaInicio: indice === 0 ? '17:00' : '08:00',
      duracaoMin: 60,
      tipo: 'extra' as const,
    }))

    await db
      .insert(compromissos)
      .values([
        ...compromissosA,
        {
          // Três dias atrás sem marcação: aparece para o dono em "Aulas sem chamada" (PRE.6).
          id: DEMO_IDS.aulaSemPresencaA,
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoA,
          localId: DEMO_IDS.localColegioX,
          dia: deslocarDiaIso(hoje, -3),
          horaInicio: '17:00',
          duracaoMin: 60,
          tipo: 'extra',
        },
        {
          id: DEMO_IDS.aulaPassadaB,
          espacoId: DEMO_IDS.espacoB,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localB,
          dia: deslocarDiaIso(hoje, -2),
          horaInicio: '18:00',
          duracaoMin: 60,
          tipo: 'extra',
        },
        {
          id: DEMO_IDS.aulaSemPresencaB,
          espacoId: DEMO_IDS.espacoB,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localB,
          dia: deslocarDiaIso(hoje, -3),
          horaInicio: '18:00',
          duracaoMin: 60,
          tipo: 'extra',
        },
      ])
      .onConflictDoNothing()

    const presencasFilhoA1 = [
      { id: DEMO_IDS.presencaA, compromissoId: idsAulasA[0], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_2, compromissoId: idsAulasA[1], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_3, compromissoId: idsAulasA[2], situacao: 'falta_justificada' as const },
      { id: DEMO_IDS.presencaFreqA1_4, compromissoId: idsAulasA[3], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_5, compromissoId: idsAulasA[4], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_6, compromissoId: idsAulasA[5], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_7, compromissoId: idsAulasA[6], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA1_8, compromissoId: idsAulasA[7], situacao: 'presente' as const },
    ]

    const presencasFilhoA2 = [
      { id: DEMO_IDS.presencaFreqA2_1, compromissoId: idsAulasA[0], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_2, compromissoId: idsAulasA[1], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_3, compromissoId: idsAulasA[2], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_4, compromissoId: idsAulasA[3], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_5, compromissoId: idsAulasA[4], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_6, compromissoId: idsAulasA[5], situacao: 'presente' as const },
      { id: DEMO_IDS.presencaFreqA2_7, compromissoId: idsAulasA[6], situacao: 'falta' as const },
      { id: DEMO_IDS.presencaFreqA2_8, compromissoId: idsAulasA[7], situacao: 'falta' as const },
    ]

    await db
      .insert(presencas)
      .values([
        ...presencasFilhoA1.map((item) => ({
          id: item.id,
          espacoId: DEMO_IDS.espacoA,
          compromissoId: item.compromissoId,
          pessoaId: DEMO_IDS.filhoA1,
          nomeVisitante: null,
          situacao: item.situacao,
          marcadoEm: momentoSeed,
        })),
        ...presencasFilhoA2.map((item) => ({
          id: item.id,
          espacoId: DEMO_IDS.espacoA,
          compromissoId: item.compromissoId,
          pessoaId: DEMO_IDS.filhoA2,
          nomeVisitante: null,
          situacao: item.situacao,
          marcadoEm: momentoSeed,
        })),
        {
          id: DEMO_IDS.presencaVisitanteA8,
          espacoId: DEMO_IDS.espacoA,
          compromissoId: idsAulasA[7],
          pessoaId: null,
          nomeVisitante: 'Visitante Demo',
          situacao: 'visitante',
          marcadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.presencaB,
          espacoId: DEMO_IDS.espacoB,
          compromissoId: DEMO_IDS.aulaPassadaB,
          pessoaId: DEMO_IDS.filhoB1,
          nomeVisitante: null,
          situacao: 'presente',
          marcadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.presencaVisitanteB,
          espacoId: DEMO_IDS.espacoB,
          compromissoId: DEMO_IDS.aulaPassadaB,
          pessoaId: null,
          nomeVisitante: 'Visitante Demo B',
          situacao: 'visitante',
          marcadoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(presencasLigacoes)
      .values([
        {
          id: DEMO_IDS.presencaLigacaoA,
          espacoId: DEMO_IDS.espacoA,
          presencaId: DEMO_IDS.presencaVisitanteA8,
          pessoaId: DEMO_IDS.pessoaA1,
          ligadoPor: DEMO_IDS.donoA,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.presencaLigacaoB,
          espacoId: DEMO_IDS.espacoB,
          presencaId: DEMO_IDS.presencaVisitanteB,
          pessoaId: DEMO_IDS.pessoaB1,
          ligadoPor: DEMO_IDS.donoB,
          criadoEm: momentoSeed,
          atualizadoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()
  },
}
