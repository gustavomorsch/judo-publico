import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { uuidv7 } from 'uuidv7'
import type { FinalidadeLink } from '../../lib/links.ts'
import { BLOCOS, type BlocoId, type TrocasDicionarioEspaco } from '../../pacotes/tipos.ts'

export interface MarcaEspaco {
  corPrincipal?: string
  logo?: string
  telefone?: string
}


// Schema técnico para tabelas e funções sem acesso direto de app_usuario.
export const schemaPrivado = pgSchema('privado')

// Schema dedicado ao login (Better Auth e controle de tentativas), fora da checagem de espaco_id.
export const schemaAuth = pgSchema('auth')

export const PAPEIS_MEMBRO = ['dono', 'equipe', 'rahz'] as const
export type PapelMembro = (typeof PAPEIS_MEMBRO)[number]

export const SITUACOES_TAREFA = ['pendente', 'rodando', 'feita', 'falhou', 'desistiu'] as const
export type SituacaoTarefa = (typeof SITUACOES_TAREFA)[number]

export const SITUACOES_ALERTA_OPERACAO = ['pendente', 'enviando', 'enviado', 'falhou', 'desistiu'] as const
export type SituacaoAlertaOperacao = (typeof SITUACOES_ALERTA_OPERACAO)[number]

export const ANTECEDENCIA_COBRANCA_PADRAO_DIAS = 10
export const LIMITE_MIN_ANTECEDENCIA_COBRANCA_DIAS = 0
export const LIMITE_MAX_ANTECEDENCIA_COBRANCA_DIAS = 28

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

export const espacos = pgTable('espacos', {
  id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
  nome: text('nome').notNull(),
  fuso: text('fuso').notNull().default('America/Sao_Paulo'),
  pacoteId: text('pacote_id').notNull().default('artes-marciais'),
  pacoteVersao: text('pacote_versao').notNull().default('1.0.0'),
  blocosLigados: text('blocos_ligados').array().$type<BlocoId[]>().notNull()
    .default(sql`ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro']::text[]`),
  marca: jsonb('marca').$type<MarcaEspaco>().notNull().default(sql`'{}'::jsonb`),
  dicionario: jsonb('dicionario').$type<TrocasDicionarioEspaco>().notNull().default(sql`'{}'::jsonb`),
  antecedenciaCobrancaDias: smallint('antecedencia_cobranca_dias')
    .notNull()
    .default(ANTECEDENCIA_COBRANCA_PADRAO_DIAS),
  silencioInicio: smallint('silencio_inicio').notNull().default(21 * 60),
  silencioFim: smallint('silencio_fim').notNull().default(8 * 60),
  limiteSemanalMensagens: smallint('limite_semanal_mensagens').notNull().default(3),
  // Onde o espaço fica, para saber quais feriados valem (AGD.8). Vazio: só os nacionais.
  uf: text('uf'),
  municipioIbge: text('municipio_ibge'),
  // Identificador curto para páginas públicas do espaço (/e/<apelido>/avaliar, REP.1).
  apelido: text('apelido'),
  // Endereço do perfil do Google para avaliações, configurado apenas pela Rahz (REP.1).
  urlAvaliacaoGoogle: text('url_avaliacao_google'),
  criadoEm: momento('criado_em'),
}, (t) => [
  check('espacos_regras_mensagens_validas', sql`${t.silencioInicio} between 0 and 1439 and ${t.silencioFim} between 0 and 1439 and ${t.silencioInicio} <> ${t.silencioFim} and ${t.limiteSemanalMensagens} between 1 and 100`),
  unique('espacos_apelido_unique').on(t.apelido),
  check('espacos_blocos_ligados_validos', sql`case when array_ndims(${t.blocosLigados}) = 1 then
    ${t.blocosLigados} <@ ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro']::text[]
    and ${t.blocosLigados} @> ARRAY['nucleo']::text[]
    and array_position(${t.blocosLigados}, null) is null
    and ${sql.join(BLOCOS.map((bloco) => sql`cardinality(array_positions(${t.blocosLigados}, ${bloco})) <= 1`.inlineParams()), sql` and `)}
    else false end`),
  check('espacos_dicionario_valido', sql`privado.dicionario_espaco_valido(${t.dicionario})`),
  check(
    'espacos_antecedencia_cobranca_dias_valida',
    sql`${t.antecedenciaCobrancaDias} is not null and ${t.antecedenciaCobrancaDias} between ${sql.raw(String(LIMITE_MIN_ANTECEDENCIA_COBRANCA_DIAS))} and ${sql.raw(String(LIMITE_MAX_ANTECEDENCIA_COBRANCA_DIAS))}`,
  ),
  check('espacos_uf_valida', sql`${t.uf} is null or ${t.uf} ~ '^[A-Z]{2}$'`),
  check(
    'espacos_municipio_ibge_valido',
    sql`${t.municipioIbge} is null or (${t.uf} is not null and ${t.municipioIbge} ~ '^[0-9]{7}$')`,
  ),
  check(
    'espacos_apelido_valido',
    sql`${t.apelido} is null or (char_length(${t.apelido}) between 3 and 60 and ${t.apelido} ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$')`,
  ),
  check(
    'espacos_url_avaliacao_google_valida',
    sql`${t.urlAvaliacaoGoogle} is null or (btrim(${t.urlAvaliacaoGoogle}) = ${t.urlAvaliacaoGoogle} and char_length(${t.urlAvaliacaoGoogle}) between 12 and 500 and ${t.urlAvaliacaoGoogle} !~ '[[:cntrl:][:space:]]' and ${t.urlAvaliacaoGoogle} ~ '^https://(g\\.page|maps\\.app\\.goo\\.gl|google\\.com|www\\.google\\.com|search\\.google\\.com|maps\\.google\\.com|business\\.google\\.com|google\\.com\\.br|www\\.google\\.com\\.br|maps\\.google\\.com\\.br)(/|\\?|$)' and ${t.urlAvaliacaoGoogle} !~* '^https://[^/?#]+/+(url|amp)(/|\\?|#|$)')`,
  ),
])

