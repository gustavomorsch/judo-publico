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
import { SITUACOES_PRESENCA, type SituacaoPresenca } from '../../lib/presencas.ts'
import { espacos, membros } from '../nucleo/index.ts'

export { SITUACOES_PRESENCA, type SituacaoPresenca }

type ReferenciaEspaco = { espacoId: AnyPgColumn; id: AnyPgColumn }

// Cada marcação de presença, só de acréscimo. O id é UUID v7 gerado no celular.
// As chaves para compromissos e pessoas são ligadas em src/servidor/esquema.ts (sem importar outros blocos).
export const criarTabelaPresencas = (refs?: {
  compromisso?: ReferenciaEspaco
  pessoa?: ReferenciaEspaco
  oportunidade?: ReferenciaEspaco
}) =>
  pgTable(
    'presencas',
    {
      id: uuid('id').primaryKey(),
      espacoId: uuid('espaco_id').notNull(),
      compromissoId: uuid('compromisso_id').notNull(),
      pessoaId: uuid('pessoa_id'),
      nomeVisitante: text('nome_visitante'),
      // Interessado com experimental marcada nesta aula (VND.1): "experimental" veio, "falta" não veio.
      oportunidadeId: uuid('oportunidade_id'),
      situacao: text('situacao').$type<SituacaoPresenca>().notNull(),
      marcadoEm: timestamp('marcado_em', { withTimezone: true }).notNull(),
      marcadoPor: uuid('marcado_por'),
      recebidoEm: timestamp('recebido_em', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      unique('presencas_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'presencas_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(refs?.compromisso
        ? [
            foreignKey({
              name: 'presencas_espaco_compromisso_fk',
              columns: [t.espacoId, t.compromissoId],
              foreignColumns: [refs.compromisso.espacoId, refs.compromisso.id],
            }).onDelete('restrict'),
          ]
        : []),
      ...(refs?.pessoa
        ? [
            foreignKey({
              name: 'presencas_espaco_pessoa_fk',
              columns: [t.espacoId, t.pessoaId],
              foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      ...(refs?.oportunidade
        ? [
            foreignKey({
              name: 'presencas_espaco_oportunidade_fk',
              columns: [t.espacoId, t.oportunidadeId],
              foreignColumns: [refs.oportunidade.espacoId, refs.oportunidade.id],
            }).onDelete('restrict'),
          ]
        : []),
      foreignKey({
        name: 'presencas_espaco_marcado_por_fk',
        columns: [t.espacoId, t.marcadoPor],
        foreignColumns: [membros.espacoId, membros.usuarioId],
      }).onDelete('restrict'),
      index('presencas_espaco_compromisso_pessoa_idx').on(t.espacoId, t.compromissoId, t.pessoaId, t.marcadoEm),
      index('presencas_espaco_pessoa_compromisso_idx').on(t.espacoId, t.pessoaId, t.compromissoId),
      index('presencas_espaco_oportunidade_idx')
        .on(t.espacoId, t.oportunidadeId)
        .where(sql`${t.oportunidadeId} is not null`),
      check(
        'presencas_id_v7',
        sql`substring(${t.id}::text from 15 for 1) = '7' and substring(${t.id}::text from 20 for 1) in ('8', '9', 'a', 'b')`,
      ),
      check(
        'presencas_situacao_valida',
        sql`${t.situacao} in ('presente', 'falta', 'falta_justificada', 'experimental', 'visitante')`,
      ),
      check(
        'presencas_visitante_ou_pessoa',
        sql`((${t.situacao} in ('visitante', 'experimental') or (${t.situacao} = 'falta' and ${t.oportunidadeId} is not null)) and ${t.pessoaId} is null and ${t.nomeVisitante} is not null and btrim(${t.nomeVisitante}) = ${t.nomeVisitante} and char_length(${t.nomeVisitante}) between 1 and 120) or (${t.situacao} <> 'visitante' and ${t.pessoaId} is not null and ${t.nomeVisitante} is null)`,
      ),
      check(
        'presencas_oportunidade_valida',
        sql`${t.oportunidadeId} is null or (${t.situacao} in ('experimental', 'falta') and ${t.pessoaId} is null)`,
      ),
    ],
  )

export const presencas = criarTabelaPresencas()

export type Presenca = typeof presencas.$inferSelect
export type NovaPresenca = typeof presencas.$inferInsert

// Ligação 1:1 entre uma marcação sem pessoa (visitante ou experimental) e a pessoa cadastrada depois (PRE.4).
// Mantém public.presencas somente de acréscimo (sem UPDATE) e evita duplicar marcações na visão presenca_atual.
export const criarTabelaPresencasLigacoes = (refs?: {
  presenca?: ReferenciaEspaco
  pessoa?: ReferenciaEspaco
}) =>
  pgTable(
    'presencas_ligacoes',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      espacoId: uuid('espaco_id').notNull(),
      presencaId: uuid('presenca_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      ligadoPor: uuid('ligado_por'),
      criadoEm: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
      atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      unique('presencas_ligacoes_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('presencas_ligacoes_espaco_presenca_unique').on(t.espacoId, t.presencaId),
      foreignKey({
        name: 'presencas_ligacoes_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(refs?.presenca
        ? [
            foreignKey({
              name: 'presencas_ligacoes_espaco_presenca_fk',
              columns: [t.espacoId, t.presencaId],
              foreignColumns: [refs.presenca.espacoId, refs.presenca.id],
            }).onDelete('restrict'),
          ]
        : []),
      ...(refs?.pessoa
        ? [
            foreignKey({
              name: 'presencas_ligacoes_espaco_pessoa_fk',
              columns: [t.espacoId, t.pessoaId],
              foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      foreignKey({
        name: 'presencas_ligacoes_espaco_ligado_por_fk',
        columns: [t.espacoId, t.ligadoPor],
        foreignColumns: [membros.espacoId, membros.usuarioId],
      }).onDelete('restrict'),
      index('presencas_ligacoes_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
    ],
  )

export const presencasLigacoes = criarTabelaPresencasLigacoes()

export type PresencaLigacao = typeof presencasLigacoes.$inferSelect
export type NovaPresencaLigacao = typeof presencasLigacoes.$inferInsert
