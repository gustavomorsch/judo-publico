import { sql } from 'drizzle-orm'
import { check, foreignKey, integer, jsonb, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import type { SinalFinanceiro, SinalFrequencia } from './calculo.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Último cálculo de afastamento de cada pessoa (RET.2): uma linha por pessoa, regravada pela rotina diária.
// Guarda somente sinais de frequência. O sinal de pagamento fica em riscos_financeiros, que a equipe não lê.
export const riscos = pgTable(
  'riscos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    calculadoEm: timestamp('calculado_em', { withTimezone: true }).notNull(),
    pontos: integer('pontos').notNull(),
    sinais: jsonb('sinais').$type<SinalFrequencia[]>().notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('riscos_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('riscos_espaco_pessoa_unique').on(t.espacoId, t.pessoaId),
    foreignKey({
      name: 'riscos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'riscos_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    check('riscos_pontos_validos', sql`${t.pontos} is not null and ${t.pontos} >= 0`),
    check('riscos_sinais_validos', sql`${t.sinais} is not null and jsonb_typeof(${t.sinais}) = 'array'`),
  ],
)

// Parte do cálculo que vem de pagamento (RET.2), separada para o banco negar à equipe a linha e o total.
export const riscosFinanceiros = pgTable(
  'riscos_financeiros',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    calculadoEm: timestamp('calculado_em', { withTimezone: true }).notNull(),
    pontos: integer('pontos').notNull(),
    sinais: jsonb('sinais').$type<SinalFinanceiro[]>().notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('riscos_financeiros_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('riscos_financeiros_espaco_pessoa_unique').on(t.espacoId, t.pessoaId),
    foreignKey({
      name: 'riscos_financeiros_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'riscos_financeiros_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    check('riscos_financeiros_pontos_validos', sql`${t.pontos} is not null and ${t.pontos} >= 0`),
    check(
      'riscos_financeiros_sinais_validos',
      sql`${t.sinais} is not null and jsonb_typeof(${t.sinais}) = 'array'`,
    ),
  ],
)
