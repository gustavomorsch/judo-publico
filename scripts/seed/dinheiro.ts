import { sql } from 'drizzle-orm'
import {
  contasPagar,
  pagamentos,
  categoriasDoPacote,
  categorias,
  lancamentos,
  acordos,
  assinaturas,
  cobrancaItens,
  cobrancas,
  descontos,
  ofertas,
  pausas,
  precosOferta,
  recebimentos,
  regrasPeriodo,
} from '../../src/blocos/dinheiro/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/artes-marciais/index.ts'
import { adicionarMesesIso, obterDiaIsoNoFuso } from '../../src/lib/dinheiro.ts'
import { DEMO_IDS, type SeedBloco } from './tipos.ts'

// Planos e preços de demonstração nos dois espaços (DIN.1).
// No espaço A: mensal com reajuste futuro calculado a partir da data em que o seed roda, pacote de créditos e taxa avulsa.
// No espaço B: plano mensal da filial para validação do isolamento entre espaços.
export const seedDinheiro: SeedBloco = {
  nome: 'dinheiro',

  async semear(db, { agora }) {
    for (const [indice, espacoId, criadoPor] of [[0, DEMO_IDS.espacoA, DEMO_IDS.donoA], [1, DEMO_IDS.espacoB, DEMO_IDS.donoB]] as const) {
      const linhas = categoriasDoPacote(PACOTE_ARTES_MARCIAIS).map((c, i) => ({
        id: `019a0000-0000-7000-8000-${String(1900 + indice * 100 + i).padStart(12, '0')}`,
        espacoId, nome: c.nome, tipo: c.tipo, chavePacote: c.chave,
      }))
      await db.insert(categorias).values(linhas).onConflictDoNothing()
      const hoje = obterDiaIsoNoFuso(agora, 'America/Sao_Paulo')
      const mes = hoje.slice(0, 7)
      const mesAnterior = adicionarMesesIso(mes, -1)
      const catMaterial = linhas.find((c) => c.chavePacote === 'material')!.id
      const catAluguel = linhas.find((c) => c.chavePacote === 'aluguel')!.id
      const catEquipe = linhas.find((c) => c.chavePacote === 'equipe')!.id
      const catProduto = linhas.find((c) => c.chavePacote === 'produto')!.id
      await db.insert(lancamentos).values([
        {
          id: indice === 0 ? DEMO_IDS.lancamentoA : DEMO_IDS.lancamentoB,
          espacoId, criadoPor, categoriaId: catMaterial,
          tipo: 'despesa', valorCentavos: 8000, data: hoje,
          descricao: 'Compra de material',
        },
        {
          id: indice === 0 ? DEMO_IDS.lancamentoReceitaAtualA : DEMO_IDS.lancamentoReceitaAtualB,
          espacoId, criadoPor, categoriaId: catProduto,
          tipo: 'receita', valorCentavos: 250000, data: `${mes}-02`,
          descricao: 'Venda de judogis',
        },
        {
          id: indice === 0 ? DEMO_IDS.lancamentoDespesaEquipeAtualA : DEMO_IDS.lancamentoDespesaEquipeAtualB,
          espacoId, criadoPor, categoriaId: catEquipe,
          tipo: 'despesa', valorCentavos: 60000, data: `${mes}-03`,
          descricao: 'Aulas extras',
        },
        {
          id: indice === 0 ? DEMO_IDS.lancamentoReceitaAnteriorA : DEMO_IDS.lancamentoReceitaAnteriorB,
          espacoId, criadoPor, categoriaId: catProduto,
          tipo: 'receita', valorCentavos: 220000, data: `${mesAnterior}-10`,
          descricao: 'Venda de judogis do mês anterior',
        },
        {
          id: indice === 0 ? DEMO_IDS.lancamentoDespesaAluguelAnteriorA : DEMO_IDS.lancamentoDespesaAluguelAnteriorB,
          espacoId, criadoPor, categoriaId: catAluguel,
          tipo: 'despesa', valorCentavos: 150000, data: `${mesAnterior}-05`,
          descricao: 'Aluguel do mês anterior',
        },
        {
          id: indice === 0 ? DEMO_IDS.lancamentoDespesaMaterialAnteriorA : DEMO_IDS.lancamentoDespesaMaterialAnteriorB,
          espacoId, criadoPor, categoriaId: catMaterial,
          tipo: 'despesa', valorCentavos: 20000, data: `${mesAnterior}-12`,
          descricao: 'Reposição de material',
        },
      ]).onConflictDoNothing()
      const contaId = `019a0000-0000-7000-8000-${String(2200 + indice * 10).padStart(12, '0')}`
      const pagaId = `019a0000-0000-7000-8000-${String(2201 + indice * 10).padStart(12, '0')}`
      const baseConta = { espacoId, categoriaId: catAluguel, valorCentavos: 150000, competencia: `${mes}-01`, vencimento: `${mes}-05`, favorecidoTexto: 'Locador da sede' }
      await db.insert(contasPagar).values([
        { ...baseConta, id: contaId, descricao: 'Aluguel da sede', recorrente: true },
        { ...baseConta, id: pagaId, descricao: 'Conta paga de demonstração', situacao: 'paga' },
      ]).onConflictDoNothing()
      await db.insert(pagamentos).values({ id: `019a0000-0000-7000-8000-${String(2202 + indice * 10).padStart(12, '0')}`, espacoId, contaId: pagaId, pagoEm: agora, valorCentavos: 150000, forma: 'pix' }).onConflictDoNothing()
    }

    const datas = await db.execute<{ inicio: string; futuro: string }>(sql`
      select
        to_char((${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date - 30, 'YYYY-MM-DD') as inicio,
        to_char((${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date + 60, 'YYYY-MM-DD') as futuro
    `)
    const { inicio, futuro } = datas.rows[0]!

    await db
      .insert(ofertas)
      .values([
        {
          id: DEMO_IDS.ofertaMensalSedeA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Mensal Sede',
          tipo: 'recorrente',
          periodicidade: 'mensal',
          creditos: null,
          validadeDias: null,
          localId: DEMO_IDS.localA,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
        },
        {
          id: DEMO_IDS.ofertaAnualSedeA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Anual Sede',
          tipo: 'recorrente',
          periodicidade: 'anual',
          creditos: null,
          validadeDias: null,
          localId: DEMO_IDS.localA,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
        },
        {
          id: DEMO_IDS.ofertaCreditosA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Pacote 10 aulas',
          tipo: 'creditos',
          periodicidade: null,
          creditos: 10,
          validadeDias: 90,
          localId: null,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
        },
        {
          id: DEMO_IDS.ofertaAvulsaA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Taxa de exame',
          tipo: 'avulsa',
          periodicidade: null,
          creditos: null,
          validadeDias: null,
          localId: null,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
        },
        {
          id: DEMO_IDS.ofertaMensalB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Mensal Filial',
          tipo: 'recorrente',
          periodicidade: 'mensal',
          creditos: null,
          validadeDias: null,
          localId: DEMO_IDS.localB,
          idadeMin: null,
          idadeMax: null,
          ativa: true,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(precosOferta)
      .values([
        {
          id: DEMO_IDS.precoMensalSedeA1,
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          valorCentavos: 18000,
          valeDesde: inicio,
        },
        {
          id: DEMO_IDS.precoMensalSedeA2,
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          valorCentavos: 20000,
          valeDesde: futuro,
        },
        {
          id: DEMO_IDS.precoAnualSedeA1,
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaAnualSedeA,
          valorCentavos: 180000,
          valeDesde: inicio,
        },
        {
          id: DEMO_IDS.precoCreditosA1,
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaCreditosA,
          valorCentavos: 32000,
          valeDesde: inicio,
        },
        {
          id: DEMO_IDS.precoAvulsaA1,
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaAvulsaA,
          valorCentavos: 12000,
          valeDesde: inicio,
        },
        {
          id: DEMO_IDS.precoMensalB1,
          espacoId: DEMO_IDS.espacoB,
          ofertaId: DEMO_IDS.ofertaMensalB,
          valorCentavos: 16000,
          valeDesde: inicio,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(descontos)
      .values([
        {
          id: DEMO_IDS.descontoIrmaoA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Irmão 10%',
          tipo: 'percentual',
          valor: 1000,
          motivo: 'irmao',
          ativo: true,
        },
        {
          id: DEMO_IDS.descontoFilialB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Irmão Filial 10%',
          tipo: 'percentual',
          valor: 1000,
          motivo: 'irmao',
          ativo: true,
        },
      ])
      .onConflictDoNothing()
  },

  async semearDepois(db, { agora }) {
    const datas = await db.execute<{
      inicio: string
      competencia_atual: string
      competencia_anterior: string
      competencia_proximo: string
      competencia_dois_meses: string
      vencimento_pago: string
      vencimento_parcial: string
      vencimento_atraso: string
      vencimento_cancelada: string
      vencimento_lembrete_antes: string
      vencimento_lembrete_depois: string
      vencimento_atraso_antigo_original: string
      vencimento_atraso_antigo: string
      vencimento_parcelada_original: string
      vencimento_parcela_1: string
      vencimento_parcela_2: string
      vencimento_avulsa: string
      julho_inicio: string
      julho_fim: string
      pausa_inicio: string
      pausa_fim: string
    }>(sql`
      with base as (
        select
          (${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date as hoje,
          date_trunc('month', (${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date)::date as inicio_mes,
          (date_trunc('month', (${agora.toISOString()}::timestamptz at time zone 'America/Sao_Paulo')::date) + interval '1 month' - interval '1 day')::date as fim_mes
      ),
      julho as (
        select
          case
            when extract(month from hoje) <= 7 then extract(year from hoje)::int
            else extract(year from hoje)::int + 1
          end as ano_julho
        from base
      )
      select
        to_char(hoje - 30, 'YYYY-MM-DD') as inicio,
        to_char(inicio_mes, 'YYYY-MM-DD') as competencia_atual,
        to_char((inicio_mes - interval '1 month')::date, 'YYYY-MM-DD') as competencia_anterior,
        to_char((inicio_mes + interval '1 month')::date, 'YYYY-MM-DD') as competencia_proximo,
        to_char((inicio_mes - interval '2 months')::date, 'YYYY-MM-DD') as competencia_dois_meses,
        to_char(greatest(inicio_mes, hoje - 20), 'YYYY-MM-DD') as vencimento_pago,
        to_char(least(fim_mes, hoje + 5), 'YYYY-MM-DD') as vencimento_parcial,
        to_char(greatest(inicio_mes, hoje - 9), 'YYYY-MM-DD') as vencimento_atraso,
        to_char(greatest(inicio_mes, hoje - 15), 'YYYY-MM-DD') as vencimento_cancelada,
        to_char(hoje + 3, 'YYYY-MM-DD') as vencimento_lembrete_antes,
        to_char(hoje - 1, 'YYYY-MM-DD') as vencimento_lembrete_depois,
        to_char((inicio_mes - interval '25 days')::date, 'YYYY-MM-DD') as vencimento_atraso_antigo_original,
        to_char((inicio_mes - interval '12 days')::date, 'YYYY-MM-DD') as vencimento_atraso_antigo,
        to_char((inicio_mes - interval '18 days')::date, 'YYYY-MM-DD') as vencimento_parcelada_original,
        to_char((inicio_mes + interval '1 month' + interval '9 days')::date, 'YYYY-MM-DD') as vencimento_parcela_1,
        to_char((inicio_mes + interval '2 months' + interval '9 days')::date, 'YYYY-MM-DD') as vencimento_parcela_2,
        to_char((inicio_mes + interval '1 month' + interval '14 days')::date, 'YYYY-MM-DD') as vencimento_avulsa,
        to_char(make_date(julho.ano_julho, 7, 1), 'YYYY-MM-DD') as julho_inicio,
        to_char(make_date(julho.ano_julho, 7, 31), 'YYYY-MM-DD') as julho_fim,
        to_char((inicio_mes + interval '8 months')::date, 'YYYY-MM-DD') as pausa_inicio,
        to_char((inicio_mes + interval '9 months' - interval '1 day')::date, 'YYYY-MM-DD') as pausa_fim
      from base, julho
    `)
    const {
      inicio,
      competencia_atual: competenciaAtual,
      competencia_anterior: competenciaAnterior,
      competencia_proximo: competenciaProximo,
      competencia_dois_meses: competenciaDoisMeses,
      vencimento_pago: vencimentoPago,
      vencimento_parcial: vencimentoParcial,
      vencimento_atraso: vencimentoAtraso,
      vencimento_cancelada: vencimentoCancelada,
      vencimento_lembrete_antes: vencimentoLembreteAntes,
      vencimento_lembrete_depois: vencimentoLembreteDepois,
      vencimento_atraso_antigo_original: vencimentoAtrasoAntigoOriginal,
      vencimento_atraso_antigo: vencimentoAtrasoAntigo,
      vencimento_parcelada_original: vencimentoParceladaOriginal,
      vencimento_parcela_1: vencimentoParcela1,
      vencimento_parcela_2: vencimentoParcela2,
      vencimento_avulsa: vencimentoAvulsa,
      julho_inicio: julhoInicio,
      julho_fim: julhoFim,
      pausa_inicio: pausaInicio,
      pausa_fim: pausaFim,
    } = datas.rows[0]!

    // Assinaturas de demonstração nos dois espaços (DIN.4 e DIN.7):
    // Espaço A: dois irmãos (Gabriel e Davi) com a mesma responsável financeira (maeA = Clara Exemplo)
    // e mesmo dia de vencimento (dia 10) para demonstrar o agrupamento numa única cobrança na DIN.7:
    // Gabriel com Mensal Sede cheio (R$ 180,00), Davi com desconto de irmão 10% (R$ 162,00)
    // e Ana com o Colégio X como recebedor; Bento (vinculoA4) fica livre para o fluxo de demonstração.
    // Espaço B: Sofia com Mensal Filial (R$ 160,00) para o motor de isolamento.
    await db
      .insert(assinaturas)
      .values([
        {
          id: DEMO_IDS.assinaturaA1,
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoA1,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: null,
          valorCombinadoCentavos: 18000,
          pagadorId: DEMO_IDS.maeA,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: inicio,
          fimEm: null,
        },
        {
          id: DEMO_IDS.assinaturaA2,
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoA2,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: DEMO_IDS.descontoIrmaoA,
          valorCombinadoCentavos: 16200,
          pagadorId: DEMO_IDS.maeA,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: inicio,
          fimEm: null,
        },
        {
          id: DEMO_IDS.assinaturaA3,
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoA3,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: null,
          valorCombinadoCentavos: 18000,
          pagadorId: DEMO_IDS.carlaA,
          recebedor: 'organizacao',
          organizacaoRecebedoraId: DEMO_IDS.organizacaoColegioX,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: inicio,
          fimEm: null,
        },
        {
          id: DEMO_IDS.assinaturaB1,
          espacoId: DEMO_IDS.espacoB,
          vinculoId: DEMO_IDS.vinculoB1,
          ofertaId: DEMO_IDS.ofertaMensalB,
          descontoId: null,
          valorCombinadoCentavos: 16000,
          pagadorId: DEMO_IDS.pessoaB1,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: inicio,
          fimEm: null,
        },
      ])
      .onConflictDoNothing()

    // Cobranças e pagamentos de demonstração nos dois espaços (DIN.6 e DIN.8):
    // Espaço A: uma paga, uma parcial (R$ 100,00 de R$ 162,00), uma em atraso e uma cancelada (duplicada),
    // todas com vencimento garantido dentro do mês atual em qualquer dia do ano.
    // Espaço B: uma cobrança paga para cobertura do motor de isolamento nas três tabelas.
    const recebidoHa20Dias = new Date(agora.getTime() - 20 * 24 * 60 * 60 * 1000)
    const recebidoOntem = new Date(agora.getTime() - 24 * 60 * 60 * 1000)

    await db
      .insert(cobrancas)
      .values([
        {
          id: DEMO_IDS.cobrancaPagaA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.maeA,
          vencimento: vencimentoPago,
          valorTotalCentavos: 18000,
          situacao: 'paga',
          estadoProvedor: null,
          idExterno: 'demo-ext-paga-a',
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaParcialA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: vencimentoParcial,
          valorTotalCentavos: 16200,
          situacao: 'parcial',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaAtrasoA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: vencimentoAtraso,
          valorTotalCentavos: 12000,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaCanceladaA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.maeA,
          vencimento: vencimentoCancelada,
          valorTotalCentavos: 16200,
          situacao: 'cancelada',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: 'duplicada',
        },
        {
          id: DEMO_IDS.cobrancaPagaB,
          espacoId: DEMO_IDS.espacoB,
          pagadorId: DEMO_IDS.pessoaB1,
          vencimento: vencimentoPago,
          valorTotalCentavos: 16000,
          situacao: 'paga',
          estadoProvedor: null,
          idExterno: 'demo-ext-paga-b',
          linkPagamento: null,
          motivoCancelamento: null,
        },
        // DIN.9: cobrança vencida no mês anterior (R$ 324,00, sempre em atraso em qualquer dia do ano)
        // e parcelamento de demonstração (original cancelada por acordo + 2 parcelas nos próximos meses),
        // sem alterar o resumo do mês atual de /cobrancas.
        {
          id: DEMO_IDS.cobrancaAtrasoAntigoA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: vencimentoAtrasoAntigo,
          valorTotalCentavos: 32400,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaParceladaOriginalA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: vencimentoParceladaOriginal,
          valorTotalCentavos: 20000,
          situacao: 'cancelada',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: 'acordo',
        },
        {
          id: DEMO_IDS.cobrancaParcelaA1,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: vencimentoParcela1,
          valorTotalCentavos: 10000,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaParcelaA2,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: vencimentoParcela2,
          valorTotalCentavos: 10000,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        // DIN.10: cobrança avulsa "Judogi" (R$ 120,00 em aberto) no próximo mês,
        // sem alterar o resumo do mês atual de /cobrancas nem a lista de atrasos.
        {
          id: DEMO_IDS.cobrancaAvulsaA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: vencimentoAvulsa,
          valorTotalCentavos: 12000,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        // DIN.15: cobranças da Carla calculadas a partir do dia para os lembretes do WhatsApp:
        // vence em 3 dias (com link de pagamento), vencida há 1 dia (aberta) e vencida há 1 dia (já paga).
        {
          id: DEMO_IDS.cobrancaLembreteAntesA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: vencimentoLembreteAntes,
          valorTotalCentavos: 18000,
          situacao: 'aberta',
          estadoProvedor: 'criada',
          idExterno: 'falso_cob_demo_carla_antes',
          linkPagamento: 'https://pag.exemplo.invalid/cobranca-carla-antes',
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaLembreteDepoisA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: vencimentoLembreteDepois,
          valorTotalCentavos: 15000,
          situacao: 'aberta',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
        {
          id: DEMO_IDS.cobrancaLembretePagaCarlaA,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: vencimentoLembreteDepois,
          valorTotalCentavos: 13000,
          situacao: 'paga',
          estadoProvedor: null,
          idExterno: null,
          linkPagamento: null,
          motivoCancelamento: null,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(cobrancaItens)
      .values([
        {
          id: DEMO_IDS.cobrancaItemPagaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaPagaA,
          assinaturaId: DEMO_IDS.assinaturaA1,
          tipo: 'regular',
          descricao: 'Mensal Sede',
          competencia: competenciaAnterior,
          motivoAjuste: null,
          valorCentavos: 18000,
        },
        {
          id: DEMO_IDS.cobrancaItemParcialA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParcialA,
          assinaturaId: null,
          tipo: 'regular',
          descricao: 'Plano recorrente com desconto',
          competencia: competenciaAtual,
          motivoAjuste: null,
          valorCentavos: 16200,
        },
        {
          id: DEMO_IDS.cobrancaItemAtrasoA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaAtrasoA,
          assinaturaId: null,
          tipo: 'regular',
          descricao: 'Taxa de exame',
          competencia: competenciaAtual,
          motivoAjuste: null,
          valorCentavos: 12000,
        },
        {
          id: DEMO_IDS.cobrancaItemCanceladaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaCanceladaA,
          assinaturaId: DEMO_IDS.assinaturaA2,
          tipo: 'regular',
          descricao: 'Mensal Sede (duplicada)',
          competencia: competenciaAnterior,
          motivoAjuste: null,
          valorCentavos: 16200,
        },
        {
          id: DEMO_IDS.cobrancaItemPagaB,
          espacoId: DEMO_IDS.espacoB,
          cobrancaId: DEMO_IDS.cobrancaPagaB,
          assinaturaId: DEMO_IDS.assinaturaB1,
          tipo: 'regular',
          descricao: 'Mensal Filial',
          competencia: competenciaAnterior,
          motivoAjuste: null,
          valorCentavos: 16000,
        },
        {
          id: DEMO_IDS.cobrancaItemAtrasoAntigoA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaAtrasoAntigoA,
          assinaturaId: null,
          tipo: 'regular',
          descricao: 'Plano recorrente em atraso',
          competencia: competenciaDoisMeses,
          motivoAjuste: null,
          valorCentavos: 32400,
        },
        {
          id: DEMO_IDS.cobrancaItemParceladaOriginalA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParceladaOriginalA,
          assinaturaId: null,
          tipo: 'regular',
          descricao: 'Plano recorrente parcelado',
          competencia: competenciaDoisMeses,
          motivoAjuste: null,
          valorCentavos: 20000,
        },
        {
          id: DEMO_IDS.cobrancaItemParcelaA1,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParcelaA1,
          assinaturaId: null,
          tipo: 'parcela',
          descricao: 'Parcela 1/2 de acordo',
          competencia: null,
          motivoAjuste: null,
          valorCentavos: 10000,
        },
        {
          id: DEMO_IDS.cobrancaItemParcelaA2,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParcelaA2,
          assinaturaId: null,
          tipo: 'parcela',
          descricao: 'Parcela 2/2 de acordo',
          competencia: null,
          motivoAjuste: null,
          valorCentavos: 10000,
        },
        {
          id: DEMO_IDS.cobrancaItemAvulsaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaAvulsaA,
          assinaturaId: null,
          tipo: 'avulsa',
          descricao: 'Judogi',
          competencia: null,
          motivoAjuste: null,
          ofertaId: null,
          referenciaTipo: null,
          referenciaId: null,
          valorCentavos: 12000,
        },
        {
          id: DEMO_IDS.cobrancaItemLembreteAntesA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaLembreteAntesA,
          assinaturaId: DEMO_IDS.assinaturaA3,
          tipo: 'regular',
          descricao: 'Mensal Sede',
          competencia: competenciaProximo,
          motivoAjuste: null,
          valorCentavos: 18000,
        },
        {
          id: DEMO_IDS.cobrancaItemLembreteDepoisA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaLembreteDepoisA,
          assinaturaId: DEMO_IDS.assinaturaA3,
          tipo: 'regular',
          descricao: 'Mensal Sede',
          competencia: competenciaAtual,
          motivoAjuste: null,
          valorCentavos: 15000,
        },
        {
          id: DEMO_IDS.cobrancaItemLembretePagaCarlaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaLembretePagaCarlaA,
          assinaturaId: DEMO_IDS.assinaturaA3,
          tipo: 'regular',
          descricao: 'Mensal Sede',
          competencia: competenciaAnterior,
          motivoAjuste: null,
          valorCentavos: 13000,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(recebimentos)
      .values([
        {
          id: DEMO_IDS.recebimentoPagaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaPagaA,
          recebidoEm: recebidoHa20Dias,
          valorCentavos: 18000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
          criadoEm: recebidoHa20Dias,
        },
        {
          id: DEMO_IDS.recebimentoParcialA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParcialA,
          recebidoEm: recebidoOntem,
          valorCentavos: 10000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
          criadoEm: recebidoOntem,
        },
        {
          id: DEMO_IDS.recebimentoPagaB,
          espacoId: DEMO_IDS.espacoB,
          cobrancaId: DEMO_IDS.cobrancaPagaB,
          recebidoEm: recebidoHa20Dias,
          valorCentavos: 16000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoB,
          criadoEm: recebidoHa20Dias,
        },
        {
          id: DEMO_IDS.recebimentoLembretePagaCarlaA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaLembretePagaCarlaA,
          recebidoEm: recebidoOntem,
          valorCentavos: 13000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
          criadoEm: recebidoOntem,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(acordos)
      .values([
        {
          id: DEMO_IDS.acordoNovaDataA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaAtrasoAntigoA,
          pagadorId: DEMO_IDS.pessoaA2,
          tipo: 'nova_data',
          detalhes: {
            vencimentoOriginal: vencimentoAtrasoAntigoOriginal,
            vencimentoNovo: vencimentoAtrasoAntigo,
          },
          criadoPor: DEMO_IDS.donoA,
          criadoEm: recebidoHa20Dias,
        },
        {
          id: DEMO_IDS.acordoParcelamentoA,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaParceladaOriginalA,
          pagadorId: DEMO_IDS.pessoaA2,
          tipo: 'parcelamento',
          detalhes: {
            cobrancaOriginalId: DEMO_IDS.cobrancaParceladaOriginalA,
            valorOriginalCentavos: 20000,
            quantidadeParcelas: 2,
            parcelas: [
              {
                cobrancaId: DEMO_IDS.cobrancaParcelaA1,
                numero: 1,
                vencimento: vencimentoParcela1,
                valorCentavos: 10000,
              },
              {
                cobrancaId: DEMO_IDS.cobrancaParcelaA2,
                numero: 2,
                vencimento: vencimentoParcela2,
                valorCentavos: 10000,
              },
            ],
          },
          criadoPor: DEMO_IDS.donoA,
          criadoEm: recebidoOntem,
        },
        {
          id: DEMO_IDS.acordoNovaDataB,
          espacoId: DEMO_IDS.espacoB,
          cobrancaId: DEMO_IDS.cobrancaPagaB,
          pagadorId: DEMO_IDS.pessoaB1,
          tipo: 'nova_data',
          detalhes: {
            vencimentoOriginal: vencimentoAtrasoAntigoOriginal,
            vencimentoNovo: vencimentoPago,
          },
          criadoPor: DEMO_IDS.donoB,
          criadoEm: recebidoHa20Dias,
        },
      ])
      .onConflictDoNothing()

    // DIN.11: regras de período e pausas individuais de demonstração nos dois espaços.
    // Datas futuras calculadas a partir da data do seed para não interferir nas cobranças do mês atual.
    await db
      .insert(regrasPeriodo)
      .values([
        {
          id: DEMO_IDS.regraFeriasJulhoA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Férias de julho',
          inicio: julhoInicio,
          fim: julhoFim,
          regra: 'desconto',
          percentual: 50,
          localId: null,
          ativa: true,
        },
        {
          id: DEMO_IDS.regraColegioXA,
          espacoId: DEMO_IDS.espacoA,
          nome: 'Recesso Colégio X',
          inicio: julhoInicio,
          fim: julhoFim,
          regra: 'normal',
          percentual: null,
          localId: DEMO_IDS.localColegioX,
          ativa: true,
        },
        {
          id: DEMO_IDS.regraFeriasJulhoB,
          espacoId: DEMO_IDS.espacoB,
          nome: 'Férias de julho Filial',
          inicio: julhoInicio,
          fim: julhoFim,
          regra: 'desconto',
          percentual: 50,
          localId: null,
          ativa: true,
        },
      ])
      .onConflictDoNothing()

    await db
      .insert(pausas)
      .values([
        {
          id: DEMO_IDS.pausaA1,
          espacoId: DEMO_IDS.espacoA,
          assinaturaId: DEMO_IDS.assinaturaA2,
          inicio: pausaInicio,
          fim: pausaFim,
          motivo: 'viagem',
          ativa: true,
        },
        {
          id: DEMO_IDS.pausaB1,
          espacoId: DEMO_IDS.espacoB,
          assinaturaId: DEMO_IDS.assinaturaB1,
          inicio: pausaInicio,
          fim: pausaFim,
          motivo: 'viagem',
          ativa: true,
        },
      ])
      .onConflictDoNothing()
  },
}
