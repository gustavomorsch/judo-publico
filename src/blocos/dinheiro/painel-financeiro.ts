import { sql } from 'drizzle-orm'
import { calcularPercentualInteiro } from '../../lib/indicadores.ts'
import type {
  DespesaCategoriaPainelDto,
  ResumoMesPainelFinanceiroDto,
} from '../../lib/painel-financeiro.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

export interface JanelaMesPainel {
  periodo: string
  inicio: string
  fim: string
  proximoMes: string
}

export interface ResultadoPainelFinanceiroBanco {
  atual: ResumoMesPainelFinanceiroDto
  anterior: ResumoMesPainelFinanceiroDto
  despesasPorCategoria: DespesaCategoriaPainelDto[]
}

const LIMITE_CATEGORIAS_PAINEL = 500

async function obterResumoMesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  janela: JanelaMesPainel,
  fuso: string,
  hojeLocal: string,
): Promise<ResumoMesPainelFinanceiroDto> {
  const resultado = await tx.execute<{
    recebimentos_centavos: string
    lancamentos_receita_centavos: string
    pagamentos_contas_centavos: string
    lancamentos_despesa_centavos: string
    cobrancas_em_aberto_centavos: string
    qtd_cobrancas_em_aberto: number
    cobrancas_em_atraso_centavos: string
    qtd_cobrancas_em_atraso: number
    cobrancas_a_vencer_centavos: string
    qtd_cobrancas_a_vencer: number
    contas_abertas_centavos: string
    qtd_contas_abertas: number
  }>(sql`
    with
      rec_mes as (
        select coalesce(sum(r.valor_centavos), 0)::bigint as total
        from public.recebimentos r
        where r.espaco_id = ${espacoId}::uuid
          and r.desfeito_em is null
          and r.recebido_em >= (${janela.inicio}::timestamp at time zone ${fuso})
          and r.recebido_em < (${janela.proximoMes}::timestamp at time zone ${fuso})
      ),
      lanc_mes as (
        select
          coalesce(sum(l.valor_centavos) filter (where l.tipo = 'receita'), 0)::bigint as receitas,
          coalesce(sum(l.valor_centavos) filter (where l.tipo = 'despesa'), 0)::bigint as despesas
        from public.lancamentos l
        where l.espaco_id = ${espacoId}::uuid
          and l.data >= ${janela.inicio}::date
          and l.data < ${janela.proximoMes}::date
      ),
      pag_mes as (
        select coalesce(sum(p.valor_centavos), 0)::bigint as total
        from public.pagamentos p
        where p.espaco_id = ${espacoId}::uuid
          and p.pago_em >= (${janela.inicio}::timestamp at time zone ${fuso})
          and p.pago_em < (${janela.proximoMes}::timestamp at time zone ${fuso})
      ),
      cobrancas_mes as (
        select c.id, c.vencimento, c.valor_total_centavos
        from public.cobrancas c
        where c.espaco_id = ${espacoId}::uuid
          and c.situacao in ('aberta', 'parcial')
          and c.vencimento >= ${janela.inicio}::date
          and c.vencimento < ${janela.proximoMes}::date
      ),
      recebidos_cobrancas as (
        select r.cobranca_id, coalesce(sum(r.valor_centavos), 0)::bigint as recebido
        from public.recebimentos r
        inner join cobrancas_mes cm on cm.id = r.cobranca_id
        where r.espaco_id = ${espacoId}::uuid
          and r.desfeito_em is null
        group by r.cobranca_id
      ),
      saldos_cobrancas as (
        select
          cm.vencimento,
          greatest(cm.valor_total_centavos - coalesce(rc.recebido, 0), 0)::bigint as saldo
        from cobrancas_mes cm
        left join recebidos_cobrancas rc on rc.cobranca_id = cm.id
        where cm.valor_total_centavos > coalesce(rc.recebido, 0)
      ),
      cobrancas_agg as (
        select
          coalesce(sum(saldo), 0)::bigint as em_aberto,
          count(*)::int as qtd_em_aberto,
          coalesce(sum(saldo) filter (where vencimento < ${hojeLocal}::date), 0)::bigint as em_atraso,
          count(*) filter (where vencimento < ${hojeLocal}::date)::int as qtd_em_atraso,
          coalesce(
            sum(saldo) filter (
              where vencimento >= greatest(${janela.inicio}::date, ${hojeLocal}::date)
                and vencimento <= ${janela.fim}::date
            ),
            0
          )::bigint as a_vencer,
          count(*) filter (
            where vencimento >= greatest(${janela.inicio}::date, ${hojeLocal}::date)
              and vencimento <= ${janela.fim}::date
          )::int as qtd_a_vencer
        from saldos_cobrancas
      ),
      contas_abertas as (
        select
          coalesce(sum(cp.valor_centavos), 0)::bigint as total,
          count(*)::int as qtd
        from public.contas_pagar cp
        where cp.espaco_id = ${espacoId}::uuid
          and cp.situacao = 'aberta'
          and cp.vencimento >= ${janela.inicio}::date
          and cp.vencimento <= ${janela.fim}::date
      )
    select
      rec_mes.total::text as recebimentos_centavos,
      lanc_mes.receitas::text as lancamentos_receita_centavos,
      pag_mes.total::text as pagamentos_contas_centavos,
      lanc_mes.despesas::text as lancamentos_despesa_centavos,
      cobrancas_agg.em_aberto::text as cobrancas_em_aberto_centavos,
      cobrancas_agg.qtd_em_aberto as qtd_cobrancas_em_aberto,
      cobrancas_agg.em_atraso::text as cobrancas_em_atraso_centavos,
      cobrancas_agg.qtd_em_atraso as qtd_cobrancas_em_atraso,
      cobrancas_agg.a_vencer::text as cobrancas_a_vencer_centavos,
      cobrancas_agg.qtd_a_vencer as qtd_cobrancas_a_vencer,
      contas_abertas.total::text as contas_abertas_centavos,
      contas_abertas.qtd as qtd_contas_abertas
    from rec_mes, lanc_mes, pag_mes, cobrancas_agg, contas_abertas
  `)

  const linha = resultado.rows[0]
  const recebimentosCentavos = Number(linha?.recebimentos_centavos ?? 0)
  const lancamentosReceitaCentavos = Number(linha?.lancamentos_receita_centavos ?? 0)
  const pagamentosContasCentavos = Number(linha?.pagamentos_contas_centavos ?? 0)
  const lancamentosDespesaCentavos = Number(linha?.lancamentos_despesa_centavos ?? 0)
  const entradasCentavos = recebimentosCentavos + lancamentosReceitaCentavos
  const saidasCentavos = pagamentosContasCentavos + lancamentosDespesaCentavos
  const resultadoCentavos = entradasCentavos - saidasCentavos

  const aReceberCentavos = Number(linha?.cobrancas_a_vencer_centavos ?? 0)
  const quantidadeCobrancasAVencer = Number(linha?.qtd_cobrancas_a_vencer ?? 0)
  const aPagarCentavos = Number(linha?.contas_abertas_centavos ?? 0)
  const quantidadeContasAPagar = Number(linha?.qtd_contas_abertas ?? 0)
  const saldoRestanteCentavos = aReceberCentavos - aPagarCentavos
  const fechamentoPrevistoCentavos = resultadoCentavos + saldoRestanteCentavos

  return {
    periodo: janela.periodo,
    inicio: janela.inicio,
    fim: janela.fim,
    entradasCentavos,
    recebimentosCentavos,
    lancamentosReceitaCentavos,
    saidasCentavos,
    pagamentosContasCentavos,
    lancamentosDespesaCentavos,
    resultadoCentavos,
    previstoFimMes: {
      aReceberCentavos,
      quantidadeCobrancasAVencer,
      aPagarCentavos,
      quantidadeContasAPagar,
      saldoRestanteCentavos,
      fechamentoPrevistoCentavos,
    },
    emAberto: {
      cobrancasCentavos: Number(linha?.cobrancas_em_aberto_centavos ?? 0),
      quantidadeCobrancas: Number(linha?.qtd_cobrancas_em_aberto ?? 0),
      emAtrasoCentavos: Number(linha?.cobrancas_em_atraso_centavos ?? 0),
      quantidadeEmAtraso: Number(linha?.qtd_cobrancas_em_atraso ?? 0),
    },
  }
}

async function obterDespesasPorCategoriaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  atual: JanelaMesPainel,
  anterior: JanelaMesPainel,
  fuso: string,
  totalSaidasAtualCentavos: number,
): Promise<DespesaCategoriaPainelDto[]> {
  const resultado = await tx.execute<{
    categoria_id: string
    categoria_nome: string
    valor_centavos: string
    valor_mes_anterior_centavos: string
  }>(sql`
    with
      despesas_atual as (
        select cp.categoria_id, p.valor_centavos::bigint as valor
        from public.pagamentos p
        inner join public.contas_pagar cp
          on cp.espaco_id = p.espaco_id
         and cp.id = p.conta_id
        where p.espaco_id = ${espacoId}::uuid
          and p.pago_em >= (${atual.inicio}::timestamp at time zone ${fuso})
          and p.pago_em < (${atual.proximoMes}::timestamp at time zone ${fuso})
        union all
        select l.categoria_id, l.valor_centavos::bigint as valor
        from public.lancamentos l
        where l.espaco_id = ${espacoId}::uuid
          and l.tipo = 'despesa'
          and l.data >= ${atual.inicio}::date
          and l.data < ${atual.proximoMes}::date
      ),
      despesas_anterior as (
        select cp.categoria_id, p.valor_centavos::bigint as valor
        from public.pagamentos p
        inner join public.contas_pagar cp
          on cp.espaco_id = p.espaco_id
         and cp.id = p.conta_id
        where p.espaco_id = ${espacoId}::uuid
          and p.pago_em >= (${anterior.inicio}::timestamp at time zone ${fuso})
          and p.pago_em < (${anterior.proximoMes}::timestamp at time zone ${fuso})
        union all
        select l.categoria_id, l.valor_centavos::bigint as valor
        from public.lancamentos l
        where l.espaco_id = ${espacoId}::uuid
          and l.tipo = 'despesa'
          and l.data >= ${anterior.inicio}::date
          and l.data < ${anterior.proximoMes}::date
      ),
      agg_atual as (
        select categoria_id, sum(valor)::bigint as valor_centavos
        from despesas_atual
        group by categoria_id
        having sum(valor) > 0
      ),
      agg_anterior as (
        select categoria_id, sum(valor)::bigint as valor_centavos
        from despesas_anterior
        group by categoria_id
      )
    select
      a.categoria_id,
      c.nome as categoria_nome,
      a.valor_centavos::text as valor_centavos,
      coalesce(ant.valor_centavos, 0)::text as valor_mes_anterior_centavos
    from agg_atual a
    inner join public.categorias c
      on c.espaco_id = ${espacoId}::uuid
     and c.id = a.categoria_id
    left join agg_anterior ant
      on ant.categoria_id = a.categoria_id
    order by a.valor_centavos desc, c.nome asc, a.categoria_id asc
    limit ${LIMITE_CATEGORIAS_PAINEL}
  `)

  return resultado.rows.map((linha) => {
    const valorCentavos = Number(linha.valor_centavos)
    return {
      categoriaId: linha.categoria_id,
      categoriaNome: linha.categoria_nome,
      valorCentavos,
      percentual: calcularPercentualInteiro(valorCentavos, totalSaidasAtualCentavos) ?? 0,
      valorMesAnteriorCentavos: Number(linha.valor_mes_anterior_centavos),
    }
  })
}

export async function obterPainelFinanceiroNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    atual: JanelaMesPainel
    anterior: JanelaMesPainel
    fuso: string
    hojeLocal: string
  },
): Promise<ResultadoPainelFinanceiroBanco> {
  const atual = await obterResumoMesNoBanco(tx, espacoId, opcoes.atual, opcoes.fuso, opcoes.hojeLocal)
  const anterior = await obterResumoMesNoBanco(tx, espacoId, opcoes.anterior, opcoes.fuso, opcoes.hojeLocal)
  const despesasPorCategoria = await obterDespesasPorCategoriaNoBanco(
    tx,
    espacoId,
    opcoes.atual,
    opcoes.anterior,
    opcoes.fuso,
    atual.saidasCentavos,
  )

  return {
    atual,
    anterior,
    despesasPorCategoria,
  }
}
