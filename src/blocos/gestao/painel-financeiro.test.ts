import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  formatarComparacaoMesAnterior,
  formatarResumoCaixaPainel,
  type RespostaPainelFinanceiroDto,
} from '../../lib/painel-financeiro.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  acordos,
  assinaturas,
  categorias,
  cobrancaItens,
  cobrancas,
  contasPagar,
  lancamentos,
  pagamentos,
  pausas,
  recebimentos,
} from '../dinheiro/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { obterPainelFinanceiro } from './index.ts'

const AGORA_SEMENTE = new Date('2026-06-15T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const MEMBRO_AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const MEMBRO_AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function limparMovimentosFinanceiros(banco: BancoTeste, espacoId: string) {
  await banco.db.transaction(async (tx) => {
    await tx.delete(pagamentos).where(eq(pagamentos.espacoId, espacoId))
    await tx.delete(contasPagar).where(eq(contasPagar.espacoId, espacoId))
    await tx.delete(lancamentos).where(eq(lancamentos.espacoId, espacoId))
    await tx.delete(acordos).where(eq(acordos.espacoId, espacoId))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, espacoId))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, espacoId))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, espacoId))
    await tx.delete(pausas).where(eq(pausas.espacoId, espacoId))
    await tx.delete(assinaturas).where(eq(assinaturas.espacoId, espacoId))
  })
}

async function prepararAppHttp(banco: BancoTeste, agoraFixo: Date) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_teste',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_ges2' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })
    if (espacoId) {
      const escolher = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(escolher.status).toBe(200)
      const setEspaco = escolher.headers.get('set-cookie')
      if (setEspaco) cookie = `${cookie}; ${setEspaco.split(';')[0]}`
    }
    return cookie
  }

  return { app, env, autenticar }
}

