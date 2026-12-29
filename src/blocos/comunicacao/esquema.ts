import { sql } from 'drizzle-orm'
import {
  boolean,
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
import {
  CANAIS_MENSAGEM,
  CATEGORIAS_META_MODELO,
  SITUACOES_MENSAGEM,
  type CanalMensagem,
  type CategoriaMetaModelo,
  type SituacaoMensagem,
} from '../../lib/comunicacao.ts'
import {
  CANAIS_PREFERENCIA_ENVIO,
  TIPOS_PREFERENCIA_ENVIO,
  type CanalPreferenciaEnvio,
  type TipoPreferenciaEnvio,
} from '../../lib/preferencias-envio.ts'
import { espacos, gerarId } from '../nucleo/index.ts'

export {
  CANAIS_MENSAGEM,
  CANAIS_PREFERENCIA_ENVIO,
  CATEGORIAS_META_MODELO,
  SITUACOES_MENSAGEM,
  TIPOS_PREFERENCIA_ENVIO,
  type CanalMensagem,
  type CanalPreferenciaEnvio,
  type CategoriaMetaModelo,
  type SituacaoMensagem,
  type TipoPreferenciaEnvio,
}

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

// Personalizações de modelos de mensagem por espaço (COM.1).
// Guarda somente os modelos que o dono alterou; restaurar padrão apaga a linha.
export const modelosMensagem = pgTable(
  'modelos_mensagem',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    chave: text('chave').notNull(),
    titulo: text('titulo').notNull(),
    texto: text('texto').notNull(),
    categoriaMeta: text('categoria_meta').$type<CategoriaMetaModelo>().notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('modelos_mensagem_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('modelos_mensagem_espaco_chave_unique').on(t.espacoId, t.chave),
    foreignKey({
      name: 'modelos_mensagem_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    check(
      'modelos_mensagem_chave_valida',
      sql`btrim(${t.chave}) = ${t.chave} and ${t.chave} ~ '^[a-z][a-z0-9_]{1,59}$'`,
    ),
    check(
      'modelos_mensagem_titulo_valido',
      sql`btrim(${t.titulo}) = ${t.titulo} and char_length(${t.titulo}) between 1 and 120`,
    ),
    check(
      'modelos_mensagem_texto_valido',
      sql`btrim(${t.texto}) = ${t.texto} and char_length(${t.texto}) between 1 and 2000`,
    ),
    check(
      'modelos_mensagem_categoria_meta_valida',
      sql`${t.categoriaMeta} in ('utilidade', 'marketing')`,
    ),
  ],
)

// Fila e histórico de mensagens preparadas para envio assistido pelo WhatsApp do dono (COM.2).
// A FK composta para pessoas é ligada em src/servidor/esquema.ts para evitar ciclo entre blocos.
export const criarTabelaMensagens = (pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'mensagens',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      telefone: text('telefone').notNull(),
      modeloChave: text('modelo_chave').notNull(),
      textoFinal: text('texto_final').notNull(),
      origemBloco: text('origem_bloco').notNull(),
      origemId: uuid('origem_id'),
      canal: text('canal').$type<CanalMensagem>().notNull().default('whatsapp_assistido'),
      situacao: text('situacao').$type<SituacaoMensagem>().notNull().default('preparada'),
      chaveIdempotencia: text('chave_idempotencia').notNull(),
      preparadaEm: momento('preparada_em'),
      enviadaEm: timestamp('enviada_em', { withTimezone: true }),
      // Só no canal api (COM.4). tentativa_em é gravada antes de chamar a Meta: é o que impede o envio em dobro.
      tentativaEm: timestamp('tentativa_em', { withTimezone: true }),
      agendadaPara: timestamp('agendada_para', { withTimezone: true }),
      motivoRegra: text('motivo_regra'),
      urgenteAprovada: boolean('urgente_aprovada').notNull().default(false),
      // Exceção estreita gravada apenas pelo servidor para a confirmação do pedido de saída (COM.7).
      confirmacaoSaida: boolean('confirmacao_saida').notNull().default(false),
      falhaCodigo: text('falha_codigo'),
      // Resumo SHA-256 do identificador da Meta, que traz o telefone: o original nunca é gravado aqui.
      resumoExterno: text('resumo_externo'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('mensagens_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('mensagens_espaco_chave_unique').on(t.espacoId, t.chaveIdempotencia),
      foreignKey({
        name: 'mensagens_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(pessoa
        ? [
            foreignKey({
              name: 'mensagens_espaco_pessoa_fk',
              columns: [t.espacoId, t.pessoaId],
              foreignColumns: [pessoa.espacoId, pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      index('mensagens_espaco_situacao_preparada_idx').on(t.espacoId, t.situacao, t.preparadaEm, t.id),
      index('mensagens_espaco_origem_idx').on(t.espacoId, t.origemBloco, t.situacao, t.preparadaEm, t.id),
      index('mensagens_espaco_pessoa_idx').on(t.espacoId, t.pessoaId),
      index('mensagens_espaco_resumo_externo_idx')
        .on(t.espacoId, t.resumoExterno)
        .where(sql`${t.resumoExterno} is not null`),
      check(
        'mensagens_telefone_valido',
        sql`btrim(${t.telefone}) = ${t.telefone} and char_length(${t.telefone}) between 8 and 32 and ${t.telefone} ~ '^\\+?[0-9]+$'`,
      ),
      check(
        'mensagens_modelo_chave_valida',
        sql`btrim(${t.modeloChave}) = ${t.modeloChave} and ${t.modeloChave} ~ '^[a-z][a-z0-9_]{1,59}$'`,
      ),
      check(
        'mensagens_texto_final_valido',
        sql`btrim(${t.textoFinal}) = ${t.textoFinal} and char_length(${t.textoFinal}) between 1 and 4000`,
      ),
      check(
        'mensagens_origem_bloco_valida',
        sql`btrim(${t.origemBloco}) = ${t.origemBloco} and ${t.origemBloco} ~ '^[a-z][a-z0-9_]{1,39}$'`,
      ),
      check(
        'mensagens_canal_valido',
        sql`${t.canal} is not null and ${t.canal} in ('whatsapp_assistido', 'api')`,
      ),
      check(
        'mensagens_situacao_valida',
        sql`${t.situacao} is not null and ${t.situacao} in ('preparada', 'enviada', 'descartada', 'na_fila', 'enviando', 'entregue', 'lida', 'falhou', 'sem_confirmacao')`,
      ),
      check(
        'mensagens_canal_coerente',
        sql`(${t.canal} = 'whatsapp_assistido' and ${t.situacao} in ('preparada', 'enviada', 'descartada') and ${t.tentativaEm} is null and ${t.falhaCodigo} is null and ${t.resumoExterno} is null) or (${t.canal} = 'api' and ${t.situacao} not in ('preparada', 'descartada'))`,
      ),
      check(
        'mensagens_tentativa_em_consistente',
        sql`${t.canal} <> 'api' or ${t.situacao} = 'falhou' or (${t.situacao} = 'na_fila') = (${t.tentativaEm} is null)`,
      ),
      check(
        'mensagens_falha_codigo_valido',
        sql`${t.falhaCodigo} is null or (${t.situacao} in ('falhou', 'sem_confirmacao') and ${t.falhaCodigo} ~ '^[A-Z0-9_]{1,60}$')`,
      ),
      check(
        'mensagens_resumo_externo_valido',
        sql`${t.resumoExterno} is null or ${t.resumoExterno} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'mensagens_enviada_em_consistente',
        sql`${t.situacao} = 'falhou' or (${t.situacao} in ('enviada', 'entregue', 'lida')) = (${t.enviadaEm} is not null)`,
      ),
      check(
        'mensagens_chave_idempotencia_valida',
        sql`btrim(${t.chaveIdempotencia}) = ${t.chaveIdempotencia} and char_length(${t.chaveIdempotencia}) between 1 and 200`,
      ),
      check(
        'mensagens_confirmacao_saida_coerente',
        sql`not ${t.confirmacaoSaida} or (${t.canal} = 'api' and ${t.modeloChave} = 'texto_livre' and ${t.origemBloco} = 'comunicacao')`,
      ),
    ],
  )

export const mensagens = criarTabelaMensagens()

// Até quando cada telefone pode receber texto livre pela API (COM.4). Só telefone e prazo: a mensagem recebida
// não é guardada. O telefone fica na forma de telefoneWhatsappCanonico.
export const janelasWhatsapp = pgTable(
  'janelas_whatsapp',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    telefone: text('telefone').notNull(),
    abertaAte: timestamp('aberta_ate', { withTimezone: true }).notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('janelas_whatsapp_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('janelas_whatsapp_espaco_telefone_unique').on(t.espacoId, t.telefone),
    foreignKey({
      name: 'janelas_whatsapp_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    check('janelas_whatsapp_telefone_valido', sql`${t.telefone} ~ '^\\+[0-9]{8,20}$'`),
  ],
)

// Preferências de recebimento de mensagens automáticas por pessoa e tipo (COM.7).
// Sem linha significa que a pessoa recebe aquele tipo. A FK composta para pessoas é ligada em src/servidor/esquema.ts.
export const criarTabelaPreferenciasEnvio = (pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }) =>
  pgTable(
    'preferencias_envio',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      pessoaId: uuid('pessoa_id').notNull(),
      tipo: text('tipo').$type<TipoPreferenciaEnvio>().notNull(),
      recebe: boolean('recebe').notNull().default(true),
      alteradoEm: momento('alterado_em'),
      canal: text('canal').$type<CanalPreferenciaEnvio>().notNull(),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('preferencias_envio_espaco_id_id_unique').on(t.espacoId, t.id),
      unique('preferencias_envio_espaco_pessoa_tipo_unique').on(t.espacoId, t.pessoaId, t.tipo),
      foreignKey({
        name: 'preferencias_envio_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(pessoa
        ? [
            foreignKey({
              name: 'preferencias_envio_espaco_pessoa_fk',
              columns: [t.espacoId, t.pessoaId],
              foreignColumns: [pessoa.espacoId, pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      check(
        'preferencias_envio_tipo_valido',
        sql`${t.tipo} is not null and ${t.tipo} in ('avisos', 'lembretes_pagamento', 'cuidado', 'aniversario', 'avaliacao')`,
      ),
      check(
        'preferencias_envio_canal_valido',
        sql`${t.canal} is not null and ${t.canal} in ('whatsapp', 'dono', 'link')`,
      ),
    ],
  )

export const preferenciasEnvio = criarTabelaPreferenciasEnvio()

export type ModeloMensagemRegistro = typeof modelosMensagem.$inferSelect
export type NovoModeloMensagemRegistro = typeof modelosMensagem.$inferInsert
export type MensagemRegistro = typeof mensagens.$inferSelect
export type NovaMensagemRegistro = typeof mensagens.$inferInsert
export type PreferenciaEnvioRegistro = typeof preferenciasEnvio.$inferSelect
export type NovaPreferenciaEnvioRegistro = typeof preferenciasEnvio.$inferInsert
