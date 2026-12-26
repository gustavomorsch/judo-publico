import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import type { CanalPedidoAvaliacao, MotivoPedidoAvaliacao } from '../../lib/reputacao.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Pedido de avaliação ligado a uma pessoa do espaço (REP.1).
// A FK composta para links_acesso é composta em src/servidor/esquema.ts.
export const criarTabelaPedidosAvaliacao = (link?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'pedidos_avaliacao',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      motivo: text('motivo').$type<MotivoPedidoAvaliacao>().notNull().default('manual'),
      canal: text('canal').$type<CanalPedidoAvaliacao>().notNull().default('link'),
      linkId: uuid('link_id'),
      enviadoEm: momento('enviado_em'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('pedidos_avaliacao_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('pedidos_avaliacao_espaco_link_unique').on(t.espacoId, t.linkId),
      foreignKey({
        name: 'pedidos_avaliacao_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'pedidos_avaliacao_espaco_pessoa_fk',
        columns: [t.espacoId, t.pessoaId],
        foreignColumns: [pessoas.espacoId, pessoas.id],
      }).onDelete('restrict'),
      ...(link
        ? [
            foreignKey({
              name: 'pedidos_avaliacao_espaco_link_fk',
              columns: [t.espacoId, t.linkId],
              foreignColumns: [link.espacoId, link.id],
            }).onDelete('restrict'),
          ]
        : []),
      check(
        'pedidos_avaliacao_motivo_valido',
        sql`${t.motivo} is not null and ${t.motivo} in ('manual', 'troca_nivel', 'tempo_vinculo', 'evento', 'outro')`,
      ),
      check(
        'pedidos_avaliacao_canal_valido',
        sql`${t.canal} is not null and ${t.canal} in ('whatsapp', 'email', 'link', 'outro')`,
      ),
      index('pedidos_avaliacao_espaco_pessoa_idx').on(
        t.espacoId,
        t.pessoaId,
        t.enviadoEm.desc(),
        t.id.desc(),
      ),
    ],
  )

// Avaliação recebida pelo link pessoal (com pedido_id e pessoa_id) ou pelo link geral (sem pessoa) (REP.1).
export const criarTabelaAvaliacoes = (pedido?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'avaliacoes',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pedidoId: uuid('pedido_id'),
      pessoaId: uuid('pessoa_id'),
      nota: smallint('nota').notNull(),
      comentario: text('comentario'),
      clicouGoogle: boolean('clicou_google').notNull().default(false),
      clicouGoogleEm: timestamp('clicou_google_em', { withTimezone: true }),
      // Hash SHA-256 do token de uso restrito devolvido a quem respondeu para registrar clique no Google.
      cliqueTokenHash: text('clique_token_hash'),
      respondidoEm: momento('respondido_em'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('avaliacoes_espaco_id_id_unique').on(t.espacoId, t.id),
      uniqueIndex('avaliacoes_espaco_pedido_uidx')
        .on(t.espacoId, t.pedidoId)
        .where(sql`${t.pedidoId} is not null`),
      uniqueIndex('avaliacoes_clique_token_hash_uidx')
        .on(t.cliqueTokenHash)
        .where(sql`${t.cliqueTokenHash} is not null`),
      foreignKey({
        name: 'avaliacoes_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'avaliacoes_espaco_pessoa_fk',
        columns: [t.espacoId, t.pessoaId],
        foreignColumns: [pessoas.espacoId, pessoas.id],
      }).onDelete('restrict'),
      ...(pedido
        ? [
            foreignKey({
              name: 'avaliacoes_espaco_pedido_fk',
              columns: [t.espacoId, t.pedidoId],
              foreignColumns: [pedido.espacoId, pedido.id],
            }).onDelete('restrict'),
          ]
        : []),
      check('avaliacoes_nota_valida', sql`${t.nota} is not null and ${t.nota} between 1 and 5`),
      check(
        'avaliacoes_comentario_valido',
        sql`${t.comentario} is null or (btrim(${t.comentario}) = ${t.comentario} and char_length(${t.comentario}) between 1 and 1000)`,
      ),
      check(
        'avaliacoes_origem_coerente',
        sql`(${t.pedidoId} is null and ${t.pessoaId} is null) or (${t.pedidoId} is not null and ${t.pessoaId} is not null)`,
      ),
      check(
        'avaliacoes_clicou_google_coerente',
        sql`(not ${t.clicouGoogle} and ${t.clicouGoogleEm} is null) or (${t.clicouGoogle} and ${t.clicouGoogleEm} is not null)`,
      ),
      check(
        'avaliacoes_clique_token_hash_valido',
        sql`${t.cliqueTokenHash} is null or ${t.cliqueTokenHash} ~ '^[0-9a-f]{64}$'`,
      ),
      index('avaliacoes_espaco_respondido_idx').on(
        t.espacoId,
        t.respondidoEm.desc(),
        t.id.desc(),
      ),
      index('avaliacoes_espaco_pessoa_idx')
        .on(t.espacoId, t.pessoaId, t.respondidoEm.desc(), t.id.desc())
        .where(sql`${t.pessoaId} is not null`),
    ],
  )

export const pedidosAvaliacao = criarTabelaPedidosAvaliacao()
export const avaliacoes = criarTabelaAvaliacoes()

export type PedidoAvaliacao = typeof pedidosAvaliacao.$inferSelect
export type NovoPedidoAvaliacao = typeof pedidosAvaliacao.$inferInsert
export type Avaliacao = typeof avaliacoes.$inferSelect
export type NovaAvaliacao = typeof avaliacoes.$inferInsert
