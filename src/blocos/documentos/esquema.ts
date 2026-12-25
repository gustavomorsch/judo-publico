import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { CANAIS_ACEITE, TIPOS_TERMO, type CanalAceite, type TipoTermo } from '../../lib/documentos.ts'
import { espacos, gerarId } from '../nucleo/index.ts'

export { CANAIS_ACEITE, TIPOS_TERMO, type CanalAceite, type TipoTermo }

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Termos do espaço (consentimento, uso de imagem...). Só acréscimo: o texto muda publicando uma versão nova.
export const termos = pgTable(
  'termos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    tipo: text('tipo').$type<TipoTermo>().notNull(),
    titulo: text('titulo').notNull(),
    obrigatorio: boolean('obrigatorio').notNull(),
    exigeConfirmacao: boolean('exige_confirmacao').notNull().default(false),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('termos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'termos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    // Um termo de cada tipo por espaço, exceto "outro".
    uniqueIndex('termos_espaco_tipo_uidx').on(t.espacoId, t.tipo).where(sql`${t.tipo} <> 'outro'`),
    check('termos_tipo_valido', sql`${t.tipo} in ('consentimento_dados', 'uso_imagem', 'mensagens', 'viagem', 'outro')`),
    check('termos_titulo_valido', sql`btrim(${t.titulo}) = ${t.titulo} and char_length(${t.titulo}) between 1 and 200`),
  ],
)

// Versões publicadas de cada termo, numeradas a partir de 1. Publicada não muda (só acréscimo).
export const termoVersoes = pgTable(
  'termo_versoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    termoId: uuid('termo_id').notNull(),
    versao: integer('versao').notNull(),
    texto: text('texto').notNull(),
    publicadaEm: momento('publicada_em'),
  },
  (t) => [
    unique('termo_versoes_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('termo_versoes_espaco_termo_versao_unique').on(t.espacoId, t.termoId, t.versao),
    foreignKey({
      name: 'termo_versoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'termo_versoes_espaco_termo_fk',
      columns: [t.espacoId, t.termoId],
      foreignColumns: [termos.espacoId, termos.id],
    }).onDelete('restrict'),
    check('termo_versoes_versao_positiva', sql`${t.versao} >= 1`),
    check('termo_versoes_texto_valido', sql`btrim(${t.texto}) = ${t.texto} and char_length(${t.texto}) between 1 and 20000`),
  ],
)

type ReferenciaRelacao = { espacoId: AnyPgColumn; pessoaId: AnyPgColumn; relacionadaId: AnyPgColumn }

// Aceites: quem aceitou (responsável), em nome de quem (criança), qual versão, quando (hora do banco) e por qual canal.
// No tipo mensagens, aceitoPor é o titular; emNomeDe só referencia a relação que habilitou o link.
// Não se alteram nem se apagam pelo app. A chave para relacoes é ligada em src/servidor/esquema.ts (sem importar outro bloco):
// o banco recusa o aceite de quem não é responsável pela criança.
export const criarTabelaAceites = (refs?: { relacao?: ReferenciaRelacao }) =>
  pgTable(
    'aceites',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      termoVersaoId: uuid('termo_versao_id').notNull(),
      aceitoPor: uuid('aceito_por').notNull(),
      emNomeDe: uuid('em_nome_de').notNull(),
      aceitoEm: momento('aceito_em'),
      canal: text('canal').$type<CanalAceite>().notNull(),
    },
    (t) => [
      unique('aceites_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('aceites_espaco_versao_crianca_responsavel_unique').on(t.espacoId, t.termoVersaoId, t.emNomeDe, t.aceitoPor),
      foreignKey({
        name: 'aceites_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'aceites_espaco_termo_versao_fk',
        columns: [t.espacoId, t.termoVersaoId],
        foreignColumns: [termoVersoes.espacoId, termoVersoes.id],
      }).onDelete('restrict'),
      ...(refs?.relacao
        ? [
            foreignKey({
              name: 'aceites_espaco_relacao_fk',
              columns: [t.espacoId, t.emNomeDe, t.aceitoPor],
              foreignColumns: [refs.relacao.espacoId, refs.relacao.pessoaId, refs.relacao.relacionadaId],
            }).onDelete('restrict'),
          ]
        : []),
      index('aceites_espaco_em_nome_de_idx').on(t.espacoId, t.emNomeDe),
      check('aceites_canal_valido', sql`${t.canal} in ('link')`),
    ],
  )

export const aceites = criarTabelaAceites()

export type Termo = typeof termos.$inferSelect
export type NovoTermo = typeof termos.$inferInsert
export type TermoVersao = typeof termoVersoes.$inferSelect
export type NovaTermoVersao = typeof termoVersoes.$inferInsert
export type Aceite = typeof aceites.$inferSelect
