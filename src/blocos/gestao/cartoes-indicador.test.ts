import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { INDICADORES_PRODUCAO, type Indicador } from '../../indicadores/index.ts'
import type {
  RespostaCartoesIndicadorDto,
  RespostaListaToquesDemoDto,
  RespostaRegistrarToqueAcaoDto,
} from '../../lib/indicadores-explicados.ts'
import { formatarLinhaComoEsta } from '../../lib/indicadores-explicados.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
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
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  acordos,
  cancelarCobranca,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  desfazerRecebimento,
  obterEmAtrasoNoFimDoDiaNoBanco,
  recebimentos,
  registrarAcordo,
  registrarRecebimento,
} from '../dinheiro/index.ts'
import { encerrarContratoEquipe } from '../equipe/index.ts'
import {
  espacos,
  eventos,
  gerarId,
  membros,
} from '../nucleo/index.ts'
import {
  listarToquesAcaoDemo,
  obterCartoesIndicadores,
  registrarToqueAcao,
} from './cartoes-indicador.ts'
import { metas, toquesAcao } from './esquema.ts'
import type { ExecutorTransacaoGestao } from './servico.ts'

const DONO_A: ContextoSessao = {
  usuarioId: DEMO_IDS.donoA,
  espacoId: DEMO_IDS.espacoA,
  papel: 'dono',
}
const EQUIPE_A: ContextoSessao = {
  usuarioId: DEMO_IDS.equipeA,
  espacoId: DEMO_IDS.espacoA,
  papel: 'equipe',
}
const RAHZ_A: ContextoSessao = {
  usuarioId: DEMO_IDS.membroAmbos,
  espacoId: DEMO_IDS.espacoA,
  papel: 'rahz',
}
const DONO_B: ContextoSessao = {
  usuarioId: DEMO_IDS.donoB,
  espacoId: DEMO_IDS.espacoB,
  papel: 'dono',
}

