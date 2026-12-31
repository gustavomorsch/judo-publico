import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { obterContatoPessoaNoBanco } from '../pessoas/index.ts'
import { janelasWhatsapp, mensagens, preferenciasEnvio } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
  opcoes?: { origensAutomacoesIds?: readonly string[] },
): Promise<ColecoesTitular> {
  const lista = await tx
    .select({
      id: mensagens.id,
      pessoaId: mensagens.pessoaId,
      telefone: mensagens.telefone,
      modeloChave: mensagens.modeloChave,
      textoFinal: mensagens.textoFinal,
      origemBloco: mensagens.origemBloco,
      origemId: mensagens.origemId,
      canal: mensagens.canal,
      situacao: mensagens.situacao,
      preparadaEm: mensagens.preparadaEm,
      enviadaEm: mensagens.enviadaEm,
      falhaCodigo: mensagens.falhaCodigo,
      motivoRegra: mensagens.motivoRegra,
      agendadaPara: mensagens.agendadaPara,
      urgenteAprovada: mensagens.urgenteAprovada,
      confirmacaoSaida: mensagens.confirmacaoSaida,
    })
    .from(mensagens)
    .where(and(eq(mensagens.espacoId, contexto.espacoId), eq(mensagens.pessoaId, pessoaId)))

  // Mensagens de automações sobre o titular enviadas a um responsável: inclui na exportação sem o telefone do responsável.
  const origensAutomacoes = [...new Set((opcoes?.origensAutomacoesIds ?? []).filter((id) => id.length > 0))]
  const mensagensSobreTitular = origensAutomacoes.length
    ? await tx
        .select({
          id: mensagens.id,
          modeloChave: mensagens.modeloChave,
          textoFinal: mensagens.textoFinal,
          origemBloco: mensagens.origemBloco,
          origemId: mensagens.origemId,
          canal: mensagens.canal,
          situacao: mensagens.situacao,
          preparadaEm: mensagens.preparadaEm,
          enviadaEm: mensagens.enviadaEm,
          falhaCodigo: mensagens.falhaCodigo,
          motivoRegra: mensagens.motivoRegra,
          agendadaPara: mensagens.agendadaPara,
          urgenteAprovada: mensagens.urgenteAprovada,
          confirmacaoSaida: mensagens.confirmacaoSaida,
        })
        .from(mensagens)
        .where(
          and(
            eq(mensagens.espacoId, contexto.espacoId),
            eq(mensagens.origemBloco, 'automacoes'),
            inArray(mensagens.origemId, origensAutomacoes),
            ne(mensagens.pessoaId, pessoaId),
          ),
        )
    : []

  const telefone = (await obterContatoPessoaNoBanco(tx, contexto.espacoId, pessoaId))?.telefone
  const janelas = telefone
    ? await tx
        .select({ id: janelasWhatsapp.id, telefone: janelasWhatsapp.telefone, abertaAte: janelasWhatsapp.abertaAte })
        .from(janelasWhatsapp)
        .where(
          and(
            eq(janelasWhatsapp.espacoId, contexto.espacoId),
            eq(janelasWhatsapp.telefone, telefoneWhatsappCanonico(telefone)),
          ),
        )
    : []

  const preferencias = await tx
    .select({
      id: preferenciasEnvio.id,
      pessoaId: preferenciasEnvio.pessoaId,
      tipo: preferenciasEnvio.tipo,
      recebe: preferenciasEnvio.recebe,
      alteradoEm: preferenciasEnvio.alteradoEm,
      canal: preferenciasEnvio.canal,
    })
    .from(preferenciasEnvio)
    .where(and(eq(preferenciasEnvio.espacoId, contexto.espacoId), eq(preferenciasEnvio.pessoaId, pessoaId)))

  return {
    mensagens: [...lista, ...mensagensSobreTitular],
    janelas_whatsapp: janelas,
    preferencias_envio: preferencias,
  }
}

export async function apagarDadosDaPessoa(
  tx: TransacaoNodePg,
  pessoaId: string,
  pedidoId: string,
): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'comunicacao', ${pedidoId}::uuid)`,
  )
}
