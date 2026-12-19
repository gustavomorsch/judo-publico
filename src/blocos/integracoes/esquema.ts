import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { espacos, gerarId } from '../nucleo/index.ts'

export const TIPOS_CONEXAO = ['pagamento', 'whatsapp', 'google'] as const
export type TipoConexao = (typeof TIPOS_CONEXAO)[number]

export const SITUACOES_CONEXAO = ['ativa', 'inativa', 'erro'] as const
export type SituacaoConexao = (typeof SITUACOES_CONEXAO)[number]

export const PROVEDOR_PAGAMENTO_FALSO_ID = 'falso'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Conexões externas do espaço (pagamento, WhatsApp, Google), criadas na INT.1.
// Credenciais de provedores reais são sempre cifradas com AES-GCM (envelope vN:iv:cifra).
// Apenas provedor = 'falso' aceita credencial_cifrada nula (ambiente de teste e demonstração).
export const conexoes = pgTable(
  'conexoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    tipo: text('tipo').$type<TipoConexao>().notNull(),
    provedor: text('provedor').notNull(),
    credencialCifrada: text('credencial_cifrada'),
    situacao: text('situacao').$type<SituacaoConexao>().notNull().default('ativa'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('conexoes_espaco_id_id_unique').on(t.espacoId, t.id),
    uniqueIndex('conexoes_espaco_tipo_ativa_uidx')
      .on(t.espacoId, t.tipo)
      .where(sql`${t.situacao} = 'ativa'`),
    foreignKey({
      name: 'conexoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    index('conexoes_espaco_tipo_idx').on(t.espacoId, t.tipo, t.situacao),
    check(
      'conexoes_tipo_valido',
      sql`${t.tipo} is not null and ${t.tipo} in ('pagamento', 'whatsapp', 'google')`,
    ),
    check(
      'conexoes_provedor_valido',
      sql`${t.provedor} is not null and btrim(${t.provedor}) = ${t.provedor} and char_length(${t.provedor}) between 1 and 60 and ${t.provedor} ~ '^[a-z0-9][a-z0-9_-]*$'`,
    ),
    check(
      'conexoes_situacao_valida',
      sql`${t.situacao} is not null and ${t.situacao} in ('ativa', 'inativa', 'erro')`,
    ),
    check(
      'conexoes_credencial_cifrada_formato',
      sql`(${t.credencialCifrada} is null and ${t.provedor} = 'falso') or (${t.credencialCifrada} is not null and char_length(${t.credencialCifrada}) between 32 and 8192 and ${t.credencialCifrada} ~ '^v[1-9][0-9]*:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$')`,
    ),
  ],
)

export type Conexao = typeof conexoes.$inferSelect
export type NovaConexao = typeof conexoes.$inferInsert
export type ConexaoResumo = Omit<Conexao, 'credencialCifrada'>
