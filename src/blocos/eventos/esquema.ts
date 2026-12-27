import { sql } from 'drizzle-orm'
import { check, date, foreignKey, index, jsonb, pgTable, text, time, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import type { PublicoEvento, SituacaoEventoEspaco, SituacaoInscricao } from '../../lib/eventos.ts'
import type { ValoresCamposExtras } from '../../pacotes/tipos.ts'
import { locais } from '../agenda/index.ts'
import { ofertas } from '../dinheiro/index.ts'
import { termos } from '../documentos/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Eventos que o espaço organiza (EVT.1). O histórico do sistema é outra tabela: public.eventos, do bloco nucleo.
export const eventosEspaco = pgTable(
  'eventos_espaco',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    // Chave de um tipo do pacote (configuracao.eventos.tipos).
    tipo: text('tipo').notNull(),
    nome: text('nome').notNull(),
    data: date('data', { mode: 'string' }).notNull(),
    hora: time('hora'),
    localId: uuid('local_id'),
    localTexto: text('local_texto'),
    publico: jsonb('publico').$type<PublicoEvento>(),
    // Último dia para se inscrever, incluído, no fuso do espaço.
    prazoInscricao: date('prazo_inscricao', { mode: 'string' }).notNull(),
    ofertaTaxaId: uuid('oferta_taxa_id'),
    termoExigidoId: uuid('termo_exigido_id'),
    // Chaves dos campos do pacote (camposExtras.inscricao) que este evento pede.
    camposInscricao: text('campos_inscricao').array().notNull().default(sql`'{}'::text[]`),
    situacao: text('situacao').$type<SituacaoEventoEspaco>().notNull().default('aberto'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('eventos_espaco_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'eventos_espaco_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'eventos_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'eventos_espaco_oferta_taxa_fk',
      columns: [t.espacoId, t.ofertaTaxaId],
      foreignColumns: [ofertas.espacoId, ofertas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'eventos_espaco_termo_exigido_fk',
      columns: [t.espacoId, t.termoExigidoId],
      foreignColumns: [termos.espacoId, termos.id],
    }).onDelete('restrict'),
    check('eventos_espaco_tipo_valido', sql`${t.tipo} ~ '^[a-z][a-z0-9_]{0,59}$'`),
    check('eventos_espaco_nome_valido', sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and 200`),
    check('eventos_espaco_local_unico', sql`${t.localId} is null or ${t.localTexto} is null`),
    check(
      'eventos_espaco_local_texto_valido',
      sql`${t.localTexto} is null or (btrim(${t.localTexto}) = ${t.localTexto} and char_length(${t.localTexto}) between 1 and 200)`,
    ),
    check(
      'eventos_espaco_publico_valido',
      sql`${t.publico} is null or (jsonb_typeof(${t.publico}) = 'object' and coalesce(${t.publico} ->> 'tipo', '') in ('segmento', 'grupo', 'lista_avaliacao'))`,
    ),
    check('eventos_espaco_prazo_valido', sql`${t.prazoInscricao} <= ${t.data}`),
    check('eventos_espaco_situacao_valida', sql`${t.situacao} in ('aberto', 'encerrado', 'cancelado')`),
    index('eventos_espaco_espaco_data_idx').on(t.espacoId, t.data.desc(), t.id.desc()),
  ],
)

// Uma linha por pessoa em cada evento. "confirmado" é conferido no banco: autorização aceita e taxa paga.
export const inscricoes = pgTable(
  'inscricoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    eventoId: uuid('evento_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    situacao: text('situacao').$type<SituacaoInscricao>().notNull(),
    // Resultado no dia do evento, só nos tipos com resultado. Os valores aceitos ficam em src/lib/eventos.ts (EVT.4).
    resultado: text('resultado'),
    camposExtras: jsonb('campos_extras').$type<ValoresCamposExtras>().notNull().default(sql`'{}'::jsonb`),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('inscricoes_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('inscricoes_espaco_evento_pessoa_unique').on(t.espacoId, t.eventoId, t.pessoaId),
    foreignKey({
      name: 'inscricoes_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'inscricoes_espaco_evento_fk',
      columns: [t.espacoId, t.eventoId],
      foreignColumns: [eventosEspaco.espacoId, eventosEspaco.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'inscricoes_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    check(
      'inscricoes_situacao_valida',
      sql`${t.situacao} in ('convidado', 'inscrito', 'confirmado', 'compareceu', 'ausente', 'cancelado')`,
    ),
    check('inscricoes_resultado_valido', sql`${t.resultado} is null or ${t.resultado} ~ '^[a-z][a-z0-9_]{0,59}$'`),
    check('inscricoes_campos_extras_objeto', sql`jsonb_typeof(${t.camposExtras}) = 'object'`),
    index('inscricoes_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
  ],
)

export type EventoEspaco = typeof eventosEspaco.$inferSelect
export type Inscricao = typeof inscricoes.$inferSelect
