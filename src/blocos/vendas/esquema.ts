import { sql } from 'drizzle-orm'
import { boolean, check, date, foreignKey, index, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { EtapaOportunidade, ProximaAcaoOportunidade } from '../../lib/interessados.ts'
import type { TipoRelacao } from '../../pacotes/tipos.ts'
import { compromissos } from '../agenda/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Interessado que ainda não é cadastro (VND.1): quem procurou, a criança, de onde veio e em que etapa está.
// Fica fora de public.pessoas até o cadastro ser gravado; a partir daí aponta para as pessoas criadas.
export const oportunidades = pgTable(
  'oportunidades',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    etapa: text('etapa').$type<EtapaOportunidade>().notNull().default('novo'),
    responsavelNome: text('responsavel_nome'),
    // Preenchido a partir do nome de perfil do WhatsApp (ATD.2): some quando o dono edita ou confirma.
    responsavelNomeAConfirmar: boolean('responsavel_nome_a_confirmar').notNull().default(false),
    telefone: text('telefone').notNull(),
    tipoRelacao: text('tipo_relacao').$type<TipoRelacao>(),
    criancaNome: text('crianca_nome'),
    criancaIdade: smallint('crianca_idade'),
    origem: text('origem').notNull(),
    proximaAcao: text('proxima_acao').$type<ProximaAcaoOportunidade>(),
    proximaAcaoEm: date('proxima_acao_em', { mode: 'string' }),
    // Aula da experimental. Se a aula sai da agenda, volta a ficar vazio (ON DELETE SET NULL só desta coluna, na 0156).
    compromissoId: uuid('compromisso_id'),
    pessoaId: uuid('pessoa_id'),
    responsavelId: uuid('responsavel_id'),
    // Marca de contato descartado como não interessado (ATD.8): evita voltar pelo WhatsApp.
    naoInteressadoEm: timestamp('nao_interessado_em', { withTimezone: true }),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('oportunidades_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'oportunidades_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'oportunidades_espaco_compromisso_fk',
      columns: [t.espacoId, t.compromissoId],
      foreignColumns: [compromissos.espacoId, compromissos.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'oportunidades_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'oportunidades_espaco_responsavel_fk',
      columns: [t.espacoId, t.responsavelId],
      foreignColumns: [pessoas.espacoId, pessoas.id],
    }).onDelete('restrict'),
    // Um interessado aberto por telefone e nome da criança: repetir o pedido não cria outro.
    uniqueIndex('oportunidades_aberta_unica_uidx')
      .on(t.espacoId, t.telefone, sql`lower(coalesce(${t.criancaNome}, ''))`)
      .where(sql`${t.etapa} not in ('matriculado', 'perdido')`),
    // Acha o registro mais recente por espaço e telefone (inclusive encerrados e marcados no ATD.8).
    index('oportunidades_espaco_telefone_criado_idx').on(t.espacoId, t.telefone, t.criadoEm.desc(), t.id.desc()),
    index('oportunidades_espaco_compromisso_idx').on(t.espacoId, t.compromissoId),
    index('oportunidades_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
    index('oportunidades_espaco_responsavel_idx').on(t.espacoId, t.responsavelId),
    index('oportunidades_espaco_etapa_criado_idx').on(t.espacoId, t.etapa, t.criadoEm.desc()),
    check(
      'oportunidades_etapa_valida',
      sql`${t.etapa} in ('novo', 'experimental_marcada', 'compareceu', 'nao_compareceu', 'matriculado', 'perdido')`,
    ),
    check(
      'oportunidades_responsavel_nome_valido',
      sql`${t.responsavelNome} is null or (btrim(${t.responsavelNome}) = ${t.responsavelNome} and char_length(${t.responsavelNome}) between 1 and 200)`,
    ),
    check(
      'oportunidades_responsavel_nome_a_confirmar_coerente',
      sql`not ${t.responsavelNomeAConfirmar} or ${t.responsavelNome} is not null`,
    ),
    check(
      'oportunidades_nao_interessado_coerente',
      sql`${t.naoInteressadoEm} is null or (${t.etapa} = 'perdido' and ${t.responsavelNome} is null)`,
    ),
    // 120 caracteres: o mesmo limite do nome em public.presencas, para onde ele é copiado.
    check(
      'oportunidades_crianca_nome_valido',
      sql`${t.criancaNome} is null or (btrim(${t.criancaNome}) = ${t.criancaNome} and char_length(${t.criancaNome}) between 1 and 120)`,
    ),
    check('oportunidades_telefone_e164', sql`${t.telefone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check(
      'oportunidades_tipo_relacao_valido',
      sql`${t.tipoRelacao} is null or ${t.tipoRelacao} in ('mae', 'pai', 'responsavel_legal', 'avo_f', 'avo_m', 'outro')`,
    ),
    check('oportunidades_idade_valida', sql`${t.criancaIdade} is null or ${t.criancaIdade} between 0 and 120`),
    check(
      'oportunidades_origem_valida',
      sql`btrim(${t.origem}) = ${t.origem} and char_length(${t.origem}) between 1 and 80`,
    ),
    check(
      'oportunidades_proxima_acao_valida',
      sql`${t.proximaAcao} is null or ${t.proximaAcao} in ('responder', 'marcar_experimental', 'perguntar_como_foi', 'remarcar')`,
    ),
    check('oportunidades_proxima_acao_com_dia', sql`(${t.proximaAcao} is null) = (${t.proximaAcaoEm} is null)`),
    check(
      'oportunidades_experimental_com_nome',
      sql`${t.etapa} not in ('experimental_marcada', 'compareceu', 'nao_compareceu') or ${t.criancaNome} is not null`,
    ),
    // Só quem já virou cadastro aponta para pessoas.
    check(
      'oportunidades_pessoas_so_no_fim',
      sql`(${t.etapa} = 'matriculado') = (${t.pessoaId} is not null) and (${t.responsavelId} is null or ${t.pessoaId} is not null)`,
    ),
  ],
)

export type Oportunidade = typeof oportunidades.$inferSelect
