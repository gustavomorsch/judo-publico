import { sql } from 'drizzle-orm'
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  type FormaContratoEquipe,
  type FuncaoContratoEquipe,
} from '../../lib/equipe.ts'
import { espacos, gerarId, membros } from '../nucleo/index.ts'
import { grupos } from '../agenda/index.ts'
import { pessoas } from '../pessoas/index.ts'

export {
  FORMAS_CONTRATO_EQUIPE,
  FUNCOES_CONTRATO_EQUIPE,
  type FormaContratoEquipe,
  type FuncaoContratoEquipe,
}

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Contratos das pessoas da equipe do espaço. Encerrar grava fim_em e preserva histórico sem DELETE.
export const contratosEquipe = pgTable(
  'contratos_equipe',
  {
    id: uuid('id').notNull().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    usuarioId: uuid('usuario_id').notNull(),
    funcao: text('funcao').$type<FuncaoContratoEquipe>().notNull(),
    forma: text('forma').$type<FormaContratoEquipe>().notNull(),
    inicioEm: date('inicio_em', { mode: 'string' }).notNull(),
    fimEm: date('fim_em', { mode: 'string' }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    primaryKey({ columns: [t.espacoId, t.id] }),
    foreignKey({
      name: 'contratos_equipe_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'contratos_equipe_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'contratos_equipe_espaco_membro_fk',
      columns: [t.espacoId, t.usuarioId],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    uniqueIndex('contratos_equipe_espaco_pessoa_aberto_uidx')
      .on(t.espacoId, t.pessoaId)
      .where(sql`${t.fimEm} is null`),
    uniqueIndex('contratos_equipe_espaco_usuario_aberto_uidx')
      .on(t.espacoId, t.usuarioId)
      .where(sql`${t.fimEm} is null`),
    index('contratos_equipe_espaco_fim_idx').on(t.espacoId, t.fimEm, t.inicioEm, t.id),
    check(
      'contratos_equipe_funcao_valida',
      sql`${t.funcao} is not null and ${t.funcao} in ('principal', 'instrutor', 'auxiliar')`,
    ),
    check(
      'contratos_equipe_forma_valida',
      sql`${t.forma} is not null and ${t.forma} in ('clt', 'mei', 'autonomo', 'voluntario')`,
    ),
    check(
      'contratos_equipe_periodo_valido',
      sql`${t.fimEm} is null or ${t.fimEm} >= ${t.inicioEm}`,
    ),
  ],
)

export type ContratoEquipe = typeof contratosEquipe.$inferSelect
export type NovoContratoEquipe = typeof contratosEquipe.$inferInsert

// Período [início, fim), no fuso do espaço. Histórico preservado sem DELETE.
export const alocacoes = pgTable('alocacoes', {
  id: uuid('id').notNull().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  pessoaId: uuid('pessoa_id').notNull(),
  grupoId: uuid('grupo_id').notNull(),
  papel: text('papel').$type<'titular' | 'auxiliar'>().notNull(),
  inicioEm: date('inicio_em', { mode: 'string' }).notNull(),
  fimEm: date('fim_em', { mode: 'string' }),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  primaryKey({ columns: [t.espacoId, t.id] }),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.pessoaId], foreignColumns: [pessoas.espacoId, pessoas.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.grupoId], foreignColumns: [grupos.espacoId, grupos.id] }).onDelete('restrict'),
  index('alocacoes_pessoa_periodo_idx').on(t.espacoId, t.pessoaId, t.inicioEm, t.fimEm),
  index('alocacoes_grupo_periodo_idx').on(t.espacoId, t.grupoId, t.inicioEm, t.fimEm),
  check('alocacoes_papel_valido', sql`${t.papel} in ('titular', 'auxiliar')`),
  check('alocacoes_periodo_valido', sql`${t.fimEm} is null or ${t.fimEm} >= ${t.inicioEm}`),
])
