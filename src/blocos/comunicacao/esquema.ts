import { sql } from 'drizzle-orm'
import { check, foreignKey, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import {
  CATEGORIAS_META_MODELO,
  type CategoriaMetaModelo,
} from '../../lib/comunicacao.ts'
import { espacos, gerarId } from '../nucleo/index.ts'

export { CATEGORIAS_META_MODELO, type CategoriaMetaModelo }

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Personalizações de modelos de mensagem por espaço (COM.1).
// Guarda somente os modelos que o dono alterou; restaurar padrão apaga a linha.
export const modelosMensagem = pgTable(
  'modelos_mensagem',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    chave: text('chave').notNull(),
    titulo: text('titulo').notNull(),
    texto: text('texto').notNull(),
    categoriaMeta: text('categoria_meta').$type<CategoriaMetaModelo>().notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('modelos_mensagem_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('modelos_mensagem_espaco_chave_unique').on(t.espacoId, t.chave),
    foreignKey({
      name: 'modelos_mensagem_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    check(
      'modelos_mensagem_chave_valida',
      sql`btrim(${t.chave}) = ${t.chave} and ${t.chave} ~ '^[a-z][a-z0-9_]{1,59}$'`,
    ),
    check(
      'modelos_mensagem_titulo_valido',
      sql`btrim(${t.titulo}) = ${t.titulo} and char_length(${t.titulo}) between 1 and 120`,
    ),
    check(
      'modelos_mensagem_texto_valido',
      sql`btrim(${t.texto}) = ${t.texto} and char_length(${t.texto}) between 1 and 2000`,
    ),
    check(
      'modelos_mensagem_categoria_meta_valida',
      sql`${t.categoriaMeta} in ('utilidade', 'marketing')`,
    ),
  ],
)

export type ModeloMensagemRegistro = typeof modelosMensagem.$inferSelect
export type NovoModeloMensagemRegistro = typeof modelosMensagem.$inferInsert
