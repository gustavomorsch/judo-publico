import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import {
  ESTADOS_PROVEDOR_COBRANCA,
  FORMAS_RECEBIMENTO,
  LIMITE_DESCRICAO_ITEM_COBRANCA,
  LIMITE_ID_EXTERNO_COBRANCA,
  LIMITE_ID_EXTERNO_RECEBIMENTO,
  LIMITE_LINK_PAGAMENTO_COBRANCA,
  LIMITE_MAX_CREDITOS_OFERTA,
  LIMITE_MAX_DIA_VENCIMENTO,
  LIMITE_MAX_IDADE_OFERTA,
  LIMITE_MAX_PERCENTUAL_CENTESIMOS,
  LIMITE_MAX_VALIDADE_DIAS_OFERTA,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  LIMITE_MIN_CREDITOS_OFERTA,
  LIMITE_MIN_DIA_VENCIMENTO,
  LIMITE_MIN_IDADE_OFERTA,
  LIMITE_MIN_PERCENTUAL_CENTESIMOS,
  LIMITE_MIN_PERCENTUAL_REGRA_PERIODO,
  LIMITE_MAX_PERCENTUAL_REGRA_PERIODO,
  LIMITE_MIN_TAXA_CENTAVOS,
  LIMITE_MIN_VALIDADE_DIAS_OFERTA,
  LIMITE_MIN_VALOR_CENTAVOS,
  LIMITE_MIN_VALOR_ITEM_CENTAVOS,
  LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS,
  LIMITE_NOME_DESCONTO,
  LIMITE_NOME_OFERTA,
  LIMITE_NOME_REGRA_PERIODO,
  MOTIVOS_AJUSTE_ITEM_COBRANCA,
  MOTIVOS_CANCELAMENTO_COBRANCA,
  MOTIVOS_DESCONTO,
  MOTIVOS_PAUSA,
  ORIGENS_CRIACAO_ASSINATURA,
  ORIGENS_RECEBIMENTO,
  PENDENCIAS_PROVEDOR_COBRANCA,
  PERIODICIDADES_OFERTA,
  RECEBEDORES_ASSINATURA,
  SITUACOES_COBRANCA,
  TIPOS_ACORDO,
  TIPOS_DESCONTO,
  TIPOS_ITEM_COBRANCA,
  TIPOS_OFERTA,
  TIPOS_REFERENCIA_ITEM_COBRANCA,
  TIPOS_REGRA_PERIODO,
  type DetalhesAcordo,
  type DesfechoDevolucao,
  type EstadoProvedorCobranca,
  type FormaRecebimento,
  type MotivoAjusteItemCobranca,
  type MotivoCancelamentoCobranca,
  type MotivoDesconto,
  type MotivoPausa,
  type OrigemCriacaoAssinatura,
  type OrigemRecebimento,
  type PendenciaProvedorCobranca,
  type PeriodicidadeOferta,
  type RecebedorAssinatura,
  type SituacaoCobranca,
  type TipoAcordo,
  type TipoDesconto,
  type TipoItemCobranca,
  type TipoOferta,
  type TipoReferenciaItemCobranca,
  type TipoRegraPeriodo,
} from '../../lib/dinheiro.ts'
import { locais } from '../agenda/index.ts'
import { espacos, gerarId, membros } from '../nucleo/index.ts'

export {
  ESTADOS_PROVEDOR_COBRANCA,
  FORMAS_RECEBIMENTO,
  MOTIVOS_AJUSTE_ITEM_COBRANCA,
  MOTIVOS_CANCELAMENTO_COBRANCA,
  MOTIVOS_DESCONTO,
  MOTIVOS_PAUSA,
  ORIGENS_CRIACAO_ASSINATURA,
  ORIGENS_RECEBIMENTO,
  PENDENCIAS_PROVEDOR_COBRANCA,
  PERIODICIDADES_OFERTA,
  RECEBEDORES_ASSINATURA,
  SITUACOES_COBRANCA,
  TIPOS_ACORDO,
  TIPOS_DESCONTO,
  TIPOS_ITEM_COBRANCA,
  TIPOS_OFERTA,
  TIPOS_REFERENCIA_ITEM_COBRANCA,
  TIPOS_REGRA_PERIODO,
  type DetalhesAcordo,
  type EstadoProvedorCobranca,
  type FormaRecebimento,
  type MotivoAjusteItemCobranca,
  type MotivoCancelamentoCobranca,
  type MotivoDesconto,
  type MotivoPausa,
  type OrigemCriacaoAssinatura,
  type OrigemRecebimento,
  type PendenciaProvedorCobranca,
  type PeriodicidadeOferta,
  type RecebedorAssinatura,
  type SituacaoCobranca,
  type TipoAcordo,
  type TipoDesconto,
  type TipoItemCobranca,
  type TipoOferta,
  type TipoReferenciaItemCobranca,
  type TipoRegraPeriodo,
}

const momento = (nome: string) => timestamp(nome, { withTimezone: true }).notNull().defaultNow()