export const membros = pgTable(
  'membros',
  {
    espacoId: uuid('espaco_id').notNull(),
    usuarioId: uuid('usuario_id').notNull(),
    nome: text('nome').notNull(),
    papel: text('papel').$type<PapelMembro>().notNull(),
    somenteSuporte: boolean('somente_suporte').notNull().default(false),
    encerradoEm: timestamp('encerrado_em', { withTimezone: true }),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    primaryKey({ columns: [t.espacoId, t.usuarioId] }),
    foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
    check('membros_papel_valido', sql`${t.papel} in ('dono', 'equipe', 'rahz')`),
    check('membros_somente_suporte_rahz', sql`not ${t.somenteSuporte} or ${t.papel} = 'rahz'`),
    check('membros_encerrado_nao_suporte', sql`${t.encerradoEm} is null or not ${t.somenteSuporte}`),
    index('membros_usuario_espaco_idx').on(t.usuarioId, t.espacoId),
  ],
)

export const importacoes = pgTable('importacoes', {
  id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
  espacoId: uuid('espaco_id').notNull(),
  criadoPor: uuid('criado_por').notNull(),
  arquivo: text('arquivo').notNull(),
  linhas: jsonb('linhas').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
  situacao: text('situacao').notNull().default('previa'),
  resumo: jsonb('resumo').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  unique('importacoes_espaco_id_unique').on(t.espacoId, t.id),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.criadoPor], foreignColumns: [membros.espacoId, membros.usuarioId] }).onDelete('restrict'),
  check('importacoes_arquivo_tamanho', sql`char_length(${t.arquivo}) between 1 and 255`),
  check('importacoes_linhas_validas', sql`case when jsonb_typeof(${t.linhas}) = 'array' then jsonb_array_length(${t.linhas}) <= 1000 else false end`),
  check('importacoes_situacao_valida', sql`${t.situacao} in ('previa', 'gravando', 'concluida')`),
  check('importacoes_resumo_objeto', sql`jsonb_typeof(${t.resumo}) = 'object'`),
])

export const authUsers = schemaAuth.table('user', {
  id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  image: text('image'),
  createdAt: momento('created_at'),
  updatedAt: momento('updated_at'),
})

