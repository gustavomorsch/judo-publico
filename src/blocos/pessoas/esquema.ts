import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import type { MotivoSaidaVinculo, TipoRelacao, ValoresCamposExtras } from '../../pacotes/tipos.ts'
import type { FiltrosSegmento } from '../../lib/segmentos.ts'
import { espacos, gerarId, membros } from '../nucleo/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

export const organizacoes = pgTable(
  'organizacoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    tipo: text('tipo').notNull(),
    observacao: text('observacao'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('organizacoes_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'organizacoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    index('organizacoes_espaco_nome_idx').on(t.espacoId, t.nome),
    check('organizacoes_nome_tamanho', sql`char_length(trim(${t.nome})) > 0 and char_length(${t.nome}) <= 200`),
    check('organizacoes_tipo_valido', sql`${t.tipo} in ('parceira', 'cliente', 'outra')`),
    check(
      'organizacoes_observacao_tamanho',
      sql`${t.observacao} is null or (btrim(${t.observacao}) = ${t.observacao} and char_length(${t.observacao}) between 1 and 1000)`,
    ),
  ],
)

export const pessoas = pgTable(
  'pessoas',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    organizacaoId: uuid('organizacao_id'),
    nome: text('nome').notNull(),
    nomeBusca: text('nome_busca').notNull().default(''),
    email: text('email'),
    telefone: text('telefone'),
    origem: text('origem'),
    dataNascimento: date('data_nascimento', { mode: 'string' }),
    veioDe: text('veio_de'),
    camposExtras: jsonb('campos_extras').$type<ValoresCamposExtras>().notNull().default(sql`'{}'::jsonb`),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('pessoas_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'pessoas_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'pessoas_espaco_organizacao_fk',
      columns: [t.espacoId, t.organizacaoId],
      foreignColumns: [organizacoes.espacoId, organizacoes.id],
    }).onDelete('restrict'),
    index('pessoas_espaco_telefone_idx').on(t.espacoId, t.telefone),
    index('pessoas_espaco_organizacao_idx').on(t.espacoId, t.organizacaoId),
    index('pessoas_espaco_nome_idx').on(t.espacoId, t.nome),
    index('pessoas_espaco_nome_busca_idx').on(t.espacoId, t.nomeBusca.op('text_pattern_ops'), t.id),
    check('pessoas_nome_tamanho', sql`char_length(trim(${t.nome})) > 0 and char_length(${t.nome}) <= 200`),
    check(
      'pessoas_email_tamanho',
      sql`${t.email} is null or (char_length(trim(${t.email})) > 0 and char_length(${t.email}) <= 254)`,
    ),
    check(
      'pessoas_origem_tamanho',
      sql`${t.origem} is null or (char_length(trim(${t.origem})) > 0 and char_length(${t.origem}) <= 60)`,
    ),
    check(
      'pessoas_telefone_tamanho',
      sql`${t.telefone} is null or (char_length(trim(${t.telefone})) > 0 and char_length(${t.telefone}) <= 20)`,
    ),
    check(
      'pessoas_data_nascimento_valida',
      sql`${t.dataNascimento} is null or (${t.dataNascimento} >= date '1900-01-01' and ${t.dataNascimento} <= current_date)`,
    ),
    check(
      'pessoas_veio_de_tamanho',
      sql`${t.veioDe} is null or (btrim(${t.veioDe}) = ${t.veioDe} and char_length(${t.veioDe}) between 1 and 80)`,
    ),
    check(
      'pessoas_campos_extras_objeto',
      sql`jsonb_typeof(${t.camposExtras}) = 'object'`,
    ),
  ],
)

