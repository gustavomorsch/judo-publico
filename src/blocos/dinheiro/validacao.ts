import { z } from 'zod'
import {
  DESFECHOS_DEVOLUCAO,
  ehDataIsoValida,
  ehMesIsoValido,
  ehPrimeiroDiaDoMesIso,
  FILTROS_COBRANCA_MES,
  FORMAS_RECEBIMENTO,
  LIMITE_DESCRICAO_COBRANCA_AVULSA,
  LIMITE_DESCRICAO_ITEM_COBRANCA,
  LIMITE_MAX_CREDITOS_OFERTA,
  LIMITE_MAX_DIA_VENCIMENTO,
  LIMITE_MAX_IDADE_OFERTA,
  LIMITE_MAX_ITENS_POR_COBRANCA,
  LIMITE_MAX_PARCELAS_ACORDO,
  LIMITE_MAX_PERCENTUAL_CENTESIMOS,
  LIMITE_MAX_VALIDADE_DIAS_OFERTA,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  LIMITE_MIN_CREDITOS_OFERTA,
  LIMITE_MIN_DIA_VENCIMENTO,
  LIMITE_MIN_IDADE_OFERTA,
  LIMITE_MIN_PARCELAS_ACORDO,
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
  MENSAGEM_VALOR_OBRIGATORIO_AVULSA,
  MOTIVOS_AJUSTE_ITEM_COBRANCA,
  MOTIVOS_CANCELAMENTO_COBRANCA,
  MOTIVOS_DESCONTO,
  MOTIVOS_PAUSA,
  PERIODICIDADES_OFERTA,
  RECEBEDORES_ASSINATURA,
  SITUACOES_COBRANCA,
  TIPOS_DESCONTO,
  TIPOS_OFERTA,
  TIPOS_REGRA_PERIODO,
} from '../../lib/dinheiro.ts'

const esquemaNomeOferta = z
  .string({ error: 'Informe o nome da oferta.' })
  .trim()
  .min(1, 'Informe o nome da oferta.')
  .max(LIMITE_NOME_OFERTA, `Use no máximo ${LIMITE_NOME_OFERTA} caracteres.`)

const esquemaDataIso = z
  .string({ error: 'Informe uma data válida no formato AAAA-MM-DD.' })
  .trim()
  .refine(ehDataIsoValida, 'Informe uma data válida no formato AAAA-MM-DD.')

const esquemaValorCentavos = z
  .number({ error: 'Informe o valor em centavos.' })
  .int('O valor em centavos deve ser um número inteiro.')
  .min(LIMITE_MIN_VALOR_CENTAVOS, 'O valor não pode ser negativo.')
  .max(LIMITE_MAX_VALOR_CENTAVOS, 'O valor ultrapassa o limite permitido.')

const esquemaCreditos = z
  .number({ error: 'Informe a quantidade de créditos.' })
  .int('A quantidade de créditos deve ser um número inteiro.')
  .min(LIMITE_MIN_CREDITOS_OFERTA, 'Informe pelo menos 1 crédito.')
  .max(LIMITE_MAX_CREDITOS_OFERTA, `Use no máximo ${LIMITE_MAX_CREDITOS_OFERTA} créditos.`)

const esquemaValidadeDias = z
  .number({ error: 'Informe a validade em dias.' })
  .int('A validade em dias deve ser um número inteiro.')
  .min(LIMITE_MIN_VALIDADE_DIAS_OFERTA, 'Informe pelo menos 1 dia de validade.')
  .max(LIMITE_MAX_VALIDADE_DIAS_OFERTA, `Use no máximo ${LIMITE_MAX_VALIDADE_DIAS_OFERTA} dias de validade.`)

const esquemaIdadeOpcional = z
  .number({ error: 'Informe uma idade válida.' })
  .int('A idade deve ser um número inteiro.')
  .min(LIMITE_MIN_IDADE_OFERTA, 'A idade não pode ser negativa.')
  .max(LIMITE_MAX_IDADE_OFERTA, `Use no máximo ${LIMITE_MAX_IDADE_OFERTA} anos.`)
  .nullable()
  .optional()