export const authSessions = schemaAuth.table(
  'session',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: momento('created_at'),
    updatedAt: momento('updated_at'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    segundoFatorVerificadoEm: timestamp('segundo_fator_verificado_em', { withTimezone: true }),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
  },
  (t) => [index('auth_session_user_id_idx').on(t.userId)],
)

export const authTwoFactors = schemaAuth.table(
  'two_factor',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: uuid('user_id')
      .notNull()
      .unique('auth_two_factor_user_id_unique')
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    verified: boolean('verified').notNull().default(false),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [index('auth_two_factor_secret_idx').on(t.secret)],
)

export const authAccounts = schemaAuth.table(
  'account',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: momento('created_at'),
    updatedAt: momento('updated_at'),
  },
  (t) => [index('auth_account_user_id_idx').on(t.userId)],
)

export const authVerifications = schemaAuth.table(
  'verification',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: momento('created_at'),
    updatedAt: momento('updated_at'),
  },
  (t) => [index('auth_verification_identifier_idx').on(t.identifier)],
)

export const authLimitesLogin = schemaAuth.table(
  'limites_login',
  {
    chave: text('chave').primaryKey(),
    contagem: integer('contagem').notNull(),
    janelaInicio: timestamp('janela_inicio', { withTimezone: true }).notNull(),
  },
  (t) => [index('auth_limites_login_janela_idx').on(t.janelaInicio)],
)

export const tarefas = pgTable(
  'tarefas',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    tipo: text('tipo').notNull(),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    dados: jsonb('dados').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    situacao: text('situacao').$type<SituacaoTarefa>().notNull().default('pendente'),
    tentativas: integer('tentativas').notNull().default(0),
    proximaTentativaEm: momento('proxima_tentativa_em'),
    iniciadaEm: timestamp('iniciada_em', { withTimezone: true }),
    ultimoErro: text('ultimo_erro'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
    concluidaEm: timestamp('concluida_em', { withTimezone: true }),
  },
  (t) => [
    unique('tarefas_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('tarefas_espaco_chave_unique').on(t.espacoId, t.chaveIdempotencia),
    foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
    check('tarefas_tipo_valido', sql`char_length(${t.tipo}) between 1 and 120`),
    check('tarefas_chave_valida', sql`char_length(${t.chaveIdempotencia}) between 1 and 200`),
    check('tarefas_situacao_valida', sql`${t.situacao} in ('pendente', 'rodando', 'feita', 'falhou', 'desistiu')`),
    check('tarefas_tentativas_nao_negativas', sql`${t.tentativas} >= 0`),
    check(
      'tarefas_ultimo_erro_codigo',
      sql`${t.ultimoErro} is null or (char_length(${t.ultimoErro}) <= 120 and ${t.ultimoErro} ~ '^[A-Z0-9_.:-]+$')`,
    ),
    index('tarefas_fila_pendente_idx')
      .on(t.situacao, t.proximaTentativaEm, t.criadoEm, t.id)
      .where(sql`${t.situacao} in ('pendente', 'falhou', 'rodando')`),
    index('tarefas_espaco_criado_idx').on(t.espacoId, t.criadoEm),
  ],
)

export const avisosRecebidos = schemaPrivado.table(
  'avisos_recebidos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    origem: text('origem').notNull(),
    idExterno: text('id_externo').notNull(),
    corpo: jsonb('corpo').$type<Record<string, unknown> | null>(),
    recebidoEm: momento('recebido_em'),
    processadoEm: timestamp('processado_em', { withTimezone: true }),
  },
  (t) => [
    unique('avisos_recebidos_origem_id_externo_unique').on(t.origem, t.idExterno),
    foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
    check('avisos_recebidos_origem_valida', sql`char_length(${t.origem}) between 1 and 60`),
    check('avisos_recebidos_id_externo_valido', sql`char_length(${t.idExterno}) between 1 and 200`),
    index('avisos_recebidos_espaco_recebido_idx').on(t.espacoId, t.recebidoEm),
    index('avisos_recebidos_limpeza_corpo_idx')
      .on(t.recebidoEm)
      .where(sql`${t.corpo} is not null`),
  ],
)