export const ofertas = pgTable(
  'ofertas',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    tipo: text('tipo').$type<TipoOferta>().notNull(),
    periodicidade: text('periodicidade').$type<PeriodicidadeOferta>(),
    creditos: integer('creditos'),
    validadeDias: integer('validade_dias'),
    localId: uuid('local_id'),
    idadeMin: smallint('idade_min'),
    idadeMax: smallint('idade_max'),
    ativa: boolean('ativa').notNull().default(true),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('ofertas_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'ofertas_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'ofertas_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    index('ofertas_espaco_ativa_nome_idx').on(t.espacoId, t.ativa, t.nome),
    index('ofertas_espaco_local_idx').on(t.espacoId, t.localId),
    check(
      'ofertas_nome_valido',
      sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and ${sql.raw(String(LIMITE_NOME_OFERTA))}`,
    ),
    check(
      'ofertas_tipo_valido',
      sql`${t.tipo} is not null and ${t.tipo} in ('recorrente', 'creditos', 'avulsa')`,
    ),
    check(
      'ofertas_regras_tipo',
      sql`(
        ${t.tipo} = 'recorrente'
        and ${t.periodicidade} is not null
        and ${t.periodicidade} in ('mensal', 'trimestral', 'semestral', 'anual')
        and ${t.creditos} is null
        and ${t.validadeDias} is null
      ) or (
        ${t.tipo} = 'creditos'
        and ${t.periodicidade} is null
        and ${t.creditos} is not null
        and ${t.creditos} between ${sql.raw(String(LIMITE_MIN_CREDITOS_OFERTA))} and ${sql.raw(String(LIMITE_MAX_CREDITOS_OFERTA))}
        and ${t.validadeDias} is not null
        and ${t.validadeDias} between ${sql.raw(String(LIMITE_MIN_VALIDADE_DIAS_OFERTA))} and ${sql.raw(String(LIMITE_MAX_VALIDADE_DIAS_OFERTA))}
      ) or (
        ${t.tipo} = 'avulsa'
        and ${t.periodicidade} is null
        and ${t.creditos} is null
        and ${t.validadeDias} is null
      )`,
    ),
    check(
      'ofertas_idade_min_valida',
      sql`${t.idadeMin} is null or ${t.idadeMin} between ${sql.raw(String(LIMITE_MIN_IDADE_OFERTA))} and ${sql.raw(String(LIMITE_MAX_IDADE_OFERTA))}`,
    ),
    check(
      'ofertas_idade_max_valida',
      sql`${t.idadeMax} is null or ${t.idadeMax} between ${sql.raw(String(LIMITE_MIN_IDADE_OFERTA))} and ${sql.raw(String(LIMITE_MAX_IDADE_OFERTA))}`,
    ),
    check(
      'ofertas_idade_intervalo_valido',
      sql`${t.idadeMin} is null or ${t.idadeMax} is null or ${t.idadeMin} <= ${t.idadeMax}`,
    ),
  ],
)

export const precosOferta = pgTable(
  'precos_oferta',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    ofertaId: uuid('oferta_id').notNull(),
    valorCentavos: integer('valor_centavos').notNull(),
    // Data inicial de vigência no calendário do espaço (YYYY-MM-DD).
    valeDesde: date('vale_desde', { mode: 'string' }).notNull(),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('precos_oferta_espaco_id_id_unique').on(t.espacoId, t.id),
    unique('precos_oferta_espaco_oferta_vale_desde_unique').on(t.espacoId, t.ofertaId, t.valeDesde),
    foreignKey({
      name: 'precos_oferta_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'precos_oferta_espaco_oferta_fk',
      columns: [t.espacoId, t.ofertaId],
      foreignColumns: [ofertas.espacoId, ofertas.id],
    }).onDelete('restrict'),
    index('precos_oferta_espaco_oferta_vigencia_idx').on(t.espacoId, t.ofertaId, t.valeDesde.desc()),
    check(
      'precos_oferta_valor_centavos_valido',
      sql`${t.valorCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))}`,
    ),
  ],
)

export const descontos = pgTable(
  'descontos',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    tipo: text('tipo').$type<TipoDesconto>().notNull(),
    // Para tipo = 'percentual', em centésimos de ponto percentual (10% = 1000, até 10000).
    // Para tipo = 'valor_fixo', em centavos inteiros.
    valor: integer('valor').notNull(),
    motivo: text('motivo').$type<MotivoDesconto>().notNull(),
    ativo: boolean('ativo').notNull().default(true),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('descontos_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'descontos_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    index('descontos_espaco_ativo_nome_idx').on(t.espacoId, t.ativo, t.nome),
    check(
      'descontos_nome_valido',
      sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and ${sql.raw(String(LIMITE_NOME_DESCONTO))}`,
    ),
    check(
      'descontos_tipo_valido',
      sql`${t.tipo} is not null and ${t.tipo} in ('percentual', 'valor_fixo')`,
    ),
    check(
      'descontos_valor_valido',
      sql`(
        ${t.tipo} = 'percentual'
        and ${t.valor} between ${sql.raw(String(LIMITE_MIN_PERCENTUAL_CENTESIMOS))} and ${sql.raw(String(LIMITE_MAX_PERCENTUAL_CENTESIMOS))}
      ) or (
        ${t.tipo} = 'valor_fixo'
        and ${t.valor} between ${sql.raw(String(LIMITE_MIN_VALOR_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))}
      )`,
    ),
    check(
      'descontos_motivo_valido',
      sql`${t.motivo} is not null and ${t.motivo} in ('irmao', 'bolsa', 'pagamento_antecipado', 'combinado')`,
    ),
  ],
)

