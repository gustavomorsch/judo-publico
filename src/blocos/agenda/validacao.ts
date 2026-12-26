import { z } from 'zod'
import { TIPOS_LOCAL } from '../../lib/locais.ts'
import { ehMotivoCancelamento, MOTIVO_REMARCADA } from '../../lib/agenda.ts'
import {
  ANO_MAX_CALENDARIO,
  ANO_MIN_CALENDARIO,
  LIMITE_DESCRICAO_EXCECAO,
  LIMITE_DIAS_EXCECAO,
  MUNICIPIOS_COM_FERIADOS,
  TIPOS_EXCECAO_LOCAL,
  UFS,
} from '../../lib/calendario.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/
const PADRAO_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/

export const MENSAGEM_ESCOLHA_UM_DIA = 'Escolha pelo menos um dia'

function ehDataCalendarioValida(texto: string): boolean {
  if (!PADRAO_DATA_ISO.test(texto)) return false
  const [ano, mes, dia] = texto.split('-').map(Number)
  if (!ano || !mes || !dia) return false
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  )
}

const esquemaDataIso = z
  .string()
  .trim()
  .refine(ehDataCalendarioValida, 'Informe uma data válida no formato AAAA-MM-DD.')

const esquemaNome = z
  .string()
  .trim()
  .min(1, 'Informe o nome do local.')
  .max(200, 'O nome pode ter no máximo 200 caracteres.')

const esquemaTipo = z.enum(TIPOS_LOCAL, {
  error: 'Selecione um tipo válido de local.',
})

