import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  SITUACOES_COMPROMISSO,
  TIPOS_COMPROMISSO,
  type SituacaoCompromisso,
  type TipoCompromisso,
} from '../../lib/agenda.ts'
import type { AbrangenciaFeriado, TipoExcecaoLocal } from '../../lib/calendario.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { organizacoes } from '../pessoas/index.ts'

export {
  SITUACOES_COMPROMISSO,
  TIPOS_COMPROMISSO,
  type SituacaoCompromisso,
  type TipoCompromisso,
}

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

export const locais = pgTable(
  'locais',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    tipo: text('tipo').notNull(),
    endereco: text('endereco'),
    organizacaoId: uuid('organizacao_id'),
    ativo: boolean('ativo').notNull().default(true),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('locais_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'locais_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'locais_espaco_organizacao_fk',
      columns: [t.espacoId, t.organizacaoId],
      foreignColumns: [organizacoes.espacoId, organizacoes.id],
    }).onDelete('restrict'),
    index('locais_espaco_ativo_nome_idx').on(t.espacoId, t.ativo, t.nome),
    index('locais_espaco_organizacao_idx').on(t.espacoId, t.organizacaoId),
    check('locais_tipo_valido', sql`${t.tipo} in ('sede', 'colegio_parceiro', 'outro')`),
    check('locais_nome_tamanho', sql`char_length(trim(${t.nome})) > 0 and char_length(${t.nome}) <= 200`),
    check(
      'locais_endereco_tamanho',
      sql`${t.endereco} is null or (char_length(trim(${t.endereco})) > 0 and char_length(${t.endereco}) <= 300)`,
    ),
  ],
)

