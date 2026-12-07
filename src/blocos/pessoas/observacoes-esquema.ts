import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, index, pgTable, text, timestamp, unique, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'
import { espacos, gerarId, membros } from '../nucleo/index.ts'
import { pessoas } from './esquema.ts'

export const criarTabelaObservacoes = (compromisso?: { espacoId: AnyPgColumn; id: AnyPgColumn }) => pgTable('observacoes', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  pessoaId: uuid('pessoa_id').notNull(),
  texto: text('texto').notNull(),
  saude: boolean('saude').notNull().default(false),
  compromissoId: uuid('compromisso_id'),
  autorId: uuid('autor_id').notNull(),
  criadoEm: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('observacoes_espaco_id_id_unique').on(t.espacoId, t.id),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.pessoaId], foreignColumns: [pessoas.espacoId, pessoas.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.autorId], foreignColumns: [membros.espacoId, membros.usuarioId] }).onDelete('restrict'),
  ...(compromisso ? [foreignKey({ name: 'observacoes_espaco_compromisso_fk', columns: [t.espacoId, t.compromissoId], foreignColumns: [compromisso.espacoId, compromisso.id] }).onDelete('restrict')] : []),
  check('observacoes_texto_tamanho', sql`char_length(btrim(${t.texto})) > 0 and char_length(${t.texto}) <= 1000`),
  index('observacoes_espaco_pessoa_criado_idx').on(t.espacoId, t.pessoaId, t.criadoEm, t.id),
])
export const observacoes = criarTabelaObservacoes()

export const leiturasSaude = pgTable('leituras_saude', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  observacaoId: uuid('observacao_id').notNull(),
  leitorId: uuid('leitor_id').notNull(),
  lidoEm: timestamp('lido_em', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('leituras_saude_espaco_id_id_unique').on(t.espacoId, t.id),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.observacaoId], foreignColumns: [observacoes.espacoId, observacoes.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.leitorId], foreignColumns: [membros.espacoId, membros.usuarioId] }).onDelete('restrict'),
  index('leituras_saude_espaco_observacao_lido_idx').on(t.espacoId, t.observacaoId, t.lidoEm),
])