function criarExecutor(banco: BancoTeste): ExecutorTransacaoGestao {
  return (contexto, fn) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorLeitura(banco: BancoTeste): ExecutorTransacaoGestao {
  return (contexto, fn) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function limparFinanceiroEspacoA(banco: BancoTeste) {
  await banco.db.transaction(async (tx) => {
    await tx.delete(acordos).where(eq(acordos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
  })
}

function prepararAppHttp(
  banco: BancoTeste,
  opcoes: {
    agora?: () => Date
    ambiente?: 'desenvolvimento' | 'teste' | 'producao' | ''
    indicadores?: readonly Indicador[]
  } = {},
) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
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
    indicadores: opcoes.indicadores,
    agora: opcoes.agora ?? (() => new Date('2026-11-15T15:00:00.000Z')),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return new Response(JSON.stringify({ id: 'msg_ges5' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  const postar = async (caminho: string, corpo: unknown, cookie = '') =>
    app.request(
      `http://localhost${caminho}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(corpo),
      },
      env,
    )

  return {
    pedir: async (caminho: string, cookie = '') =>
      app.request(`http://localhost${caminho}`, { headers: { Cookie: cookie } }, env),
    postar,
    async autenticar(email: string, espacoId: string = DEMO_IDS.espacoA) {
      expect((await postar('/api/auth/pedir-codigo', { email })).status).toBe(200)
      await Promise.all(tarefas.splice(0))
      const verificar = await postar('/api/auth/verificar-codigo', {
        email,
        codigo: codigos.get(email),
      })
      expect(verificar.status).toBe(200)
      const cookie = await concluirSegundoFatorSeNecessarioHttp({
        app,
        env,
        banco,
        email,
        respostaVerificarCodigo: verificar,
      })
      const escolher = await postar('/api/espacos/ativo', { espacoId }, cookie)
      expect(escolher.status).toBe(200)
      return `${cookie}; ${escolher.headers.get('set-cookie')!.split(';')[0]}`
    },
  }
}

describe('histórico de "Em atraso" no fim do mês anterior (GES.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('reconstrói atraso com cobrança paga neste mês, pagamento parcial e recebimento desfeito depois/antes da virada no fuso do espaço', async () => {
    banco = await prepararBanco()
    const agoraOutubro = new Date('2026-10-15T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraOutubro })
    await limparFinanceiroEspacoA(banco)

    const executar = criarExecutor(banco)

    // 1) Cobrança R$ 500,00 vencida em 10/10, paga integralmente em 05/11 -> conta R$ 500,00 em 31/10, R$ 0,00 hoje.
    const cPagaNov = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-10-10',
        itens: [{ descricao: 'Outubro', valorCentavos: 50_000 }],
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(cPagaNov.ok).toBe(true)
    if (!cPagaNov.ok) return
    const recNov = await registrarRecebimento(
      executar,
      DONO_A,
      cPagaNov.dados.id,
      { valorCentavos: 50_000, forma: 'pix', recebidoEm: '2026-11-05T15:00:00.000Z' },
      { agora: new Date('2026-11-05T15:00:00.000Z') },
    )
    expect(recNov.ok).toBe(true)

    // 2) Cobrança R$ 320,00 vencida em 15/10, recebeu R$ 100,00 em 25/10 e R$ 220,00 em 02/11 -> conta R$ 220,00 em 31/10.
    const cParcial = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-10-15',
        itens: [{ descricao: 'Parcial outubro', valorCentavos: 32_000 }],
      },
      { agora: new Date('2026-10-02T15:00:00.000Z') },
    )
    expect(cParcial.ok).toBe(true)
    if (!cParcial.ok) return
    expect(
      (
        await registrarRecebimento(
          executar,
          DONO_A,
          cParcial.dados.id,
          { valorCentavos: 10_000, forma: 'pix', recebidoEm: '2026-10-25T15:00:00.000Z' },
          { agora: new Date('2026-10-25T15:00:00.000Z') },
        )
      ).ok,
    ).toBe(true)
    expect(
      (
        await registrarRecebimento(
          executar,
          DONO_A,
          cParcial.dados.id,
          { valorCentavos: 22_000, forma: 'pix', recebidoEm: '2026-11-02T15:00:00.000Z' },
          { agora: new Date('2026-11-02T15:00:00.000Z') },
        )
      ).ok,
    ).toBe(true)

    // 3) Cobrança R$ 200,00 vencida em 12/10, recebida em 31/10 23:00 SP (01/11 02:00 UTC) e desfeita em 01/11 00:30 SP (01/11 03:30 UTC):
    // no fim de 31/10 (01/11 03:00 UTC), o recebimento ainda estava ativo -> conta R$ 0,00 em 31/10!
    const cDesfeitoDepois = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA2,
        vencimento: '2026-10-12',
        itens: [{ descricao: 'Desfeito depois', valorCentavos: 20_000 }],
      },
      { agora: new Date('2026-10-02T15:00:00.000Z') },
    )
    expect(cDesfeitoDepois.ok).toBe(true)
    if (!cDesfeitoDepois.ok) return
    await banco.db.insert(recebimentos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: cDesfeitoDepois.dados.id,
      recebidoEm: new Date('2026-11-01T02:00:00.000Z'), // 31/10 23:00 SP
      valorCentavos: 20_000,
      taxaCentavos: 0,
      forma: 'pix',
      origem: 'manual',
      registradoPor: DEMO_IDS.donoA,
      desfeitoEm: new Date('2026-11-01T03:30:00.000Z'), // 01/11 00:30 SP
      desfeitoPor: DEMO_IDS.donoA,
      criadoEm: new Date('2026-11-01T02:00:00.000Z'),
    })

    // 4) Cobrança R$ 100,00 vencida em 18/10, recebida em 20/10 e desfeita no mesmo dia 20/10 -> conta R$ 100,00 em 31/10!
    const cDesfeitoAntes = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-10-18',
        itens: [{ descricao: 'Desfeito antes', valorCentavos: 10_000 }],
      },
      { agora: new Date('2026-10-02T15:00:00.000Z') },
    )
    expect(cDesfeitoAntes.ok).toBe(true)
    if (!cDesfeitoAntes.ok) return
    const rec20Id = gerarId()
    await banco.db.insert(recebimentos).values({
      id: rec20Id,
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: cDesfeitoAntes.dados.id,
      recebidoEm: new Date('2026-10-20T15:00:00.000Z'),
      valorCentavos: 10_000,
      taxaCentavos: 0,
      forma: 'pix',
      origem: 'manual',
      registradoPor: DEMO_IDS.donoA,
      criadoEm: new Date('2026-10-20T15:00:00.000Z'),
    })
    await banco.db
      .update(cobrancas)
      .set({ situacao: 'paga' })
      .where(eq(cobrancas.id, cDesfeitoAntes.dados.id))
    expect(
      (
        await desfazerRecebimento(
          executar,
          DONO_A,
          cDesfeitoAntes.dados.id,
          rec20Id,
          { agora: new Date('2026-10-20T16:00:00.000Z') },
        )
      ).ok,
    ).toBe(true)

    // 5) Cobrança R$ 340,00 vencida em 05/11 (mês atual) -> NÃO entra em 31/10, mas entra no atual (R$ 640,00 total hoje: 200 + 100 + 340).
    const cNov = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-11-05',
        itens: [{ descricao: 'Novembro', valorCentavos: 34_000 }],
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(cNov.ok).toBe(true)

    // Atualiza a meta de dinheiro.em_atraso para R$ 300,00 (30.000 centavos) para conferir o formato exato do CA2.
    await banco.db
      .update(metas)
      .set({ valorAlvo: 30_000 })
      .where(and(eq(metas.espacoId, DEMO_IDS.espacoA), eq(metas.indicadorId, 'dinheiro.em_atraso')))

    // Total esperado em 31/10: 500 + 220 + 0 + 100 = R$ 820,00 (82.000 centavos).
    // Total esperado em 15/11: 0 (cPagaNov) + 0 (cParcial) + 200 (cDesfeitoDepois) + 100 (cDesfeitoAntes) + 340 (cNov) = R$ 640,00 (64.000 centavos).
    const resCartoes = await obterCartoesIndicadores(criarExecutorLeitura(banco), DONO_A, {
      painel: 'financeiro',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => new Date('2026-11-15T15:00:00.000Z'),
    })
    expect(resCartoes.ok).toBe(true)
    if (!resCartoes.ok) return

    const cartaoAtraso = resCartoes.dados.cartoes.find((c) => c.indicadorId === 'dinheiro.em_atraso')
    expect(cartaoAtraso).toBeDefined()
    expect(cartaoAtraso!.titulo).toBe('Em atraso (total)')
    expect(cartaoAtraso!.valorAtual).toBe(64_000)
    expect(cartaoAtraso!.anterior).toEqual({
      mes: '2026-10',
      valor: 82_000,
      confiavel: true,
    })
    expect(formatarLinhaComoEsta(cartaoAtraso!, resCartoes.dados.periodo)).toBe(
      'R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00',
    )
  })

  it('devolve "sem histórico" (confiavel: false) quando há cancelamento, acordo posterior ou valor alterado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-10-15T15:00:00.000Z') })
    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // Cenário A: cancelamento de cobrança vencida em outubro.
    await limparFinanceiroEspacoA(banco)
    const cCanc = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-10-10',
        itens: [{ descricao: 'Cancelada', valorCentavos: 18_000 }],
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(cCanc.ok).toBe(true)
    if (!cCanc.ok) return
    expect(
      (
        await cancelarCobranca(
          executar,
          DONO_A,
          cCanc.dados.id,
          { motivo: 'duplicada' },
          { agora: new Date('2026-11-02T15:00:00.000Z') },
        )
      ).ok,
    ).toBe(true)
    const histCanc = await executarLeitura(DONO_A, (tx) =>
      obterEmAtrasoNoFimDoDiaNoBanco(tx, DEMO_IDS.espacoA, {
        dataReferencia: '2026-10-31',
        fuso: 'America/Sao_Paulo',
      }),
    )
    expect(histCanc).toEqual({
      dataReferencia: '2026-10-31',
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'cancelamento_sem_data',
    })

    // Cenário B: acordo nova_data feito em novembro adiando cobrança vencida em outubro.
    await limparFinanceiroEspacoA(banco)
    const cNovaData = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-10-10',
        itens: [{ descricao: 'Adiada', valorCentavos: 18_000 }],
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(cNovaData.ok).toBe(true)
    if (!cNovaData.ok) return
    expect(
      (
        await registrarAcordo(
          executar,
          DONO_A,
          cNovaData.dados.id,
          { tipo: 'nova_data', vencimentoNovo: '2026-11-20' },
          { agora: new Date('2026-11-02T15:00:00.000Z') },
        )
      ).ok,
    ).toBe(true)
    const histAcordo = await executarLeitura(DONO_A, (tx) =>
      obterEmAtrasoNoFimDoDiaNoBanco(tx, DEMO_IDS.espacoA, {
        dataReferencia: '2026-10-31',
        fuso: 'America/Sao_Paulo',
      }),
    )
    expect(histAcordo).toEqual({
      dataReferencia: '2026-10-31',
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'acordo_posterior',
    })

    // Cenário C: valor alterado (saldo_dispensado_centavos preenchido) em cobrança vencida em outubro.
    await limparFinanceiroEspacoA(banco)
    const cAlterada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-10-10',
        itens: [{ descricao: 'Alterada', valorCentavos: 18_000 }],
      },
      { agora: new Date('2026-10-01T15:00:00.000Z') },
    )
    expect(cAlterada.ok).toBe(true)
    if (!cAlterada.ok) return
    await banco.db
      .update(cobrancas)
      .set({ saldoDispensadoCentavos: 5_000 })
      .where(eq(cobrancas.id, cAlterada.dados.id))
    const histAlterada = await executarLeitura(DONO_A, (tx) =>
      obterEmAtrasoNoFimDoDiaNoBanco(tx, DEMO_IDS.espacoA, {
        dataReferencia: '2026-10-31',
        fuso: 'America/Sao_Paulo',
      }),
    )
    expect(histAlterada).toEqual({
      dataReferencia: '2026-10-31',
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'valor_alterado_posterior',
    })
  })

  it('respeita virada de ano no fuso do espaço (janeiro compara com dezembro do ano anterior)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2025-12-15T15:00:00.000Z') })
    await limparFinanceiroEspacoA(banco)

    const executar = criarExecutor(banco)
    const cDez = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2025-12-10',
        itens: [{ descricao: 'Dezembro', valorCentavos: 25_000 }],
      },
      { agora: new Date('2025-12-01T15:00:00.000Z') },
    )
    expect(cDez.ok).toBe(true)
    if (!cDez.ok) return

    // Recebimento em 2026-01-01T01:30:00Z = 2025-12-31 22:30 SP -> conta em dezembro de 2025!
    const recDez = await registrarRecebimento(
      executar,
      DONO_A,
      cDez.dados.id,
      { valorCentavos: 10_000, forma: 'pix', recebidoEm: '2026-01-01T01:30:00.000Z' },
      { agora: new Date('2026-01-01T01:30:00.000Z') },
    )
    expect(recDez.ok).toBe(true)

    // Recebimento em 2026-01-01T03:30:00Z = 2026-01-01 00:30 SP -> já é janeiro de 2026!
    const recJan = await registrarRecebimento(
      executar,
      DONO_A,
      cDez.dados.id,
      { valorCentavos: 15_000, forma: 'pix', recebidoEm: '2026-01-01T03:30:00.000Z' },
      { agora: new Date('2026-01-01T03:30:00.000Z') },
    )
    expect(recJan.ok).toBe(true)

    const res = await obterCartoesIndicadores(criarExecutorLeitura(banco), DONO_A, {
      painel: 'financeiro',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => new Date('2026-01-10T15:00:00.000Z'),
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const cartaoAtraso = res.dados.cartoes.find((c) => c.indicadorId === 'dinheiro.em_atraso')!
    const cartaoRecebido = res.dados.cartoes.find((c) => c.indicadorId === 'dinheiro.recebido')!
    expect(res.dados.periodo).toBe('2026-01')
    expect(res.dados.mesAnterior).toBe('2025-12')
    expect(cartaoAtraso.anterior).toEqual({ mes: '2025-12', valor: 15_000, confiavel: true })
    expect(cartaoRecebido.valorAtual).toBe(15_000)
    expect(cartaoRecebido.anterior).toEqual({ mes: '2025-12', valor: 10_000, confiavel: true })
  })
})

