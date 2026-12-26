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
  uuid,
} from 'drizzle-orm/pg-core'
import { ORIGENS_PROGRESSAO, type OrigemProgressao } from '../../lib/niveis.ts'
import { espacos, gerarId, membros } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

export { ORIGENS_PROGRESSAO, type OrigemProgressao }

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Escala de níveis do espaço, em ordem (o nome de tela vem do dicionário). Desativar tira das novas progressões e preserva o histórico.
export const niveis = pgTable(
  'niveis',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    escala: text('escala').notNull(),
    nome: text('nome').notNull(),
    ordem: integer('ordem').notNull(),
    cor: text('cor'),
    ativo: boolean('ativo').notNull().default(true),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('niveis_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'niveis_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    index('niveis_espaco_escala_ordem_idx').on(t.espacoId, t.escala, t.ordem),
    check('niveis_escala_valida', sql`${t.escala} ~ '^[a-z][a-z0-9_]{0,59}$'`),
    check('niveis_nome_tamanho', sql`char_length(trim(${t.nome})) > 0 and char_length(${t.nome}) <= 200`),
    check('niveis_ordem_positiva', sql`${t.ordem} >= 1`),
    check('niveis_cor_valida', sql`${t.cor} is null or ${t.cor} ~ '^#[0-9a-f]{6}$'`),
  ],
)

// Histórico de progressões: cada troca de nível com o dia e quem concedeu. Só acréscimo (sem UPDATE e sem DELETE).
export const progressoes = pgTable(
  'progressoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    nivelId: uuid('nivel_id').notNull(),
    concedidaEm: date('concedida_em').notNull(),
    concedidaPor: uuid('concedida_por'),
    corrigeId: uuid('corrige_id'),
    origem: text('origem').$type<OrigemProgressao>().notNull(),
    observacao: text('observacao'),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('progressoes_correcao_unica').on(t.espacoId, t.corrigeId),
    foreignKey({ name: 'progressoes_correcao_fk', columns: [t.espacoId, t.corrigeId], foreignColumns: [t.espacoId, t.id] }).onDelete('restrict'),
    unique('progressoes_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'progressoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'progressoes_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'progressoes_espaco_nivel_fk',
      columns: [t.espacoId, t.nivelId],
      foreignColumns: [niveis.espacoId, niveis.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'progressoes_espaco_concedida_por_fk',
      columns: [t.espacoId, t.concedidaPor],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    index('progressoes_espaco_pessoa_concedida_idx').on(t.espacoId, t.pessoaId, t.concedidaEm),
    index('progressoes_espaco_nivel_idx').on(t.espacoId, t.nivelId),
    check('progressoes_origem_valida', sql`${t.origem} in ('importacao', 'exame', 'manual', 'correcao')`),
    check(
      'progressoes_observacao_tamanho',
      sql`${t.observacao} is null or (btrim(${t.observacao}) = ${t.observacao} and char_length(${t.observacao}) between 1 and 500)`,
    ),
  ],
)

// Critério para prestar a avaliação estando neste nível, rumo ao seguinte (NIV.3).
// Sem linha, vale o valor inicial do pacote; a linha nasce quando o dono grava ou confirma o critério.
export const criteriosNivel = pgTable(
  'criterios_nivel',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nivelId: uuid('nivel_id').notNull(),
    mesesMinimos: integer('meses_minimos').notNull(),
    frequenciaMinima: integer('frequencia_minima').notNull(),
    periodoFrequenciaMeses: integer('periodo_frequencia_meses').notNull(),
    idadeMinima: integer('idade_minima'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('criterios_nivel_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('criterios_nivel_espaco_nivel_unique').on(t.espacoId, t.nivelId),
    foreignKey({
      name: 'criterios_nivel_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'criterios_nivel_espaco_nivel_fk',
      columns: [t.espacoId, t.nivelId],
      foreignColumns: [niveis.espacoId, niveis.id],
    }).onDelete('restrict'),
    check('criterios_nivel_meses_validos', sql`${t.mesesMinimos} between 0 and 120`),
    check('criterios_nivel_frequencia_valida', sql`${t.frequenciaMinima} between 0 and 100`),
    check('criterios_nivel_periodo_valido', sql`${t.periodoFrequenciaMeses} between 1 and 24`),
    check('criterios_nivel_idade_valida', sql`${t.idadeMinima} is null or ${t.idadeMinima} between 1 and 100`),
  ],
)

// Lista confirmada para uma data de avaliação (NIV.3). Só acréscimo: confirmar de novo cria outra lista.
export const listasElegibilidade = pgTable(
  'listas_elegibilidade',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    dataAvaliacao: date('data_avaliacao').notNull(),
    confirmadaPor: uuid('confirmada_por').notNull(),
    confirmadaEm: momento('confirmada_em'),
  },
  (t) => [
    unique('listas_elegibilidade_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'listas_elegibilidade_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'listas_elegibilidade_espaco_confirmada_por_fk',
      columns: [t.espacoId, t.confirmadaPor],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    index('listas_elegibilidade_espaco_data_idx').on(t.espacoId, t.dataAvaliacao, t.confirmadaEm),
  ],
)

// Quem o sistema sugeriu e quem ficou na lista. Sugerido sem incluído foi desmarcado; incluído sem sugerido foi marcado à mão.
export const listasElegibilidadeItens = pgTable(
  'listas_elegibilidade_itens',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    listaId: uuid('lista_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    nivelId: uuid('nivel_id').notNull(),
    proximoNivelId: uuid('proximo_nivel_id').notNull(),
    sugerido: boolean('sugerido').notNull(),
    incluido: boolean('incluido').notNull(),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('listas_elegibilidade_itens_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('listas_elegibilidade_itens_pessoa_unica').on(t.espacoId, t.listaId, t.pessoaId),
    foreignKey({
      name: 'listas_elegibilidade_itens_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'listas_elegibilidade_itens_espaco_lista_fk',
      columns: [t.espacoId, t.listaId],
      foreignColumns: [listasElegibilidade.espacoId, listasElegibilidade.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'listas_elegibilidade_itens_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'listas_elegibilidade_itens_espaco_nivel_fk',
      columns: [t.espacoId, t.nivelId],
      foreignColumns: [niveis.espacoId, niveis.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'listas_elegibilidade_itens_espaco_proximo_nivel_fk',
      columns: [t.espacoId, t.proximoNivelId],
      foreignColumns: [niveis.espacoId, niveis.id],
    }).onDelete('restrict'),
    index('listas_elegibilidade_itens_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
    check('listas_elegibilidade_itens_decisao_valida', sql`${t.sugerido} or ${t.incluido}`),
  ],
)

export type Nivel = typeof niveis.$inferSelect
export type NovoNivel = typeof niveis.$inferInsert
export type Progressao = typeof progressoes.$inferSelect
export type NovaProgressao = typeof progressoes.$inferInsert
