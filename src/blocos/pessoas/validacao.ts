import { z } from 'zod'
import { ehObjetoPlano } from '../../lib/campos-extras.ts'
import {
  MOTIVOS_SAIDA_VINCULO,
  TIPOS_ORGANIZACAO,
  TIPOS_RELACAO,
  type MotivoSaidaVinculo,
} from '../../pacotes/tipos.ts'
import { analisarDataCalendario, DATA_NASCIMENTO_MINIMA } from './regras.ts'
import { normalizarTelefoneE164 } from './telefone.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const esquemaEmailInterno = z.string().email('Informe um e-mail válido.')

const esquemaEmailOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim().toLowerCase()
    if (!limpo) return null
    if (limpo.length > 254) {
      ctx.addIssue({ code: 'custom', message: 'O e-mail pode ter no máximo 254 caracteres.' })
      return z.NEVER
    }
    if (!esquemaEmailInterno.safeParse(limpo).success) {
      ctx.addIssue({ code: 'custom', message: 'Informe um e-mail válido.' })
      return z.NEVER
    }
    return limpo
  })

const esquemaTelefoneOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    const normalizado = normalizarTelefoneE164(limpo)
    if (!normalizado) {
      ctx.addIssue({ code: 'custom', message: 'Informe um telefone válido.' })
      return z.NEVER
    }
    return normalizado
  })

const esquemaOrigemOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (limpo.length > 60) {
      ctx.addIssue({ code: 'custom', message: 'A origem pode ter no máximo 60 caracteres.' })
      return z.NEVER
    }
    return limpo
  })

const esquemaDataNascimentoOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (!analisarDataCalendario(limpo)) {
      ctx.addIssue({ code: 'custom', message: 'Informe uma data de nascimento válida (AAAA-MM-DD).' })
      return z.NEVER
    }
    if (limpo < DATA_NASCIMENTO_MINIMA) {
      ctx.addIssue({ code: 'custom', message: 'A data de nascimento deve ser igual ou posterior a 01/01/1900.' })
      return z.NEVER
    }
    return limpo
  })

const esquemaVeioDeOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (limpo.length > 80) {
      ctx.addIssue({ code: 'custom', message: 'O campo "Veio de" pode ter no máximo 80 caracteres.' })
      return z.NEVER
    }
    return limpo
  })

const esquemaOrganizacaoIdOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (!PADRAO_UUID.test(limpo)) {
      ctx.addIssue({ code: 'custom', message: 'Identificador de organização inválido.' })
      return z.NEVER
    }
    return limpo
  })

const esquemaTipoRelacao = z.enum(TIPOS_RELACAO, {
  error: 'Selecione um tipo de relação válido.',
})

const esquemaResponsavelEntrada = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de responsável inválido.'),
  tipo: esquemaTipoRelacao,
  financeiro: z.boolean().optional().default(false),
  contatoPrincipal: z.boolean().optional().default(false),
  podeBuscar: z.boolean().optional().default(false),
})

const esquemaResponsaveisOpcional = z
  .array(esquemaResponsavelEntrada)
  .max(10, 'Informe no máximo 10 responsáveis.')
  .superRefine((itens, ctx) => {
    const vistos = new Set<string>()
    let totalContatoPrincipal = 0
    let totalFinanceiro = 0

    for (let i = 0; i < itens.length; i += 1) {
      const item = itens[i]!
      if (vistos.has(item.pessoaId)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'pessoaId'],
          message: 'Não repita o mesmo responsável.',
        })
      }
      vistos.add(item.pessoaId)
      if (item.contatoPrincipal) totalContatoPrincipal += 1
      if (item.financeiro) totalFinanceiro += 1
    }

    if (totalContatoPrincipal > 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe no máximo um contato principal.',
      })
    }
    if (totalFinanceiro > 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe no máximo um responsável financeiro.',
      })
    }
  })
  .optional()

const esquemaNome = z
  .string()
  .trim()
  .min(1, 'Informe o nome.')
  .max(200, 'O nome pode ter no máximo 200 caracteres.')

const esquemaCamposExtrasBrutoOpcional = z
  .unknown()
  .refine(ehObjetoPlano, {
    message: 'Os campos adicionais devem ser enviados como um objeto.',
  })
  .transform((valor) => valor as Record<string, unknown>)
  .optional()