// Avisos autênticos que não pertencem a nenhum espaço (COM.3). Tabela à parte para avisos_recebidos.espaco_id
// continuar obrigatório. Sem corpo: só identificadores técnicos, nunca telefone, nome ou texto.
export const avisosIgnorados = schemaPrivado.table(
  'avisos_ignorados',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    origem: text('origem').notNull(),
    idExterno: text('id_externo').notNull(),
    numeroExternoId: text('numero_externo_id').notNull(),
    motivo: text('motivo').notNull().default('numero_desconhecido'),
    recebidoEm: momento('recebido_em'),
  },
  (t) => [
    unique('avisos_ignorados_origem_id_externo_unique').on(t.origem, t.idExterno),
    check('avisos_ignorados_origem_valida', sql`char_length(${t.origem}) between 1 and 60`),
    check('avisos_ignorados_id_externo_valido', sql`char_length(${t.idExterno}) between 1 and 200`),
    check('avisos_ignorados_numero_valido', sql`${t.numeroExternoId} ~ '^[0-9]{5,30}$'`),
    check('avisos_ignorados_motivo_valido', sql`${t.motivo} in ('numero_desconhecido')`),
  ],
)

export const alertasOperacao = schemaPrivado.table(
  'alertas_operacao',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    contaId: text('conta_id').notNull(),
    medida: text('medida').notNull(),
    diaUtc: date('dia_utc', { mode: 'string' }).notNull(),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    percentual: integer('percentual').notNull(),
    valorMedido: bigint('valor_medido', { mode: 'number' }).notNull(),
    limiteReferencia: bigint('limite_referencia', { mode: 'number' }).notNull(),
    situacao: text('situacao').$type<SituacaoAlertaOperacao>().notNull().default('pendente'),
    tentativas: integer('tentativas').notNull().default(0),
    proximaTentativaEm: momento('proxima_tentativa_em'),
    iniciadaEm: timestamp('iniciada_em', { withTimezone: true }),
    ultimoErro: text('ultimo_erro'),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
    enviadoEm: timestamp('enviado_em', { withTimezone: true }),
  },
  (t) => [
    unique('alertas_operacao_conta_medida_dia_unique').on(t.contaId, t.medida, t.diaUtc),
    unique('alertas_operacao_chave_unique').on(t.chaveIdempotencia),
    check('alertas_operacao_conta_valida', sql`char_length(${t.contaId}) between 1 and 120`),
    check('alertas_operacao_medida_valida', sql`char_length(${t.medida}) between 1 and 80`),
    check('alertas_operacao_chave_valida', sql`char_length(${t.chaveIdempotencia}) between 1 and 200`),
    check('alertas_operacao_percentual_nao_negativo', sql`${t.percentual} >= 0`),
    check('alertas_operacao_valor_nao_negativo', sql`${t.valorMedido} >= 0`),
    check('alertas_operacao_limite_positivo', sql`${t.limiteReferencia} > 0`),
    check(
      'alertas_operacao_situacao_valida',
      sql`${t.situacao} in ('pendente', 'enviando', 'enviado', 'falhou', 'desistiu')`,
    ),
    check('alertas_operacao_tentativas_nao_negativas', sql`${t.tentativas} >= 0`),
    check(
      'alertas_operacao_ultimo_erro_codigo',
      sql`${t.ultimoErro} is null or (char_length(${t.ultimoErro}) <= 120 and ${t.ultimoErro} ~ '^[A-Z0-9_.:-]+$')`,
    ),
    index('alertas_operacao_fila_pendente_idx')
      .on(t.situacao, t.proximaTentativaEm, t.criadoEm, t.id)
      .where(sql`${t.situacao} in ('pendente', 'falhou', 'enviando')`),
  ],
)

export const demoMarcacoes = pgTable(
  'demo_marcacoes',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    itemCodigo: text('item_codigo').notNull(),
    marcado: boolean('marcado').notNull().default(true),
    marcadoEm: timestamp('marcado_em', { withTimezone: true }).notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('demo_marcacoes_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
    check('demo_marcacoes_item_codigo_valido', sql`char_length(${t.itemCodigo}) between 1 and 40`),
    index('demo_marcacoes_espaco_marcado_em_idx').on(t.espacoId, t.marcadoEm),
  ],
)

