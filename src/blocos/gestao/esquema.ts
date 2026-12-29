import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { espacos, gerarId, membros } from '../nucleo/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Metas do espaço ligadas a um indicador do catálogo (GES.4).
// valor_inicial guarda a foto do indicador na criação para medir velocidade real de avanço ou redução.
// Restrita a dono e rahz na rota e na RLS, pois pode conter metas financeiras (PR-11).
export const metas = pgTable(
  'metas',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    indicadorId: text('indicador_id').notNull(),
    inicio: date('inicio', { mode: 'string' }).notNull(),
    fim: date('fim', { mode: 'string' }).notNull(),
    valorInicial: integer('valor_inicial'),
    valorAlvo: integer('valor_alvo').notNull(),
    ativa: boolean('ativa').notNull().default(true),
    criadoPor: uuid('criado_por').notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('metas_espaco_id_id_unique').on(t.espacoId, t.id),
    uniqueIndex('metas_espaco_indicador_ativa_uidx')
      .on(t.espacoId, t.indicadorId)
      .where(sql`${t.ativa} = true`),
    foreignKey({
      name: 'metas_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'metas_espaco_criado_por_fk',
      columns: [t.espacoId, t.criadoPor],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    index('metas_espaco_ativa_fim_idx').on(t.espacoId, t.ativa, t.fim),
    check(
      'metas_indicador_id_valido',
      sql`${t.indicadorId} is not null and btrim(${t.indicadorId}) = ${t.indicadorId} and char_length(${t.indicadorId}) between 3 and 120 and ${t.indicadorId} ~ '^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$'`,
    ),
    check(
      'metas_periodo_valido',
      sql`${t.inicio} is not null and ${t.fim} is not null and ${t.fim} >= ${t.inicio}`,
    ),
    check(
      'metas_valor_alvo_valido',
      sql`${t.valorAlvo} is not null and ${t.valorAlvo} >= 0 and ${t.valorAlvo} <= 1000000000`,
    ),
    check(
      'metas_valor_inicial_valido',
      sql`${t.valorInicial} is null or (${t.valorInicial} >= 0 and ${t.valorInicial} <= 1000000000)`,
    ),
  ],
)

export type Meta = typeof metas.$inferSelect
export type NovaMeta = typeof metas.$inferInsert

// Registro de toques no botão de próxima ação dos cartões de indicadores explicados (GES.5).
// Tabela append-only (sem UPDATE nem DELETE para app_usuario): autor e hora vêm da sessão/banco.
export const toquesAcao = pgTable(
  'toques_acao',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    indicadorId: text('indicador_id').notNull(),
    membroId: uuid('membro_id').notNull(),
    tocadoEm: momento('tocado_em'),
  },
  (t) => [
    unique('toques_acao_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'toques_acao_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'toques_acao_espaco_membro_fk',
      columns: [t.espacoId, t.membroId],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    index('toques_acao_espaco_tocado_idx').on(t.espacoId, t.tocadoEm.desc(), t.id.desc()),
    check(
      'toques_acao_indicador_id_valido',
      sql`${t.indicadorId} is not null and btrim(${t.indicadorId}) = ${t.indicadorId} and char_length(${t.indicadorId}) between 3 and 120 and ${t.indicadorId} ~ '^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$'`,
    ),
  ],
)

export type ToqueAcao = typeof toquesAcao.$inferSelect
export type NovoToqueAcao = typeof toquesAcao.$inferInsert
