import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import {
  CANAIS_MENSAGEM,
  CATEGORIAS_META_MODELO,
  SITUACOES_MENSAGEM,
  type CanalMensagem,
  type CategoriaMetaModelo,
  type SituacaoMensagem,
} from '../../lib/comunicacao.ts'
import { espacos, gerarId } from '../nucleo/index.ts'

export {
  CANAIS_MENSAGEM,
  CATEGORIAS_META_MODELO,
  SITUACOES_MENSAGEM,
  type CanalMensagem,
  type CategoriaMetaModelo,
  type SituacaoMensagem,
}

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

// Fila e histórico de mensagens preparadas para envio assistido pelo WhatsApp do dono (COM.2).
// A FK composta para pessoas é ligada em src/servidor/esquema.ts para evitar ciclo entre blocos.
export const criarTabelaMensagens = (pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'mensagens',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      telefone: text('telefone').notNull(),
      modeloChave: text('modelo_chave').notNull(),
      textoFinal: text('texto_final').notNull(),
      origemBloco: text('origem_bloco').notNull(),
      origemId: uuid('origem_id'),
      canal: text('canal').$type<CanalMensagem>().notNull().default('whatsapp_assistido'),
      situacao: text('situacao').$type<SituacaoMensagem>().notNull().default('preparada'),
      chaveIdempotencia: text('chave_idempotencia').notNull(),
      preparadaEm: momento('preparada_em'),
      enviadaEm: timestamp('enviada_em', { withTimezone: true }),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('mensagens_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('mensagens_espaco_chave_unique').on(t.espacoId, t.chaveIdempotencia),
      foreignKey({
        name: 'mensagens_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(pessoa
        ? [
            foreignKey({
              name: 'mensagens_espaco_pessoa_fk',
              columns: [t.espacoId, t.pessoaId],
              foreignColumns: [pessoa.espacoId, pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      index('mensagens_espaco_situacao_preparada_idx').on(t.espacoId, t.situacao, t.preparadaEm, t.id),
      index('mensagens_espaco_origem_idx').on(t.espacoId, t.origemBloco, t.situacao, t.preparadaEm, t.id),
      index('mensagens_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
      check(
        'mensagens_telefone_valido',
        sql`btrim(${t.telefone}) = ${t.telefone} and char_length(${t.telefone}) between 8 and 32 and ${t.telefone} ~ '^\\+?[0-9]+$'`,
      ),
      check(
        'mensagens_modelo_chave_valida',
        sql`btrim(${t.modeloChave}) = ${t.modeloChave} and ${t.modeloChave} ~ '^[a-z][a-z0-9_]{1,59}$'`,
      ),
      check(
        'mensagens_texto_final_valido',
        sql`btrim(${t.textoFinal}) = ${t.textoFinal} and char_length(${t.textoFinal}) between 1 and 4000`,
      ),
      check(
        'mensagens_origem_bloco_valida',
        sql`btrim(${t.origemBloco}) = ${t.origemBloco} and ${t.origemBloco} ~ '^[a-z][a-z0-9_]{1,39}$'`,
      ),
      check(
        'mensagens_canal_valido',
        sql`${t.canal} is not null and ${t.canal} in ('whatsapp_assistido')`,
      ),
      check(
        'mensagens_situacao_valida',
        sql`${t.situacao} is not null and ${t.situacao} in ('preparada', 'enviada', 'descartada')`,
      ),
      check(
        'mensagens_enviada_em_consistente',
        sql`(${t.situacao} in ('preparada', 'descartada') and ${t.enviadaEm} is null) or (${t.situacao} = 'enviada' and ${t.enviadaEm} is not null)`,
      ),
      check(
        'mensagens_chave_idempotencia_valida',
        sql`btrim(${t.chaveIdempotencia}) = ${t.chaveIdempotencia} and char_length(${t.chaveIdempotencia}) between 1 and 200`,
      ),
    ],
  )

export const mensagens = criarTabelaMensagens()

export type ModeloMensagemRegistro = typeof modelosMensagem.$inferSelect
export type NovoModeloMensagemRegistro = typeof modelosMensagem.$inferInsert
export type MensagemRegistro = typeof mensagens.$inferSelect
export type NovaMensagemRegistro = typeof mensagens.$inferInsert