// A FK para pessoas é composta fora dos blocos, em servidor/esquema.ts.
// A instância de execução usa as mesmas colunas; as migrations preservam a FK no banco.
export const criarTabelaEventos = (pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }) => pgTable(
  'eventos',
  {
    id: uuid('id').notNull().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    tipo: text('tipo').notNull(),
    pessoaId: uuid('pessoa_id'),
    alvoTipo: text('alvo_tipo').notNull(),
    alvoId: uuid('alvo_id').notNull(),
    atorId: uuid('ator_id'),
    // String preserva os microssegundos usados pelo cursor da linha do tempo.
    ocorridoEm: timestamp('ocorrido_em', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    dados: jsonb('dados').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    primaryKey({ columns: [t.espacoId, t.id] }),
    foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
    ...(pessoa ? [foreignKey({
      name: 'eventos_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoa.espacoId, pessoa.id],
    }).onDelete('restrict')] : []),
    foreignKey({
      name: 'eventos_espaco_ator_fk',
      columns: [t.espacoId, t.atorId],
      foreignColumns: [membros.espacoId, membros.usuarioId],
    }).onDelete('restrict'),
    check('eventos_tipo_valido', sql`char_length(${t.tipo}) between 1 and 120`),
    check('eventos_alvo_tipo_valido', sql`char_length(${t.alvoTipo}) between 1 and 60`),
    check('eventos_dados_objeto', sql`jsonb_typeof(${t.dados}) = 'object'`),
    check('eventos_pessoa_ou_alvo_obrigatorio', sql`${t.pessoaId} is not null or ${t.alvoId} is not null`),
    index('eventos_linha_do_tempo_idx').on(t.espacoId, t.pessoaId, t.ocorridoEm.desc(), t.id.desc()),
    index('eventos_espaco_tipo_ocorrido_idx').on(t.espacoId, t.tipo, t.ocorridoEm, t.id),
    uniqueIndex('eventos_app_instalado_unico_uidx')
      .on(t.espacoId, t.alvoId)
      .where(sql`${t.tipo} = 'nucleo.app_instalado' and ${t.alvoTipo} = 'usuario'`),
    uniqueIndex('eventos_implantacao_concluida_unica_uidx')
      .on(t.espacoId)
      .where(sql`${t.tipo} = 'nucleo.implantacao_concluida'`),
  ],
)

export const eventos = criarTabelaEventos()

// A FK composta para pessoas é ligada em servidor/esquema.ts para evitar ciclo entre blocos.
export const criarTabelaLinksAcesso = (pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }) => pgTable(
  'links_acesso',
  {
    id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    finalidade: text('finalidade').$type<FinalidadeLink>().notNull(),
    alvoId: uuid('alvo_id'),
    tokenHash: text('token_hash').notNull(),
    expiraEm: timestamp('expira_em', { withTimezone: true }),
    revogadoEm: timestamp('revogado_em', { withTimezone: true }),
    ultimoUsoEm: timestamp('ultimo_uso_em', { withTimezone: true }),
    criadoPor: uuid('criado_por'),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    unique('links_acesso_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('links_acesso_token_hash_unique').on(t.tokenHash),
    foreignKey({
      name: 'links_acesso_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    ...(pessoa ? [foreignKey({
      name: 'links_acesso_espaco_pessoa_fk',
      columns: [t.espacoId, t.pessoaId],
      foreignColumns: [pessoa.espacoId, pessoa.id],
    }).onDelete('restrict')] : []),
    check('links_acesso_finalidade_valida', sql`${t.finalidade} in ('teste', 'documento', 'confirmacao', 'reposicao', 'aceite', 'pesquisa_saida', 'avaliacao', 'pagina_responsavel')`),
    check('links_acesso_token_hash_valido', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'links_acesso_expira_em_valido',
      // Página do contato relacionado sem prazo; aceite, pesquisa e avaliação até 30 dias; os demais até 90.
      sql`(${t.finalidade} = 'pagina_responsavel' and ${t.expiraEm} is null) or (${t.finalidade} <> 'pagina_responsavel' and ${t.expiraEm} is not null and ${t.expiraEm} > ${t.criadoEm} and ${t.expiraEm} <= ${t.criadoEm} + case when ${t.finalidade} in ('aceite', 'pesquisa_saida', 'avaliacao') then interval '30 days' else interval '90 days' end)`,
    ),
    index('links_acesso_espaco_pessoa_idx').on(t.espacoId, t.pessoaId, t.criadoEm.desc(), t.id.desc()),
    index('links_acesso_espaco_ativos_idx')
      .on(t.espacoId, t.expiraEm)
      .where(sql`${t.revogadoEm} is null`),
  ],
)