describe('GES.2: painel financeiro (serviço, SQL agregado, caixa e segurança)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    await banco?.fechar()
    banco = undefined
  })

  it('CA1, CA2, CA3 e CA4: calcula caixa exato (Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00), previsão até o fim do mês, despesas por categoria e comparação com outubro', async () => {
    banco = await prepararBanco()
    const agoraNovembro = new Date('2026-11-15T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraNovembro })
    await limparMovimentosFinanceiros(banco, DEMO_IDS.espacoA)

    const listaCats = await banco.db
      .select()
      .from(categorias)
      .where(eq(categorias.espacoId, DEMO_IDS.espacoA))
    const catPorChave = (chave: string) => {
      const encontrada = listaCats.find((c) => c.chavePacote === chave)
      if (!encontrada) throw new Error(`Categoria ausente: ${chave}`)
      return encontrada.id
    }

    // 1. Cobranças de novembro:
    // - Cobrança paga em novembro (vencimento era outubro -> PR-07 caixa conta em novembro!): R$ 5.000,00
    // - Cobrança paga com recebimento desfeito: R$ 900,00 (NÃO deve contar)
    // - Cobrança parcial com vencimento em 20/11 (a vencer até o fim do mês): total R$ 500,00, recebido R$ 120,00 em 30/11 23:00 SP (01/12 02:00 UTC -> conta em novembro!) -> saldo a vencer R$ 380,00
    // - Cobrança aberta vencida em 10/11 (atrasada): R$ 400,00 (entra em Em aberto e Em atraso, NÃO em a vencer)
    // - Cobrança aberta com vencimento em 25/11 (a vencer): R$ 300,00
    // - Cobrança cancelada em novembro: R$ 700,00 (ignorada)
    // - Cobrança paga em outubro: R$ 4.000,00
    const cobPagaNov = gerarId()
    const cobDesfeita = gerarId()
    const cobParcialAVencer = gerarId()
    const cobVencidaNov = gerarId()
    const cobAbertaAVencer = gerarId()
    const cobCancelada = gerarId()
    const cobPagaOut = gerarId()

    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values([
        {
          id: cobPagaNov,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-10-25',
          valorTotalCentavos: 500000,
          situacao: 'paga',
        },
        {
          id: cobDesfeita,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-11-05',
          valorTotalCentavos: 90000,
          situacao: 'aberta',
        },
        {
          id: cobParcialAVencer,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: '2026-11-20',
          valorTotalCentavos: 50000,
          situacao: 'parcial',
        },
        {
          id: cobVencidaNov,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.carlaA,
          vencimento: '2026-11-10',
          valorTotalCentavos: 40000,
          situacao: 'aberta',
        },
        {
          id: cobAbertaAVencer,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: '2026-11-25',
          valorTotalCentavos: 30000,
          situacao: 'aberta',
        },
        {
          id: cobCancelada,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.pessoaA2,
          vencimento: '2026-11-28',
          valorTotalCentavos: 70000,
          situacao: 'cancelada',
          motivoCancelamento: 'duplicada',
        },
        {
          id: cobPagaOut,
          espacoId: DEMO_IDS.espacoA,
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-10-10',
          valorTotalCentavos: 400000,
          situacao: 'paga',
        },
      ])

      await tx.insert(cobrancaItens).values([
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobPagaNov, tipo: 'regular', descricao: 'Item 1', competencia: '2026-10-01', valorCentavos: 500000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobDesfeita, tipo: 'regular', descricao: 'Item 2', competencia: '2026-11-01', valorCentavos: 90000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobParcialAVencer, tipo: 'regular', descricao: 'Item 3', competencia: '2026-11-01', valorCentavos: 50000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobVencidaNov, tipo: 'regular', descricao: 'Item 4', competencia: '2026-11-01', valorCentavos: 40000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobAbertaAVencer, tipo: 'regular', descricao: 'Item 5', competencia: '2026-11-01', valorCentavos: 30000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobCancelada, tipo: 'regular', descricao: 'Item 6', competencia: '2026-11-01', valorCentavos: 70000 },
        { espacoId: DEMO_IDS.espacoA, cobrancaId: cobPagaOut, tipo: 'regular', descricao: 'Item 7', competencia: '2026-10-01', valorCentavos: 400000 },
      ])

      await tx.insert(recebimentos).values([
        {
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobPagaNov,
          recebidoEm: new Date('2026-11-02T14:00:00.000Z'),
          valorCentavos: 500000,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
        },
        {
          // 01/12 02:00 UTC = 30/11 23:00 em America/Sao_Paulo -> entra em novembro!
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobParcialAVencer,
          recebidoEm: new Date('2026-12-01T02:00:00.000Z'),
          valorCentavos: 12000,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
        },
        {
          // Desfeito: não deve contar nas entradas.
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobDesfeita,
          recebidoEm: new Date('2026-11-06T12:00:00.000Z'),
          valorCentavos: 90000,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
          desfeitoEm: new Date('2026-11-06T13:00:00.000Z'),
          desfeitoPor: DEMO_IDS.donoA,
        },
        {
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobPagaOut,
          recebidoEm: new Date('2026-10-12T15:00:00.000Z'),
          valorCentavos: 400000,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
        },
      ])

      // 2. Lançamentos avulsos:
      // Novembro receita: R$ 1.000,00 -> Total entradas Nov = 5.000 + 120 + 1.000 = R$ 6.120,00 (612000)
      // Novembro despesa: Material R$ 500,00 + Equipe R$ 700,00 (120000)
      // Outubro receita: R$ 400,00 -> Total entradas Out = 4.000 + 400 = R$ 4.400,00 (440000)
      // Outubro despesa: Aluguel R$ 1.800,00 + Material R$ 200,00 -> Total saídas Out = R$ 2.000,00 -> Resultado Out = R$ 2.400,00!
      await tx.insert(lancamentos).values([
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('produto'),
          tipo: 'receita',
          valorCentavos: 100000,
          data: '2026-11-08',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('equipe'),
          tipo: 'despesa',
          valorCentavos: 70000,
          data: '2026-11-10',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('material'),
          tipo: 'despesa',
          valorCentavos: 50000,
          data: '2026-11-12',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('produto'),
          tipo: 'receita',
          valorCentavos: 40000,
          data: '2026-10-15',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('aluguel'),
          tipo: 'despesa',
          valorCentavos: 180000,
          data: '2026-10-05',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          criadoPor: DEMO_IDS.donoA,
          categoriaId: catPorChave('material'),
          tipo: 'despesa',
          valorCentavos: 20000,
          data: '2026-10-20',
        },
      ])

      // 3. Contas a pagar e pagamentos:
      // - Conta paga em novembro (Aluguel R$ 2.000,00, vencimento era outubro -> PR-07 conta em novembro!):
      //   Total saídas Nov = 2.000 + 700 + 500 = R$ 3.200,00 (320000) -> Resultado Nov = 6.120 - 3.200 = R$ 2.920,00!
      // - Contas abertas em novembro: Aluguel aberto R$ 600,00 (vencimento 05/11) + Federação aberta R$ 250,00 (vencimento 28/11) -> total a pagar = R$ 850,00
      // - Conta aberta em dezembro: R$ 999,00 (NÃO entra em novembro)
      const contaPagaNov = gerarId()
      await tx.insert(contasPagar).values([
        {
          id: contaPagaNov,
          espacoId: DEMO_IDS.espacoA,
          favorecidoTexto: 'Locador',
          categoriaId: catPorChave('aluguel'),
          valorCentavos: 200000,
          vencimento: '2026-10-28',
          competencia: '2026-10-01',
          situacao: 'paga',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          favorecidoTexto: 'Locador',
          categoriaId: catPorChave('aluguel'),
          valorCentavos: 60000,
          vencimento: '2026-11-05',
          competencia: '2026-11-01',
          situacao: 'aberta',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          favorecidoTexto: 'Entidade',
          categoriaId: catPorChave('federacao'),
          valorCentavos: 25000,
          vencimento: '2026-11-28',
          competencia: '2026-11-01',
          situacao: 'aberta',
        },
        {
          espacoId: DEMO_IDS.espacoA,
          favorecidoTexto: 'Locador',
          categoriaId: catPorChave('aluguel'),
          valorCentavos: 99900,
          vencimento: '2026-12-05',
          competencia: '2026-12-01',
          situacao: 'aberta',
        },
      ])

      await tx.insert(pagamentos).values({
        espacoId: DEMO_IDS.espacoA,
        contaId: contaPagaNov,
        pagoEm: new Date('2026-11-03T18:00:00.000Z'),
        valorCentavos: 200000,
        forma: 'pix',
      })
    })

    const resultado = await obterPainelFinanceiro(criarExecutorLeitura(banco), DONO_A, {
      periodo: '2026-11',
      agora: () => agoraNovembro,
    })

    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return
    const dados = resultado.dados

    // CA1: Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00
    expect(dados.atual.entradasCentavos).toBe(612000)
    expect(dados.atual.recebimentosCentavos).toBe(512000)
    expect(dados.atual.lancamentosReceitaCentavos).toBe(100000)
    expect(dados.atual.saidasCentavos).toBe(320000)
    expect(dados.atual.pagamentosContasCentavos).toBe(200000)
    expect(dados.atual.lancamentosDespesaCentavos).toBe(120000)
    expect(dados.atual.resultadoCentavos).toBe(292000)
    expect(formatarResumoCaixaPainel(dados.atual)).toBe(
      'Entrou R$ 6.120,00 · Saiu R$ 3.200,00 · Resultado R$ 2.920,00',
    )

    // CA2: Previsto até o fim do mês (a vencer: 38000 + 30000 = 68000; contas abertas: 60000 + 25000 = 85000)
    expect(dados.atual.previstoFimMes).toEqual({
      aReceberCentavos: 68000,
      quantidadeCobrancasAVencer: 2,
      aPagarCentavos: 85000,
      quantidadeContasAPagar: 2,
      saldoRestanteCentavos: -17000,
      fechamentoPrevistoCentavos: 275000,
    })

    // Em aberto no mês: 90000 (desfeita, vencimento 05/11) + 38000 (parcial 20/11) + 40000 (vencida 10/11) + 30000 (aberta 25/11) = 198000
    // Em atraso (< 15/11): 90000 + 40000 = 130000
    expect(dados.atual.emAberto).toEqual({
      cobrancasCentavos: 198000,
      quantidadeCobrancas: 4,
      emAtrasoCentavos: 130000,
      quantidadeEmAtraso: 2,
    })

    // CA3: despesas por categoria, da maior para a menor, com percentual
    expect(dados.despesasPorCategoria).toEqual([
      {
        categoriaId: catPorChave('aluguel'),
        categoriaNome: 'Aluguel',
        valorCentavos: 200000,
        percentual: 63,
        valorMesAnteriorCentavos: 180000,
      },
      {
        categoriaId: catPorChave('equipe'),
        categoriaNome: 'Professores',
        valorCentavos: 70000,
        percentual: 22,
        valorMesAnteriorCentavos: 0,
      },
      {
        categoriaId: catPorChave('material'),
        categoriaNome: 'Material',
        valorCentavos: 50000,
        percentual: 16,
        valorMesAnteriorCentavos: 20000,
      },
    ])

    // CA4: comparação com outubro
    expect(dados.mesAnterior).toBe('2026-10')
    expect(dados.anterior.entradasCentavos).toBe(440000)
    expect(dados.anterior.saidasCentavos).toBe(200000)
    expect(dados.anterior.resultadoCentavos).toBe(240000)
    expect(
      formatarComparacaoMesAnterior({
        rotulo: 'Resultado',
        valorCentavos: dados.atual.resultadoCentavos,
        mesAtual: dados.periodo,
        mesAnterior: dados.mesAnterior,
        valorAnteriorCentavos: dados.anterior.resultadoCentavos,
      }),
    ).toBe('Resultado: R$ 2.920,00 (outubro: R$ 2.400,00)')
  })

  it('CA4: trata virada de ano (janeiro compara com dezembro do ano anterior)', async () => {
    banco = await prepararBanco()
    const agoraJaneiro = new Date('2026-01-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraJaneiro })
    await limparMovimentosFinanceiros(banco, DEMO_IDS.espacoA)

    const listaCats = await banco.db
      .select()
      .from(categorias)
      .where(eq(categorias.espacoId, DEMO_IDS.espacoA))
    const catReceita = listaCats.find((c) => c.chavePacote === 'produto')!.id
    const catAluguel = listaCats.find((c) => c.chavePacote === 'aluguel')!.id

    await banco.db.insert(lancamentos).values([
      { espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA, categoriaId: catReceita, tipo: 'receita', valorCentavos: 300000, data: '2026-01-05' },
      { espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA, categoriaId: catAluguel, tipo: 'despesa', valorCentavos: 100000, data: '2026-01-06' },
      { espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA, categoriaId: catReceita, tipo: 'receita', valorCentavos: 250000, data: '2025-12-10' },
      { espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA, categoriaId: catAluguel, tipo: 'despesa', valorCentavos: 120000, data: '2025-12-05' },
    ])

    const resultado = await obterPainelFinanceiro(criarExecutorLeitura(banco), DONO_A, {
      periodo: '2026-01',
      agora: () => agoraJaneiro,
    })

    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return
    expect(resultado.dados.periodo).toBe('2026-01')
    expect(resultado.dados.mesAnterior).toBe('2025-12')
    expect(resultado.dados.atual.resultadoCentavos).toBe(200000)
    expect(resultado.dados.anterior.resultadoCentavos).toBe(130000)
    expect(resultado.dados.despesasPorCategoria[0]?.valorMesAnteriorCentavos).toBe(120000)
  })

  it('confere a soma à mão do seed de demonstração no mês atual (2026-06) e no mês anterior (2026-05)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_SEMENTE })

    const resAtual = await obterPainelFinanceiro(criarExecutorLeitura(banco), DONO_A, {
      agora: () => AGORA_SEMENTE,
    })
    expect(resAtual.ok).toBe(true)
    if (!resAtual.ok) return

    expect(resAtual.dados.periodo).toBe('2026-06')
    expect(resAtual.dados.mesAnterior).toBe('2026-05')
    expect(resAtual.dados.atual).toMatchObject({
      entradasCentavos: 273000,
      recebimentosCentavos: 23000,
      lancamentosReceitaCentavos: 250000,
      saidasCentavos: 218000,
      pagamentosContasCentavos: 150000,
      lancamentosDespesaCentavos: 68000,
      resultadoCentavos: 55000,
      previstoFimMes: {
        aReceberCentavos: 24200,
        quantidadeCobrancasAVencer: 2,
        aPagarCentavos: 150000,
        quantidadeContasAPagar: 1,
        saldoRestanteCentavos: -125800,
        fechamentoPrevistoCentavos: -70800,
      },
      emAberto: {
        cobrancasCentavos: 51200,
        quantidadeCobrancas: 4,
        emAtrasoCentavos: 27000,
        quantidadeEmAtraso: 2,
      },
    })
    expect(resAtual.dados.anterior).toMatchObject({
      entradasCentavos: 238000,
      recebimentosCentavos: 18000,
      lancamentosReceitaCentavos: 220000,
      saidasCentavos: 170000,
      pagamentosContasCentavos: 0,
      lancamentosDespesaCentavos: 170000,
      resultadoCentavos: 68000,
      emAberto: {
        cobrancasCentavos: 32400,
        quantidadeCobrancas: 1,
        emAtrasoCentavos: 32400,
        quantidadeEmAtraso: 1,
      },
    })
    expect(resAtual.dados.despesasPorCategoria.map((c) => [c.categoriaNome, c.valorCentavos, c.percentual])).toEqual([
      ['Aluguel', 150000, 69],
      ['Professores', 60000, 28],
      ['Material', 8000, 4],
    ])

    // Trocar para o mês anterior (2026-05)
    const resAnterior = await obterPainelFinanceiro(criarExecutorLeitura(banco), DONO_A, {
      periodo: '2026-05',
      agora: () => AGORA_SEMENTE,
    })
    expect(resAnterior.ok).toBe(true)
    if (!resAnterior.ok) return
    expect(resAnterior.dados.atual.entradasCentavos).toBe(238000)
    expect(resAnterior.dados.atual.saidasCentavos).toBe(170000)
    expect(resAnterior.dados.atual.resultadoCentavos).toBe(68000)
    expect(resAnterior.dados.despesasPorCategoria.map((c) => [c.categoriaNome, c.valorCentavos, c.percentual])).toEqual([
      ['Aluguel', 150000, 88],
      ['Material', 20000, 12],
    ])
  })

  it('CA5 e isolamento: equipe recebe 403 na rota HTTP e no serviço, bloco dinheiro desligado bloqueia, e os 4 usuários ficam isolados por espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_SEMENTE })

    // Acrescenta lançamento exclusivo no Espaço B para provar isolamento.
    const catReceitaB = (
      await banco.db.select().from(categorias).where(eq(categorias.espacoId, DEMO_IDS.espacoB))
    ).find((c) => c.chavePacote === 'produto')!.id
    await banco.db.insert(lancamentos).values({
      espacoId: DEMO_IDS.espacoB,
      criadoPor: DEMO_IDS.donoB,
      categoriaId: catReceitaB,
      tipo: 'receita',
      valorCentavos: 999900,
      data: '2026-06-04',
    })

    // Serviço recusa equipe antes de abrir transação.
    let transacoes = 0
    const resEquipeServico = await obterPainelFinanceiro(
      async (ctx, fn) => {
        transacoes += 1
        return criarExecutorLeitura(banco!)(ctx, fn)
      },
      EQUIPE_A,
      { agora: () => AGORA_SEMENTE },
    )
    expect(resEquipeServico).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' })
    expect(transacoes).toBe(0)

    // Isolamento com os 4 usuários (donoA, equipeA, donoB, membroAmbos nos dois espaços).
    const exec = criarExecutorLeitura(banco)
    const painelDonoA = await obterPainelFinanceiro(exec, DONO_A, { agora: () => AGORA_SEMENTE })
    const painelDonoB = await obterPainelFinanceiro(exec, DONO_B, { agora: () => AGORA_SEMENTE })
    const painelAmbosA = await obterPainelFinanceiro(exec, MEMBRO_AMBOS_A, { agora: () => AGORA_SEMENTE })
    const painelAmbosB = await obterPainelFinanceiro(exec, MEMBRO_AMBOS_B, { agora: () => AGORA_SEMENTE })

    expect(painelDonoA.ok && painelDonoB.ok && painelAmbosA.ok && painelAmbosB.ok).toBe(true)
    if (!painelDonoA.ok || !painelDonoB.ok || !painelAmbosA.ok || !painelAmbosB.ok) return

    expect(painelDonoA.dados.atual.entradasCentavos).toBe(273000)
    expect(painelAmbosA.dados.atual.entradasCentavos).toBe(273000)
    expect(painelDonoB.dados.atual.entradasCentavos).toBe(250000 + 999900)
    expect(painelAmbosB.dados.atual.entradasCentavos).toBe(250000 + 999900)

    // HTTP: equipe recebe 403, dono recebe 200, período inválido recebe 400.
    const { app, env, autenticar } = await prepararAppHttp(banco, AGORA_SEMENTE)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const respEquipe = await app.request(
      'http://localhost/api/painel/financeiro',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(respEquipe.status).toBe(403)
    expect(respEquipe.headers.get('cache-control')).toBe('no-store')

    const respInvalido = await app.request(
      'http://localhost/api/painel/financeiro?periodo=2026-13',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respInvalido.status).toBe(400)

    const respDono = await app.request(
      'http://localhost/api/painel/financeiro?periodo=2026-06',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respDono.status).toBe(200)
    expect(respDono.headers.get('cache-control')).toBe('no-store')
    const corpo = (await respDono.json()) as RespostaPainelFinanceiroDto
    expect(corpo.atual.entradasCentavos).toBe(273000)

    // Bloco dinheiro desligado: bloqueia acesso na API.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const respDesligado = await app.request(
      'http://localhost/api/painel/financeiro',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respDesligado.status).toBe(404)
  })
})
