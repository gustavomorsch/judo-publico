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
import type { MotivoPesquisaSaida } from '../../lib/pesquisa-saida.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Resposta única da família na pesquisa de saída (RET.3), ligada ao vínculo encerrado.
// A FK composta para vinculos é composta em src/servidor/esquema.ts, seguindo o padrão dos demais blocos.
export const criarTabelaRespostasSaida = (vinculo?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'respostas_saida',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      vinculoId: uuid('vinculo_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      motivo: text('motivo').$type<MotivoPesquisaSaida>().notNull(),
      comentario: text('comentario'),
      respondidoEm: momento('respondido_em'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('respostas_saida_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('respostas_saida_espaco_vinculo_unique').on(t.espacoId, t.vinculoId),
      foreignKey({
        name: 'respostas_saida_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'respostas_saida_espaco_pessoa_fk',
        columns: [t.espacoId, t.pessoaId],
        foreignColumns: [pessoas.espacoId, pessoas.id],
      }).onDelete('restrict'),
      ...(vinculo
        ? [
            foreignKey({
              name: 'respostas_saida_espaco_vinculo_fk',
              columns: [t.espacoId, t.vinculoId],
              foreignColumns: [vinculo.espacoId, vinculo.id],
            }).onDelete('cascade'),
          ]
        : []),
      check(
        'respostas_saida_motivo_valido',
        sql`${t.motivo} is not null and ${t.motivo} in ('mudou_de_cidade', 'horario', 'financeiro', 'perdeu_interesse', 'outra_academia', 'outro')`,
      ),
      check(
        'respostas_saida_comentario_valido',
        sql`${t.comentario} is null or (btrim(${t.comentario}) = ${t.comentario} and char_length(${t.comentario}) between 1 and 1000)`,
      ),
      index('respostas_saida_espaco_pessoa_idx').on(
        t.espacoId,
        t.pessoaId,
        t.respondidoEm.desc(),
        t.id.desc(),
      ),
    ],
  )

export const respostasSaida = criarTabelaRespostasSaida()

export type RespostaSaida = typeof respostasSaida.$inferSelect
export type NovaRespostaSaida = typeof respostasSaida.$inferInsert
