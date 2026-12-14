import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { ColecoesTitular } from '../../lib/dados-titular.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarIdsVinculosPessoaNoBanco } from '../pessoas/index.ts'
import { contasPagar, pagamentos, acordos, assinaturas, cobrancaItens, cobrancas, pausas, recebimentos } from './esquema.ts'

export async function dadosDaPessoa(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
): Promise<ColecoesTitular> {
  const vinculosIds = await listarIdsVinculosPessoaNoBanco(tx, contexto.espacoId, pessoaId)
  const filtroAssinaturas =
    vinculosIds.length > 0
      ? or(eq(assinaturas.pagadorId, pessoaId), inArray(assinaturas.vinculoId, vinculosIds))
      : eq(assinaturas.pagadorId, pessoaId)

  const listaAssinaturas = await tx
    .select()
    .from(assinaturas)
    .where(and(eq(assinaturas.espacoId, contexto.espacoId), filtroAssinaturas))

  const assinaturasPropriasIds = listaAssinaturas
    .filter((a) => vinculosIds.includes(a.vinculoId))
    .map((a) => a.id)

  const itensPorAssinatura =
    assinaturasPropriasIds.length > 0
      ? await tx
          .select()
          .from(cobrancaItens)
          .where(
            and(
              eq(cobrancaItens.espacoId, contexto.espacoId),
              inArray(cobrancaItens.assinaturaId, assinaturasPropriasIds),
            ),
          )
      : []

  const cobrancasIdsPorAssinatura = [...new Set(itensPorAssinatura.map((item) => item.cobrancaId))]
  const filtroCobrancas =
    cobrancasIdsPorAssinatura.length > 0
      ? or(eq(cobrancas.pagadorId, pessoaId), inArray(cobrancas.id, cobrancasIdsPorAssinatura))
      : eq(cobrancas.pagadorId, pessoaId)

  const listaCobrancas = await tx
    .select()
    .from(cobrancas)
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), filtroCobrancas))

  const cobrancasIds = listaCobrancas.map((c) => c.id)
  const cobrancasComoPagadorIds = listaCobrancas
    .filter((c) => c.pagadorId === pessoaId)
    .map((c) => c.id)

  const filtroItensExportados =
    cobrancasComoPagadorIds.length > 0 && assinaturasPropriasIds.length > 0
      ? or(
          inArray(cobrancaItens.cobrancaId, cobrancasComoPagadorIds),
          inArray(cobrancaItens.assinaturaId, assinaturasPropriasIds),
        )
      : cobrancasComoPagadorIds.length > 0
        ? inArray(cobrancaItens.cobrancaId, cobrancasComoPagadorIds)
        : assinaturasPropriasIds.length > 0
          ? inArray(cobrancaItens.assinaturaId, assinaturasPropriasIds)
          : null

  const filtroAcordos =
    cobrancasIds.length > 0
      ? or(eq(acordos.pagadorId, pessoaId), inArray(acordos.cobrancaId, cobrancasIds))
      : eq(acordos.pagadorId, pessoaId)

  const todasAssinaturasIds = listaAssinaturas.map((a) => a.id)

  const [listaItens, listaRecebimentos, listaAcordos, listaPausas] = await Promise.all([
    filtroItensExportados
      ? tx
          .select()
          .from(cobrancaItens)
          .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), filtroItensExportados))
      : Promise.resolve([]),
    cobrancasIds.length > 0
      ? tx
          .select()
          .from(recebimentos)
          .where(and(eq(recebimentos.espacoId, contexto.espacoId), inArray(recebimentos.cobrancaId, cobrancasIds)))
      : Promise.resolve([]),
    tx
      .select()
      .from(acordos)
      .where(and(eq(acordos.espacoId, contexto.espacoId), filtroAcordos)),
    todasAssinaturasIds.length > 0
      ? tx
          .select()
          .from(pausas)
          .where(and(eq(pausas.espacoId, contexto.espacoId), inArray(pausas.assinaturaId, todasAssinaturasIds)))
      : Promise.resolve([]),
  ])

  const contas = await tx.select().from(contasPagar).where(and(eq(contasPagar.espacoId, contexto.espacoId), eq(contasPagar.favorecidoPessoaId, pessoaId)))
  const listaPagamentos = contas.length ? await tx.select().from(pagamentos).where(and(eq(pagamentos.espacoId, contexto.espacoId), inArray(pagamentos.contaId, contas.map((c) => c.id)))) : []
  return {
    contas_pagar: contas,
    pagamentos: listaPagamentos,
    assinaturas: listaAssinaturas,
    pausas: listaPausas,
    cobrancas: listaCobrancas,
    cobranca_itens: listaItens,
    recebimentos: listaRecebimentos,
    acordos: listaAcordos,
  }
}

export async function apagarDadosDaPessoa(
  tx: TransacaoNodePg,
  pessoaId: string,
  pedidoId: string,
): Promise<void> {
  await tx.execute(
    sql`select privado.apagar_dados_titular_bloco(${pessoaId}::uuid, 'dinheiro', ${pedidoId}::uuid)`,
  )
}