const esquemaLocalIdOpcional = z
  .string()
  .trim()
  .uuid('Identificador de local inválido.')
  .nullable()
  .optional()

export const esquemaParametroIdOferta = z.object({
  id: z.string().trim().uuid('Identificador de oferta inválido.'),
})

export const esquemaCriarOferta = z
  .object({
    nome: esquemaNomeOferta,
    tipo: z.enum(TIPOS_OFERTA, { error: 'Tipo de oferta inválido.' }),
    periodicidade: z.enum(PERIODICIDADES_OFERTA, { error: 'Periodicidade inválida.' }).nullable().optional(),
    creditos: esquemaCreditos.nullable().optional(),
    validadeDias: esquemaValidadeDias.nullable().optional(),
    localId: esquemaLocalIdOpcional,
    idadeMin: esquemaIdadeOpcional,
    idadeMax: esquemaIdadeOpcional,
    valorCentavos: esquemaValorCentavos,
    valeDesde: esquemaDataIso.optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.tipo === 'recorrente') {
      if (!dados.periodicidade) {
        ctx.addIssue({
          code: 'custom',
          path: ['periodicidade'],
          message: 'Informe a periodicidade para oferta recorrente.',
        })
      }
      if (dados.creditos !== undefined && dados.creditos !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['creditos'],
          message: 'Oferta recorrente não aceita quantidade de créditos.',
        })
      }
      if (dados.validadeDias !== undefined && dados.validadeDias !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['validadeDias'],
          message: 'Oferta recorrente não aceita validade em dias.',
        })
      }
    } else if (dados.tipo === 'creditos') {
      if (dados.creditos === undefined || dados.creditos === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['creditos'],
          message: 'Informe a quantidade de créditos.',
        })
      }
      if (dados.validadeDias === undefined || dados.validadeDias === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['validadeDias'],
          message: 'Informe a validade em dias.',
        })
      }
      if (dados.periodicidade !== undefined && dados.periodicidade !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['periodicidade'],
          message: 'Oferta de créditos não aceita periodicidade.',
        })
      }
    } else if (dados.tipo === 'avulsa') {
      if (dados.periodicidade !== undefined && dados.periodicidade !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['periodicidade'],
          message: 'Oferta avulsa não aceita periodicidade.',
        })
      }
      if (dados.creditos !== undefined && dados.creditos !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['creditos'],
          message: 'Oferta avulsa não aceita quantidade de créditos.',
        })
      }
      if (dados.validadeDias !== undefined && dados.validadeDias !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['validadeDias'],
          message: 'Oferta avulsa não aceita validade em dias.',
        })
      }
    }

    if (
      dados.idadeMin !== undefined &&
      dados.idadeMin !== null &&
      dados.idadeMax !== undefined &&
      dados.idadeMax !== null &&
      dados.idadeMin > dados.idadeMax
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['idadeMax'],
        message: 'A idade máxima deve ser maior ou igual à idade mínima.',
      })
    }
  })

export const esquemaAtualizarOferta = z
  .object({
    nome: esquemaNomeOferta.optional(),
    localId: esquemaLocalIdOpcional,
    idadeMin: esquemaIdadeOpcional,
    idadeMax: esquemaIdadeOpcional,
    ativa: z.boolean({ error: 'Informe um valor booleano para ativa.' }).optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    const temAlteracao =
      dados.nome !== undefined ||
      dados.localId !== undefined ||
      dados.idadeMin !== undefined ||
      dados.idadeMax !== undefined ||
      dados.ativa !== undefined
    if (!temAlteracao) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: 'Informe pelo menos um campo para atualizar.',
      })
    }
    if (
      dados.idadeMin !== undefined &&
      dados.idadeMin !== null &&
      dados.idadeMax !== undefined &&
      dados.idadeMax !== null &&
      dados.idadeMin > dados.idadeMax
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['idadeMax'],
        message: 'A idade máxima deve ser maior ou igual à idade mínima.',
      })
    }
  })

export const esquemaRegistrarPrecoOferta = z
  .object({
    valorCentavos: esquemaValorCentavos,
    valeDesde: esquemaDataIso,
  })
  .strict()