const esquemaEnderecoOpcional = z
  .union([z.null(), z.string()])
  .optional()
  .transform((valor, ctx) => {
    if (valor === undefined || valor === null) return valor
    const limpo = valor.trim()
    if (!limpo) return null
    if (limpo.length > 300) {
      ctx.addIssue({ code: 'custom', message: 'O endereço pode ter no máximo 300 caracteres.' })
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

export const esquemaCriarLocal = z.object({
  nome: esquemaNome,
  tipo: esquemaTipo,
  endereco: esquemaEnderecoOpcional,
  organizacaoId: esquemaOrganizacaoIdOpcional,
})

export const esquemaAtualizarLocal = z
  .object({
    nome: esquemaNome.optional(),
    tipo: esquemaTipo.optional(),
    endereco: esquemaEnderecoOpcional,
    organizacaoId: esquemaOrganizacaoIdOpcional,
    ativo: z.boolean().optional(),
  })
  .refine(
    (dados) =>
      dados.nome !== undefined ||
      dados.tipo !== undefined ||
      dados.endereco !== undefined ||
      dados.organizacaoId !== undefined ||
      dados.ativo !== undefined,
    { message: 'Informe ao menos um campo para atualizar.' },
  )

export const esquemaParametroIdLocal = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de local inválido.'),
})

export const esquemaListarLocais = z.object({
  incluirInativos: z
    .enum(['true', 'false'])
    .optional()
    .transform((valor) => valor === 'true'),
  organizacaoId: z
    .string()
    .trim()
    .regex(PADRAO_UUID, 'Identificador de organização inválido.')
    .optional(),
})

const esquemaNomeGrupo = z
  .string()
  .trim()
  .min(1, 'Informe o nome.')
  .max(120, 'O nome pode ter no máximo 120 caracteres.')

const esquemaLocalIdObrigatorio = z
  .string()
  .trim()
  .regex(PADRAO_UUID, 'Identificador de local inválido.')

const esquemaDiasSemana = z
  .array(
    z
      .number()
      .int('Informe dias da semana inteiros entre 1 e 7.')
      .min(1, 'Os dias da semana devem estar entre 1 e 7.')
      .max(7, 'Os dias da semana devem estar entre 1 e 7.'),
    { error: MENSAGEM_ESCOLHA_UM_DIA },
  )
  .min(1, MENSAGEM_ESCOLHA_UM_DIA)
  .max(7, 'Informe no máximo 7 dias da semana.')
  .refine((dias) => new Set(dias).size === dias.length, 'Não repita o mesmo dia da semana.')
  .transform((dias) => [...dias].sort((a, b) => a - b))

const esquemaHoraInicio = z
  .string()
  .trim()
  .regex(PADRAO_HORA, 'Informe o horário no formato HH:MM.')

const esquemaDuracaoMin = z
  .number()
  .int('Informe a duração em minutos inteiros.')
  .min(15, 'A duração deve ter pelo menos 15 minutos.')
  .max(480, 'A duração pode ter no máximo 480 minutos.')

const esquemaIdadeOpcional = z
  .union([
    z.null(),
    z
      .number()
      .int('Informe a idade em anos inteiros.')
      .min(0, 'A idade não pode ser negativa.')
      .max(120, 'A idade máxima permitida é 120 anos.'),
  ])
  .optional()

const esquemaCapacidadeOpcional = z
  .union([
    z.null(),
    z
      .number()
      .int('Informe a capacidade em número inteiro.')
      .min(1, 'A capacidade deve ser de pelo menos 1.')
      .max(500, 'A capacidade máxima permitida é 500.'),
  ])
  .optional()

export const esquemaCriarGrupo = z
  .object({
    localId: esquemaLocalIdObrigatorio,
    nome: esquemaNomeGrupo,
    diasSemana: esquemaDiasSemana,
    horaInicio: esquemaHoraInicio,
    duracaoMin: esquemaDuracaoMin,
    idadeMin: esquemaIdadeOpcional,
    idadeMax: esquemaIdadeOpcional,
    capacidade: esquemaCapacidadeOpcional,
    inicioEm: esquemaDataIso.optional(),
  })
  .strict()
  .refine(
    (dados) =>
      dados.idadeMin == null || dados.idadeMax == null || dados.idadeMin <= dados.idadeMax,
    {
      path: ['idadeMax'],
      message: 'A idade máxima deve ser maior ou igual à idade mínima.',
    },
  )

export const esquemaEditarGrupo = z
  .object({
    localId: esquemaLocalIdObrigatorio.optional(),
    nome: esquemaNomeGrupo.optional(),
    diasSemana: esquemaDiasSemana.optional(),
    horaInicio: esquemaHoraInicio.optional(),
    duracaoMin: esquemaDuracaoMin.optional(),
    idadeMin: esquemaIdadeOpcional,
    idadeMax: esquemaIdadeOpcional,
    capacidade: esquemaCapacidadeOpcional,
    inicioEm: esquemaDataIso.optional(),
  })
  .strict()
  .refine(
    (dados) =>
      dados.localId !== undefined ||
      dados.nome !== undefined ||
      dados.diasSemana !== undefined ||
      dados.horaInicio !== undefined ||
      dados.duracaoMin !== undefined ||
      dados.idadeMin !== undefined ||
      dados.idadeMax !== undefined ||
      dados.capacidade !== undefined ||
      dados.inicioEm !== undefined,
    { message: 'Informe ao menos um campo para atualizar.' },
  )
  .refine(
    (dados) =>
      dados.idadeMin == null || dados.idadeMax == null || dados.idadeMin <= dados.idadeMax,
    {
      path: ['idadeMax'],
      message: 'A idade máxima deve ser maior ou igual à idade mínima.',
    },
  )

export const esquemaEncerrarGrupo = z
  .object({
    encerrar: z.literal(true),
    fimEm: esquemaDataIso.optional(),
  })
  .strict()

export const esquemaPatchGrupo = z.union([esquemaEncerrarGrupo, esquemaEditarGrupo])

export const esquemaParametroIdGrupo = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de registro inválido.'),
})

export const esquemaListarGrupos = z.object({
  incluirEncerrados: z
    .enum(['true', 'false'])
    .optional()
    .transform((valor) => valor === 'true'),
})

export const esquemaSemanaAgenda = z.object({
  inicio: esquemaDataIso.optional(),
  grupoId: z
    .string()
    .trim()
    .regex(PADRAO_UUID, 'Identificador de registro inválido.')
    .optional(),
})

export type EntradaCriarLocal = z.input<typeof esquemaCriarLocal>
export type DadosCriarLocal = z.output<typeof esquemaCriarLocal>
export type EntradaAtualizarLocal = z.input<typeof esquemaAtualizarLocal>
export type DadosAtualizarLocal = z.output<typeof esquemaAtualizarLocal>