export const relacoes = pgTable(
  'relacoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    relacionadaId: uuid('relacionada_id').notNull(),
    tipo: text('tipo').$type<TipoRelacao>().notNull(),
    financeiro: boolean('financeiro').notNull().default(false),
    contatoPrincipal: boolean('contato_principal').notNull().default(false),
    podeBuscar: boolean('pode_buscar').notNull().default(false),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('relacoes_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('relacoes_espaco_pessoa_relacionada_unique').on(t.espacoId, t.pessoaId, t.relacionadaId),
    foreignKey({
      name: 'relacoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'relacoes_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'relacoes_espaco_relacionada_fk',
      columns: [t.espacoId, t.relacionadaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    uniqueIndex('relacoes_espaco_contato_principal_uidx')
      .on(t.espacoId, t.pessoaId)
      .where(sql`${t.contatoPrincipal}`),
    uniqueIndex('relacoes_espaco_financeiro_uidx')
      .on(t.espacoId, t.pessoaId)
      .where(sql`${t.financeiro}`),
    // Impede ciclo direto (A -> B e B -> A) de forma atômica, inclusive sob concorrência READ COMMITTED.
    uniqueIndex('relacoes_espaco_par_sem_ciclo_uidx').on(
      t.espacoId,
      sql`least(${t.pessoaId}, ${t.relacionadaId})`,
      sql`greatest(${t.pessoaId}, ${t.relacionadaId})`,
    ),
    index('relacoes_espaco_relacionada_idx').on(t.espacoId, t.relacionadaId),
    check('relacoes_pessoas_distintas', sql`${t.pessoaId} <> ${t.relacionadaId}`),
    check(
      'relacoes_tipo_valido',
      sql`${t.tipo} in ('mae', 'pai', 'responsavel_legal', 'avo_f', 'avo_m', 'outro')`,
    ),
  ],
)

// As FKs compostas para grupos e locais são ligadas em servidor/esquema.ts para evitar ciclo entre blocos.
export const criarTabelaVinculos = (refs?: {
  grupo: { espacoId: AnyPgColumn; id: AnyPgColumn }
  local: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) =>
  pgTable(
    'vinculos',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      grupoId: uuid('grupo_id').notNull(),
      localId: uuid('local_id').notNull(),
      inicioEm: date('inicio_em', { mode: 'string' }).notNull(),
      fimEm: date('fim_em', { mode: 'string' }),
      motivoSaida: text('motivo_saida').$type<MotivoSaidaVinculo>(),
      observacaoSaida: text('observacao_saida'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('vinculos_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'vinculos_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'vinculos_espaco_pessoa_fk',
        columns: [t.espacoId, t.pessoaId],
        foreignColumns: [pessoas.espacoId, pessoas.id],
      }).onDelete('restrict'),
      ...(refs?.grupo
        ? [
            foreignKey({
              name: 'vinculos_espaco_grupo_fk',
              columns: [t.espacoId, t.grupoId],
              foreignColumns: [refs.grupo.espacoId, refs.grupo.id],
            }).onDelete('restrict'),
          ]
        : []),
      ...(refs?.local
        ? [
            foreignKey({
              name: 'vinculos_espaco_local_fk',
              columns: [t.espacoId, t.localId],
              foreignColumns: [refs.local.espacoId, refs.local.id],
            }).onDelete('restrict'),
          ]
        : []),
      uniqueIndex('vinculos_espaco_pessoa_grupo_aberto_uidx')
        .on(t.espacoId, t.pessoaId, t.grupoId)
        .where(sql`${t.fimEm} is null`),
      index('vinculos_espaco_pessoa_inicio_idx').on(
        t.espacoId,
        t.pessoaId,
        t.inicioEm,
        t.criadoEm,
        t.id,
      ),
      index('vinculos_espaco_grupo_fim_idx').on(t.espacoId, t.grupoId, t.fimEm),
      index('vinculos_espaco_fim_pessoa_idx').on(t.espacoId, t.fimEm, t.pessoaId),
      check('vinculos_periodo_valido', sql`${t.fimEm} is null or ${t.fimEm} >= ${t.inicioEm}`),
      check(
        'vinculos_motivo_saida_valido',
        sql`(${t.fimEm} is null and ${t.motivoSaida} is null) or (${t.fimEm} is not null and ${t.motivoSaida} is not null and ${t.motivoSaida} in ('mudou_de_cidade', 'horario', 'financeiro', 'perdeu_interesse', 'outra_academia', 'troca_de_grupo', 'outro'))`,
      ),
      check(
        'vinculos_observacao_saida_valida',
        sql`(${t.fimEm} is null and ${t.observacaoSaida} is null) or (${t.fimEm} is not null and (${t.observacaoSaida} is null or (btrim(${t.observacaoSaida}) = ${t.observacaoSaida} and char_length(${t.observacaoSaida}) between 1 and 500)))`,
      ),
    ],
  )

export const vinculos = criarTabelaVinculos()

// Lista salva (PES.10): guarda só os filtros, nunca as pessoas. Não tem edição, por isso não tem atualizado_em.
export const segmentos = pgTable(
  'segmentos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    filtros: jsonb('filtros').$type<FiltrosSegmento>().notNull(),
    criadoPor: uuid('criado_por').notNull(),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('segmentos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'segmentos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'segmentos_espaco_criado_por_fk',
      columns: [t.espacoId, t.criadoPor],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    uniqueIndex('segmentos_espaco_nome_uidx').on(t.espacoId, sql`lower(${t.nome})`),
    check('segmentos_nome_valido', sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and 80`),
    check(
      'segmentos_filtros_validos',
      sql`jsonb_typeof(${t.filtros}) = 'object' and ${t.filtros} <> '{}'::jsonb and char_length(${t.filtros}::text) <= 2000`,
    ),
  ],
)

export type Segmento = typeof segmentos.$inferSelect
export type Organizacao = typeof organizacoes.$inferSelect
export type NovaOrganizacao = typeof organizacoes.$inferInsert
export type Pessoa = typeof pessoas.$inferSelect
export type NovaPessoa = typeof pessoas.$inferInsert
export type Relacao = typeof relacoes.$inferSelect
export type NovaRelacao = typeof relacoes.$inferInsert
export type Vinculo = typeof vinculos.$inferSelect
export type NovoVinculo = typeof vinculos.$inferInsert