export const esquemaAtualizarCamposExtras = z
  .object({
    camposExtras: z
      .unknown()
      .refine(ehObjetoPlano, {
        message: 'Os campos adicionais devem ser enviados como um objeto.',
      })
      .transform((valor) => valor as Record<string, unknown>),
  })
  .strict()

export type EntradaAtualizarCamposExtras = z.input<typeof esquemaAtualizarCamposExtras>

export const esquemaCriarPessoa = z.object({
  nome: esquemaNome,
  organizacaoId: esquemaOrganizacaoIdOpcional,
  email: esquemaEmailOpcional,
  telefone: esquemaTelefoneOpcional,
  origem: esquemaOrigemOpcional,
  dataNascimento: esquemaDataNascimentoOpcional,
  veioDe: esquemaVeioDeOpcional,
  camposExtras: esquemaCamposExtrasBrutoOpcional,
  responsaveis: esquemaResponsaveisOpcional,
})

export const esquemaAtualizarPessoa = z
  .object({
    nome: esquemaNome.optional(),
    organizacaoId: esquemaOrganizacaoIdOpcional,
    email: esquemaEmailOpcional,
    telefone: esquemaTelefoneOpcional,
    origem: esquemaOrigemOpcional,
    dataNascimento: esquemaDataNascimentoOpcional,
    veioDe: esquemaVeioDeOpcional,
    camposExtras: esquemaCamposExtrasBrutoOpcional,
  })
  .refine(
    (dados) =>
      dados.nome !== undefined ||
      dados.organizacaoId !== undefined ||
      dados.email !== undefined ||
      dados.telefone !== undefined ||
      dados.origem !== undefined ||
      dados.dataNascimento !== undefined ||
      dados.veioDe !== undefined ||
      dados.camposExtras !== undefined,
    { message: 'Informe ao menos um campo para atualizar.' },
  )

export const esquemaParametroIdPessoa = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
})

export const esquemaBuscaPessoas = z.object({
  telefone: z
    .string()
    .trim()
    .min(1, 'Informe o telefone para busca.')
    .transform((valor, ctx) => {
      const normalizado = normalizarTelefoneE164(valor)
      if (!normalizado) {
        ctx.addIssue({ code: 'custom', message: 'Informe um telefone válido.' })
        return z.NEVER
      }
      return normalizado
    })
    .optional(),
  limite: z.coerce.number().int().min(1).max(50).optional().default(50),
})

export type EntradaCriarPessoa = z.input<typeof esquemaCriarPessoa>
export type DadosCriarPessoa = z.output<typeof esquemaCriarPessoa>
export type EntradaAtualizarPessoa = z.input<typeof esquemaAtualizarPessoa>
export type DadosAtualizarPessoa = z.output<typeof esquemaAtualizarPessoa>

const esquemaTipoOrganizacao = z.enum(TIPOS_ORGANIZACAO, {
  error: 'Selecione um tipo válido.',
})

const esquemaObservacaoOrganizacaoOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (limpo.length > 1000) {
      ctx.addIssue({ code: 'custom', message: 'A observação pode ter no máximo 1000 caracteres.' })
      return z.NEVER
    }
    return limpo
  })

export const esquemaCriarOrganizacao = z.object({
  nome: esquemaNome,
  tipo: esquemaTipoOrganizacao,
  observacao: esquemaObservacaoOrganizacaoOpcional,
})

export const esquemaAtualizarOrganizacao = z
  .object({
    nome: esquemaNome.optional(),
    tipo: esquemaTipoOrganizacao.optional(),
    observacao: esquemaObservacaoOrganizacaoOpcional,
  })
  .refine(
    (dados) =>
      dados.nome !== undefined ||
      dados.tipo !== undefined ||
      dados.observacao !== undefined,
    { message: 'Informe ao menos um campo para atualizar.' },
  )

export const esquemaParametroIdOrganizacao = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de organização inválido.'),
})

