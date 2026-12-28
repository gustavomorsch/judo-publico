import { z } from 'zod'
import { normalizarTelefoneE164 } from '../../lib/telefone.ts'
import { TIPOS_RELACAO } from '../../pacotes/tipos.ts'

const esquemaId = z.uuid('Identificador inválido.').transform((id) => id.toLowerCase())

const esquemaTelefone = z
  .string()
  .trim()
  .min(1, 'Informe o telefone.')
  .transform((valor, ctx) => {
    const normalizado = normalizarTelefoneE164(valor)
    if (!normalizado) {
      ctx.addIssue({ code: 'custom', message: 'Informe um telefone válido.' })
      return z.NEVER
    }
    return normalizado
  })

const esquemaOrigem = z
  .string()
  .trim()
  .min(1, 'Informe de onde veio.')
  .max(80, 'Use até 80 caracteres.')

const esquemaResponsavelNome = z.string().trim().min(1, 'Informe o nome.').max(200, 'Use até 200 caracteres.')
const esquemaCriancaNome = z.string().trim().min(1, 'Informe o nome.').max(120, 'Use até 120 caracteres.')
const esquemaIdade = z
  .number('Informe a idade em anos.')
  .int('Informe a idade em anos completos.')
  .min(0, 'Informe uma idade válida.')
  .max(120, 'Informe uma idade válida.')

// Contrato do serviço: quem chega por mensagem (ATD.2) pode ter só telefone e origem.
export const esquemaCriarInteressado = z
  .object({
    telefone: esquemaTelefone,
    origem: esquemaOrigem,
    responsavelNome: esquemaResponsavelNome.nullish(),
    tipoRelacao: z.enum(TIPOS_RELACAO, 'Escolha a relação.').nullish(),
    criancaNome: esquemaCriancaNome.nullish(),
    criancaIdade: esquemaIdade.nullish(),
    compromissoId: esquemaId.nullish(),
  })
  .strict()

// Na tela, o responsável e a criança (nome e idade) são obrigatórios.
export const esquemaCadastrarInteressado = z
  .object({
    ...esquemaCriarInteressado.shape,
    responsavelNome: esquemaResponsavelNome,
    criancaNome: esquemaCriancaNome,
    criancaIdade: esquemaIdade,
  })
  .strict()

export const esquemaAtualizarInteressado = z
  .object({
    telefone: esquemaTelefone,
    origem: esquemaOrigem,
    responsavelNome: esquemaResponsavelNome,
    responsavelNomeAConfirmar: z.literal(false),
    tipoRelacao: z.enum(TIPOS_RELACAO, 'Escolha a relação.').nullable(),
    criancaNome: esquemaCriancaNome,
    criancaIdade: esquemaIdade,
  })
  .partial()
  .strict()
  .refine((dados) => Object.keys(dados).length > 0, 'Informe o que mudou.')

export const esquemaMarcarExperimental = z
  .object({
    compromissoId: esquemaId,
    criancaNome: esquemaCriancaNome.optional(),
  })
  .strict()
export const esquemaLigarCadastro = z.object({ pessoaId: esquemaId }).strict()
export const esquemaListarInteressados = z.object({
  situacao: z.enum(['abertos', 'encerrados', 'nao_interessados']).default('abertos'),
})

export type EntradaCriarInteressado = z.input<typeof esquemaCriarInteressado>
export type DadosAtualizarInteressado = z.output<typeof esquemaAtualizarInteressado>