export const grupos = pgTable(
  'grupos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    localId: uuid('local_id').notNull(),
    nome: text('nome').notNull(),
    diasSemana: smallint('dias_semana').array().$type<number[]>().notNull(),
    horaInicio: time('hora_inicio').notNull(),
    duracaoMin: smallint('duracao_min').notNull(),
    idadeMin: smallint('idade_min'),
    idadeMax: smallint('idade_max'),
    capacidade: smallint('capacidade'),
    inicioEm: date('inicio_em', { mode: 'string' }).notNull(),
    // Primeiro dia sem o grupo (exclusivo): encerrar hoje grava hoje e o grupo sai dos ativos no mesmo dia.
    fimEm: date('fim_em', { mode: 'string' }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('grupos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'grupos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'grupos_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    index('grupos_espaco_local_fim_idx').on(t.espacoId, t.localId, t.fimEm),
    index('grupos_espaco_fim_nome_idx').on(t.espacoId, t.fimEm, t.nome),
    check('grupos_nome_valido', sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and 120`),
    check(
      'grupos_dias_semana_validos',
      sql`case when array_ndims(${t.diasSemana}) = 1 then
        cardinality(${t.diasSemana}) between 1 and 7
        and ${t.diasSemana} <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
        and array_position(${t.diasSemana}, null) is null
        and ${sql.join([1, 2, 3, 4, 5, 6, 7].map((dia) => sql`cardinality(array_positions(${t.diasSemana}, ${dia}::smallint)) <= 1`.inlineParams()), sql` and `)}
        else false end`,
    ),
    check('grupos_duracao_min_valida', sql`${t.duracaoMin} between 15 and 480`),
    check('grupos_idade_min_valida', sql`${t.idadeMin} is null or ${t.idadeMin} between 0 and 120`),
    check('grupos_idade_max_valida', sql`${t.idadeMax} is null or ${t.idadeMax} between 0 and 120`),
    check('grupos_idade_intervalo_valido', sql`${t.idadeMin} is null or ${t.idadeMax} is null or ${t.idadeMin} <= ${t.idadeMax}`),
    check('grupos_capacidade_valida', sql`${t.capacidade} is null or ${t.capacidade} between 1 and 500`),
    check('grupos_periodo_valido', sql`${t.fimEm} is null or ${t.fimEm} >= ${t.inicioEm}`),
  ],
)

export const compromissos = pgTable(
  'compromissos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    espacoId: uuid('espaco_id').notNull(),
    grupoId: uuid('grupo_id'),
    localId: uuid('local_id').notNull(),
    // Data e hora locais no fuso espacos.fuso, nunca UTC.
    dia: date('dia', { mode: 'string' }).notNull(),
    horaInicio: time('hora_inicio').notNull(),
    duracaoMin: smallint('duracao_min').notNull(),
    situacao: text('situacao').$type<SituacaoCompromisso>().notNull().default('prevista'),
    tipo: text('tipo').$type<TipoCompromisso>().notNull().default('grupo'),
    origemId: uuid('origem_id'),
    motivoCancelamento: text('motivo_cancelamento'),
    // Período do calendário que cancelou o compromisso (AGD.9). Só ao apagar esse período ele volta.
    excecaoId: uuid('excecao_id'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('compromissos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'compromissos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'compromissos_espaco_grupo_fk',
      columns: [t.espacoId, t.grupoId],
      foreignColumns: [grupos.espacoId, grupos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'compromissos_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    uniqueIndex('compromissos_espaco_grupo_dia_hora_uidx')
      .on(t.espacoId, t.grupoId, t.dia, t.horaInicio)
      .where(sql`${t.tipo} = 'grupo'`),
    // Remarcação (AGD.5): a aula extra aponta para a original do mesmo espaço, uma única vez.
    foreignKey({
      name: 'compromissos_espaco_origem_fk',
      columns: [t.espacoId, t.origemId],
      foreignColumns: [t.espacoId, t.id],
    }).onDelete('restrict'),
    uniqueIndex('compromissos_espaco_origem_uidx')
      .on(t.espacoId, t.origemId)
      .where(sql`${t.origemId} is not null`),
    foreignKey({
      name: 'compromissos_espaco_excecao_fk',
      columns: [t.espacoId, t.excecaoId],
      foreignColumns: [excecoesLocal.espacoId, excecoesLocal.id],
    }).onDelete('restrict'),
    index('compromissos_espaco_excecao_idx')
      .on(t.espacoId, t.excecaoId)
      .where(sql`${t.excecaoId} is not null`),
    index('compromissos_espaco_dia_hora_idx').on(t.espacoId, t.dia, t.horaInicio),
    index('compromissos_espaco_grupo_dia_idx').on(t.espacoId, t.grupoId, t.dia),
    check('compromissos_situacao_valida', sql`${t.situacao} in ('prevista', 'realizada', 'cancelada')`),
    check('compromissos_tipo_valido', sql`${t.tipo} in ('grupo', 'extra')`),
    check('compromissos_duracao_min_valida', sql`${t.duracaoMin} between 15 and 480`),
    check('compromissos_grupo_obrigatorio', sql`${t.tipo} <> 'grupo' or ${t.grupoId} is not null`),
    check(
      'compromissos_motivo_cancelamento_valido',
      sql`(${t.situacao} = 'cancelada' and ${t.motivoCancelamento} is not null and ${t.motivoCancelamento} in ('chuva', 'feriado', 'equipe_ausente', 'evento_parceiro', 'outro', 'remarcada', 'recesso')) or (${t.situacao} <> 'cancelada' and ${t.motivoCancelamento} is null)`,
    ),
    check(
      'compromissos_excecao_so_em_recesso',
      sql`${t.excecaoId} is null or (${t.motivoCancelamento} is not null and ${t.motivoCancelamento} = 'recesso')`,
    ),
  ],
)

// Única tabela global do bloco (AGD.8): dado de referência, só leitura, carregado por migration.
export const feriados = pgTable(
  'feriados',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    data: date('data', { mode: 'string' }).notNull(),
    nome: text('nome').notNull(),
    abrangencia: text('abrangencia').$type<AbrangenciaFeriado>().notNull(),
    uf: text('uf'),
    municipioIbge: text('municipio_ibge'),
  },
  (t) => [
    unique('feriados_data_nome_lugar_unique').on(t.data, t.nome, t.uf, t.municipioIbge).nullsNotDistinct(),
    check('feriados_nome_valido', sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and 120`),
    check(
      'feriados_abrangencia_valida',
      sql`case ${t.abrangencia}
        when 'nacional' then ${t.uf} is null and ${t.municipioIbge} is null
        when 'estadual' then ${t.uf} is not null and ${t.uf} ~ '^[A-Z]{2}$' and ${t.municipioIbge} is null
        when 'municipal' then ${t.uf} is not null and ${t.uf} ~ '^[A-Z]{2}$' and ${t.municipioIbge} is not null and ${t.municipioIbge} ~ '^[0-9]{7}$'
        else false end`,
    ),
  ],
)

// Só cria e apaga, sem edição: por isso não há atualizado_em.
export const excecoesLocal = pgTable(
  'excecoes_local',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    // Vazio: vale em todos os locais do espaço.
    localId: uuid('local_id'),
    // Datas locais no fuso do espaço, inclusivas nas duas pontas.
    inicio: date('inicio', { mode: 'string' }).notNull(),
    fim: date('fim', { mode: 'string' }).notNull(),
    tipo: text('tipo').$type<TipoExcecaoLocal>().notNull(),
    descricao: text('descricao').notNull(),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('excecoes_local_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('excecoes_local_espaco_local_periodo_unique').on(t.espacoId, t.localId, t.inicio, t.fim).nullsNotDistinct(),
    foreignKey({
      name: 'excecoes_local_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'excecoes_local_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    index('excecoes_local_espaco_inicio_fim_idx').on(t.espacoId, t.inicio, t.fim),
    check('excecoes_local_periodo_valido', sql`${t.fim} >= ${t.inicio} and ${t.fim} - ${t.inicio} < 366`),
    check('excecoes_local_tipo_valido', sql`${t.tipo} in ('sem_aula', 'horario_especial')`),
    check(
      'excecoes_local_descricao_valida',
      sql`btrim(${t.descricao}) = ${t.descricao} and char_length(${t.descricao}) between 1 and 120`,
    ),
  ],
)

// "Temos aula neste feriado": vale para o espaço inteiro e por data.
export const feriadosIgnorados = pgTable(
  'feriados_ignorados',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    data: date('data', { mode: 'string' }).notNull(),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('feriados_ignorados_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('feriados_ignorados_espaco_data_unique').on(t.espacoId, t.data),
    foreignKey({
      name: 'feriados_ignorados_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
  ],
)

export type Local = typeof locais.$inferSelect
export type NovoLocal = typeof locais.$inferInsert
export type Grupo = typeof grupos.$inferSelect
export type NovoGrupo = typeof grupos.$inferInsert
export type Compromisso = typeof compromissos.$inferSelect
export type NovoCompromisso = typeof compromissos.$inferInsert
