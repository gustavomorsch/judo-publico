import { sql } from 'drizzle-orm'
import { compromissos } from '../../src/blocos/agenda/index.ts'
import { presencas } from '../../src/blocos/presenca/index.ts'
import { calcularRiscosDoEspacoNoBanco } from '../../src/blocos/retencao/index.ts'
import { diaNoFuso } from '../../src/blocos/pessoas/index.ts'
import { somarDiasIso } from '../../src/lib/dinheiro.ts'
import type { TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

const SEMANAS = 18
const idDemo = (faixa: number, indice: number) =>
  `019a0000-0000-7000-8000-${(faixa * 100 + indice).toString().padStart(12, '0')}`

// Duas aulas por semana durante 4 meses, a última há 5 dias (fora dos lembretes de ontem e de hoje), para Ana e Bento (filhos de Carla Souza).
// Ana vinha quase sempre e faltou às 4 últimas; Bento veio a todas e serve de controle, sem sinal nenhum.
const AULAS = Array.from({ length: SEMANAS * 2 }, (_, indice) => ({
  indice: indice + 1,
  diasAtras: 5 + Math.floor(indice / 2) * 7 + (indice % 2) * 3,
  anaFaltou: indice < 4 || indice === 11 || indice === 22,
}))

export const DEMO_IDS_PRESENCAS_RETENCAO_A = AULAS.flatMap((aula) => [idDemo(25, aula.indice), idDemo(26, aula.indice)])

export const seedRetencao: SeedBloco = {
  nome: 'retencao',

  async semear() {},

  // Último da lista: usa vínculos (documentos), cobranças e pausas (dinheiro) já semeados.
  async semearDepois(db, { agora, momentoSeed }) {
    const hoje = diaNoFuso(agora, 'America/Sao_Paulo')

    await db
      .insert(compromissos)
      .values(
        AULAS.map((aula) => ({
          id: idDemo(24, aula.indice),
          espacoId: DEMO_IDS.espacoA,
          grupoId: DEMO_IDS.grupoHojeSemEquipe,
          localId: DEMO_IDS.localA,
          dia: somarDiasIso(hoje, -aula.diasAtras),
          horaInicio: '10:00',
          duracaoMin: 60,
          tipo: 'extra' as const,
        })),
      )
      .onConflictDoNothing()

    await db
      .insert(presencas)
      .values(
        AULAS.flatMap((aula) => [
          { id: idDemo(25, aula.indice), pessoaId: DEMO_IDS.anaA, situacao: aula.anaFaltou ? ('falta' as const) : ('presente' as const) },
          { id: idDemo(26, aula.indice), pessoaId: DEMO_IDS.bentoA, situacao: 'presente' as const },
        ].map((marca) => ({
          ...marca,
          espacoId: DEMO_IDS.espacoA,
          compromissoId: idDemo(24, aula.indice),
          nomeVisitante: null,
          marcadoEm: momentoSeed,
        }))),
      )
      .onConflictDoNothing()

    // Roda o cálculo de verdade, para o alerta já aparecer no Hoje antes da primeira rotina diária.
    for (const espacoId of [DEMO_IDS.espacoA, DEMO_IDS.espacoB]) {
      await db.execute(sql`select pg_catalog.set_config('app.espaco_id', ${espacoId}, true)`)
      await calcularRiscosDoEspacoNoBanco(db as unknown as TransacaoNodePg, espacoId, { agora })
    }
    await db.execute(sql`select pg_catalog.set_config('app.espaco_id', '', true)`)
  },
}