export const operadoresRahz = schemaPrivado.table(
  'operadores_rahz',
  {
    usuarioId: uuid('usuario_id').primaryKey(),
    criadoEm: momento('criado_em'),
  },
  (t) => [
    foreignKey({
      name: 'operadores_rahz_usuario_id_user_id_fk',
      columns: [t.usuarioId],
      foreignColumns: [authUsers.id],
    }).onDelete('restrict'),
  ],
)

// Registro imutável (somente acréscimo) de acessos de suporte da Rahz (NUC.9).
export const acessosSuporte = pgTable(
  'acessos_suporte',
  {
    id: uuid('id').notNull().$defaultFn(() => uuidv7()),
    espacoId: uuid('espaco_id').notNull(),
    operadorId: uuid('operador_id').notNull(),
    motivo: text('motivo').notNull(),
    inicioEm: timestamp('inicio_em', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    fimEm: timestamp('fim_em', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.espacoId, t.id] }),
    foreignKey({
      name: 'acessos_suporte_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'acessos_suporte_operador_id_user_id_fk',
      columns: [t.operadorId],
      foreignColumns: [authUsers.id],
    }).onDelete('restrict'),
    check(
      'acessos_suporte_motivo_valido',
      sql`btrim(${t.motivo}) = ${t.motivo} and char_length(${t.motivo}) between 1 and 500`,
    ),
    check(
      'acessos_suporte_duracao_duas_horas',
      sql`${t.fimEm} = ${t.inicioEm} + interval '2 hours'`,
    ),
    index('acessos_suporte_espaco_inicio_idx').on(t.espacoId, t.inicioEm.desc(), t.id.desc()),
    index('acessos_suporte_operador_vigencia_idx').on(t.operadorId, t.espacoId, t.fimEm.desc()),
  ],
)

export const linksAcesso = criarTabelaLinksAcesso()

export type AcessoSuporte = typeof acessosSuporte.$inferSelect
export type NovoAcessoSuporte = typeof acessosSuporte.$inferInsert
export type OperadorRahz = typeof operadoresRahz.$inferSelect
export type NovoOperadorRahz = typeof operadoresRahz.$inferInsert

export type Evento = typeof eventos.$inferSelect
export type LinkAcesso = typeof linksAcesso.$inferSelect
export type NovoLinkAcesso = typeof linksAcesso.$inferInsert
export type Espaco = typeof espacos.$inferSelect
export type NovoEspaco = typeof espacos.$inferInsert
export type Membro = typeof membros.$inferSelect
export type NovoMembro = typeof membros.$inferInsert
export type Tarefa = typeof tarefas.$inferSelect
export type NovaTarefa = typeof tarefas.$inferInsert
export type AvisoRecebido = typeof avisosRecebidos.$inferSelect
export type NovoAvisoRecebido = typeof avisosRecebidos.$inferInsert
export type AlertaOperacao = typeof alertasOperacao.$inferSelect
export type NovoAlertaOperacao = typeof alertasOperacao.$inferInsert
export type DemoMarcacao = typeof demoMarcacoes.$inferSelect
export type NovaDemoMarcacao = typeof demoMarcacoes.$inferInsert
export type AuthUser = typeof authUsers.$inferSelect
export type NovoAuthUser = typeof authUsers.$inferInsert
