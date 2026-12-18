import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  calcularDiasAtrasoCobranca,
  calcularDiferencaDiasIso,
  calcularSaldoCobranca,
  calcularSituacaoCobranca,
  cancelarCobranca,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  listarCobrancas,
  obterCobranca,
  obterTotalEmAberto,
  recebimentos,
  registrarRecebimento,
  TIPOS_EVENTO_COBRANCA,
  type CobrancaDetalhadaDto,
  type ResumoEmAbertoCobrancasDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-11-19T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigoEsperado: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: { agoraFixo?: Date; ambiente?: 'teste' | 'desenvolvimento' | 'producao' } = {},
) {
  const agoraFixo = opcoes.agoraFixo ?? AGORA_BASE
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
    BETTER_AUTH_SECRET: 'teste-cobrancas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_cobrancas',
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
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_cobrancas' }), { status: 200 })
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
    expect(codigo).toBeDefined()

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
    const cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
      origem: 'http://localhost',
    })
    return espacoId ? `${cookie}; espaco_ativo=${espacoId}` : cookie
  }

  return { app, env, autenticar }
}

describe('bloco dinheiro: cobranças e pagamentos (DIN.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: cobrança de R$ 162,00 com recebimento de R$ 100,00 fica parcial com R$ 62,00 em aberto e recusa valor acima do saldo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-11-25',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA2,
            descricao: 'Plano recorrente novembro com desconto',
            competencia: '2026-11-01',
            valorCentavos: 16200,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    expect(criada.dados.situacao).toBe('aberta')
    expect(criada.dados.valorTotalCentavos).toBe(16200)
    expect(criada.dados.valorRecebidoCentavos).toBe(0)
    expect(criada.dados.saldoCentavos).toBe(16200)
    expect(criada.dados.diasAtraso).toBe(0)
    expect(criada.dados.emAtraso).toBe(false)

    // Recebimento parcial de R$ 100,00.
    const parcial = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      {
        valorCentavos: 10000,
        taxaCentavos: 199,
        forma: 'pix',
      },
      { agora: AGORA_BASE },
    )
    expect(parcial.ok).toBe(true)
    if (!parcial.ok) return

    expect(parcial.dados.cobranca.situacao).toBe('parcial')
    expect(parcial.dados.cobranca.valorRecebidoCentavos).toBe(10000)
    expect(parcial.dados.cobranca.saldoCentavos).toBe(6200)
    expect(parcial.dados.recebimento.origem).toBe('manual')
    expect(parcial.dados.recebimento.registradoPor).toBe(DEMO_IDS.donoA)
    expect(parcial.dados.recebimento.taxaCentavos).toBe(199)

    // Recebimento acima do saldo restante (R$ 62,01 > R$ 62,00) é recusado com a mensagem exata.
    const excesso = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      {
        valorCentavos: 6201,
        forma: 'dinheiro',
      },
      { agora: AGORA_BASE },
    )
    expect(excesso).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'O valor passa do que falta pagar: R$ 62,00',
    })

    // Recebimento do saldo restante (R$ 62,00) quita a cobrança.
    const quitacao = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      {
        valorCentavos: 6200,
        forma: 'dinheiro',
      },
      { agora: AGORA_BASE },
    )
    expect(quitacao.ok).toBe(true)
    if (!quitacao.ok) return

    expect(quitacao.dados.cobranca.situacao).toBe('paga')
    expect(quitacao.dados.cobranca.valorRecebidoCentavos).toBe(16200)
    expect(quitacao.dados.cobranca.saldoCentavos).toBe(0)
    expect(quitacao.dados.cobranca.recebimentos).toHaveLength(2)

    // Novo recebimento em cobrança já paga é recusado.
    const aposPaga = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      {
        valorCentavos: 100,
        forma: 'pix',
      },
      { agora: AGORA_BASE },
    )
    expect(aposPaga).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Eventos gravados na mesma transação sem texto livre nem descrição.
    const listaEventos = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados })
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, criada.dados.id)))

    expect(listaEventos.map((e) => e.tipo)).toEqual([
      TIPOS_EVENTO_COBRANCA.criada,
      TIPOS_EVENTO_COBRANCA.recebimentoRegistrado,
      TIPOS_EVENTO_COBRANCA.recebimentoRegistrado,
    ])
    expect(JSON.stringify(listaEventos)).not.toContain('Plano recorrente novembro')
  })

  it('CA2: cobrança vencida em 10/11 sem recebimento aparece em 19/11 com 9 dias de atraso, respeita o fuso e mantém estado_provedor separado da situação', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-11-10',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA1,
            descricao: 'Plano recorrente novembro',
            competencia: '2026-11-01',
            valorCentavos: 18000,
          },
        ],
      },
      { agora: new Date('2026-11-01T15:00:00.000Z') },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    // Em 10/11 (dia do vencimento): 0 dias de atraso.
    const noVencimento = await obterCobranca(executar, DONO_A, criada.dados.id, {
      agora: new Date('2026-11-10T23:59:00-03:00'),
    })
    expect(noVencimento.ok).toBe(true)
    if (!noVencimento.ok) return
    expect(noVencimento.dados.diasAtraso).toBe(0)
    expect(noVencimento.dados.emAtraso).toBe(false)

    // Em 19/11 no fuso America/Sao_Paulo: 9 dias de atraso.
    const em19Nov = await obterCobranca(executar, DONO_A, criada.dados.id, {
      agora: new Date('2026-11-19T12:00:00-03:00'),
    })
    expect(em19Nov.ok).toBe(true)
    if (!em19Nov.ok) return
    expect(em19Nov.dados.diasAtraso).toBe(9)
    expect(em19Nov.dados.emAtraso).toBe(true)
    expect(em19Nov.dados.dataReferencia).toBe('2026-11-19')

    // Fronteira de fuso: 01:30 UTC em 19/11 ainda é 18/11 em America/Sao_Paulo -> 8 dias de atraso.
    const fronteiraFuso = await obterCobranca(executar, DONO_A, criada.dados.id, {
      agora: new Date('2026-11-19T01:30:00.000Z'),
    })
    expect(fronteiraFuso.ok).toBe(true)
    if (!fronteiraFuso.ok) return
    expect(fronteiraFuso.dados.dataReferencia).toBe('2026-11-18')
    expect(fronteiraFuso.dados.diasAtraso).toBe(8)

    // estado_provedor = 'confirmada' fica separado da situação: sem recebimento, continua aberta e em atraso.
    await banco.db
      .update(cobrancas)
      .set({ estadoProvedor: 'confirmada', idExterno: 'prov-123', linkPagamento: 'https://pag.exemplo/123' })
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, criada.dados.id)))

    const comConfirmada = await obterCobranca(executar, DONO_A, criada.dados.id, {
      agora: new Date('2026-11-19T12:00:00-03:00'),
    })
    expect(comConfirmada.ok).toBe(true)
    if (!comConfirmada.ok) return
    expect(comConfirmada.dados.estadoProvedor).toBe('confirmada')
    expect(comConfirmada.dados.situacao).toBe('aberta')
    expect(comConfirmada.dados.saldoCentavos).toBe(18000)
    expect(comConfirmada.dados.diasAtraso).toBe(9)
    expect(comConfirmada.dados.emAtraso).toBe(true)
  })

  it('CA3: soma múltiplos itens do mesmo pagador, recusa assinatura de outro pagador e garante invariantes no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Dois itens de assinaturas diferentes com o mesmo pagador (irmãos) somam R$ 342,00.
    const unificada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA1,
            descricao: 'Plano recorrente item 1',
            competencia: '2026-12-01',
            valorCentavos: 18000,
          },
          {
            assinaturaId: DEMO_IDS.assinaturaA2,
            descricao: 'Plano recorrente item 2',
            competencia: '2026-12-01',
            valorCentavos: 16200,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(unificada.ok).toBe(true)
    if (!unificada.ok) return
    expect(unificada.dados.valorTotalCentavos).toBe(34200)
    expect(unificada.dados.itens).toHaveLength(2)

    // Recusa assinatura pertencente a outro pagador na mesma cobrança.
    const pagadorDivergente = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA3,
            descricao: 'Assinatura de outro pagador',
            competencia: '2026-12-01',
            valorCentavos: 18000,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(pagadorDivergente).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A assinatura do item pertence a outro pagador.',
    })

    // Banco recusa item apontando para cobrança de outro espaço (FK composta -> 23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(cobrancaItens).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaPagaB,
          assinaturaId: null,
          descricao: 'Item cruzado',
          competencia: '2026-12-01',
          valorCentavos: 1000,
        }),
      '23503',
    )

    // Banco recusa item apontando para assinatura de outro espaço (FK composta -> 23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(cobrancaItens).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: unificada.dados.id,
          assinaturaId: DEMO_IDS.assinaturaB1,
          descricao: 'Assinatura cruzada',
          competencia: '2026-12-01',
          valorCentavos: 1000,
        }),
      '23503',
    )

    // Banco recusa UPDATE direto em valor_total_centavos sem ajustar itens (gatilho adiado -> 23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx
            .update(cobrancas)
            .set({ valorTotalCentavos: 99900 })
            .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, unificada.dados.id))),
        ),
      '23514',
    )

    // Banco recusa INSERT direto de item extra sem ajustar o total (gatilho adiado -> 23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.insert(cobrancaItens).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: unificada.dados.id,
            assinaturaId: null,
            descricao: 'Item extra sem atualizar total',
            competencia: '2026-12-01',
            valorCentavos: 5000,
          }),
        ),
      '23514',
    )

    // Banco recusa cobrança criada sem nenhum item (gatilho adiado -> 23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.insert(cobrancas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pagadorId: DEMO_IDS.maeA,
            vencimento: '2026-12-10',
            valorTotalCentavos: 10000,
            situacao: 'aberta',
          }),
        ),
      '23514',
    )

    // Banco recusa competência fora do primeiro dia do mês (CHECK -> 23514).
    await esperarErroPg(
      () =>
        banco!.db.insert(cobrancaItens).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: unificada.dados.id,
          assinaturaId: null,
          descricao: 'Competência inválida',
          competencia: '2026-12-15',
          valorCentavos: 1000,
        }),
      '23514',
    )

    // Banco recusa recebimento manual sem registrado_por ou provedor com registrado_por (CHECK -> 23514).
    await esperarErroPg(
      () =>
        banco!.db.insert(recebimentos).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: unificada.dados.id,
          valorCentavos: 1000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: null,
        }),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(recebimentos).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: unificada.dados.id,
          valorCentavos: 1000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'provedor',
          registradoPor: DEMO_IDS.donoA,
        }),
      '23514',
    )

    // Banco impede troca de cobranca_id ou reatribuição de assinatura_id em cobranca_itens mesmo como dono do banco.
    await esperarErroPg(
      () =>
        banco!.db
          .update(cobrancaItens)
          .set({ cobrancaId: DEMO_IDS.cobrancaPagaA })
          .where(eq(cobrancaItens.id, unificada.dados.itens[0]!.id)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco!.db
          .update(cobrancaItens)
          .set({ assinaturaId: DEMO_IDS.assinaturaA2 })
          .where(eq(cobrancaItens.id, unificada.dados.itens[0]!.id)),
      '42501',
    )

    // Índice único parcial de id_externo por espaço: duplica no mesmo espaço falha (23505), em outro espaço passa.
    await esperarErroPg(
      () =>
        banco!.db
          .update(cobrancas)
          .set({ idExterno: 'demo-ext-paga-a' })
          .where(eq(cobrancas.id, unificada.dados.id)),
      '23505',
    )
    const cobrancaB = await criarCobranca(
      executar,
      DONO_B,
      {
        pagadorId: DEMO_IDS.pessoaB1,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Item filial', competencia: '2026-12-01', valorCentavos: 10000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(cobrancaB.ok).toBe(true)
    if (!cobrancaB.ok) return
    await banco.db
      .update(cobrancas)
      .set({ idExterno: 'demo-ext-paga-a' })
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoB), eq(cobrancas.id, cobrancaB.dados.id)))
  })

  it('CA4: cobrança cancelada sai do total em aberto, registra motivo fechado no histórico e recusa cancelamento com recebimento', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const antesEspaco = await obterTotalEmAberto(executar, DONO_A, { agora: AGORA_BASE })
    expect(antesEspaco.ok).toBe(true)
    if (!antesEspaco.ok) return
    // Seed de A tem parcial (faltam R$ 62,00) + atraso Carla (R$ 120,00) + lembretes Carla (R$ 180,00 a vencer + R$ 150,00 vencida)
    // + atraso antigo Marina (R$ 324,00) + 2 parcelas futuras (R$ 100,00 cada) + cobrança avulsa futura Judogi (R$ 120,00)
    // = R$ 1.156,00 em aberto e R$ 594,00 em atraso.
    expect(antesEspaco.dados.totalEmAbertoCentavos).toBe(115600)
    expect(antesEspaco.dados.quantidadeEmAberto).toBe(8)
    expect(antesEspaco.dados.totalEmAtrasoCentavos).toBe(59400)
    expect(antesEspaco.dados.quantidadeEmAtraso).toBe(3)

    const antesCarla = await obterTotalEmAberto(executar, DONO_A, {
      pagadorId: DEMO_IDS.carlaA,
      agora: AGORA_BASE,
    })
    expect(antesCarla.ok).toBe(true)
    if (!antesCarla.ok) return
    expect(antesCarla.dados.totalEmAbertoCentavos).toBe(51200)

    // Cancela a cobrança aberta em atraso (R$ 120,00).
    const cancelada = await cancelarCobranca(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaAtrasoA,
      { motivo: 'isencao' },
      { agora: AGORA_BASE },
    )
    expect(cancelada.ok).toBe(true)
    if (!cancelada.ok) return
    expect(cancelada.dados.situacao).toBe('cancelada')
    expect(cancelada.dados.motivoCancelamento).toBe('isencao')
    expect(cancelada.dados.saldoCentavos).toBe(0)
    expect(cancelada.dados.diasAtraso).toBe(0)
    expect(cancelada.dados.emAtraso).toBe(false)

    // Total em aberto cai exatamente R$ 120,00 -> sobram R$ 1.036,00 em aberto e R$ 474,00 em atraso.
    const depoisEspaco = await obterTotalEmAberto(executar, DONO_A, { agora: AGORA_BASE })
    expect(depoisEspaco.ok).toBe(true)
    if (!depoisEspaco.ok) return
    expect(depoisEspaco.dados.totalEmAbertoCentavos).toBe(103600)
    expect(depoisEspaco.dados.quantidadeEmAberto).toBe(7)
    expect(depoisEspaco.dados.totalEmAtrasoCentavos).toBe(47400)
    expect(depoisEspaco.dados.quantidadeEmAtraso).toBe(2)

    // Evento de cancelamento registra o motivo fechado no histórico.
    const eventosCancelamento = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados })
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.alvoId, DEMO_IDS.cobrancaAtrasoA),
          eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.cancelada),
        ),
      )
    expect(eventosCancelamento).toHaveLength(1)
    expect(eventosCancelamento[0]!.dados).toMatchObject({
      cobrancaId: DEMO_IDS.cobrancaAtrasoA,
      pagadorId: DEMO_IDS.carlaA,
      valorTotalCentavos: 12000,
      situacaoAnterior: 'aberta',
      situacaoNova: 'cancelada',
      motivo: 'isencao',
    })

    // Não permite cancelar cobrança paga nem cobrança com recebimento parcial.
    const cancelarPaga = await cancelarCobranca(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaPagaA,
      { motivo: 'erro_lancamento' },
      { agora: AGORA_BASE },
    )
    expect(cancelarPaga).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    const cancelarParcial = await cancelarCobranca(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaParcialA,
      { motivo: 'erro_lancamento' },
      { agora: AGORA_BASE },
    )
    expect(cancelarParcial).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Não permite registrar recebimento em cobrança cancelada (nem no serviço nem direto no banco).
    const pagarCancelada = await registrarRecebimento(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaAtrasoA,
      { valorCentavos: 1000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(pagarCancelada).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.insert(recebimentos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: DEMO_IDS.cobrancaAtrasoA,
            valorCentavos: 1000,
            taxaCentavos: 0,
            forma: 'pix',
            origem: 'manual',
            registradoPor: DEMO_IDS.donoA,
          }),
        ),
      '23514',
    )

    // CHECK exige motivo se e somente se situacao = 'cancelada'.
    await esperarErroPg(
      () =>
        banco!.db
          .update(cobrancas)
          .set({ situacao: 'cancelada', motivoCancelamento: null })
          .where(eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoA)),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db
          .update(cobrancas)
          .set({ situacao: 'aberta', motivoCancelamento: 'outro' })
          .where(eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoA)),
      '23514',
    )
  })

  it('concorrência: dois recebimentos simultâneos na mesma cobrança não ultrapassam o total', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-11-25',
        itens: [{ descricao: 'Cobrança concorrente', competencia: '2026-11-01', valorCentavos: 16200 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const [r1, r2] = await Promise.all([
      registrarRecebimento(executar, DONO_A, criada.dados.id, { valorCentavos: 10000, forma: 'pix' }, { agora: AGORA_BASE }),
      registrarRecebimento(executar, DONO_A, criada.dados.id, { valorCentavos: 10000, forma: 'pix' }, { agora: AGORA_BASE }),
    ])

    const sucessos = [r1, r2].filter((r) => r.ok)
    const falhas = [r1, r2].filter((r) => !r.ok)
    expect(sucessos).toHaveLength(1)
    expect(falhas).toHaveLength(1)
    expect(falhas[0]).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'O valor passa do que falta pagar: R$ 62,00',
    })

    const estadoFinal = await obterCobranca(executar, DONO_A, criada.dados.id, { agora: AGORA_BASE })
    expect(estadoFinal.ok).toBe(true)
    if (!estadoFinal.ok) return
    expect(estadoFinal.dados.situacao).toBe('parcial')
    expect(estadoFinal.dados.valorRecebidoCentavos).toBe(10000)
    expect(estadoFinal.dados.saldoCentavos).toBe(6200)
    expect(estadoFinal.dados.recebimentos).toHaveLength(1)

    // Mesmo inserção direta no banco acima do total é recusada pelo gatilho adiado (23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.insert(recebimentos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: criada.dados.id,
            valorCentavos: 6201,
            taxaCentavos: 0,
            forma: 'pix',
            origem: 'manual',
            registradoPor: DEMO_IDS.donoA,
          }),
        ),
      '23514',
    )
  })

  it('CA5 e rotas de demonstração: dono cria, recebe parcial, lista com atraso e cancela; equipe recebe 403 e produção recebe 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_BASE })

    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Equipe recebe 403 em todas as rotas de demonstração de cobranças.
    const rotasEquipe: Array<[string, string, unknown?]> = [
      ['GET', '/api/demo/cobrancas'],
      ['GET', '/api/demo/cobrancas/em-aberto'],
      ['GET', `/api/demo/cobrancas/${DEMO_IDS.cobrancaParcialA}`],
      [
        'POST',
        '/api/demo/cobrancas',
        {
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-11-25',
          itens: [{ descricao: 'Tentativa equipe', valorCentavos: 1000 }],
        },
      ],
      [
        'POST',
        `/api/demo/cobrancas/${DEMO_IDS.cobrancaParcialA}/recebimentos`,
        { valorCentavos: 1000, forma: 'pix' },
      ],
      [
        'POST',
        `/api/demo/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/cancelar`,
        { motivo: 'outro' },
      ],
    ]

    for (const [metodo, caminho, corpo] of rotasEquipe) {
      const resp = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: {
            Cookie: cookieEquipeA,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(corpo ? { body: JSON.stringify(corpo) } : {}),
        },
        env,
      )
      expect(resp.status, `${metodo} ${caminho}`).toBe(403)
    }

    // Não permite gravar situacao diretamente pelo corpo da rota (.strict()).
    const tentativaSituacao = await app.request(
      'http://localhost/api/demo/cobrancas',
      {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-11-25',
          situacao: 'paga',
          itens: [{ descricao: 'Tentativa forjar situacao', valorCentavos: 1000 }],
        }),
      },
      env,
    )
    expect(tentativaSituacao.status).toBe(400)

    // Dono cria cobrança de R$ 162,00 vencida em 10/11 e registra recebimento parcial de R$ 100,00.
    const respCriar = await app.request(
      'http://localhost/api/demo/cobrancas',
      {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pagadorId: DEMO_IDS.maeA,
          vencimento: '2026-11-10',
          itens: [
            {
              assinaturaId: DEMO_IDS.assinaturaA2,
              descricao: 'Plano com desconto',
              competencia: '2026-11-01',
              valorCentavos: 16200,
            },
          ],
        }),
      },
      env,
    )
    expect(respCriar.status).toBe(201)
    const { cobranca: cobrancaCriada } = (await respCriar.json()) as { cobranca: CobrancaDetalhadaDto }
    expect(cobrancaCriada.situacao).toBe('aberta')
    expect(cobrancaCriada.diasAtraso).toBe(9)
    expect(cobrancaCriada.saldoCentavos).toBe(16200)

    const respReceber = await app.request(
      `http://localhost/api/demo/cobrancas/${cobrancaCriada.id}/recebimentos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 10000, forma: 'pix' }),
      },
      env,
    )
    expect(respReceber.status).toBe(201)
    const { cobranca: cobrancaParcial } = (await respReceber.json()) as { cobranca: CobrancaDetalhadaDto }
    expect(cobrancaParcial.situacao).toBe('parcial')
    expect(cobrancaParcial.saldoCentavos).toBe(6200)
    expect(cobrancaParcial.diasAtraso).toBe(9)

    // Listagem com filtro de atraso e consulta de total em aberto.
    const respLista = await app.request(
      'http://localhost/api/demo/cobrancas?somenteEmAtraso=true',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(respLista.status).toBe(200)
    const listaJson = (await respLista.json()) as {
      cobrancas: CobrancaDetalhadaDto[]
      resumoEmAberto: ResumoEmAbertoCobrancasDto
    }
    expect(listaJson.cobrancas.every((c) => c.emAtraso)).toBe(true)
    expect(listaJson.cobrancas.some((c) => c.id === cobrancaCriada.id && c.diasAtraso === 9)).toBe(true)

    const respEmAberto = await app.request(
      `http://localhost/api/demo/cobrancas/em-aberto?pagadorId=${DEMO_IDS.maeA}`,
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(respEmAberto.status).toBe(200)
    const emAbertoJson = (await respEmAberto.json()) as { resumoEmAberto: ResumoEmAbertoCobrancasDto }
    expect(emAbertoJson.resumoEmAberto.totalEmAbertoCentavos).toBe(6200)

    // Cancelamento pela rota demo.
    const respCancelar = await app.request(
      `http://localhost/api/demo/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/cancelar`,
      {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'duplicada' }),
      },
      env,
    )
    expect(respCancelar.status).toBe(200)
    const { cobranca: cobrancaCancelada } = (await respCancelar.json()) as { cobranca: CobrancaDetalhadaDto }
    expect(cobrancaCancelada.situacao).toBe('cancelada')
    expect(cobrancaCancelada.motivoCancelamento).toBe('duplicada')

    // Cobrança de outro espaço retorna 404.
    const respOutroEspaco = await app.request(
      `http://localhost/api/demo/cobrancas/${DEMO_IDS.cobrancaPagaB}`,
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(respOutroEspaco.status).toBe(404)

    // Em produção, a rota de demonstração devolve 404 antes mesmo de autenticação.
    const envProducao: Bindings = { ...env, AMBIENTE: 'producao' }
    const respProducao = await app.request(
      'http://localhost/api/demo/cobrancas',
      { headers: { Cookie: cookieDonoA } },
      envProducao,
    )
    expect(respProducao.status).toBe(404)
  })

  it('propriedades e pior caso: cálculos puros de situação, saldo e atraso preservam invariantes em limites extremos e anos bissextos', async () => {
    // Limites realistas extremos: 1 centavo até R$ 10.000.000,00 (1_000_000_000 centavos).
    const totais = [1, 2, 16200, 100_000_000, 1_000_000_000]
    for (const total of totais) {
      const recebidos = [0, 1, Math.floor(total / 2), total - 1, total].filter(
        (v, idx, arr) => v >= 0 && v <= total && arr.indexOf(v) === idx,
      )
      for (const recebido of recebidos) {
        const situacao = calcularSituacaoCobranca(total, recebido, false)
        const saldo = calcularSaldoCobranca(total, recebido, situacao)
        expect(saldo + recebido).toBe(total)
        if (recebido === 0) expect(situacao).toBe('aberta')
        else if (recebido < total) expect(situacao).toBe('parcial')
        else expect(situacao).toBe('paga')

        const atraso = calcularDiasAtrasoCobranca({
          vencimento: '2026-11-10',
          hoje: '2026-11-19',
          saldoCentavos: saldo,
          situacao,
        })
        expect(atraso).toBe(saldo > 0 ? 9 : 0)
      }

      // Cancelada sempre tem saldo 0 e 0 dias de atraso.
      expect(calcularSituacaoCobranca(total, 0, true)).toBe('cancelada')
      expect(calcularSaldoCobranca(total, 0, 'cancelada')).toBe(0)
      expect(
        calcularDiasAtrasoCobranca({
          vencimento: '2020-01-01',
          hoje: '2026-11-19',
          saldoCentavos: total,
          situacao: 'cancelada',
        }),
      ).toBe(0)
    }

    // Ano bissexto (2024) vs não bissexto (2026) e data antiga (> 5 anos).
    expect(calcularDiferencaDiasIso('2024-02-28', '2024-03-01')).toBe(2)
    expect(calcularDiferencaDiasIso('2026-02-28', '2026-03-01')).toBe(1)
    expect(calcularDiferencaDiasIso('2021-11-19', '2026-11-19')).toBe(1826)
    expect(
      calcularDiasAtrasoCobranca({
        vencimento: '2026-11-20',
        hoje: '2026-11-19',
        saldoCentavos: 1000,
        situacao: 'aberta',
      }),
    ).toBe(0)

    // Listagem vazia para pagador sem cobranças devolve lista vazia e resumo zerado.
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)
    const vazia = await listarCobrancas(executar, DONO_A, {
      pagadorId: DEMO_IDS.pessoaA1,
      agora: AGORA_BASE,
    })
    expect(vazia.ok).toBe(true)
    if (!vazia.ok) return
    expect(vazia.dados.cobrancas).toEqual([])
    expect(vazia.dados.resumoEmAberto.totalEmAbertoCentavos).toBe(0)
    expect(vazia.dados.resumoEmAberto.quantidadeEmAberto).toBe(0)
  })
})
