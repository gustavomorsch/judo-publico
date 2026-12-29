import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import type {
  CanalContatoRecebido,
  SituacaoContatoRecebido,
  TipoReconhecidoContato,
} from '../../lib/atendimento.ts'
import { espacos, gerarId, membros } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Registro de cada contato recebido pelo WhatsApp (ATD.1). Nunca guarda o texto da mensagem:
// apenas metadados mínimos, telefone canônico e referência por ID.
export const contatosRecebidos = pgTable(
  'contatos_recebidos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    canal: text('canal').$type<CanalContatoRecebido>().notNull().default('whatsapp'),
    // Sempre na forma canônica de telefoneWhatsappCanonico (+55DDD9XXXXXXXX para celular BR).
    telefone: text('telefone').notNull(),
    pessoaId: uuid('pessoa_id'),
    tipoReconhecido: text('tipo_reconhecido').$type<TipoReconhecidoContato>().notNull(),
    // Hora em que a pessoa escreveu a primeira e a última mensagem deste contato (regra das 4 horas).
    recebidoEm: timestamp('recebido_em', { withTimezone: true }).notNull(),
    ultimaMensagemEm: timestamp('ultima_mensagem_em', { withTimezone: true }).notNull(),
    respondidoAutoEm: timestamp('respondido_auto_em', { withTimezone: true }),
    respondidoHumanoEm: timestamp('respondido_humano_em', { withTimezone: true }),
    // Primeira resposta humana do contato (ATD.4): preservada mesmo após reabertura dentro das 4 horas.
    primeiraRespostaHumanaEm: timestamp('primeira_resposta_humana_em', { withTimezone: true }),
    // Início da espera atual sem resposta nem resolução (ATD.4): fixado ao nascer ou ao reabrir.
    pendenteDesde: timestamp('pendente_desde', { withTimezone: true }),
    situacao: text('situacao').$type<SituacaoContatoRecebido>().notNull().default('pendente'),
    // Resolução manual na tela /pendentes (ATD.4): não altera situacao, que continua reservada à resposta humana.
    // resolvidoAte guarda a ultima_mensagem_em conhecida no momento da resolução; resolvidoEm guarda a hora real do toque.
    resolvidoPor: uuid('resolvido_por'),
    resolvidoEm: timestamp('resolvido_em', { withTimezone: true }),
    resolvidoAte: timestamp('resolvido_ate', { withTimezone: true }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('contatos_recebidos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'contatos_recebidos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'contatos_recebidos_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'contatos_recebidos_espaco_resolvido_por_fk',
      columns: [t.espacoId, t.resolvidoPor],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    index('contatos_recebidos_espaco_telefone_ultima_idx').on(
      t.espacoId,
      t.canal,
      t.telefone,
      t.ultimaMensagemEm.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('contatos_recebidos_espaco_ultima_idx').on(
      t.espacoId,
      t.ultimaMensagemEm.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('contatos_recebidos_espaco_situacao_idx').on(
      t.espacoId,
      t.situacao,
      t.ultimaMensagemEm.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('contatos_recebidos_espaco_pessoa_idx')
      .on(t.espacoId, t.pessoaId)
      .where(sql`${t.pessoaId} is not null`),
    index('contatos_recebidos_espaco_recebido_idx').on(
      t.espacoId,
      t.recebidoEm,
      t.id,
    ),
    check('contatos_recebidos_canal_valido', sql`${t.canal} is not null and ${t.canal} in ('whatsapp')`),
    check('contatos_recebidos_telefone_valido', sql`${t.telefone} ~ '^\\+[0-9]{8,20}$'`),
    check(
      'contatos_recebidos_tipo_valido',
      sql`${t.tipoReconhecido} is not null and ${t.tipoReconhecido} in ('cliente', 'contato_relacionado', 'ex_cliente', 'cadastro', 'desconhecido')`,
    ),
    check(
      'contatos_recebidos_pessoa_coerente',
      sql`(${t.tipoReconhecido} = 'desconhecido') = (${t.pessoaId} is null)`,
    ),
    check('contatos_recebidos_mensagens_ordem', sql`${t.ultimaMensagemEm} >= ${t.recebidoEm}`),
    check(
      'contatos_recebidos_situacao_valida',
      sql`${t.situacao} is not null and ${t.situacao} in ('pendente', 'respondido')`,
    ),
    check(
      'contatos_recebidos_situacao_coerente',
      sql`(${t.situacao} = 'respondido' and ${t.respondidoHumanoEm} is not null and ${t.respondidoHumanoEm} >= ${t.ultimaMensagemEm}) or (${t.situacao} = 'pendente' and (${t.respondidoHumanoEm} is null or ${t.respondidoHumanoEm} < ${t.ultimaMensagemEm}))`,
    ),
    check(
      'contatos_recebidos_resolvido_coerente',
      sql`(${t.resolvidoPor} is null and ${t.resolvidoEm} is null and ${t.resolvidoAte} is null) or (${t.resolvidoPor} is not null and ${t.resolvidoEm} is not null and ${t.resolvidoAte} is not null)`,
    ),
    check(
      'contatos_recebidos_primeira_resposta_coerente',
      sql`${t.primeiraRespostaHumanaEm} is null or (${t.respondidoHumanoEm} is not null and ${t.primeiraRespostaHumanaEm} >= ${t.recebidoEm})`,
    ),
    check(
      'contatos_recebidos_pendente_desde_coerente',
      sql`${t.pendenteDesde} is null or (${t.pendenteDesde} >= ${t.recebidoEm} and ${t.pendenteDesde} <= ${t.ultimaMensagemEm})`,
    ),
  ],
)

export type ContatoRecebidoRegistro = typeof contatosRecebidos.$inferSelect
export type NovoContatoRecebidoRegistro = typeof contatosRecebidos.$inferInsert
