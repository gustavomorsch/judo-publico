import { z } from 'zod'
import { LIMITE_TEXTO_TERMO, TIPOS_TERMO } from '../../lib/documentos.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Quebras de linha do celular viram \n e as pontas são aparadas, como o CHECK do banco pede.
export const esquemaTextoTermo = z
  .string()
  .transform((valor) => valor.replace(/\r\n?/g, '\n').trim())
  .pipe(
    z
      .string()
      .min(1, 'Escreva o texto do termo.')
      .max(LIMITE_TEXTO_TERMO, `O texto pode ter até ${LIMITE_TEXTO_TERMO} caracteres.`),
  )

const esquemaMensagemEnvioLink = z
  .object({
    um: z.string().trim().min(1).max(500),
    varios: z.string().trim().min(1).max(500),
  })
  .strict()

// Configuração que o pacote traz em configuracao.documentos: conferida na criação do espaço e no teste do pacote.
export const esquemaConfiguracaoDocumentosPacote = z
  .object({
    termos: z
      .array(
        z
          .object({
            tipo: z.enum(TIPOS_TERMO),
            titulo: z.string().trim().min(1).max(200),
            obrigatorio: z.boolean(),
            exigeConfirmacao: z.boolean().optional(),
            texto: esquemaTextoTermo,
          })
          .strict(),
      )
      .max(20),
    mensagemEnvioLink: esquemaMensagemEnvioLink.optional(),
  })
  .strict()
export type ConfiguracaoDocumentosPacote = z.infer<typeof esquemaConfiguracaoDocumentosPacote>

export const esquemaParametroIdTermo = z.object({
  id: z.string().trim().regex(PADRAO_UUID, 'Termo inválido.'),
})

export const esquemaParametroPessoa = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Pessoa inválida.'),
})

export const esquemaPublicarVersao = z.object({ texto: esquemaTextoTermo }).strict()
export type EntradaPublicarVersao = z.input<typeof esquemaPublicarVersao>

export const esquemaGerarLinkAceite = z
  .object({
    criancaId: z.string().trim().regex(PADRAO_UUID, 'Pessoa inválida.'),
    responsavelId: z.string().trim().regex(PADRAO_UUID, 'Responsável inválido.').optional(),
    escopo: z.enum(['pessoa', 'familia']).optional(),
    termoId: z.string().trim().regex(PADRAO_UUID, 'Termo inválido.').optional(),
  })
  .strict()
export type EntradaGerarLinkAceite = z.input<typeof esquemaGerarLinkAceite>

export const esquemaCriarTermo = z.object({
  titulo: z.string().trim().min(1, 'Escreva o título do termo.').max(200, 'O título pode ter até 200 caracteres.'),
  texto: esquemaTextoTermo,
  obrigatorio: z.boolean().default(true),
}).strict()
export type EntradaCriarTermo = z.input<typeof esquemaCriarTermo>
