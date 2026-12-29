import { sql } from 'drizzle-orm'
import { compromissos } from '../../src/blocos/agenda/index.ts'
import { presencas } from '../../src/blocos/presenca/index.ts'
import { calcularRiscosDoEspacoNoBanco, respostasSaida } from '../../src/blocos/retencao/index.ts'
import { diaNoFuso, pessoas, vinculos } from '../../src/blocos/pessoas/index.ts'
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
        AULAS.flatMap((aula) => [
          { id: idDemo(24, aula.indice), grupoId: DEMO_IDS.grupoPaginaResponsavelManha, localId: DEMO_IDS.localColegioX, horaInicio: '10:00' },
          { id: idDemo(27, aula.indice), grupoId: DEMO_IDS.grupoPaginaResponsavelTarde, localId: DEMO_IDS.localA, horaInicio: '16:00' },
        ].map((grupo) => ({
          ...grupo,
          espacoId: DEMO_IDS.espacoA,
          dia: somarDiasIso(hoje, -aula.diasAtras),
          duracaoMin: 60,
          tipo: 'extra' as const,
        }))),
      )
      .onConflictDoNothing()

    await db
      .insert(presencas)
      .values(
        AULAS.flatMap((aula) => [
          { id: idDemo(25, aula.indice), compromissoId: idDemo(24, aula.indice), pessoaId: DEMO_IDS.anaA, situacao: aula.anaFaltou ? ('falta' as const) : ('presente' as const) },
          { id: idDemo(26, aula.indice), compromissoId: idDemo(27, aula.indice), pessoaId: DEMO_IDS.bentoA, situacao: 'presente' as const },
        ].map((marca) => ({
          ...marca,
          espacoId: DEMO_IDS.espacoA,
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

    // RET.3: saída encerrada com resposta da família em cada espaço para demonstração na ficha e isolamento.
    await db
      .insert(pessoas)
      .values([
        {
          id: DEMO_IDS.exAlunoA,
          espacoId: DEMO_IDS.espacoA,
          organizacaoId: null,
          nome: 'Helena Oliveira',
          email: null,
          telefone: '+5521999990091',
          origem: 'indicacao',
          dataNascimento: '2017-09-10',
          camposExtras: {},
        },
        {
          id: DEMO_IDS.exAlunoB,
          espacoId: DEMO_IDS.espacoB,
          organizacaoId: null,
          nome: 'Rafael Filial',
          email: null,
          telefone: '+5511999990092',
          origem: 'site',
          dataNascimento: '2018-02-14',
          camposExtras: {},
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(vinculos)
      .values([
        {
          id: DEMO_IDS.vinculoSaidaA,
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.exAlunoA,
          grupoId: DEMO_IDS.grupoHojeSemEquipe,
          localId: DEMO_IDS.localA,
          inicioEm: '2026-01-10',
          fimEm: '2026-10-15',
          motivoSaida: 'horario',
          observacaoSaida: 'Conflito com atividade no contraturno.',
        },
        {
          id: DEMO_IDS.vinculoSaidaB,
          espacoId: DEMO_IDS.espacoB,
          pessoaId: DEMO_IDS.exAlunoB,
          grupoId: DEMO_IDS.grupoB,
          localId: DEMO_IDS.localB,
          inicioEm: '2026-01-10',
          fimEm: '2026-10-15',
          motivoSaida: 'mudou_de_cidade',
          observacaoSaida: null,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(respostasSaida)
      .values([
        {
          id: DEMO_IDS.respostaSaidaA,
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoSaidaA,
          pessoaId: DEMO_IDS.exAlunoA,
          motivo: 'financeiro',
          comentario: 'Gostamos muito das aulas, mas precisamos ajustar o orçamento neste semestre.',
          respondidoEm: momentoSeed,
        },
        {
          id: DEMO_IDS.respostaSaidaB,
          espacoId: DEMO_IDS.espacoB,
          vinculoId: DEMO_IDS.vinculoSaidaB,
          pessoaId: DEMO_IDS.exAlunoB,
          motivo: 'mudou_de_cidade',
          comentario: 'Mudamos para outro bairro.',
          respondidoEm: momentoSeed,
        },
      ])
      .onConflictDoNothing()
  },
}