export const esquemaListarOfertasQuery = z
  .object({
    incluirInativas: z
      .enum(['true', 'false'])
      .transform((valor) => valor === 'true')
      .optional(),
    data: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaConsultaDataOfertaQuery = z
  .object({
    data: esquemaDataIso.optional(),
  })
  .strict()

const esquemaNomeDesconto = z
  .string({ error: 'Informe o nome do desconto.' })
  .trim()
  .min(1, 'Informe o nome do desconto.')
  .max(LIMITE_NOME_DESCONTO, `Use no máximo ${LIMITE_NOME_DESCONTO} caracteres.`)

export const esquemaParametroIdDesconto = z.object({
  id: z.string().trim().uuid('Identificador de desconto inválido.'),
})

export const esquemaCriarDesconto = z
  .object({
    nome: esquemaNomeDesconto,
    tipo: z.enum(TIPOS_DESCONTO, { error: 'Tipo de desconto inválido.' }),
    valor: z
      .number({ error: 'Informe o valor do desconto.' })
      .int('O valor do desconto deve ser um número inteiro.')
      .min(LIMITE_MIN_VALOR_CENTAVOS, 'O valor do desconto não pode ser negativo.'),
    motivo: z.enum(MOTIVOS_DESCONTO, { error: 'Selecione um motivo válido.' }),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.tipo === 'percentual') {
      if (
        dados.valor < LIMITE_MIN_PERCENTUAL_CENTESIMOS ||
        dados.valor > LIMITE_MAX_PERCENTUAL_CENTESIMOS
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['valor'],
          message: 'O percentual deve ficar entre 0% e 100%.',
        })
      }
    } else if (dados.valor > LIMITE_MAX_VALOR_CENTAVOS) {
      ctx.addIssue({
        code: 'custom',
        path: ['valor'],
        message: 'O valor do desconto ultrapassa o limite permitido.',
      })
    }
  })

export const esquemaAtualizarDesconto = z
  .object({
    ativo: z.boolean({ error: 'Informe um valor booleano para ativo.' }),
  })
  .strict()

export const esquemaListarDescontosQuery = z
  .object({
    incluirInativos: z
      .enum(['true', 'false'])
      .transform((valor) => valor === 'true')
      .optional(),
  })
  .strict()

const esquemaDiaVencimento = z
  .number({ error: 'Informe o dia de vencimento.' })
  .int('O dia de vencimento deve ser um número inteiro.')
  .min(
    LIMITE_MIN_DIA_VENCIMENTO,
    `O dia de vencimento deve ficar entre ${LIMITE_MIN_DIA_VENCIMENTO} e ${LIMITE_MAX_DIA_VENCIMENTO}.`,
  )
  .max(
    LIMITE_MAX_DIA_VENCIMENTO,
    `O dia de vencimento deve ficar entre ${LIMITE_MIN_DIA_VENCIMENTO} e ${LIMITE_MAX_DIA_VENCIMENTO}.`,
  )

const esquemaUuidOpcional = (mensagem: string) =>
  z.string().trim().uuid(mensagem).nullable().optional()

export const esquemaParametroIdAssinatura = z.object({
  id: z.string().trim().uuid('Identificador de assinatura inválido.'),
})

export const esquemaParametroIdVinculoAssinatura = z.object({
  vinculoId: z.string().trim().uuid('Identificador de vínculo inválido.'),
})

export const esquemaCriarAssinatura = z
  .object({
    vinculoId: z.string().trim().uuid('Identificador de vínculo inválido.'),
    ofertaId: z.string().trim().uuid('Identificador de oferta inválido.'),
    descontoId: esquemaUuidOpcional('Identificador de desconto inválido.'),
    pagadorId: esquemaUuidOpcional('Identificador de pagador inválido.'),
    recebedor: z
      .enum(RECEBEDORES_ASSINATURA, { error: 'Recebedor inválido.' })
      .optional()
      .default('espaco'),
    organizacaoRecebedoraId: esquemaUuidOpcional('Identificador de organização recebedora inválido.'),
    diaVencimento: esquemaDiaVencimento,
    inicioEm: esquemaDataIso.optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.recebedor === 'organizacao') {
      if (!dados.organizacaoRecebedoraId) {
        ctx.addIssue({
          code: 'custom',
          path: ['organizacaoRecebedoraId'],
          message: 'Informe a organização recebedora.',
        })
      }
    } else if (dados.organizacaoRecebedoraId) {
      ctx.addIssue({
        code: 'custom',
        path: ['organizacaoRecebedoraId'],
        message: 'Organização recebedora só pode ser informada quando o recebedor é uma organização.',
      })
    }
  })

