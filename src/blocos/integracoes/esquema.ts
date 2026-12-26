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
import type { SituacaoTesteWhatsapp } from '../../lib/whatsapp.ts'
import { espacos, gerarId } from '../nucleo/index.ts'

export const TIPOS_CONEXAO = ['pagamento', 'whatsapp', 'google'] as const
export type TipoConexao = (typeof TIPOS_CONEXAO)[number]

export const SITUACOES_CONEXAO = ['ativa', 'inativa', 'erro'] as const
export type SituacaoConexao = (typeof SITUACOES_CONEXAO)[number]

export const PROVEDOR_PAGAMENTO_FALSO_ID = 'falso'
export const PROVEDOR_WHATSAPP_META_ID = 'meta'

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
    // Só para tipo = 'whatsapp' (COM.3). Ficam fora da parte cifrada: o aviso da Meta só traz o ID do número.
    contaExternaId: text('conta_externa_id'),
    numeroExternoId: text('numero_externo_id'),
    numeroExibicao: text('numero_exibicao'),
    // Última mensagem de teste. teste_resumo é o SHA-256 do identificador da Meta, que contém o telefone.
    testeEm: timestamp('teste_em', { withTimezone: true }),
    testeSituacao: text('teste_situacao').$type<SituacaoTesteWhatsapp>(),
    testeCodigo: text('teste_codigo'),
    testeResumo: text('teste_resumo'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('conexoes_espaco_id_id_unique').on(t.espacoId, t.id),
    uniqueIndex('conexoes_espaco_tipo_ativa_uidx')
      .on(t.espacoId, t.tipo)
      .where(sql`${t.situacao} = 'ativa'`),
    uniqueIndex('conexoes_numero_externo_ativo_uidx')
      .on(t.numeroExternoId)
      .where(sql`${t.situacao} = 'ativa' and ${t.numeroExternoId} is not null`),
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
    check(
      'conexoes_numero_externo_valido',
      sql`(${t.contaExternaId} is null and ${t.numeroExternoId} is null and ${t.numeroExibicao} is null) or (${t.tipo} = 'whatsapp' and ${t.contaExternaId} is not null and ${t.contaExternaId} ~ '^[0-9]{5,30}$' and ${t.numeroExternoId} is not null and ${t.numeroExternoId} ~ '^[0-9]{5,30}$' and ${t.numeroExibicao} is not null and char_length(${t.numeroExibicao}) between 1 and 40)`,
    ),
    check(
      'conexoes_teste_valido',
      sql`(${t.testeEm} is null and ${t.testeSituacao} is null and ${t.testeCodigo} is null and ${t.testeResumo} is null) or (${t.numeroExternoId} is not null and ${t.testeEm} is not null and ${t.testeSituacao} is not null and ${t.testeSituacao} in ('aceita', 'enviada', 'entregue', 'lida', 'falhou') and (${t.testeCodigo} is null or ${t.testeCodigo} ~ '^[A-Z0-9_]{1,60}$') and (${t.testeResumo} is null or ${t.testeResumo} ~ '^[0-9a-f]{64}$'))`,
    ),
  ],
)

export type Conexao = typeof conexoes.$inferSelect
export type NovaConexao = typeof conexoes.$inferInsert
export type ConexaoResumo = Omit<Conexao, 'credencialCifrada' | 'testeResumo'>
