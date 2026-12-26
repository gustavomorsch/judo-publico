import { z } from 'zod'
import { ehDataIsoValida } from '../../lib/campos-extras.ts'
import { TIPOS_PUBLICO_EVENTO } from '../../lib/eventos.ts'

const esquemaId = z.uuid('Identificador inválido.').transform((id) => id.toLowerCase())
const esquemaData = z.string().trim().refine(ehDataIsoValida, 'Informe uma data válida no formato AAAA-MM-DD.')
const [SEGMENTO, GRUPO, LISTA_AVALIACAO] = TIPOS_PUBLICO_EVENTO

const esquemaPublico = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal(SEGMENTO), segmentoId: esquemaId }).strict(),
  z.object({ tipo: z.literal(GRUPO), grupoId: esquemaId }).strict(),
  z.object({ tipo: z.literal(LISTA_AVALIACAO), dataAvaliacao: esquemaData }).strict(),
])

export const esquemaParametroIdEvento = z.object({ id: esquemaId })

export const esquemaCriarEvento = z
  .object({
    tipo: z.string().trim().min(1, 'Escolha o tipo do evento.').max(60),
    nome: z.string().trim().min(1, 'Informe o nome do evento.').max(200, 'Use até 200 caracteres.'),
    data: esquemaData,
    hora: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Informe o horário no formato HH:MM.').nullish(),
    localId: esquemaId.nullish(),
    localTexto: z.string().trim().min(1, 'Informe o local.').max(200, 'Use até 200 caracteres.').nullish(),
    publico: esquemaPublico.nullish(),
    // Sem prazo informado, vale o próprio dia do evento.
    prazoInscricao: esquemaData.nullish(),
    ofertaTaxaId: esquemaId.nullish(),
    termoExigidoId: esquemaId.nullish(),
    camposInscricao: z.array(z.string().max(60)).max(20).default([]).transform((chaves) => [...new Set(chaves)]),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (Boolean(dados.localId) === Boolean(dados.localTexto)) {
      ctx.addIssue({ code: 'custom', path: ['localId'], message: 'Escolha um local da lista ou escreva onde será.' })
    }
    if (dados.prazoInscricao && dados.prazoInscricao > dados.data) {
      ctx.addIssue({ code: 'custom', path: ['prazoInscricao'], message: 'O prazo não pode passar do dia do evento.' })
    }
  })

export const esquemaInscrever = z
  .object({
    pessoaId: esquemaId,
    situacao: z.enum(['convidado', 'inscrito']).default('inscrito'),
    camposExtras: z.unknown().optional(),
  })
  .strict()

export const esquemaDemoEvento = z.object({ pessoaId: esquemaId }).strict()

export type EntradaCriarEvento = z.input<typeof esquemaCriarEvento>
export type EntradaInscrever = z.input<typeof esquemaInscrever>
