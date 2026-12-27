import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import { listarCobrancasDaReferenciaNoBanco } from '../dinheiro/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { eventosEspaco, inscricoes } from './esquema.ts'
import { referenciaDaInscricao } from './taxa.ts'

export async function dadosDaPessoa(tx: TransacaoNodePg, contexto: ContextoSessao, pessoaId: string): Promise<ColecoesTitular> {
  // Com o nome e a data do evento: só o identificador não diria nada a quem pediu os dados.
  const linhas = await tx
    .select({ ...getTableColumns(inscricoes), eventoNome: eventosEspaco.nome, eventoData: eventosEspaco.data })
    .from(inscricoes)
    .innerJoin(eventosEspaco, and(eq(eventosEspaco.espacoId, inscricoes.espacoId), eq(eventosEspaco.id, inscricoes.eventoId)))
    .where(and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.pessoaId, pessoaId)))
  // A taxa costuma ser cobrada do responsável: aqui ela aparece também nos dados de quem foi inscrito.
  const comTaxa = []
  for (const linha of linhas) {
    const cobrancas = await listarCobrancasDaReferenciaNoBanco(tx, contexto.espacoId, referenciaDaInscricao(linha.id))
    comTaxa.push({
      ...linha,
      taxa: cobrancas.map(({ situacao, valorTotalCentavos, vencimento }) => ({ situacao, valorTotalCentavos, vencimento })),
    })
  }
  return { inscricoes: comTaxa }
}

export async function apagarDadosDaPessoa(tx: TransacaoNodePg, pessoaId: string, pedidoId: string): Promise<void> {
  await tx.execute(sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'eventos', ${pedidoId}::uuid)`)
}
