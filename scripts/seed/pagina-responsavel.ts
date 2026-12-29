import { and, eq } from 'drizzle-orm'
import { compromissos, gerarCompromissosNoBanco, grupos } from '../../src/blocos/agenda/index.ts'
import { diaNoFuso, vinculos } from '../../src/blocos/pessoas/index.ts'
import { somarDiasIso } from '../../src/lib/dinheiro.ts'
import { DEMO_IDS, type ContextoSeedDemo, type DbInsercao } from './tipos.ts'

export async function semearPaginaResponsavel(db: DbInsercao, { agora }: ContextoSeedDemo) {
  const hoje = diaNoFuso(agora, 'America/Sao_Paulo')
  // Não acrescenta compromissos no dia nem no dia seguinte do seed, preservando as provas do Hoje.
  const diaSemana = (deslocamento: number) => new Date(`${somarDiasIso(hoje, deslocamento)}T12:00:00Z`).getUTCDay() || 7
  const configuracoes = [
    { id: DEMO_IDS.grupoPaginaResponsavelManha, nome: 'Iniciação da manhã', localId: DEMO_IDS.localColegioX,
      diasSemana: [diaSemana(2)], horaInicio: '10:00', vinculoId: DEMO_IDS.vinculoA3 },
    { id: DEMO_IDS.grupoPaginaResponsavelTarde, nome: 'Iniciação da tarde', localId: DEMO_IDS.localA,
      diasSemana: [diaSemana(3)], horaInicio: '16:00', vinculoId: DEMO_IDS.vinculoA4 },
  ]
  for (const config of configuracoes) {
    await db.insert(grupos).values({
      id: config.id, espacoId: DEMO_IDS.espacoA, localId: config.localId, nome: config.nome,
      diasSemana: config.diasSemana, horaInicio: config.horaInicio, duracaoMin: 60,
      inicioEm: somarDiasIso(hoje, -180),
    }).onConflictDoNothing()
    // Mantém os IDs e o período das matrículas que os cenários de encerramento já usam.
    await db.update(vinculos).set({ grupoId: config.id, localId: config.localId })
      .where(and(eq(vinculos.espacoId, DEMO_IDS.espacoA), eq(vinculos.id, config.vinculoId)))
    // Gera já na primeira carga, para a segunda não acrescentar aulas dos novos grupos.
    await gerarCompromissosNoBanco(db, { espacoId: DEMO_IDS.espacoA, grupoId: config.id, agora })
  }
  await db.insert(compromissos).values({
    id: DEMO_IDS.compromissoPaginaResponsavelChuva, espacoId: DEMO_IDS.espacoA,
    grupoId: DEMO_IDS.grupoPaginaResponsavelTarde, localId: DEMO_IDS.localA,
    dia: somarDiasIso(hoje, 6), horaInicio: '16:00', duracaoMin: 60, tipo: 'extra',
    situacao: 'cancelada', motivoCancelamento: 'chuva',
  }).onConflictDoNothing()
}
