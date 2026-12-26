import { sql } from 'drizzle-orm'
import { excecoesLocal, feriadosIgnorados, gerarCompromissosNoBanco, grupos, locais } from '../../src/blocos/agenda/index.ts'
import { formatarDiaLocalIso } from '../../src/lib/automacoes.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

export const seedAgenda: SeedBloco = {
  nome: 'agenda',

  async semear(db, { agora }) {
    await db
      .insert(locais)
      .values([
        {
          id: DEMO_IDS.localA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Sede Judô Exemplo',
          tipo: 'sede',
          endereco: 'Rua das Flores, 100',
          organizacaoId: null,
          ativo: true,
        },
        {
          id: DEMO_IDS.localColegioX,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Colégio X',
          tipo: 'colegio_parceiro',
          endereco: 'Av. das Américas, 300',
          organizacaoId: DEMO_IDS.organizacaoColegioX,
          ativo: true,
        },
        {
          id: DEMO_IDS.localB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Sede Judô Filial',
          tipo: 'sede',
          endereco: 'Av. Central, 200',
          organizacaoId: null,
          ativo: true,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(grupos)
      .values([
        {
          id: DEMO_IDS.grupoA,
          espacoId: DEMO_IDS.espacoA,
          localId: DEMO_IDS.localColegioX,
          nome: 'Infantil 6 a 9',
          diasSemana: [2, 4],
          horaInicio: '17:00',
          duracaoMin: 60,
          idadeMin: 6,
          idadeMax: 9,
          capacidade: 20,
          inicioEm: '2026-01-01',
          fimEm: null,
        },
        {
          id: DEMO_IDS.grupoB,
          espacoId: DEMO_IDS.espacoB,
          localId: DEMO_IDS.localB,
          nome: 'Juvenil Filial',
          diasSemana: [1, 3],
          horaInicio: '18:00',
          duracaoMin: 60,
          idadeMin: 10,
          idadeMax: 14,
          capacidade: 20,
          inicioEm: '2026-01-01',
          fimEm: null,
        },
      ])
      .onConflictDoNothing()

    // Calendário (AGD.8): férias de julho do Colégio X, recesso geral da filial e um feriado com aula em cada espaço.
    const ano = formatarDiaLocalIso(agora, 'America/Sao_Paulo').slice(0, 4)
    await db.insert(excecoesLocal).values([
      {
        id: DEMO_IDS.excecaoFeriasColegioX, espacoId: DEMO_IDS.espacoA, localId: DEMO_IDS.localColegioX,
        inicio: `${ano}-07-01`, fim: `${ano}-07-31`, tipo: 'sem_aula', descricao: 'Férias do Colégio X',
      },
      {
        id: DEMO_IDS.excecaoRecessoB, espacoId: DEMO_IDS.espacoB, localId: null,
        inicio: `${ano}-12-21`, fim: `${ano}-12-31`, tipo: 'sem_aula', descricao: 'Recesso de fim de ano',
      },
    ]).onConflictDoNothing()
    await db.insert(feriadosIgnorados).values([
      { id: DEMO_IDS.feriadoIgnoradoA, espacoId: DEMO_IDS.espacoA, data: `${ano}-10-12` },
      { id: DEMO_IDS.feriadoIgnoradoB, espacoId: DEMO_IDS.espacoB, data: `${ano}-10-12` },
    ]).onConflictDoNothing()

    // Gera compromissos dos próximos 14 dias nos dois espaços (idempotente por ON CONFLICT DO NOTHING).
    await gerarCompromissosNoBanco(db, { espacoId: DEMO_IDS.espacoA, agora })
    await gerarCompromissosNoBanco(db, { espacoId: DEMO_IDS.espacoB, agora })
  },
  async semearDepois(db, { agora }) {
    // Exemplos do dia, inclusive nos dias sem recorrência, sem alterar a grade semanal.
    const res = await db.execute<{ hoje: string; amanha: string }>(sql`
      select to_char((${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as hoje,
        to_char((${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date + 1, 'YYYY-MM-DD') as amanha
    `)
    const { hoje, amanha } = res.rows[0]!
    await db.insert(grupos).values({
      id: DEMO_IDS.grupoHojeSemEquipe, espacoId: DEMO_IDS.espacoA, localId: DEMO_IDS.localA,
      nome: 'Iniciação, demonstração do dia', diasSemana: [1], horaInicio: '19:30',
      duracaoMin: 60, inicioEm: hoje, fimEm: amanha,
    }).onConflictDoUpdate({ target: grupos.id, set: { inicioEm: hoje, fimEm: amanha } })
    await db.execute(sql`
      insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
      select ${DEMO_IDS.espacoA}::uuid, dados.grupo_id::uuid, dados.local_id::uuid,
        ${hoje}::date, dados.hora::time, 60, 'extra'
      from (values
        (${DEMO_IDS.grupoA}, ${DEMO_IDS.localColegioX}, '09:00'),
        (${DEMO_IDS.grupoA}, ${DEMO_IDS.localA}, '18:30'),
        (${DEMO_IDS.grupoHojeSemEquipe}, ${DEMO_IDS.localA}, '19:30')
      ) as dados(grupo_id, local_id, hora)
      where not exists (select 1 from public.compromissos c where c.espaco_id = ${DEMO_IDS.espacoA}::uuid
        and c.grupo_id = dados.grupo_id::uuid and c.dia = ${hoje}::date and c.hora_inicio = dados.hora::time)
    `)
  },

}