describe('serviço e HTTP de cartões explicados e toques_acao (GES.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('calcula apenas os indicadores do painel pedido, respeita bloco desligado e isola falha por savepoint', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })

    const spyOutroPainel = vi.fn(async () => 99)
    const spyFalha = vi.fn(async (ctx: { tx: TransacaoNodePg }) => {
      await ctx.tx.execute(sql`select * from public.tabela_inexistente_ges5`)
      return 10
    })
    const indicadoresTeste: Indicador[] = [
      ...INDICADORES_PRODUCAO.filter(
        (i) => i.id !== 'presenca.frequencia_media' && i.id !== 'dinheiro.recebido',
      ),
      {
        ...INDICADORES_PRODUCAO.find((i) => i.id === 'dinheiro.recebido')!,
        calcular: spyFalha,
      },
      {
        ...INDICADORES_PRODUCAO.find((i) => i.id === 'presenca.frequencia_media')!,
        calcular: spyOutroPainel,
      },
    ]

    const falhasRegistradas: Array<{ indicadorId: string; codigo: string }> = []
    const resFinanceiro = await obterCartoesIndicadores(criarExecutorLeitura(banco), DONO_A, {
      painel: 'financeiro',
      indicadores: indicadoresTeste,
      agora: () => new Date('2026-11-15T15:00:00.000Z'),
      registrarFalhaIndicador: (d) => falhasRegistradas.push({ indicadorId: d.indicadorId, codigo: d.codigo }),
    })
    expect(resFinanceiro.ok).toBe(true)
    if (!resFinanceiro.ok) return

    // Não chamou o indicador do painel de clientes.
    expect(spyOutroPainel).not.toHaveBeenCalled()
    // Savepoint manteve dinheiro.em_atraso funcionando mesmo com falha SQL em dinheiro.recebido.
    expect(resFinanceiro.dados.cartoes.map((c) => c.indicadorId)).toEqual(['dinheiro.em_atraso'])
    expect(resFinanceiro.dados.indicadoresComFalha).toEqual([
      { indicadorId: 'dinheiro.recebido', titulo: 'Recebido' },
    ])
    expect(falhasRegistradas).toEqual([{ indicadorId: 'dinheiro.recebido', codigo: '42P01' }])

    // Bloco desligado (presenca): o indicador some do painel de clientes e não aceita toque (409).
    await banco.db
      .update(espacos)
      .set({ blocosLigados: BLOCOS.filter((b) => b !== 'presenca') })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const resClientes = await obterCartoesIndicadores(criarExecutorLeitura(banco), DONO_A, {
      painel: 'clientes',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => new Date('2026-11-15T15:00:00.000Z'),
    })
    expect(resClientes.ok).toBe(true)
    if (!resClientes.ok) return
    expect(resClientes.dados.cartoes.map((c) => c.indicadorId)).toEqual([
      'atendimento.respostas_em_24h',
    ])

    const toqueDesligado = await registrarToqueAcao(
      criarExecutor(banco),
      DONO_A,
      { indicadorId: 'presenca.frequencia_media' },
      { indicadores: INDICADORES_PRODUCAO },
    )
    expect(toqueDesligado).toMatchObject({ ok: false, status: 409, code: 'BLOCK_DISABLED' })
  })

  it('CA4 e papéis: dono grava toque sem gravar em eventos, Rahz lê sem gravar, equipe 403, validação estrita e demo bloqueada em produção', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })

    const eventosAntes = await banco.db
      .select({ id: eventos.id })
      .from(eventos)
      .where(eq(eventos.espacoId, DEMO_IDS.espacoA))

    const { pedir, postar, autenticar } = prepararAppHttp(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)

    // Equipe recebe 403 em todas as rotas do GES.5.
    expect((await pedir('/api/painel/cartoes?painel=financeiro', cookieEquipe)).status).toBe(403)
    expect(
      (await postar('/api/painel/cartoes/toques', { indicadorId: 'dinheiro.em_atraso' }, cookieEquipe))
        .status,
    ).toBe(403)
    expect((await pedir('/api/demo/painel/toques', cookieEquipe)).status).toBe(403)

    // Dono lê cartões com Cache-Control: no-store.
    const respCartoes = await pedir('/api/painel/cartoes?painel=financeiro', cookieDono)
    expect(respCartoes.status).toBe(200)
    expect(respCartoes.headers.get('cache-control')).toBe('no-store')
    const dadosCartoes = (await respCartoes.json()) as RespostaCartoesIndicadorDto
    expect(dadosCartoes.cartoes.map((c) => c.indicadorId)).toEqual([
      'dinheiro.recebido',
      'dinheiro.em_atraso',
    ])

    // Dono registra toque -> 201, grava 1 linha e não grava em public.eventos.
    const respToqueDono = await postar(
      '/api/painel/cartoes/toques',
      { indicadorId: 'dinheiro.em_atraso' },
      cookieDono,
    )
    expect(respToqueDono.status).toBe(201)
    expect(respToqueDono.headers.get('cache-control')).toBe('no-store')
    const corpoToqueDono = (await respToqueDono.json()) as RespostaRegistrarToqueAcaoDto
    expect(corpoToqueDono.registrado).toBe(true)
    expect(corpoToqueDono.id).toBeTruthy()
    expect(corpoToqueDono.tocadoEm).toBeTruthy()

    const eventosDepois = await banco.db
      .select({ id: eventos.id })
      .from(eventos)
      .where(eq(eventos.espacoId, DEMO_IDS.espacoA))
    expect(eventosDepois).toHaveLength(eventosAntes.length)

    // Confere via rota demo que o toque foi salvo com o indicador e a data.
    const respDemo = await pedir('/api/demo/painel/toques', cookieDono)
    expect(respDemo.status).toBe(200)
    const listaDemo = (await respDemo.json()) as RespostaListaToquesDemoDto
    expect(listaDemo.toques.some((t) => t.id === corpoToqueDono.id && t.indicadorId === 'dinheiro.em_atraso')).toBe(true)

    // Rahz lê cartões (200), mas seu toque retorna 200 { registrado: false } e não grava linha.
    expect((await pedir('/api/painel/cartoes?painel=clientes', cookieRahz)).status).toBe(200)
    const totalAntesRahz = listaDemo.toques.length
    const respToqueRahz = await postar(
      '/api/painel/cartoes/toques',
      { indicadorId: 'dinheiro.em_atraso' },
      cookieRahz,
    )
    expect(respToqueRahz.status).toBe(200)
    const corpoToqueRahz = (await respToqueRahz.json()) as RespostaRegistrarToqueAcaoDto
    expect(corpoToqueRahz).toEqual({
      registrado: false,
      id: null,
      indicadorId: 'dinheiro.em_atraso',
      tocadoEm: null,
    })
    const listaAposRahz = (await (await pedir('/api/demo/painel/toques', cookieDono)).json()) as RespostaListaToquesDemoDto
    expect(listaAposRahz.toques).toHaveLength(totalAntesRahz)

    // Indicador inválido ou sem cartão -> 400.
    expect(
      (await postar('/api/painel/cartoes/toques', { indicadorId: 'nao.existe' }, cookieDono)).status,
    ).toBe(400)
    expect(
      (await postar('/api/painel/cartoes/toques', { indicadorId: 'pessoas.clientes_ativos' }, cookieDono)).status,
    ).toBe(400)

    // Tentativa de enviar membroId ou tocadoEm no corpo -> 400 (schema estrito).
    expect(
      (
        await postar(
          '/api/painel/cartoes/toques',
          { indicadorId: 'dinheiro.em_atraso', membroId: DEMO_IDS.donoB },
          cookieDono,
        )
      ).status,
    ).toBe(400)

    // Rota demo em produção responde 404 (reaproveitando o cookie de sessão já autenticado no mesmo banco).
    const appProducao = prepararAppHttp(banco, { ambiente: 'producao' })
    expect((await appProducao.pedir('/api/demo/painel/toques', cookieDono)).status).toBe(404)
  })

  it('mantém exclusão de dados LGPD e encerramento de membro funcionando normalmente com a FK de toques_acao', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })

    // 1) Exclusão de titular LGPD (pessoa) pelo fluxo real HTTP não é bloqueada por toques_acao.
    const { postar, autenticar } = prepararAppHttp(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const respApagar = await postar(
      `/api/dados-titular/${DEMO_IDS.filhoA2}/apagar`,
      { nome: 'Davi Exemplo' },
      cookieDono,
    )
    expect(respApagar.status).toBe(200)

    // 2) Encerramento de membro (equipe -> encerrado_em) não viola FK mesmo quando o membro tem linhas em toques_acao.
    await banco.db.insert(toquesAcao).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      indicadorId: 'dinheiro.em_atraso',
      membroId: DEMO_IDS.equipeA,
    })

    const contrato = await banco.db.execute<{ id: string }>(sql`
      select id::text as id from public.contratos_equipe
      where espaco_id = ${DEMO_IDS.espacoA}::uuid and usuario_id = ${DEMO_IDS.equipeA}::uuid and fim_em is null
      limit 1
    `)
    expect(contrato.rows[0]?.id).toBeTruthy()
    const encerrado = await encerrarContratoEquipe(
      criarExecutor(banco),
      DONO_A,
      contrato.rows[0]!.id,
      { fimEm: '2026-11-15' },
      { agora: () => new Date('2026-11-15T15:00:00.000Z') },
    )
    expect(encerrado.ok).toBe(true)

    const [membroEncerrado] = await banco.db
      .select({ encerradoEm: membros.encerradoEm })
      .from(membros)
      .where(and(eq(membros.espacoId, DEMO_IDS.espacoA), eq(membros.usuarioId, DEMO_IDS.equipeA)))
    expect(membroEncerrado?.encerradoEm).toBeInstanceOf(Date)
  })

  it('serviço recusa equipe com 403 e isola listagem demo entre espaços', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })
    const executarLeitura = criarExecutorLeitura(banco)

    expect(
      await obterCartoesIndicadores(executarLeitura, EQUIPE_A, {
        painel: 'financeiro',
        indicadores: INDICADORES_PRODUCAO,
      }),
    ).toMatchObject({ ok: false, status: 403 })

    expect(
      await registrarToqueAcao(
        criarExecutor(banco),
        EQUIPE_A,
        { indicadorId: 'dinheiro.em_atraso' },
        { indicadores: INDICADORES_PRODUCAO },
      ),
    ).toMatchObject({ ok: false, status: 403 })

    expect(await listarToquesAcaoDemo(executarLeitura, EQUIPE_A)).toMatchObject({
      ok: false,
      status: 403,
    })

    const toquesA = await listarToquesAcaoDemo(executarLeitura, DONO_A)
    const toquesB = await listarToquesAcaoDemo(executarLeitura, DONO_B)
    const toquesRahzA = await listarToquesAcaoDemo(executarLeitura, RAHZ_A)
    expect(toquesA.ok && toquesB.ok && toquesRahzA.ok).toBe(true)
    if (!toquesA.ok || !toquesB.ok || !toquesRahzA.ok) return

    expect(toquesA.dados.toques.map((t) => t.id)).toContain(DEMO_IDS.toqueAcaoAtrasoA)
    expect(toquesA.dados.toques.map((t) => t.id)).not.toContain(DEMO_IDS.toqueAcaoAtrasoB)
    expect(toquesB.dados.toques.map((t) => t.id)).toEqual([DEMO_IDS.toqueAcaoAtrasoB])
    expect(toquesRahzA.dados.toques.map((t) => t.id)).toEqual(toquesA.dados.toques.map((t) => t.id))
  })
})
