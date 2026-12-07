import { sql } from 'drizzle-orm'
import { check, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { espacos, membros } from './esquema.ts'
import { gerarId } from './id.ts'

export const pedidosTitular = pgTable('pedidos_titular', {
  id: uuid('id').notNull().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  tipo: text('tipo').$type<'exportacao' | 'exclusao'>().notNull(),
  feitoPor: uuid('feito_por').notNull(),
  criadoEm: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
  feitoEm: timestamp('feito_em', { withTimezone: true }).notNull().defaultNow(),
  resumo: jsonb('resumo').$type<Record<string, number>>().notNull(),
}, (t) => [
  primaryKey({ columns: [t.espacoId, t.id] }),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.feitoPor], foreignColumns: [membros.espacoId, membros.usuarioId] }).onDelete('restrict'),
  check('pedidos_titular_tipo_valido', sql`${t.tipo} in ('exportacao', 'exclusao')`),
  check('pedidos_titular_resumo_objeto', sql`jsonb_typeof(${t.resumo}) = 'object'`),
  index('pedidos_titular_espaco_momento_idx').on(t.espacoId, t.feitoEm, t.id),
])