// As FKs compostas para vinculos, pessoas e organizacoes são ligadas em servidor/esquema.ts para não importar tabelas de outros blocos.
export const criarTabelaAssinaturas = (refs?: {
  vinculo: { espacoId: AnyPgColumn; id: AnyPgColumn }
  pessoa: { espacoId: AnyPgColumn; id: AnyPgColumn }
  organizacao: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) =>
  pgTable(
    'assinaturas',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      vinculoId: uuid('vinculo_id').notNull(),
      ofertaId: uuid('oferta_id').notNull(),
      descontoId: uuid('desconto_id'),
      valorCombinadoCentavos: integer('valor_combinado_centavos').notNull(),
      // Obrigatório em toda assinatura aberta; pode ser desligado (NULL) em assinatura encerrada na exclusão LGPD do pagador.
      pagadorId: uuid('pagador_id'),
      recebedor: text('recebedor').$type<RecebedorAssinatura>().notNull().default('espaco'),
      organizacaoRecebedoraId: uuid('organizacao_recebedora_id'),
      diaVencimento: smallint('dia_vencimento').notNull(),
      creditosSaldo: integer('creditos_saldo'),
      inicioEm: date('inicio_em', { mode: 'string' }).notNull(),
      // Primeiro dia sem a assinatura (exclusivo), seguindo a convenção de vinculos.fim_em (PES.3).
      fimEm: date('fim_em', { mode: 'string' }),
      // Ligação explícita com a assinatura substituída em troca de grupo ou troca de oferta (DIN.7).
      assinaturaAnteriorId: uuid('assinatura_anterior_id'),
      origemCriacao: text('origem_criacao').$type<OrigemCriacaoAssinatura>().notNull().default('nova'),
      // Início do ciclo de cobrança herdado em trocas contínuas (nulo em linhas antigas => usa inicio_em).
      cicloInicioEm: date('ciclo_inicio_em', { mode: 'string' }),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('assinaturas_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'assinaturas_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'assinaturas_espaco_anterior_fk',
        columns: [t.espacoId, t.assinaturaAnteriorId],
        foreignColumns: [t.espacoId, t.id],
      }).onDelete('restrict'),
      ...(refs?.vinculo
        ? [
            foreignKey({
              name: 'assinaturas_espaco_vinculo_fk',
              columns: [t.espacoId, t.vinculoId],
              foreignColumns: [refs.vinculo.espacoId, refs.vinculo.id],
            }).onDelete('restrict'),
          ]
        : []),
      foreignKey({
        name: 'assinaturas_espaco_oferta_fk',
        columns: [t.espacoId, t.ofertaId],
        foreignColumns: [ofertas.espacoId, ofertas.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'assinaturas_espaco_desconto_fk',
        columns: [t.espacoId, t.descontoId],
        foreignColumns: [descontos.espacoId, descontos.id],
      }).onDelete('restrict'),
      ...(refs?.pessoa
        ? [
            foreignKey({
              name: 'assinaturas_espaco_pagador_fk',
              columns: [t.espacoId, t.pagadorId],
              foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      ...(refs?.organizacao
        ? [
            foreignKey({
              name: 'assinaturas_espaco_organizacao_recebedora_fk',
              columns: [t.espacoId, t.organizacaoRecebedoraId],
              foreignColumns: [refs.organizacao.espacoId, refs.organizacao.id],
            }).onDelete('restrict'),
          ]
        : []),
      uniqueIndex('assinaturas_espaco_vinculo_aberta_uidx')
        .on(t.espacoId, t.vinculoId)
        .where(sql`${t.fimEm} is null`),
      index('assinaturas_espaco_vinculo_inicio_idx').on(
        t.espacoId,
        t.vinculoId,
        t.inicioEm.desc(),
        t.criadoEm.desc(),
        t.id.desc(),
      ),
      index('assinaturas_espaco_recebedor_vigencia_idx').on(
        t.espacoId,
        t.recebedor,
        t.inicioEm,
        t.fimEm,
      ),
      index('assinaturas_espaco_pagador_idx').on(t.espacoId, t.pagadorId),
      index('assinaturas_espaco_oferta_fim_idx').on(t.espacoId, t.ofertaId, t.fimEm),
      index('assinaturas_espaco_anterior_idx')
        .on(t.espacoId, t.assinaturaAnteriorId)
        .where(sql`${t.assinaturaAnteriorId} is not null`),
      check(
        'assinaturas_recebedor_valido',
        sql`${t.recebedor} is not null and ${t.recebedor} in ('espaco', 'organizacao')`,
      ),
      check(
        'assinaturas_recebedor_organizacao_valida',
        sql`(${t.recebedor} = 'espaco' and ${t.organizacaoRecebedoraId} is null) or (${t.recebedor} = 'organizacao' and ${t.organizacaoRecebedoraId} is not null)`,
      ),
      check(
        'assinaturas_dia_vencimento_valido',
        sql`${t.diaVencimento} is not null and ${t.diaVencimento} between ${sql.raw(String(LIMITE_MIN_DIA_VENCIMENTO))} and ${sql.raw(String(LIMITE_MAX_DIA_VENCIMENTO))}`,
      ),
      check(
        'assinaturas_valor_combinado_valido',
        sql`${t.valorCombinadoCentavos} is not null and ${t.valorCombinadoCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))}`,
      ),
      check(
        'assinaturas_creditos_saldo_valido',
        sql`${t.creditosSaldo} is null or ${t.creditosSaldo} >= 0`,
      ),
      check(
        'assinaturas_periodo_valido',
        sql`${t.fimEm} is null or ${t.fimEm} >= ${t.inicioEm}`,
      ),
      check(
        'assinaturas_pagador_obrigatorio_aberta',
        sql`${t.fimEm} is not null or ${t.pagadorId} is not null`,
      ),
      check(
        'assinaturas_anterior_distinta',
        sql`${t.assinaturaAnteriorId} is null or ${t.assinaturaAnteriorId} <> ${t.id}`,
      ),
      check(
        'assinaturas_origem_criacao_valida',
        sql`${t.origemCriacao} is not null and ${t.origemCriacao} in ('nova', 'troca_grupo', 'troca_oferta')`,
      ),
      check(
        'assinaturas_origem_anterior_consistente',
        sql`${t.origemCriacao} <> 'nova' or ${t.assinaturaAnteriorId} is null`,
      ),
      check(
        'assinaturas_ciclo_inicio_valido',
        sql`${t.cicloInicioEm} is null or ${t.cicloInicioEm} <= ${t.inicioEm}`,
      ),
    ],
  )

export const assinaturas = criarTabelaAssinaturas()

// A FK composta para pessoas é ligada em servidor/esquema.ts para não importar tabelas de outros blocos.
export const criarTabelaCobrancas = (refs?: {
  pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) =>
  pgTable(
    'cobrancas',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      // Obrigatório em cobrança aberta ou parcial; pode ser desligado (NULL) em paga/cancelada na exclusão LGPD do pagador.
      pagadorId: uuid('pagador_id'),
      vencimento: date('vencimento', { mode: 'string' }).notNull(),
      valorTotalCentavos: integer('valor_total_centavos').notNull(),
      situacao: text('situacao').$type<SituacaoCobranca>().notNull().default('aberta'),
      estadoProvedor: text('estado_provedor').$type<EstadoProvedorCobranca>(),
      idExterno: text('id_externo'),
      linkPagamento: text('link_pagamento'),
      pendenciaProvedor: text('pendencia_provedor').$type<PendenciaProvedorCobranca>(),
      pendenciaProvedorEm: timestamp('pendencia_provedor_em', { withTimezone: true }),
      motivoCancelamento: text('motivo_cancelamento').$type<MotivoCancelamentoCobranca>(),
      // Decisão do dono sobre a taxa paga de quem cancelou. "devolvida": o pagamento deixa de valer (EVT.2).
      desfechoDevolucao: text('desfecho_devolucao').$type<DesfechoDevolucao>(),
      // Quanto deixou de ser cobrado porque a pessoa pagou uma parte e cancelou. Volta a valer se ela voltar (EVT.2).
      saldoDispensadoCentavos: integer('saldo_dispensado_centavos'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('cobrancas_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'cobrancas_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      ...(refs?.pessoa
        ? [
            foreignKey({
              name: 'cobrancas_espaco_pagador_fk',
              columns: [t.espacoId, t.pagadorId],
              foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      uniqueIndex('cobrancas_espaco_id_externo_uidx')
        .on(t.espacoId, t.idExterno)
        .where(sql`${t.idExterno} is not null`),
      index('cobrancas_espaco_situacao_vencimento_idx').on(t.espacoId, t.situacao, t.vencimento, t.id),
      index('cobrancas_espaco_pagador_vencimento_idx').on(t.espacoId, t.pagadorId, t.vencimento.desc(), t.id.desc()),
      index('cobrancas_espaco_vencimento_idx').on(t.espacoId, t.vencimento.desc(), t.id.desc()),
      index('cobrancas_espaco_pendencia_provedor_idx')
        .on(t.espacoId, t.pendenciaProvedorEm.desc(), t.id.desc())
        .where(sql`${t.pendenciaProvedor} is not null`),
      check(
        'cobrancas_valor_total_valido',
        sql`${t.valorTotalCentavos} is not null and ${t.valorTotalCentavos} between 1 and ${sql.raw(String(LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS))}`,
      ),
      check(
        'cobrancas_situacao_valida',
        sql`${t.situacao} is not null and ${t.situacao} in ('aberta', 'parcial', 'paga', 'cancelada')`,
      ),
      check(
        'cobrancas_estado_provedor_valido',
        sql`${t.estadoProvedor} is null or ${t.estadoProvedor} in ('criada', 'confirmada', 'recebida')`,
      ),
      check(
        'cobrancas_motivo_cancelamento_valido',
        sql`(${t.situacao} = 'cancelada' and ${t.motivoCancelamento} is not null and ${t.motivoCancelamento} in ('erro_lancamento', 'duplicada', 'isencao', 'acordo', 'encerramento', 'outro')) or (${t.situacao} <> 'cancelada' and ${t.motivoCancelamento} is null)`,
      ),
      check(
        'cobrancas_desfecho_devolucao_valido',
        sql`${t.desfechoDevolucao} is null or ${t.desfechoDevolucao} in ('devolvida', 'mantida')`,
      ),
      check('cobrancas_saldo_dispensado_valido', sql`${t.saldoDispensadoCentavos} is null or ${t.saldoDispensadoCentavos} > 0`),
      check(
        'cobrancas_pagador_obrigatorio_aberta',
        sql`${t.situacao} in ('paga', 'cancelada') or ${t.pagadorId} is not null`,
      ),
      check(
        'cobrancas_id_externo_valido',
        sql`${t.idExterno} is null or (btrim(${t.idExterno}) = ${t.idExterno} and char_length(${t.idExterno}) between 1 and ${sql.raw(String(LIMITE_ID_EXTERNO_COBRANCA))})`,
      ),
      check(
        'cobrancas_link_pagamento_valido',
        sql`${t.linkPagamento} is null or (btrim(${t.linkPagamento}) = ${t.linkPagamento} and char_length(${t.linkPagamento}) between 1 and ${sql.raw(String(LIMITE_LINK_PAGAMENTO_COBRANCA))})`,
      ),
      check(
        'cobrancas_pendencia_provedor_valida',
        sql`(${t.pendenciaProvedor} is null and ${t.pendenciaProvedorEm} is null) or (${t.pendenciaProvedor} is not null and ${t.pendenciaProvedor} in ('estorno', 'pagamento_divergente', 'devolucao') and ${t.pendenciaProvedorEm} is not null)`,
      ),
    ],
  )

export const cobrancas = criarTabelaCobrancas()

export const criarTabelaCobrancaItens = (refs?: {
  cobranca?: { espacoId: AnyPgColumn; id: AnyPgColumn }
  assinatura?: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) => {
  const refCobranca = refs?.cobranca ?? cobrancas
  const refAssinatura = refs?.assinatura ?? assinaturas
  return pgTable(
    'cobranca_itens',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      cobrancaId: uuid('cobranca_id').notNull(),
      // Opcional para cobranças avulsas (DIN.10), ajustes/parcelas (DIN.9) e desligável em exclusão LGPD da assinatura.
      assinaturaId: uuid('assinatura_id'),
      tipo: text('tipo').$type<TipoItemCobranca>().notNull().default('regular'),
      descricao: text('descricao').notNull(),
      // Primeiro dia do mês de competência (YYYY-MM-01) para tipo = 'regular'; nulo em 'ajuste', 'parcela' (DIN.9) e 'avulsa' (DIN.10).
      competencia: date('competencia', { mode: 'string' }),
      motivoAjuste: text('motivo_ajuste').$type<MotivoAjusteItemCobranca>(),
      // Oferta avulsa do catálogo que originou o item (opcional, só em tipo = 'avulsa', DIN.10).
      ofertaId: uuid('oferta_id'),
      // Ligação futura com origem externa ao bloco dinheiro (ex.: inscrição em evento na V3, DIN.18).
      referenciaTipo: text('referencia_tipo').$type<TipoReferenciaItemCobranca>(),
      referenciaId: uuid('referencia_id'),
      valorCentavos: integer('valor_centavos').notNull(),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('cobranca_itens_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'cobranca_itens_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'cobranca_itens_espaco_cobranca_fk',
        columns: [t.espacoId, t.cobrancaId],
        foreignColumns: [refCobranca.espacoId, refCobranca.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'cobranca_itens_espaco_assinatura_fk',
        columns: [t.espacoId, t.assinaturaId],
        foreignColumns: [refAssinatura.espacoId, refAssinatura.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'cobranca_itens_espaco_oferta_fk',
        columns: [t.espacoId, t.ofertaId],
        foreignColumns: [ofertas.espacoId, ofertas.id],
      }).onDelete('restrict'),
      index('cobranca_itens_espaco_cobranca_idx').on(t.espacoId, t.cobrancaId, t.id),
      index('cobranca_itens_espaco_assinatura_competencia_idx').on(t.espacoId, t.assinaturaId, t.competencia),
      index('cobranca_itens_espaco_oferta_idx')
        .on(t.espacoId, t.ofertaId)
        .where(sql`${t.ofertaId} is not null`),
      index('cobranca_itens_espaco_referencia_idx')
        .on(t.espacoId, t.referenciaTipo, t.referenciaId)
        .where(sql`${t.referenciaId} is not null`),
      uniqueIndex('cobranca_itens_espaco_assinatura_competencia_uidx')
        .on(t.espacoId, t.assinaturaId, t.competencia)
        .where(sql`${t.assinaturaId} is not null`),
      check(
        'cobranca_itens_descricao_valida',
        sql`${t.descricao} is not null and btrim(${t.descricao}) = ${t.descricao} and char_length(${t.descricao}) between 1 and ${sql.raw(String(LIMITE_DESCRICAO_ITEM_COBRANCA))}`,
      ),
      check(
        'cobranca_itens_tipo_valido',
        sql`${t.tipo} is not null and ${t.tipo} in ('regular', 'ajuste', 'parcela', 'avulsa')`,
      ),
      check(
        'cobranca_itens_competencia_primeiro_dia',
        sql`(${t.tipo} = 'regular' and ${t.competencia} is not null and extract(day from ${t.competencia}) = 1) or (${t.tipo} in ('ajuste', 'parcela', 'avulsa') and ${t.assinaturaId} is null and ${t.competencia} is null)`,
      ),
      check(
        'cobranca_itens_valor_valido',
        sql`(${t.tipo} = 'regular' and ${t.valorCentavos} is not null and ${t.valorCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_ITEM_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))} and ${t.motivoAjuste} is null) or (${t.tipo} = 'ajuste' and ${t.valorCentavos} is not null and ${t.valorCentavos} between -${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))} and -1 and ${t.assinaturaId} is null and ${t.competencia} is null and ${t.motivoAjuste} is not null and ${t.motivoAjuste} in ('negociacao', 'cortesia', 'correcao', 'outro')) or (${t.tipo} = 'parcela' and ${t.valorCentavos} is not null and ${t.valorCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_ITEM_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS))} and ${t.assinaturaId} is null and ${t.competencia} is null and ${t.motivoAjuste} is null) or (${t.tipo} = 'avulsa' and ${t.valorCentavos} is not null and ${t.valorCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_ITEM_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))} and ${t.assinaturaId} is null and ${t.competencia} is null and ${t.motivoAjuste} is null)`,
      ),
      check(
        'cobranca_itens_oferta_somente_avulsa',
        sql`${t.ofertaId} is null or ${t.tipo} = 'avulsa'`,
      ),
      check(
        'cobranca_itens_referencia_valida',
        sql`(${t.referenciaTipo} is null and ${t.referenciaId} is null) or (${t.tipo} = 'avulsa' and ${t.referenciaTipo} is not null and ${t.referenciaTipo} in ('inscricao_evento') and ${t.referenciaId} is not null)`,
      ),
    ],
  )
}

export const cobrancaItens = criarTabelaCobrancaItens()

export const criarTabelaRecebimentos = (refs?: {
  cobranca?: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) => {
  const refCobranca = refs?.cobranca ?? cobrancas
  return pgTable(
    'recebimentos',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      cobrancaId: uuid('cobranca_id').notNull(),
      recebidoEm: momento('recebido_em'),
      valorCentavos: integer('valor_centavos').notNull(),
      taxaCentavos: integer('taxa_centavos').notNull().default(0),
      forma: text('forma').$type<FormaRecebimento>().notNull(),
      origem: text('origem').$type<OrigemRecebimento>().notNull(),
      idExterno: text('id_externo'),
      registradoPor: uuid('registrado_por'),
      desfeitoEm: timestamp('desfeito_em', { withTimezone: true }),
      desfeitoPor: uuid('desfeito_por'),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('recebimentos_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'recebimentos_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'recebimentos_espaco_cobranca_fk',
        columns: [t.espacoId, t.cobrancaId],
        foreignColumns: [refCobranca.espacoId, refCobranca.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'recebimentos_espaco_registrado_por_fk',
        columns: [t.espacoId, t.registradoPor],
        foreignColumns: [membros.espacoId, membros.usuarioId],
      }).onDelete('restrict'),
      foreignKey({
        name: 'recebimentos_espaco_desfeito_por_fk',
        columns: [t.espacoId, t.desfeitoPor],
        foreignColumns: [membros.espacoId, membros.usuarioId],
      }).onDelete('restrict'),
      index('recebimentos_espaco_cobranca_idx').on(t.espacoId, t.cobrancaId, t.recebidoEm, t.id),
      index('recebimentos_espaco_recebido_em_idx').on(t.espacoId, t.recebidoEm.desc(), t.id.desc()),
      uniqueIndex('recebimentos_espaco_id_externo_uidx')
        .on(t.espacoId, t.idExterno)
        .where(sql`${t.idExterno} is not null`),
      check(
        'recebimentos_valor_valido',
        sql`${t.valorCentavos} is not null and ${t.valorCentavos} between ${sql.raw(String(LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS))}`,
      ),
      check(
        'recebimentos_taxa_valida',
        sql`${t.taxaCentavos} is not null and ${t.taxaCentavos} between ${sql.raw(String(LIMITE_MIN_TAXA_CENTAVOS))} and ${sql.raw(String(LIMITE_MAX_VALOR_CENTAVOS))}`,
      ),
      check(
        'recebimentos_forma_valida',
        sql`${t.forma} is not null and ${t.forma} in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto')`,
      ),
      check(
        'recebimentos_origem_valida',
        sql`${t.origem} is not null and ${t.origem} in ('manual', 'provedor')`,
      ),
      check(
        'recebimentos_registrado_por_origem_valida',
        sql`(${t.origem} = 'manual' and ${t.registradoPor} is not null) or (${t.origem} = 'provedor' and ${t.registradoPor} is null)`,
      ),
      check(
        'recebimentos_desfeito_consistente',
        sql`(${t.desfeitoEm} is null and ${t.desfeitoPor} is null) or (${t.desfeitoEm} is not null and ${t.desfeitoPor} is not null and ${t.origem} = 'manual')`,
      ),
      check(
        'recebimentos_id_externo_valido',
        sql`${t.idExterno} is null or (${t.origem} = 'provedor' and btrim(${t.idExterno}) = ${t.idExterno} and char_length(${t.idExterno}) between 1 and ${sql.raw(String(LIMITE_ID_EXTERNO_RECEBIMENTO))})`,
      ),
    ],
  )
}

export const recebimentos = criarTabelaRecebimentos()

// A FK composta para pessoas é ligada em servidor/esquema.ts para não importar tabelas de outros blocos.
export const criarTabelaAcordos = (refs?: {
  cobranca?: { espacoId: AnyPgColumn; id: AnyPgColumn }
  pessoa?: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) => {
  const refCobranca = refs?.cobranca ?? cobrancas
  return pgTable(
    'acordos',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      cobrancaId: uuid('cobranca_id').notNull(),
      // Pode ser desligado (NULL) na exclusão LGPD do pagador; o registro histórico permanece.
      pagadorId: uuid('pagador_id'),
      tipo: text('tipo').$type<TipoAcordo>().notNull(),
      // Apenas datas, valores em centavos, IDs e motivos fechados (sem texto livre nem dado pessoal).
      detalhes: jsonb('detalhes').$type<DetalhesAcordo>().notNull(),
      criadoPor: uuid('criado_por').notNull(),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('acordos_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'acordos_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'acordos_espaco_cobranca_fk',
        columns: [t.espacoId, t.cobrancaId],
        foreignColumns: [refCobranca.espacoId, refCobranca.id],
      }).onDelete('restrict'),
      ...(refs?.pessoa
        ? [
            foreignKey({
              name: 'acordos_espaco_pagador_fk',
              columns: [t.espacoId, t.pagadorId],
              foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id],
            }).onDelete('restrict'),
          ]
        : []),
      foreignKey({
        name: 'acordos_espaco_criado_por_fk',
        columns: [t.espacoId, t.criadoPor],
        foreignColumns: [membros.espacoId, membros.usuarioId],
      }).onDelete('restrict'),
      index('acordos_espaco_cobranca_criado_idx').on(t.espacoId, t.cobrancaId, t.criadoEm, t.id),
      index('acordos_espaco_pagador_criado_idx').on(
        t.espacoId,
        t.pagadorId,
        t.criadoEm.desc(),
        t.id.desc(),
      ),
      check(
        'acordos_tipo_valido',
        sql`${t.tipo} is not null and ${t.tipo} in ('nova_data', 'desconto', 'parcelamento')`,
      ),
      check(
        'acordos_detalhes_objeto',
        sql`${t.detalhes} is not null and jsonb_typeof(${t.detalhes}) = 'object'`,
      ),
    ],
  )
}

export const acordos = criarTabelaAcordos()

export const regrasPeriodo = pgTable(
  'regras_periodo',
  {
    id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
    espacoId: uuid('espaco_id').notNull(),
    nome: text('nome').notNull(),
    // Datas inclusivas (YYYY-MM-DD) no fuso do espaço.
    inicio: date('inicio', { mode: 'string' }).notNull(),
    fim: date('fim', { mode: 'string' }).notNull(),
    regra: text('regra').$type<TipoRegraPeriodo>().notNull(),
    // Obrigatório (1..99) apenas quando regra = 'desconto'; nulo em 'normal' e 'pausar'.
    percentual: smallint('percentual'),
    localId: uuid('local_id'),
    ativa: boolean('ativa').notNull().default(true),
    criadoEm: momento('criado_em'),
    atualizadoEm: momento('atualizado_em'),
  },
  (t) => [
    unique('regras_periodo_espaco_id_id_unique').on(t.espacoId, t.id),
    foreignKey({
      name: 'regras_periodo_espaco_id_espacos_id_fk',
      columns: [t.espacoId],
      foreignColumns: [espacos.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'regras_periodo_espaco_local_fk',
      columns: [t.espacoId, t.localId],
      foreignColumns: [locais.espacoId, locais.id],
    }).onDelete('restrict'),
    index('regras_periodo_espaco_ativa_periodo_idx').on(t.espacoId, t.ativa, t.inicio, t.fim),
    index('regras_periodo_espaco_local_idx')
      .on(t.espacoId, t.localId)
      .where(sql`${t.localId} is not null`),
    check(
      'regras_periodo_nome_valido',
      sql`${t.nome} is not null and btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and ${sql.raw(String(LIMITE_NOME_REGRA_PERIODO))}`,
    ),
    check('regras_periodo_periodo_valido', sql`${t.fim} >= ${t.inicio}`),
    check(
      'regras_periodo_regra_valida',
      sql`${t.regra} is not null and ${t.regra} in ('normal', 'desconto', 'pausar')`,
    ),
    check(
      'regras_periodo_percentual_valido',
      sql`(${t.regra} = 'desconto' and ${t.percentual} is not null and ${t.percentual} between ${sql.raw(String(LIMITE_MIN_PERCENTUAL_REGRA_PERIODO))} and ${sql.raw(String(LIMITE_MAX_PERCENTUAL_REGRA_PERIODO))}) or (${t.regra} is not null and ${t.regra} in ('normal', 'pausar') and ${t.percentual} is null)`,
    ),
  ],
)

export const criarTabelaPausas = (refs?: {
  assinatura?: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) => {
  const refAssinatura = refs?.assinatura ?? assinaturas
  return pgTable(
    'pausas',
    {
      id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
      espacoId: uuid('espaco_id').notNull(),
      // Obrigatória em toda pausa ativa; pode ser desligada (NULL) apenas na exclusão LGPD do titular, preservando o registro sem motivo.
      assinaturaId: uuid('assinatura_id'),
      // Datas inclusivas (YYYY-MM-DD) no fuso do espaço.
      inicio: date('inicio', { mode: 'string' }).notNull(),
      fim: date('fim', { mode: 'string' }).notNull(),
      // Lista fechada opcional; 'lesao' é dado de saúde e vira NULL na exclusão LGPD.
      motivo: text('motivo').$type<MotivoPausa>(),
      ativa: boolean('ativa').notNull().default(true),
      criadoEm: momento('criado_em'),
      atualizadoEm: momento('atualizado_em'),
    },
    (t) => [
      unique('pausas_espaco_id_id_unique').on(t.espacoId, t.id),
      foreignKey({
        name: 'pausas_espaco_id_espacos_id_fk',
        columns: [t.espacoId],
        foreignColumns: [espacos.id],
      }).onDelete('restrict'),
      foreignKey({
        name: 'pausas_espaco_assinatura_fk',
        columns: [t.espacoId, t.assinaturaId],
        foreignColumns: [refAssinatura.espacoId, refAssinatura.id],
      }).onDelete('restrict'),
      index('pausas_espaco_assinatura_ativa_idx').on(t.espacoId, t.assinaturaId, t.ativa, t.inicio, t.fim),
      index('pausas_espaco_ativa_fim_idx').on(t.espacoId, t.ativa, t.fim, t.inicio),
      check('pausas_periodo_valido', sql`${t.fim} >= ${t.inicio}`),
      check(
        'pausas_motivo_valido',
        sql`${t.motivo} is null or ${t.motivo} in ('lesao', 'viagem', 'financeiro', 'outro')`,
      ),
      check(
        'pausas_assinatura_obrigatoria_ativa',
        sql`not ${t.ativa} or ${t.assinaturaId} is not null`,
      ),
    ],
  )
}

export const pausas = criarTabelaPausas()

export type Oferta = typeof ofertas.$inferSelect
export type NovaOferta = typeof ofertas.$inferInsert
export type PrecoOferta = typeof precosOferta.$inferSelect
export type NovoPrecoOferta = typeof precosOferta.$inferInsert
export type Desconto = typeof descontos.$inferSelect
export type NovoDesconto = typeof descontos.$inferInsert
export type Assinatura = typeof assinaturas.$inferSelect
export type NovaAssinatura = typeof assinaturas.$inferInsert
export type Cobranca = typeof cobrancas.$inferSelect
export type NovaCobranca = typeof cobrancas.$inferInsert
export type CobrancaItem = typeof cobrancaItens.$inferSelect
export type NovoCobrancaItem = typeof cobrancaItens.$inferInsert
export type Recebimento = typeof recebimentos.$inferSelect
export type NovoRecebimento = typeof recebimentos.$inferInsert
export type Acordo = typeof acordos.$inferSelect
export type NovoAcordo = typeof acordos.$inferInsert
export type RegraPeriodo = typeof regrasPeriodo.$inferSelect
export type NovaRegraPeriodo = typeof regrasPeriodo.$inferInsert
export type Pausa = typeof pausas.$inferSelect
export type NovaPausa = typeof pausas.$inferInsert


export const categorias = pgTable('categorias', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  nome: text('nome').notNull(),
  tipo: text('tipo').$type<'receita' | 'despesa'>().notNull(),
  // Identidade estável da categoria inicial, independente do rótulo do pacote.
  chavePacote: text('chave_pacote'),
  ativa: boolean('ativa').notNull().default(true),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  unique('categorias_espaco_id_id_unique').on(t.espacoId, t.id),
  unique('categorias_espaco_nome_unique').on(t.espacoId, t.nome),
  unique('categorias_espaco_chave_unique').on(t.espacoId, t.chavePacote),
  // A FK do lançamento também garante que o tipo coincide com o da categoria.
  unique('categorias_espaco_id_tipo_unique').on(t.espacoId, t.id, t.tipo),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  check('categorias_nome_valido', sql`btrim(${t.nome}) = ${t.nome} and char_length(${t.nome}) between 1 and 80`),
  check('categorias_tipo_valido', sql`${t.tipo} in ('receita', 'despesa')`),
  check('categorias_chave_valida', sql`${t.chavePacote} is null or char_length(${t.chavePacote}) between 1 and 80`),
])

export const lancamentos = pgTable('lancamentos', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  tipo: text('tipo').$type<'receita' | 'despesa'>().notNull(),
  categoriaId: uuid('categoria_id').notNull(),
  descricao: text('descricao'),
  valorCentavos: integer('valor_centavos').notNull(),
  data: date('data', { mode: 'string' }).notNull(),
  forma: text('forma').$type<FormaRecebimento>(),
  criadoPor: uuid('criado_por').notNull(),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  unique('lancamentos_espaco_id_id_unique').on(t.espacoId, t.id),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ name: 'lancamentos_espaco_categoria_fk', columns: [t.espacoId, t.categoriaId], foreignColumns: [categorias.espacoId, categorias.id] }).onDelete('restrict'),
  foreignKey({ name: 'lancamentos_categoria_tipo_fk', columns: [t.espacoId, t.categoriaId, t.tipo], foreignColumns: [categorias.espacoId, categorias.id, categorias.tipo] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId, t.criadoPor], foreignColumns: [membros.espacoId, membros.usuarioId] }).onDelete('restrict'),
  index('lancamentos_espaco_data_idx').on(t.espacoId, t.data.desc(), t.id.desc()),
  index('lancamentos_espaco_categoria_idx').on(t.espacoId, t.categoriaId),
  check('lancamentos_tipo_valido', sql`${t.tipo} in ('receita', 'despesa')`),
  check('lancamentos_valor_valido', sql`${t.valorCentavos} between 1 and 100000000`),
  check('lancamentos_descricao_valida', sql`${t.descricao} is null or char_length(${t.descricao}) between 1 and 300`),
  check('lancamentos_forma_valida', sql`${t.forma} is null or ${t.forma} in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto')`),
])

// FKs de pessoas e organizações compostas na composição do Drizzle, sem ciclo entre blocos.
export const criarTabelaContasPagar = (refs?: {
  pessoa: { espacoId: AnyPgColumn; id: AnyPgColumn }
  organizacao: { espacoId: AnyPgColumn; id: AnyPgColumn }
}) => pgTable('contas_pagar', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  favorecidoPessoaId: uuid('favorecido_pessoa_id'),
  favorecidoOrganizacaoId: uuid('favorecido_organizacao_id'),
  favorecidoTexto: text('favorecido_texto'),
  categoriaId: uuid('categoria_id').notNull(),
  categoriaTipo: text('categoria_tipo').notNull().default('despesa'),
  descricao: text('descricao'),
  valorCentavos: integer('valor_centavos').notNull(),
  vencimento: date('vencimento', { mode: 'string' }).notNull(),
  recorrente: boolean('recorrente').notNull().default(false),
  recorrenciaOrigemId: uuid('recorrencia_origem_id'),
  competencia: date('competencia', { mode: 'string' }).notNull(),
  situacao: text('situacao').$type<'aberta' | 'paga' | 'cancelada'>().notNull().default('aberta'),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  unique('contas_pagar_espaco_id_id_unique').on(t.espacoId, t.id),
  unique('contas_pagar_origem_competencia_unique').on(t.espacoId, t.recorrenciaOrigemId, t.competencia),
  foreignKey({ name: 'contas_pagar_origem_fk', columns: [t.espacoId, t.recorrenciaOrigemId], foreignColumns: [t.espacoId, t.id] }).onDelete('restrict'),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ name: 'contas_pagar_categoria_despesa_fk', columns: [t.espacoId, t.categoriaId, t.categoriaTipo], foreignColumns: [categorias.espacoId, categorias.id, categorias.tipo] }).onDelete('restrict'),
  ...(refs ? [
    foreignKey({ name: 'contas_pagar_pessoa_fk', columns: [t.espacoId, t.favorecidoPessoaId], foreignColumns: [refs.pessoa.espacoId, refs.pessoa.id] }).onDelete('restrict'),
    foreignKey({ name: 'contas_pagar_organizacao_fk', columns: [t.espacoId, t.favorecidoOrganizacaoId], foreignColumns: [refs.organizacao.espacoId, refs.organizacao.id] }).onDelete('restrict'),
  ] : []),
  index('contas_pagar_espaco_vencimento_idx').on(t.espacoId, t.vencimento, t.id),
  index('contas_pagar_espaco_pessoa_idx').on(t.espacoId, t.favorecidoPessoaId),
  check('contas_pagar_favorecido_unico', sql`num_nonnulls(${t.favorecidoPessoaId}, ${t.favorecidoOrganizacaoId}, ${t.favorecidoTexto}) = 1`),
  check('contas_pagar_texto_valido', sql`${t.favorecidoTexto} is null or (btrim(${t.favorecidoTexto}) = ${t.favorecidoTexto} and char_length(${t.favorecidoTexto}) between 1 and 160)`),
  check('contas_pagar_descricao_valida', sql`${t.descricao} is null or char_length(${t.descricao}) between 1 and 300`),
  check('contas_pagar_valor_valido', sql`${t.valorCentavos} between 1 and 100000000`),
  check('contas_pagar_categoria_despesa', sql`${t.categoriaTipo} = 'despesa'`),
  check('contas_pagar_situacao_valida', sql`${t.situacao} in ('aberta', 'paga', 'cancelada')`),
  check('contas_pagar_competencia_valida', sql`${t.competencia} = date_trunc('month', ${t.vencimento}::timestamp)::date`),
  check('contas_pagar_origem_valida', sql`${t.recorrenciaOrigemId} is null or (${t.recorrenciaOrigemId} <> ${t.id} and not ${t.recorrente})`),
])
export const contasPagar = criarTabelaContasPagar()
export const criarTabelaPagamentos = (ref = contasPagar) => pgTable('pagamentos', {
  id: uuid('id').primaryKey().$defaultFn(() => gerarId()),
  espacoId: uuid('espaco_id').notNull(),
  contaId: uuid('conta_id').notNull(),
  pagoEm: timestamp('pago_em', { withTimezone: true }).notNull(),
  valorCentavos: integer('valor_centavos').notNull(),
  forma: text('forma').$type<FormaRecebimento>().notNull(),
  criadoEm: momento('criado_em'),
  atualizadoEm: momento('atualizado_em'),
}, (t) => [
  unique('pagamentos_espaco_id_id_unique').on(t.espacoId, t.id),
  unique('pagamentos_espaco_conta_unique').on(t.espacoId, t.contaId),
  foreignKey({ columns: [t.espacoId], foreignColumns: [espacos.id] }).onDelete('restrict'),
  foreignKey({ name: 'pagamentos_conta_fk', columns: [t.espacoId, t.contaId], foreignColumns: [ref.espacoId, ref.id] }).onDelete('restrict'),
  check('pagamentos_valor_valido', sql`${t.valorCentavos} between 1 and 100000000`),
  check('pagamentos_forma_valida', sql`${t.forma} in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto')`),
])
export const pagamentos = criarTabelaPagamentos()