export const esquemaCriarContatoOrganizacao = z.object({
  nome: esquemaNome,
  email: esquemaEmailOpcional,
  telefone: esquemaTelefoneOpcional,
  origem: esquemaOrigemOpcional,
  dataNascimento: esquemaDataNascimentoOpcional,
  veioDe: esquemaVeioDeOpcional,
  responsaveis: esquemaResponsaveisOpcional,
})

export const esquemaCriarRelacao = z.object({
  relacionadaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de responsável inválido.'),
  tipo: esquemaTipoRelacao,
  financeiro: z.boolean().optional().default(false),
  contatoPrincipal: z.boolean().optional().default(false),
  podeBuscar: z.boolean().optional().default(false),
})

export const esquemaAtualizarRelacao = z
  .object({
    tipo: esquemaTipoRelacao.optional(),
    financeiro: z.boolean().optional(),
    contatoPrincipal: z.boolean().optional(),
    podeBuscar: z.boolean().optional(),
  })
  .refine(
    (dados) =>
      dados.tipo !== undefined ||
      dados.financeiro !== undefined ||
      dados.contatoPrincipal !== undefined ||
      dados.podeBuscar !== undefined,
    { message: 'Informe ao menos um campo para atualizar.' },
  )

export const esquemaParametroRelacao = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  relacaoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de relação inválido.'),
})

export const esquemaVincularDemoFamilia = z.object({
  responsavelId: z.string().trim().regex(PADRAO_UUID, 'Identificador de responsável inválido.'),
  pessoasIds: z
    .array(z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'))
    .min(1, 'Informe ao menos uma pessoa.')
    .max(10, 'Informe no máximo 10 pessoas.')
    .refine((ids) => new Set(ids).size === ids.length, 'Não repita a mesma pessoa.'),
  tipo: esquemaTipoRelacao,
  financeiro: z.boolean().optional().default(false),
  contatoPrincipal: z.boolean().optional().default(false),
  podeBuscar: z.boolean().optional().default(false),
})

export const MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO = 'Escolha o motivo da saída'

const esquemaDataIsoOpcional = z
  .string()
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined) return undefined
    const limpo = valor.trim()
    if (!limpo) return undefined
    if (!analisarDataCalendario(limpo)) {
      ctx.addIssue({ code: 'custom', message: 'Informe uma data válida (AAAA-MM-DD).' })
      return z.NEVER
    }
    return limpo
  })

const esquemaMotivoSaida = z.unknown().transform((valor, ctx): MotivoSaidaVinculo => {
  if (typeof valor !== 'string' || !valor.trim()) {
    ctx.addIssue({ code: 'custom', message: MENSAGEM_MOTIVO_SAIDA_OBRIGATORIO })
    return z.NEVER
  }
  const limpo = valor.trim()
  if (!(MOTIVOS_SAIDA_VINCULO as readonly string[]).includes(limpo)) {
    ctx.addIssue({ code: 'custom', message: 'Selecione um motivo de saída válido.' })
    return z.NEVER
  }
  return limpo as MotivoSaidaVinculo
})

const esquemaObservacaoSaidaOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (limpo.length > 500) {
      ctx.addIssue({ code: 'custom', message: 'A observação pode ter no máximo 500 caracteres.' })
      return z.NEVER
    }
    return limpo
  })

export const esquemaAbrirVinculo = z.object({
  grupoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de grupo inválido.'),
  inicioEm: esquemaDataIsoOpcional,
})

export const esquemaEncerrarVinculo = z.object({
  motivoSaida: esquemaMotivoSaida,
  fimEm: esquemaDataIsoOpcional,
  observacaoSaida: esquemaObservacaoSaidaOpcional,
})

export const esquemaTrocarGrupo = z.object({
  novoGrupoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de grupo inválido.'),
  data: esquemaDataIsoOpcional,
  observacaoSaida: esquemaObservacaoSaidaOpcional,
})

export const esquemaParametroVinculo = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  vinculoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de vínculo inválido.'),
})

export const esquemaListarAtivos = z.object({
  grupoId: z
    .string()
    .trim()
    .regex(PADRAO_UUID, 'Identificador de grupo inválido.')
    .optional(),
})

export const esquemaDemoAbrirVinculo = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  grupoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de grupo inválido.'),
  inicioEm: esquemaDataIsoOpcional,
})