export const esquemaTrocarPlanoAssinatura = z
  .object({
    ofertaId: z.string().trim().uuid('Identificador de oferta inválido.'),
    descontoId: esquemaUuidOpcional('Identificador de desconto inválido.'),
    pagadorId: esquemaUuidOpcional('Identificador de pagador inválido.'),
    recebedor: z.enum(RECEBEDORES_ASSINATURA, { error: 'Recebedor inválido.' }).optional(),
    organizacaoRecebedoraId: esquemaUuidOpcional('Identificador de organização recebedora inválido.'),
    diaVencimento: esquemaDiaVencimento.optional(),
    data: esquemaDataIso.optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.recebedor === 'espaco' && dados.organizacaoRecebedoraId) {
      ctx.addIssue({
        code: 'custom',
        path: ['organizacaoRecebedoraId'],
        message: 'Organização recebedora só pode ser informada quando o recebedor é uma organização.',
      })
    }
    if (dados.recebedor === 'organizacao' && dados.organizacaoRecebedoraId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['organizacaoRecebedoraId'],
        message: 'Informe a organização recebedora.',
      })
    }
  })

export const esquemaDemoTrocarPlanoAssinatura = z
  .object({
    assinaturaId: z.string().trim().uuid('Identificador de assinatura inválido.'),
    ofertaId: z.string().trim().uuid('Identificador de oferta inválido.'),
    descontoId: esquemaUuidOpcional('Identificador de desconto inválido.'),
    pagadorId: esquemaUuidOpcional('Identificador de pagador inválido.'),
    recebedor: z.enum(RECEBEDORES_ASSINATURA, { error: 'Recebedor inválido.' }).optional(),
    organizacaoRecebedoraId: esquemaUuidOpcional('Identificador de organização recebedora inválido.'),
    diaVencimento: esquemaDiaVencimento.optional(),
    data: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaEncerrarAssinatura = z
  .object({
    fimEm: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaConsultaAssinaturasACobrarQuery = z
  .object({
    data: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaListarAssinaturasPessoaQuery = z
  .object({
    pessoaId: z.string().trim().uuid('Identificador de pessoa inválido.'),
  })
  .strict()

const esquemaCompetenciaIso = z
  .string({ error: 'Informe a competência no formato AAAA-MM-01.' })
  .trim()
  .refine(ehPrimeiroDiaDoMesIso, 'A competência deve ser o primeiro dia do mês (AAAA-MM-01).')

const esquemaDescricaoItemCobranca = z
  .string({ error: 'Informe a descrição do item.' })
  .trim()
  .min(1, 'Informe a descrição do item.')
  .max(LIMITE_DESCRICAO_ITEM_COBRANCA, `Use no máximo ${LIMITE_DESCRICAO_ITEM_COBRANCA} caracteres.`)

const esquemaValorItemCentavos = z
  .number({ error: 'Informe o valor do item em centavos.' })
  .int('O valor do item deve ser um número inteiro em centavos.')
  .min(LIMITE_MIN_VALOR_ITEM_CENTAVOS, 'O valor do item deve ser maior que zero.')
  .max(LIMITE_MAX_VALOR_CENTAVOS, 'O valor do item ultrapassa o limite permitido.')

const esquemaValorRecebimentoCentavos = z
  .number({ error: 'Informe o valor recebido em centavos.' })
  .int('O valor recebido deve ser um número inteiro em centavos.')
  .min(LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS, 'O valor recebido deve ser maior que zero.')
  .max(LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS, 'O valor recebido ultrapassa o limite permitido.')

const esquemaTaxaRecebimentoCentavos = z
  .number({ error: 'Informe a taxa em centavos.' })
  .int('A taxa deve ser um número inteiro em centavos.')
  .min(LIMITE_MIN_TAXA_CENTAVOS, 'A taxa não pode ser negativa.')
  .max(LIMITE_MAX_VALOR_CENTAVOS, 'A taxa ultrapassa o limite permitido.')

const esquemaRecebidoEmIso = z
  .string({ error: 'Informe uma data e hora válidas em ISO-8601 com fuso horário.' })
  .trim()
  .datetime({ offset: true, message: 'Informe uma data e hora válidas em ISO-8601 com fuso horário.' })

const esquemaMesIso = z
  .string({ error: 'Informe um mês válido no formato AAAA-MM.' })
  .trim()
  .refine(ehMesIsoValido, 'Informe um mês válido no formato AAAA-MM.')

export const esquemaParametroIdCobranca = z.object({
  id: z.string().trim().uuid('Identificador de cobrança inválido.'),
})

export const esquemaParametroDesfazerRecebimento = z.object({
  id: z.string().trim().uuid('Identificador de cobrança inválido.'),
  recebimentoId: z.string().trim().uuid('Identificador de recebimento inválido.'),
})

export const esquemaListarCobrancasMesQuery = z
  .object({
    mes: esquemaMesIso.optional(),
    filtro: z.enum(FILTROS_COBRANCA_MES, { error: 'Filtro de cobranças inválido.' }).optional(),
  })
  .strict()

export const esquemaSituacaoMesPessoa = z
  .object({
    pessoaId: z.string().trim().uuid('Identificador de pessoa inválido.'),
    mes: esquemaMesIso.optional(),
  })
  .strict()

export const esquemaItemCobrancaEntrada = z
  .object({
    assinaturaId: esquemaUuidOpcional('Identificador de assinatura inválido.'),
    descricao: esquemaDescricaoItemCobranca,
    competencia: esquemaCompetenciaIso.optional(),
    valorCentavos: esquemaValorItemCentavos,
  })
  .strict()

export const esquemaCriarCobranca = z
  .object({
    pagadorId: z.string().trim().uuid('Identificador de pagador inválido.'),
    vencimento: esquemaDataIso,
    itens: z
      .array(esquemaItemCobrancaEntrada, { error: 'Informe ao menos um item na cobrança.' })
      .min(1, 'Informe ao menos um item na cobrança.')
      .max(LIMITE_MAX_ITENS_POR_COBRANCA, `Use no máximo ${LIMITE_MAX_ITENS_POR_COBRANCA} itens por cobrança.`),
  })
  .strict()
  .superRefine((dados, ctx) => {
    const soma = dados.itens.reduce((acc, item) => acc + item.valorCentavos, 0)
    if (soma > LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS) {
      ctx.addIssue({
        code: 'custom',
        path: ['itens'],
        message: 'O total da cobrança ultrapassa o limite permitido.',
      })
    }
  })

export const esquemaCriarCobrancaAvulsa = z
  .object({
    pagadorId: z
      .string({ error: 'Selecione o pagador.' })
      .trim()
      .uuid('Identificador de pagador inválido.'),
    descricao: z
      .string({ error: 'Informe a descrição.' })
      .trim()
      .min(1, 'Informe a descrição.')
      .max(
        LIMITE_DESCRICAO_COBRANCA_AVULSA,
        `Use no máximo ${LIMITE_DESCRICAO_COBRANCA_AVULSA} caracteres.`,
      ),
    valorCentavos: z
      .number({ error: MENSAGEM_VALOR_OBRIGATORIO_AVULSA })
      .int('O valor deve ser um número inteiro em centavos.')
      .min(LIMITE_MIN_VALOR_ITEM_CENTAVOS, MENSAGEM_VALOR_OBRIGATORIO_AVULSA)
      .max(LIMITE_MAX_VALOR_CENTAVOS, 'O valor ultrapassa o limite permitido.'),
    vencimento: esquemaDataIso,
    ofertaId: esquemaUuidOpcional('Identificador de oferta inválido.'),
  })
  .strict()

export const esquemaRegistrarRecebimento = z
  .object({
    valorCentavos: esquemaValorRecebimentoCentavos,
    taxaCentavos: esquemaTaxaRecebimentoCentavos.optional().default(0),
    forma: z.enum(FORMAS_RECEBIMENTO, { error: 'Forma de recebimento inválida.' }),
    recebidoEm: esquemaRecebidoEmIso.optional(),
  })
  .strict()

export const esquemaCancelarCobranca = z
  .object({
    motivo: z.enum(MOTIVOS_CANCELAMENTO_COBRANCA, { error: 'Selecione um motivo de cancelamento válido.' }),
  })
  .strict()

// O desfecho só acompanha o aviso de devolução; os avisos do provedor são conferidos sem corpo.
export const esquemaConferirPendencia = z
  .object({ desfecho: z.enum(DESFECHOS_DEVOLUCAO, { error: 'Informe se você devolveu ou ficou com o valor.' }).optional() })
  .strict()

export const esquemaListarCobrancasQuery = z
  .object({
    pagadorId: z.string().trim().uuid('Identificador de pagador inválido.').optional(),
    situacao: z.enum(SITUACOES_COBRANCA, { error: 'Situação de cobrança inválida.' }).optional(),
    somenteEmAtraso: z
      .enum(['true', 'false'])
      .transform((valor) => valor === 'true')
      .optional(),
  })
  .strict()

export const esquemaConsultaEmAbertoCobrancasQuery = z
  .object({
    pagadorId: z.string().trim().uuid('Identificador de pagador inválido.').optional(),
  })
  .strict()

export const esquemaDemoGerarCobrancas = z
  .object({
    data: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaDemoPrepararLembretes = z
  .object({
    data: esquemaDataIso.optional(),
  })
  .strict()

const esquemaAcordoNovaData = z
  .object({
    tipo: z.literal('nova_data'),
    vencimentoNovo: esquemaDataIso,
  })
  .strict()

const esquemaAcordoDesconto = z
  .object({
    tipo: z.literal('desconto'),
    valorCentavos: z
      .number({ error: 'Informe o valor do desconto em centavos.' })
      .int('O valor do desconto deve ser um número inteiro em centavos.')
      .min(LIMITE_MIN_VALOR_ITEM_CENTAVOS, 'O valor do desconto deve ser maior que zero.')
      .max(LIMITE_MAX_VALOR_CENTAVOS, 'O valor do desconto ultrapassa o limite permitido.'),
    motivo: z.enum(MOTIVOS_AJUSTE_ITEM_COBRANCA, {
      error: 'Selecione um motivo de desconto válido.',
    }),
  })
  .strict()

const esquemaAcordoParcelamento = z
  .object({
    tipo: z.literal('parcelamento'),
    vencimentos: z
      .array(esquemaDataIso, { error: 'Informe as datas das parcelas.' })
      .min(
        LIMITE_MIN_PARCELAS_ACORDO,
        `O parcelamento deve ter entre ${LIMITE_MIN_PARCELAS_ACORDO} e ${LIMITE_MAX_PARCELAS_ACORDO} parcelas.`,
      )
      .max(
        LIMITE_MAX_PARCELAS_ACORDO,
        `O parcelamento deve ter entre ${LIMITE_MIN_PARCELAS_ACORDO} e ${LIMITE_MAX_PARCELAS_ACORDO} parcelas.`,
      ),
  })
  .strict()
  .superRefine((dados, ctx) => {
    for (let i = 1; i < dados.vencimentos.length; i += 1) {
      if (dados.vencimentos[i]! <= dados.vencimentos[i - 1]!) {
        ctx.addIssue({
          code: 'custom',
          path: ['vencimentos'],
          message: 'As datas das parcelas devem ser crescentes.',
        })
        return
      }
    }
  })

export const esquemaRegistrarAcordo = z.discriminatedUnion('tipo', [
  esquemaAcordoNovaData,
  esquemaAcordoDesconto,
  esquemaAcordoParcelamento,
])

const esquemaNomeRegraPeriodo = z
  .string({ error: 'Informe o nome da regra.' })
  .trim()
  .min(1, 'Informe o nome da regra.')
  .max(
    LIMITE_NOME_REGRA_PERIODO,
    `Use no máximo ${LIMITE_NOME_REGRA_PERIODO} caracteres no nome da regra.`,
  )

const esquemaPercentualRegraPeriodo = z
  .number({ error: 'Informe um percentual inteiro entre 1 e 99.' })
  .int('O percentual deve ser um número inteiro entre 1 e 99.')
  .min(
    LIMITE_MIN_PERCENTUAL_REGRA_PERIODO,
    `Informe um percentual entre ${LIMITE_MIN_PERCENTUAL_REGRA_PERIODO} e ${LIMITE_MAX_PERCENTUAL_REGRA_PERIODO}.`,
  )
  .max(
    LIMITE_MAX_PERCENTUAL_REGRA_PERIODO,
    `Informe um percentual entre ${LIMITE_MIN_PERCENTUAL_REGRA_PERIODO} e ${LIMITE_MAX_PERCENTUAL_REGRA_PERIODO}.`,
  )

export const esquemaParametroIdRegraPeriodo = z.object({
  id: z.string().trim().uuid('Identificador de regra de período inválido.'),
})

export const esquemaListarRegrasPeriodoQuery = z
  .object({
    incluirInativas: z
      .enum(['true', 'false'])
      .transform((valor) => valor === 'true')
      .optional(),
  })
  .strict()

export const esquemaCriarRegraPeriodo = z
  .object({
    nome: esquemaNomeRegraPeriodo,
    inicio: esquemaDataIso,
    fim: esquemaDataIso,
    regra: z.enum(TIPOS_REGRA_PERIODO, { error: 'Selecione uma regra válida.' }),
    percentual: esquemaPercentualRegraPeriodo.nullable().optional().default(null),
    localId: esquemaUuidOpcional('Identificador de local inválido.'),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.fim < dados.inicio) {
      ctx.addIssue({
        code: 'custom',
        path: ['fim'],
        message: 'A data final não pode ser anterior à data de início.',
      })
    }
    if (dados.regra === 'desconto') {
      if (dados.percentual === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['percentual'],
          message: 'Informe o percentual de desconto (entre 1 e 99).',
        })
      }
    } else if (dados.percentual !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['percentual'],
        message: 'Percentual só pode ser informado quando a regra for desconto.',
      })
    }
  })

export const esquemaAtualizarRegraPeriodo = z
  .object({
    nome: esquemaNomeRegraPeriodo.optional(),
    inicio: esquemaDataIso.optional(),
    fim: esquemaDataIso.optional(),
    regra: z.enum(TIPOS_REGRA_PERIODO, { error: 'Selecione uma regra válida.' }).optional(),
    percentual: esquemaPercentualRegraPeriodo.nullable().optional(),
    localId: z
      .union([
        z.string().trim().uuid('Identificador de local inválido.'),
        z.null(),
        z.literal('').transform(() => null),
      ])
      .optional(),
    ativa: z.boolean({ error: 'Informe se a regra está ativa.' }).optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    const temAlgumCampo =
      dados.nome !== undefined ||
      dados.inicio !== undefined ||
      dados.fim !== undefined ||
      dados.regra !== undefined ||
      dados.percentual !== undefined ||
      dados.localId !== undefined ||
      dados.ativa !== undefined
    if (!temAlgumCampo) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: 'Informe ao menos um campo para atualizar.',
      })
    }
    if (dados.inicio !== undefined && dados.fim !== undefined && dados.fim < dados.inicio) {
      ctx.addIssue({
        code: 'custom',
        path: ['fim'],
        message: 'A data final não pode ser anterior à data de início.',
      })
    }
  })

