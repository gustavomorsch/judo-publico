import { and, eq, gt } from 'drizzle-orm'
import { z } from 'zod'
import {
  extrairNomePerfilDoCorpoAviso,
  extrairTelefoneEcoDoCorpoAviso,
  limparPerfilDoAvisoWhatsappNoBanco,
} from '../integracoes/index.ts'
import { avisosRecebidos, ErroTarefaCodigo, type ExecutorTarefa } from '../nucleo/index.ts'
import {
  garantirInteressadoWhatsappNoBanco,
  marcarInteressadoRespondidoWhatsappNoBanco,
} from '../vendas/index.ts'
import { contatosRecebidos } from './esquema.ts'

export const TIPO_TAREFA_GARANTIR_INTERESSADO_WHATSAPP = 'atendimento.garantir_interessado_whatsapp'
export const TIPO_TAREFA_MARCAR_INTERESSADO_RESPONDIDO_WHATSAPP =
  'atendimento.marcar_interessado_respondido_whatsapp'

const esquemaDadosGarantir = z.object({
  contatoId: z.uuid(),
  avisoId: z.uuid().optional(),
  escritaEm: z.iso.datetime(),
  recebidaEm: z.iso.datetime(),
})

const esquemaDadosEco = z
  .object({
    contatoId: z.uuid().optional(),
    avisoId: z.uuid().optional(),
    momentoResposta: z.iso.datetime(),
  })
  .refine((dados) => Boolean(dados.contatoId || dados.avisoId))

// Repete a criação/reabertura do interessado quando falhou dentro do savepoint do webhook (ATD.2).
// Não usa savepoint aqui: se falhar de novo, o agendador aplica backoff e registra para a operação.
export const executarGarantirInteressadoWhatsapp: ExecutorTarefa = async ({ tx, tarefa }) => {
  const validado = esquemaDadosGarantir.safeParse(tarefa.dados)
  if (!validado.success) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')

  const { contatoId, avisoId, escritaEm, recebidaEm } = validado.data
  const escritaEmData = new Date(escritaEm)
  const [contato] = await tx
    .select({
      telefone: contatosRecebidos.telefone,
      tipoReconhecido: contatosRecebidos.tipoReconhecido,
      ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm,
    })
    .from(contatosRecebidos)
    .where(and(eq(contatosRecebidos.espacoId, tarefa.espacoId), eq(contatosRecebidos.id, contatoId)))
    .limit(1)

  // Não repete quando já houve mensagem mais nova no contato (ou em contato posterior do mesmo telefone),
  // porque a mensagem mais nova já teve a própria tentativa ou tem a própria tarefa.
  if (
    !contato ||
    contato.tipoReconhecido !== 'desconhecido' ||
    contato.ultimaMensagemEm.getTime() > escritaEmData.getTime()
  ) {
    if (avisoId) await limparPerfilDoAvisoWhatsappNoBanco(tx, tarefa.espacoId, avisoId)
    return
  }

  const [contatoMaisNovo] = await tx
    .select({ id: contatosRecebidos.id })
    .from(contatosRecebidos)
    .where(
      and(
        eq(contatosRecebidos.espacoId, tarefa.espacoId),
        eq(contatosRecebidos.canal, 'whatsapp'),
        eq(contatosRecebidos.telefone, contato.telefone),
        gt(contatosRecebidos.ultimaMensagemEm, escritaEmData),
      ),
    )
    .limit(1)

  if (contatoMaisNovo) {
    if (avisoId) await limparPerfilDoAvisoWhatsappNoBanco(tx, tarefa.espacoId, avisoId)
    return
  }

  let nomePerfil: string | null = null
  if (avisoId) {
    const [aviso] = await tx
      .select({ corpo: avisosRecebidos.corpo })
      .from(avisosRecebidos)
      .where(and(eq(avisosRecebidos.espacoId, tarefa.espacoId), eq(avisosRecebidos.id, avisoId)))
      .limit(1)
    if (aviso) {
      nomePerfil = extrairNomePerfilDoCorpoAviso(aviso.corpo, contato.telefone)
    }
  }

  await garantirInteressadoWhatsappNoBanco(tx, tarefa.espacoId, {
    telefone: contato.telefone,
    nomePerfil,
    escritaEm: escritaEmData,
    recebidaEm: new Date(recebidaEm),
  })

  if (avisoId) {
    await limparPerfilDoAvisoWhatsappNoBanco(tx, tarefa.espacoId, avisoId)
  }
}

// Repete a atualização de "responder" no funil após o eco quando falhou dentro do savepoint (ATD.2).
export const executarMarcarInteressadoRespondidoWhatsapp: ExecutorTarefa = async ({ tx, tarefa }) => {
  const validado = esquemaDadosEco.safeParse(tarefa.dados)
  if (!validado.success) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')

  const { contatoId, avisoId, momentoResposta } = validado.data
  let telefone: string | null = null

  if (contatoId) {
    const [contato] = await tx
      .select({ telefone: contatosRecebidos.telefone })
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, tarefa.espacoId), eq(contatosRecebidos.id, contatoId)))
      .limit(1)
    telefone = contato?.telefone ?? null
  }

  if (!telefone && avisoId) {
    const [aviso] = await tx
      .select({ corpo: avisosRecebidos.corpo })
      .from(avisosRecebidos)
      .where(and(eq(avisosRecebidos.espacoId, tarefa.espacoId), eq(avisosRecebidos.id, avisoId)))
      .limit(1)
    if (aviso) {
      telefone = extrairTelefoneEcoDoCorpoAviso(aviso.corpo)
    }
  }

  if (!telefone) return

  await marcarInteressadoRespondidoWhatsappNoBanco(tx, telefone, new Date(momentoResposta))
}

export const EXECUTORES_ATENDIMENTO: Readonly<Record<string, ExecutorTarefa>> = {
  [TIPO_TAREFA_GARANTIR_INTERESSADO_WHATSAPP]: executarGarantirInteressadoWhatsapp,
  [TIPO_TAREFA_MARCAR_INTERESSADO_RESPONDIDO_WHATSAPP]: executarMarcarInteressadoRespondidoWhatsapp,
}