export const esquemaDemoTrocarVinculo = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  vinculoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de vínculo inválido.'),
  novoGrupoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de grupo inválido.'),
  data: esquemaDataIsoOpcional,
  observacaoSaida: esquemaObservacaoSaidaOpcional,
})

export const esquemaDemoEncerrarVinculo = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  vinculoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de vínculo inválido.'),
  motivoSaida: esquemaMotivoSaida,
  fimEm: esquemaDataIsoOpcional,
  observacaoSaida: esquemaObservacaoSaidaOpcional,
})

export type EntradaCriarOrganizacao = z.input<typeof esquemaCriarOrganizacao>
export type DadosCriarOrganizacao = z.output<typeof esquemaCriarOrganizacao>
export type EntradaAtualizarOrganizacao = z.input<typeof esquemaAtualizarOrganizacao>
export type DadosAtualizarOrganizacao = z.output<typeof esquemaAtualizarOrganizacao>
export type EntradaCriarContatoOrganizacao = z.input<typeof esquemaCriarContatoOrganizacao>
export type EntradaCriarRelacao = z.input<typeof esquemaCriarRelacao>
export type DadosCriarRelacao = z.output<typeof esquemaCriarRelacao>
export type EntradaAtualizarRelacao = z.input<typeof esquemaAtualizarRelacao>
export type DadosAtualizarRelacao = z.output<typeof esquemaAtualizarRelacao>
export type EntradaVincularDemoFamilia = z.input<typeof esquemaVincularDemoFamilia>
export type EntradaAbrirVinculo = z.input<typeof esquemaAbrirVinculo>
export type DadosAbrirVinculo = z.output<typeof esquemaAbrirVinculo>
export type EntradaEncerrarVinculo = z.input<typeof esquemaEncerrarVinculo>
export type EntradaTrocarGrupo = z.input<typeof esquemaTrocarGrupo>
export type EntradaDemoAbrirVinculo = z.input<typeof esquemaDemoAbrirVinculo>
export type EntradaDemoTrocarVinculo = z.input<typeof esquemaDemoTrocarVinculo>
export type EntradaDemoEncerrarVinculo = z.input<typeof esquemaDemoEncerrarVinculo>

// PES.4: cadastro rápido de criança com responsável (novo ou já cadastrado) e matrícula, numa transação.
const esquemaTelefoneObrigatorio = z
  .string()
  .trim()
  .min(1, 'Informe o telefone do responsável.')
  .transform((valor, ctx) => {
    const normalizado = normalizarTelefoneE164(valor)
    if (!normalizado) {
      ctx.addIssue({ code: 'custom', message: 'Informe um telefone válido.' })
      return z.NEVER
    }
    return normalizado
  })

const esquemaDataNascimentoObrigatoria = z
  .string()
  .trim()
  .min(1, 'Informe a data de nascimento.')
  .refine((valor) => Boolean(analisarDataCalendario(valor)), 'Informe uma data de nascimento válida (AAAA-MM-DD).')

export const esquemaCadastroRapido = z
  .object({
    nome: esquemaNome,
    dataNascimento: esquemaDataNascimentoObrigatoria,
    grupoId: z.string().trim().regex(PADRAO_UUID, 'Escolha um grupo válido.'),
    veioDe: esquemaVeioDeOpcional,
    camposExtras: esquemaCamposExtrasBrutoOpcional,
    presencaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de presença inválido.').optional(),
    oportunidadeId: z.string().trim().regex(PADRAO_UUID, 'Identificador de interessado inválido.').optional(),
    responsavel: z.union([
      z
        .object({
          pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de responsável inválido.'),
          tipo: esquemaTipoRelacao.optional(),
        })
        .strict(),
      z
        .object({
          nome: esquemaNome,
          telefone: esquemaTelefoneObrigatorio,
          tipo: esquemaTipoRelacao,
        })
        .strict(),
    ]),
  })
  .strict()

export type EntradaCadastroRapido = z.input<typeof esquemaCadastroRapido>
export type DadosCadastroRapido = z.output<typeof esquemaCadastroRapido>

export const esquemaBuscaResponsavelTelefone = z.object({
  telefone: esquemaTelefoneObrigatorio,
})