export const esquemaParametroIdPausa = z.object({
  id: z.string().trim().uuid('Identificador de pausa inválido.'),
})

export const esquemaListarPausasQuery = z
  .object({
    incluirEncerradas: z
      .enum(['true', 'false'])
      .transform((valor) => valor === 'true')
      .optional(),
  })
  .strict()

export const esquemaCriarPausa = z
  .object({
    inicio: esquemaDataIso,
    fim: esquemaDataIso,
    motivo: z
      .union([
        z.enum(MOTIVOS_PAUSA, { error: 'Selecione um motivo de pausa válido.' }),
        z.null(),
        z.literal('').transform(() => null),
      ])
      .optional()
      .default(null),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.fim < dados.inicio) {
      ctx.addIssue({
        code: 'custom',
        path: ['fim'],
        message: 'A data final não pode ser anterior à data de início.',
      })
    }
  })

export const esquemaAtualizarPausa = z
  .object({
    fim: esquemaDataIso.optional(),
    ativa: z.boolean({ error: 'Informe se a pausa está ativa.' }).optional(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.fim === undefined && dados.ativa === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: 'Informe a nova data final ou encerre a pausa.',
      })
    }
  })

export type EntradaCriarOferta = z.input<typeof esquemaCriarOferta>
export type DadosCriarOferta = z.output<typeof esquemaCriarOferta>
export type EntradaAtualizarOferta = z.input<typeof esquemaAtualizarOferta>
export type DadosAtualizarOferta = z.output<typeof esquemaAtualizarOferta>
export type EntradaRegistrarPrecoOferta = z.input<typeof esquemaRegistrarPrecoOferta>
export type DadosRegistrarPrecoOferta = z.output<typeof esquemaRegistrarPrecoOferta>
export type EntradaCriarDesconto = z.input<typeof esquemaCriarDesconto>
export type DadosCriarDesconto = z.output<typeof esquemaCriarDesconto>
export type EntradaAtualizarDesconto = z.input<typeof esquemaAtualizarDesconto>
export type DadosAtualizarDesconto = z.output<typeof esquemaAtualizarDesconto>
export type EntradaCriarAssinatura = z.input<typeof esquemaCriarAssinatura>
export type DadosCriarAssinatura = z.output<typeof esquemaCriarAssinatura>
export type EntradaTrocarPlanoAssinatura = z.input<typeof esquemaTrocarPlanoAssinatura>
export type DadosTrocarPlanoAssinatura = z.output<typeof esquemaTrocarPlanoAssinatura>
export type EntradaDemoTrocarPlanoAssinatura = z.input<typeof esquemaDemoTrocarPlanoAssinatura>
export type EntradaEncerrarAssinatura = z.input<typeof esquemaEncerrarAssinatura>
export type EntradaCriarCobranca = z.input<typeof esquemaCriarCobranca>
export type DadosCriarCobranca = z.output<typeof esquemaCriarCobranca>
export type EntradaCriarCobrancaAvulsa = z.input<typeof esquemaCriarCobrancaAvulsa>
export type DadosCriarCobrancaAvulsa = z.output<typeof esquemaCriarCobrancaAvulsa>
export type EntradaRegistrarRecebimento = z.input<typeof esquemaRegistrarRecebimento>
export type EntradaCriarRegraPeriodo = z.input<typeof esquemaCriarRegraPeriodo>
export type DadosCriarRegraPeriodo = z.output<typeof esquemaCriarRegraPeriodo>
export type EntradaAtualizarRegraPeriodo = z.input<typeof esquemaAtualizarRegraPeriodo>
export type DadosAtualizarRegraPeriodo = z.output<typeof esquemaAtualizarRegraPeriodo>
export type EntradaCriarPausa = z.input<typeof esquemaCriarPausa>
export type DadosCriarPausa = z.output<typeof esquemaCriarPausa>
export type EntradaAtualizarPausa = z.input<typeof esquemaAtualizarPausa>
export type DadosAtualizarPausa = z.output<typeof esquemaAtualizarPausa>
export type DadosRegistrarRecebimento = z.output<typeof esquemaRegistrarRecebimento>
export type EntradaCancelarCobranca = z.input<typeof esquemaCancelarCobranca>
export type DadosCancelarCobranca = z.output<typeof esquemaCancelarCobranca>
export type EntradaDemoGerarCobrancas = z.input<typeof esquemaDemoGerarCobrancas>
export type DadosDemoGerarCobrancas = z.output<typeof esquemaDemoGerarCobrancas>
export type EntradaDemoPrepararLembretes = z.input<typeof esquemaDemoPrepararLembretes>
export type DadosDemoPrepararLembretes = z.output<typeof esquemaDemoPrepararLembretes>
export type EntradaRegistrarAcordo = z.input<typeof esquemaRegistrarAcordo>
export type DadosRegistrarAcordo = z.output<typeof esquemaRegistrarAcordo>