export type EntradaCriarGrupo = z.input<typeof esquemaCriarGrupo>
export type DadosCriarGrupo = z.output<typeof esquemaCriarGrupo>
export type EntradaEditarGrupo = z.input<typeof esquemaEditarGrupo>
export type DadosEditarGrupo = z.output<typeof esquemaEditarGrupo>
export type EntradaEncerrarGrupo = z.input<typeof esquemaEncerrarGrupo>
export type DadosEncerrarGrupo = z.output<typeof esquemaEncerrarGrupo>
export type EntradaPatchGrupo = z.input<typeof esquemaPatchGrupo>
export type DadosPatchGrupo = z.output<typeof esquemaPatchGrupo>

// AGD.5: cancelar, remarcar e criar aula extra.
export const esquemaParametroIdCompromisso = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Identificador de registro inválido.'),
})

export const esquemaCancelarCompromisso = z
  .object({
    motivo: z
      .string()
      .refine((valor) => ehMotivoCancelamento(valor) && valor !== MOTIVO_REMARCADA, 'Escolha um motivo válido.'),
  })
  .strict()

export const esquemaRemarcarCompromisso = z
  .object({
    dia: esquemaDataIso,
    horaInicio: esquemaHoraInicio,
  })
  .strict()

export const esquemaCriarCompromissoExtra = z
  .object({
    grupoId: z.string().trim().regex(PADRAO_UUID, 'Identificador de registro inválido.'),
    dia: esquemaDataIso,
    horaInicio: esquemaHoraInicio,
  })
  .strict()

export type EntradaCancelarCompromisso = z.input<typeof esquemaCancelarCompromisso>
export type EntradaRemarcarCompromisso = z.input<typeof esquemaRemarcarCompromisso>
export type EntradaCriarCompromissoExtra = z.input<typeof esquemaCriarCompromissoExtra>

const esquemaDataCalendario = esquemaDataIso.refine((texto) => {
  const ano = Number(texto.slice(0, 4))
  return ano >= ANO_MIN_CALENDARIO && ano <= ANO_MAX_CALENDARIO
}, 'Confira o ano da data.')

export const esquemaConsultaCalendario = z.object({
  ano: z.coerce
    .number({ error: 'Informe um ano válido.' })
    .int('Informe um ano válido.')
    .min(ANO_MIN_CALENDARIO, 'Informe um ano válido.')
    .max(ANO_MAX_CALENDARIO, 'Informe um ano válido.')
    .optional(),
})

export const esquemaParametroDataFeriado = z.object({ data: esquemaDataCalendario })
export const esquemaParametroIdExcecao = z.object({ id: z.uuid('Identificador de período inválido.') })

export const esquemaLocalizacaoEspaco = z
  .object({
    uf: z.enum(UFS, { error: 'Selecione um estado válido.' }).nullable(),
    municipioIbge: z.string().nullable(),
  })
  .strict()
  .refine(
    ({ uf, municipioIbge }) =>
      municipioIbge === null ||
      MUNICIPIOS_COM_FERIADOS.some((municipio) => municipio.ibge === municipioIbge && municipio.uf === uf),
    { path: ['municipioIbge'], message: 'Selecione uma cidade válida para o estado.' },
  )

export const esquemaCriarExcecaoLocal = z
  .object({
    localId: z.uuid('Identificador de local inválido.').nullable(),
    inicio: esquemaDataCalendario,
    fim: esquemaDataCalendario,
    tipo: z.enum(TIPOS_EXCECAO_LOCAL, { error: 'Selecione um tipo válido.' }),
    descricao: z
      .string()
      .trim()
      .min(1, 'Informe uma descrição.')
      .max(LIMITE_DESCRICAO_EXCECAO, `A descrição pode ter no máximo ${LIMITE_DESCRICAO_EXCECAO} caracteres.`),
  })
  .strict()
  .superRefine(({ inicio, fim }, ctx) => {
    if (fim < inicio) {
      ctx.addIssue({ code: 'custom', path: ['fim'], message: 'A data final não pode ser antes da inicial.' })
      return
    }
    const dias = (Date.parse(fim) - Date.parse(inicio)) / 86_400_000 + 1
    if (dias > LIMITE_DIAS_EXCECAO) {
      ctx.addIssue({ code: 'custom', path: ['fim'], message: `O período pode ter no máximo ${LIMITE_DIAS_EXCECAO} dias.` })
    }
  })

export type DadosLocalizacaoEspaco = z.infer<typeof esquemaLocalizacaoEspaco>
export type DadosCriarExcecaoLocal = z.infer<typeof esquemaCriarExcecaoLocal>
