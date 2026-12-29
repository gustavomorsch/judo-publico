import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { obterContatoPessoaNoBanco } from '../pessoas/index.ts'
import { contatosRecebidos } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
): Promise<ColecoesTitular> {
  const telefone = (await obterContatoPessoaNoBanco(tx, contexto.espacoId, pessoaId))?.telefone
  const telefoneCanonico = telefone ? telefoneWhatsappCanonico(telefone) : null

  const filtroTitular =
    telefoneCanonico && /^\+[0-9]{8,20}$/.test(telefoneCanonico)
      ? or(
          eq(contatosRecebidos.pessoaId, pessoaId),
          and(isNull(contatosRecebidos.pessoaId), eq(contatosRecebidos.telefone, telefoneCanonico)),
        )
      : eq(contatosRecebidos.pessoaId, pessoaId)

  const lista = await tx
    .select({
      id: contatosRecebidos.id,
      canal: contatosRecebidos.canal,
      telefone: contatosRecebidos.telefone,
      pessoaId: contatosRecebidos.pessoaId,
      tipoReconhecido: contatosRecebidos.tipoReconhecido,
      recebidoEm: contatosRecebidos.recebidoEm,
      ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm,
      respondidoAutoEm: contatosRecebidos.respondidoAutoEm,
      respondidoHumanoEm: contatosRecebidos.respondidoHumanoEm,
      primeiraRespostaHumanaEm: contatosRecebidos.primeiraRespostaHumanaEm,
      pendenteDesde: contatosRecebidos.pendenteDesde,
      situacao: contatosRecebidos.situacao,
      resolvidoPor: contatosRecebidos.resolvidoPor,
      resolvidoEm: contatosRecebidos.resolvidoEm,
      resolvidoAte: contatosRecebidos.resolvidoAte,
    })
    .from(contatosRecebidos)
    .where(and(eq(contatosRecebidos.espacoId, contexto.espacoId), filtroTitular))
    .orderBy(desc(contatosRecebidos.ultimaMensagemEm), desc(contatosRecebidos.id))

  return { contatos_recebidos: lista }
}

export async function apagarDadosDaPessoa(
  tx: TransacaoNodePg,
  pessoaId: string,
  pedidoId: string,
): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'atendimento', ${pedidoId}::uuid)`,
  )
}
