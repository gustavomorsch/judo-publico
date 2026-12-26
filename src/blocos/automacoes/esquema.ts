import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { espacos, gerarId } from '../nucleo/index.ts'

export const MODOS_RECEITA = ['aprovacao', 'automatico'] as const
export type ModoReceita = (typeof MODOS_RECEITA)[number]

// 'bloqueada' (regra de envio, COM.6) já é aceita pelo banco, mas nenhum código a produz ainda.
export const SITUACOES_EXECUCAO = [
  'aguardando_aprovacao',
  'agendada',
  'executada',
  'ignorada',
  'bloqueada',
  'falhou',
  'cancelada',
] as const
export type SituacaoExecucao = (typeof SITUACOES_EXECUCAO)[number]

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Estado de cada receita no espaço (AUT.2). A definição (gatilho, condição, espera e ação) fica em código.
export const receitas = pgTable(
  'receitas',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    chave: text('chave').notNull(),
    ligada: boolean('ligada').notNull().default(false),
    modo: text('modo').$type<ModoReceita>().notNull().default('aprovacao'),
    parametros: jsonb('parametros').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    // Fixado por gatilho ao ligar: acontecimento anterior a este momento nunca dispara a receita.
    ligadaEm: timestamp('ligada_em', { withTimezone: true }),
    // Momento do último evento lido pelo despachante. Volta a vazio quando a receita é religada.
    cursorEm: timestamp('cursor_em', { withTimezone: true }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('receitas_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('receitas_espaco_chave_unique').on(t.espacoId, t.chave),
    foreignKey({
      name: 'receitas_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    check('receitas_chave_valida', sql`char_length(${t.chave}) <= 120 and ${t.chave} ~ '^[a-z][a-z0-9_.]*$'`),
    check('receitas_modo_valido', sql`${t.modo} in ('aprovacao', 'automatico')`),
    check('receitas_parametros_objeto', sql`jsonb_typeof(${t.parametros}) = 'object'`),
    check('receitas_ligada_em_consistente', sql`not ${t.ligada} or ${t.ligadaEm} is not null`),
  ],
)

// Uma linha por acontecimento tratado por uma receita. Decisões do dono passam por função estreita.
export const execucoes = pgTable(
  'execucoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    receitaId: uuid('receita_id').notNull(),
    // Tipo do evento, ou 'horario'. gatilho_id é o evento, ou o alvo do horário.
    gatilhoTipo: text('gatilho_tipo').notNull(),
    gatilhoId: uuid('gatilho_id').notNull(),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    situacao: text('situacao').$type<SituacaoExecucao>().notNull().default('agendada'),
    executarEm: timestamp('executar_em', { withTimezone: true }).notNull(),
    // Somente IDs e códigos, nunca nome, telefone ou texto.
    resultado: jsonb('resultado').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    aguardandoDesde: timestamp('aguardando_desde', { withTimezone: true }),
    aprovacaoId: uuid('aprovacao_id'),
    previaAprovada: text('previa_aprovada'),
    concluidaEm: timestamp('concluida_em', { withTimezone: true }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('execucoes_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('execucoes_espaco_receita_chave_unique').on(t.espacoId, t.receitaId, t.chaveIdempotencia),
    foreignKey({
      name: 'execucoes_espaco_receita_fk',
      columns: [t.espacoId, t.receitaId],
      foreignColumns: [receitas.espacoId, receitas.id],
    }).onDelete('restrict'),
    index('execucoes_espaco_criado_idx').on(t.espacoId, t.criadoEm, t.id),
    index('execucoes_espaco_gatilho_idx').on(t.espacoId, t.gatilhoId),
    index('execucoes_aprovacao_idx').on(t.espacoId, t.aguardandoDesde, t.id)
      .where(sql`${t.situacao} = 'aguardando_aprovacao'`),
    check('execucoes_previa_aprovada_valida', sql`${t.previaAprovada} is null or ${t.previaAprovada} ~ '^[0-9a-f]{64}$'`),
    check(
      'execucoes_gatilho_tipo_valido',
      sql`char_length(${t.gatilhoTipo}) <= 120 and ${t.gatilhoTipo} ~ '^[a-z][a-z0-9_.]*$'`,
    ),
    check('execucoes_chave_valida', sql`char_length(${t.chaveIdempotencia}) between 1 and 200`),
    check(
      'execucoes_situacao_valida',
      sql`${t.situacao} in ('aguardando_aprovacao', 'agendada', 'executada', 'ignorada', 'bloqueada', 'falhou', 'cancelada')`,
    ),
    check('execucoes_resultado_objeto', sql`jsonb_typeof(${t.resultado}) = 'object'`),
    check(
      'execucoes_concluida_em_consistente',
      sql`(${t.situacao} in ('agendada', 'aguardando_aprovacao')) = (${t.concluidaEm} is null)`,
    ),
  ],
)

export type Receita = typeof receitas.$inferSelect
export type Execucao = typeof execucoes.$inferSelect
