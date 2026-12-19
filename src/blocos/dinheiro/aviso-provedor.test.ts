import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  assinarAvisoPagamentoFalso,
  CABECALHO_ASSINATURA_PAGAMENTO_FALSO,
  criarOrigemWebhookPagamento,
  montarAvisoPagamentoFalso,
  NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
  type ProvedorPagamento,
} from '../integracoes/index.ts'
import { avisosRecebidos, ErroTarefaCodigo, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import {
  avancarEstadoProvedor,
  cobrancaItens,
  cobrancas,
  ESTADOS_PROVEDOR_COBRANCA,
  ID_ENCAIXE_PENDENCIAS_PROVEDOR,
  LIMITE_ID_EXTERNO_COBRANCA,
  LIMITE_ID_EXTERNO_RECEBIMENTO,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  mapearFormaPagamentoProvedor,
  obterOrdemEstadoProvedor,
  processarAvisoPagamentoProvedorNoBanco,
  recebimentos,
  TIPOS_EVENTO_COBRANCA,
  type EstadoProvedorCobranca,
} from './index.ts'
import type { DefinicaoOrigemWebhook } from '../../servidor/webhooks.ts'

const SEGREDO_AUTH_TESTE = 'a'.repeat(40)
const SEGREDO_WEBHOOK_TESTE = ['segredo', 'webhook', 'pagamento', 'int3'].join('-')
const CHAVE_RESEND_SINTETICA = ['re', 'int3', 'teste', 'sintetico'].join('_')
const MOMENTO_FIXO = new Date('2026-12-19T16:00:00.000Z')
const DATA_PAGAMENTO_FIXA = new Date('2026-12-19T15:45:00.000Z')

function criarEnvTeste(overrides: Partial<Bindings> = {}): Bindings {
  return {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_AUTH_TESTE,
    RESEND_API_KEY: CHAVE_RESEND_SINTETICA,
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    WEBHOOK_TESTE_SEGREDO: SEGREDO_WEBHOOK_TESTE,
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    ...overrides,
  }
}

async function montarAmbienteHttp(opcoes: { origensWebhook?: ReadonlyMap<string, DefinicaoOrigemWebhook> } = {}) {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora: MOMENTO_FIXO })

  const codigos = new Map<string, string>()
  const pendencias: Promise<unknown>[] = []

  const fetchEmail = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
    const match = body.text?.match(/\b(\d{6})\b/)
    if (body.to?.[0] && match?.[1]) {
      codigos.set(body.to[0], match[1])
    }
    return new Response(JSON.stringify({ id: 'email_int3_teste' }), { status: 200 })
  }

  const app = criarApp({
    agora: () => MOMENTO_FIXO,
    fetchEmail,
    origensWebhook: opcoes.origensWebhook,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    processarTarefaAgora: (_env, alvo, opcoesTarefa) =>
      processarTarefaAgoraNoBanco(banco.db, alvo, opcoesTarefa),
    agendarSegundoPlano: (promessa) => {
      pendencias.push(promessa)
    },
  })

  async function drenarSegundoPlano() {
    while (pendencias.length > 0) {
      await Promise.all(pendencias.splice(0, pendencias.length))
    }
  }

  async function autenticar(email: string, env: Bindings): Promise<string> {
    const r1 = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.91' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(r1.status).toBe(200)
    await drenarSegundoPlano()
    const codigo = codigos.get(email)
    expect(codigo).toMatch(/^\d{6}$/)

    const r2 = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.91' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(r2.status).toBe(200)
    return concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: r2,
      ip: '198.51.100.91',
    })
  }

  async function criarCobrancaComProvedor(params: {
    espacoId?: string
    pagadorId?: string
    valorCentavos?: number
    idExterno: string
    estadoProvedor?: EstadoProvedorCobranca | null
    situacao?: 'aberta' | 'parcial' | 'paga' | 'cancelada'
  }) {
    const espacoId = params.espacoId ?? DEMO_IDS.espacoA
    const pagadorId = params.pagadorId ?? (espacoId === DEMO_IDS.espacoA ? DEMO_IDS.carlaA : DEMO_IDS.pessoaB1)
    const valorCentavos = params.valorCentavos ?? 18_000
    const cobrancaId = gerarId()
    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values({
        id: cobrancaId,
        espacoId,
        pagadorId,
        vencimento: '2027-01-10',
        valorTotalCentavos: valorCentavos,
        situacao: params.situacao ?? 'aberta',
        estadoProvedor: params.estadoProvedor === undefined ? 'criada' : params.estadoProvedor,
        idExterno: params.idExterno,
        linkPagamento: `https://pagamento-falso.teste.invalid/cobrancas/${params.idExterno}`,
        motivoCancelamento: params.situacao === 'cancelada' ? 'isencao' : null,
      })
      const itensValores: number[] = []
      let restante = valorCentavos
      while (restante > 0) {
        const parcela = Math.min(restante, LIMITE_MAX_VALOR_CENTAVOS)
        itensValores.push(parcela)
        restante -= parcela
      }
      await tx.insert(cobrancaItens).values(
        itensValores.map((valor, idx) => ({
          id: gerarId(),
          espacoId,
          cobrancaId,
          assinaturaId: null,
          tipo: 'avulsa' as const,
          descricao: itensValores.length > 1 ? `Cobrança com provedor (${idx + 1})` : 'Cobrança com provedor',
          competencia: null,
          motivoAjuste: null,
          valorCentavos: valor,
        })),
      )
    })
    return cobrancaId
  }

  return { banco, app, autenticar, drenarSegundoPlano, criarCobrancaComProvedor }
}

describe('avisos do provedor e baixa automática (INT.3)', () => {
  let bancoAtual: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (bancoAtual) {
      await bancoAtual.fechar()
      bancoAtual = undefined
    }
  })

  it('CA1: aviso de recebido cria recebimento com origem provedor, forma e taxa, marca cobrança como paga e grava dinheiro.pagamento_recebido na mesma transação só com IDs', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()
    const cookieOperador = await ctx.autenticar(DEMO_EMAILS.membroAmbos, env)

    const idExterno = `falso_cob_ca1_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 18_000,
      estadoProvedor: 'criada',
    })

    // Entrega pelo caminho real de teste (POST /api/rahz/teste/pagar/:id -> POST /webhooks/pagamento-falso).
    const res = await ctx.app.fetch(
      new Request(`http://localhost/api/rahz/teste/pagar/${idExterno}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieOperador,
          'CF-Connecting-IP': '198.51.100.91',
        },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          valorRecebidoCentavos: 18_000,
          taxaCentavos: 199,
          forma: 'pix',
          estado: 'recebida',
          data: DATA_PAGAMENTO_FIXA.toISOString(),
        }),
      }),
      env,
    )
    expect(res.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [cobranca] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, cobrancaId)))
    expect(cobranca).toMatchObject({
      id: cobrancaId,
      situacao: 'paga',
      estadoProvedor: 'recebida',
      pendenciaProvedor: null,
    })

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, DEMO_IDS.espacoA), eq(recebimentos.cobrancaId, cobrancaId)))
    expect(listaRecebimentos).toHaveLength(1)
    expect(listaRecebimentos[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      cobrancaId,
      valorCentavos: 18_000,
      taxaCentavos: 199,
      forma: 'pix',
      origem: 'provedor',
      idExterno,
      registradoPor: null,
      desfeitoEm: null,
    })
    expect(listaRecebimentos[0]?.recebidoEm.toISOString()).toBe(DATA_PAGAMENTO_FIXA.toISOString())

    const eventosGerados = await ctx.banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.alvoId, cobrancaId),
          eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.pagamentoRecebido),
        ),
      )
    expect(eventosGerados).toHaveLength(1)
    expect(eventosGerados[0]).toMatchObject({
      tipo: 'dinheiro.pagamento_recebido',
      pessoaId: DEMO_IDS.carlaA,
      alvoTipo: 'cobranca',
      alvoId: cobrancaId,
      dados: {
        recebimentoId: listaRecebimentos[0]!.id,
        cobrancaId,
        pagadorId: DEMO_IDS.carlaA,
        valorCentavos: 18_000,
        taxaCentavos: 199,
        forma: 'pix',
        origem: 'provedor',
        situacaoAnterior: 'aberta',
        situacaoNova: 'paga',
        estadoProvedorAnterior: 'criada',
        estadoProvedorNovo: 'recebida',
        saldoCentavos: 0,
      },
    })
    // Nenhum dado pessoal no JSON do evento.
    const eventoJson = JSON.stringify(eventosGerados[0]!.dados)
    expect(eventoJson).not.toContain('Carla')
    expect(eventoJson).not.toContain('@')
  })

  it('CA2: o mesmo aviso chegando 2 vezes (mesmo idEvento ou novo idEvento com o mesmo id externo de pagamento) cria 1 recebimento só', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const idExterno = `falso_cob_ca2_${gerarId().slice(0, 8)}`
    const idPagamento = `pag_ext_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 20_000,
    })

    // 1. Primeiro aviso com idEvento = evt_1 e idPagamentoExterno = idPagamento.
    const aviso1 = montarAvisoPagamentoFalso({
      idEvento: `evt_ca2_1_${gerarId().slice(0, 8)}`,
      idExterno,
      idPagamentoExterno: idPagamento,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 10_000,
      taxaCentavos: 150,
      forma: 'boleto',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinado1 = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, aviso1)

    const r1 = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado1.assinatura,
        },
        body: assinado1.corpoTexto,
      }),
      env,
    )
    expect(r1.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // 2. Reenvio idêntico do mesmo aviso (mesmo idEvento): deduplicado em privado.avisos_recebidos.
    const r2 = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado1.assinatura,
        },
        body: assinado1.corpoTexto,
      }),
      env,
    )
    expect(r2.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // 3. Novo aviso com idEvento DIFERENTE mas o MESMO idPagamentoExterno: deduplicado em public.recebimentos.
    // Como a cobrança é de R$ 200 e o pagamento foi de R$ 100 (parcial), se não houvesse idempotência
    // pelo id externo do pagamento criaria um 2o recebimento de R$ 100!
    const aviso3 = montarAvisoPagamentoFalso({
      idEvento: `evt_ca2_2_${gerarId().slice(0, 8)}`,
      idExterno,
      idPagamentoExterno: idPagamento,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 10_000,
      taxaCentavos: 150,
      forma: 'boleto',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinado3 = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, aviso3)

    const r3 = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado3.assinatura,
        },
        body: assinado3.corpoTexto,
      }),
      env,
    )
    expect(r3.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, DEMO_IDS.espacoA), eq(recebimentos.cobrancaId, cobrancaId)))
    expect(listaRecebimentos).toHaveLength(1)
    expect(listaRecebimentos[0]).toMatchObject({
      valorCentavos: 10_000,
      taxaCentavos: 150,
      forma: 'boleto',
      origem: 'provedor',
      idExterno: idPagamento,
    })

    const [cobranca] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobranca?.situacao).toBe('parcial')
    expect(cobranca?.estadoProvedor).toBe('recebida')

    const eventosGerados = await ctx.banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.alvoId, cobrancaId),
          eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.pagamentoRecebido),
        ),
      )
    expect(eventosGerados).toHaveLength(1)
  })

  it('CA3: aviso de confirmado muda estado_provedor para confirmada, não altera situação e não cria recebimento', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const idExterno = `falso_cob_ca3_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 16_200,
      estadoProvedor: 'criada',
    })

    const aviso = montarAvisoPagamentoFalso({
      idEvento: `evt_ca3_${gerarId().slice(0, 8)}`,
      idExterno,
      espacoId: DEMO_IDS.espacoA,
      estado: 'confirmada',
      valorRecebidoCentavos: 16_200,
      taxaCentavos: 199,
      forma: 'pix',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinado = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, aviso)

    const res = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado.assinatura,
        },
        body: assinado.corpoTexto,
      }),
      env,
    )
    expect(res.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [cobranca] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobranca).toMatchObject({
      situacao: 'aberta',
      estadoProvedor: 'confirmada',
      pendenciaProvedor: null,
    })

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(eq(recebimentos.cobrancaId, cobrancaId))
    expect(listaRecebimentos).toEqual([])

    const eventosGerados = await ctx.banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.alvoId, cobrancaId),
          eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.pagamentoRecebido),
        ),
      )
    expect(eventosGerados).toEqual([])
  })

  it('CA4: aviso de confirmado que chega depois do recebido não muda estado nem cria recebimento extra (estado só avança)', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const idExterno = `falso_cob_ca4_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 18_000,
      estadoProvedor: 'criada',
    })

    // 1. Chega primeiro o aviso "recebida".
    const avisoRecebida = montarAvisoPagamentoFalso({
      idEvento: `evt_ca4_rec_${gerarId().slice(0, 8)}`,
      idExterno,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 18_000,
      taxaCentavos: 250,
      forma: 'cartao',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinadoRec = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoRecebida)
    const rRec = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoRec.assinatura,
        },
        body: assinadoRec.corpoTexto,
      }),
      env,
    )
    expect(rRec.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [cobrancaAntes] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobrancaAntes?.estadoProvedor).toBe('recebida')
    expect(cobrancaAntes?.situacao).toBe('paga')

    // 2. Chega depois um aviso atrasado "confirmada" (e outro "criada"): nenhum pode recuar estado_provedor.
    for (const estadoAtrasado of ['confirmada', 'criada'] as const) {
      const avisoAtrasado = montarAvisoPagamentoFalso({
        idEvento: `evt_ca4_${estadoAtrasado}_${gerarId().slice(0, 8)}`,
        idExterno,
        espacoId: DEMO_IDS.espacoA,
        estado: estadoAtrasado,
        valorRecebidoCentavos: 18_000,
        taxaCentavos: 250,
        forma: 'cartao',
        data: DATA_PAGAMENTO_FIXA,
      })
      const assinadoAtrasado = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoAtrasado)
      const rAtrasado = await ctx.app.fetch(
        new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.91',
            [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoAtrasado.assinatura,
          },
          body: assinadoAtrasado.corpoTexto,
        }),
        env,
      )
      expect(rAtrasado.status).toBe(200)
      await ctx.drenarSegundoPlano()
    }

    const [cobrancaDepois] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobrancaDepois?.estadoProvedor).toBe('recebida')
    expect(cobrancaDepois?.situacao).toBe('paga')

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(eq(recebimentos.cobrancaId, cobrancaId))
    expect(listaRecebimentos).toHaveLength(1)
  })

  it('CA5: aviso com assinatura errada recebe 401 e não muda cobrança, recebimentos, avisos ou tarefas', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const idExterno = `falso_cob_ca5_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 18_000,
      estadoProvedor: 'criada',
    })

    const avisosAntes = await ctx.banco.db.select().from(avisosRecebidos)
    const tarefasAntes = await ctx.banco.db.select().from(tarefas)

    const aviso = montarAvisoPagamentoFalso({
      idEvento: `evt_ca5_${gerarId().slice(0, 8)}`,
      idExterno,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 18_000,
      taxaCentavos: 100,
      forma: 'pix',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinadoComSegredoErrado = await assinarAvisoPagamentoFalso('segredo-errado', aviso)

    const res = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoComSegredoErrado.assinatura,
        },
        body: assinadoComSegredoErrado.corpoTexto,
      }),
      env,
    )
    expect(res.status).toBe(401)
    await ctx.drenarSegundoPlano()

    const [cobranca] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobranca).toMatchObject({
      situacao: 'aberta',
      estadoProvedor: 'criada',
      pendenciaProvedor: null,
    })
    expect(await ctx.banco.db.select().from(recebimentos).where(eq(recebimentos.cobrancaId, cobrancaId))).toEqual([])
    expect(await ctx.banco.db.select().from(avisosRecebidos)).toEqual(avisosAntes)
    expect(await ctx.banco.db.select().from(tarefas)).toEqual(tarefasAntes)
  })

  it('estorno vira pendência para o dono conferir (sem estorno automático), aparece no Hoje do dono, oculta para equipe e pode ser conferido apenas pelo dono', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()
    const cookieDonoA = await ctx.autenticar(DEMO_EMAILS.donoA, env)
    const cookieEquipeA = await ctx.autenticar(DEMO_EMAILS.equipeA, env)
    const cookieDonoB = await ctx.autenticar(DEMO_EMAILS.donoB, env)

    const idExterno = `falso_cob_estorno_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 18_000,
      estadoProvedor: 'criada',
    })

    // 1. Primeiro recebe o pagamento.
    const avisoRec = montarAvisoPagamentoFalso({
      idEvento: `evt_est_rec_${gerarId().slice(0, 8)}`,
      idExterno,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 18_000,
      taxaCentavos: 199,
      forma: 'pix',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinadoRec = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoRec)
    const rRec = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoRec.assinatura,
        },
        body: assinadoRec.corpoTexto,
      }),
      env,
    )
    expect(rRec.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // 2. Depois chega o aviso de estorno.
    const avisoEstorno = montarAvisoPagamentoFalso({
      idEvento: `evt_est_${gerarId().slice(0, 8)}`,
      idExterno,
      espacoId: DEMO_IDS.espacoA,
      estado: 'estornada',
      valorRecebidoCentavos: 18_000,
      taxaCentavos: 0,
      forma: 'pix',
      data: MOMENTO_FIXO,
    })
    const assinadoEst = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoEstorno)
    const rEst = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoEst.assinatura,
        },
        body: assinadoEst.corpoTexto,
      }),
      env,
    )
    expect(rEst.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // Sem estorno automático: recebimento permanece intacto, situação permanece paga, estado permanece recebida,
    // mas pendencia_provedor fica marcada como 'estorno'.
    const [cobranca] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaId))
    expect(cobranca).toMatchObject({
      situacao: 'paga',
      estadoProvedor: 'recebida',
      pendenciaProvedor: 'estorno',
    })
    expect(cobranca?.pendenciaProvedorEm).not.toBeNull()

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(eq(recebimentos.cobrancaId, cobrancaId))
    expect(listaRecebimentos).toHaveLength(1)
    expect(listaRecebimentos[0]?.desfeitoEm).toBeNull()

    const eventosEstorno = await ctx.banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.alvoId, cobrancaId), eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.estornoPendente)))
    expect(eventosEstorno).toHaveLength(1)

    // 3. Hoje mostra cartão de estorno para o dono e NÃO mostra para a equipe.
    const rHojeDono = await ctx.app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(rHojeDono.status).toBe(200)
    const hojeDono = (await rHojeDono.json()) as {
      cartoes: Array<{ id: string; titulo: string; conteudo: { tipo: string; mensagem?: string } }>
    }
    const cartaoPendencia = hojeDono.cartoes.find((c) => c.id === ID_ENCAIXE_PENDENCIAS_PROVEDOR)
    expect(cartaoPendencia).toBeDefined()
    expect(cartaoPendencia?.titulo).toBe('Estorno do provedor para conferir')
    expect(cartaoPendencia?.conteudo.mensagem).toContain('R$ 180,00')
    expect(cartaoPendencia?.conteudo.mensagem).not.toContain('Carla')

    const rHojeEquipe = await ctx.app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: cookieEquipeA },
      }),
      env,
    )
    expect(rHojeEquipe.status).toBe(200)
    const hojeEquipe = (await rHojeEquipe.json()) as { cartoes: Array<{ id: string }> }
    expect(hojeEquipe.cartoes.find((c) => c.id === ID_ENCAIXE_PENDENCIAS_PROVEDOR)).toBeUndefined()

    // 4. Equipe recebe 403 e dono de outro espaço recebe 404 ao tentar conferir pendência.
    const rConferirEquipe = await ctx.app.fetch(
      new Request(`http://localhost/api/cobrancas/${cobrancaId}/conferir-pendencia`, {
        method: 'POST',
        headers: { Cookie: cookieEquipeA },
      }),
      env,
    )
    expect(rConferirEquipe.status).toBe(403)

    const rConferirOutroEspaco = await ctx.app.fetch(
      new Request(`http://localhost/api/cobrancas/${cobrancaId}/conferir-pendencia`, {
        method: 'POST',
        headers: { Cookie: cookieDonoB },
      }),
      env,
    )
    expect(rConferirOutroEspaco.status).toBe(404)

    // 5. Dono A confere a pendência -> limpa pendenciaProvedor, grava evento e some do Hoje.
    const rConferirDono = await ctx.app.fetch(
      new Request(`http://localhost/api/cobrancas/${cobrancaId}/conferir-pendencia`, {
        method: 'POST',
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(rConferirDono.status).toBe(200)
    const corpoConferir = (await rConferirDono.json()) as {
      cobranca: { pendenciaProvedor: string | null; pendenciaProvedorEm: string | null; situacao: string }
    }
    expect(corpoConferir.cobranca).toMatchObject({
      pendenciaProvedor: null,
      pendenciaProvedorEm: null,
      situacao: 'paga',
    })

    // Segunda chamada sem pendência devolve 409.
    const rConferirRepetido = await ctx.app.fetch(
      new Request(`http://localhost/api/cobrancas/${cobrancaId}/conferir-pendencia`, {
        method: 'POST',
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(rConferirRepetido.status).toBe(409)

    const rHojeApos = await ctx.app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    const hojeApos = (await rHojeApos.json()) as { cartoes: Array<{ id: string }> }
    expect(hojeApos.cartoes.find((c) => c.id === ID_ENCAIXE_PENDENCIAS_PROVEDOR)).toBeUndefined()
  })

  it('adaptador de provedor real (INT.2) plugado via criarOrigemWebhookPagamento só traduz o aviso e aciona a mesma baixa automática', async () => {
    const adaptadorSimulado: ProvedorPagamento = {
      nome: 'provedor-real-simulado',
      async criarCliente() {
        return { idExterno: 'cli_1' }
      },
      async criarCobranca() {
        return {
          idExterno: 'cob_1',
          linkPagamento: 'https://provedor.teste.invalid/1',
          pixCopiaECola: '000201',
          enderecoBoleto: 'https://provedor.teste.invalid/1.pdf',
          estado: 'criada',
        }
      },
      async cancelarCobranca() {
        return { idExterno: 'cob_1', cancelada: true }
      },
      async consultar() {
        return null
      },
      async conferirAviso({ segredo, headers }) {
        return headers.get('X-Token-Real') === segredo
      },
      traduzirAviso(corpo) {
        if (
          typeof corpo.event_id !== 'string' ||
          typeof corpo.charge_id !== 'string' ||
          typeof corpo.tenant_id !== 'string' ||
          typeof corpo.amount_cents !== 'number'
        ) {
          return null
        }
        return {
          idEventoExterno: corpo.event_id,
          idExterno: corpo.charge_id,
          idPagamentoExterno: typeof corpo.payment_id === 'string' ? corpo.payment_id : corpo.charge_id,
          espacoId: corpo.tenant_id,
          estado: corpo.status === 'PAID' ? 'recebida' : 'confirmada',
          valorRecebidoCentavos: corpo.amount_cents,
          taxaCentavos: typeof corpo.fee_cents === 'number' ? corpo.fee_cents : 0,
          data: new Date(String(corpo.paid_at)),
          forma: 'pix',
        }
      },
    }

    const origemRealSimulada = criarOrigemWebhookPagamento({
      nomeOrigem: 'pagamento-real-simulado',
      provedor: adaptadorSimulado,
      obterSegredo: (env) => env?.WEBHOOK_TESTE_SEGREDO,
    })

    const ctx = await montarAmbienteHttp({
      origensWebhook: new Map([['pagamento-real-simulado', origemRealSimulada]]),
    })
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const idExterno = `real_cob_${gerarId().slice(0, 8)}`
    const cobrancaId = await ctx.criarCobrancaComProvedor({
      idExterno,
      valorCentavos: 15_000,
      estadoProvedor: 'criada',
    })

    const res = await ctx.app.fetch(
      new Request('http://localhost/webhooks/pagamento-real-simulado', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          'X-Token-Real': SEGREDO_WEBHOOK_TESTE,
        },
        body: JSON.stringify({
          event_id: `evt_real_${gerarId().slice(0, 8)}`,
          charge_id: idExterno,
          payment_id: `pay_real_${gerarId().slice(0, 8)}`,
          tenant_id: DEMO_IDS.espacoA,
          status: 'PAID',
          amount_cents: 15_000,
          fee_cents: 99,
          paid_at: DATA_PAGAMENTO_FIXA.toISOString(),
        }),
      }),
      env,
    )
    expect(res.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [cobranca] = await ctx.banco.db.select().from(cobrancas).where(eq(cobrancas.id, cobrancaId))
    expect(cobranca).toMatchObject({ situacao: 'paga', estadoProvedor: 'recebida' })

    const listaRecebimentos = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(eq(recebimentos.cobrancaId, cobrancaId))
    expect(listaRecebimentos).toHaveLength(1)
    expect(listaRecebimentos[0]).toMatchObject({
      origem: 'provedor',
      forma: 'pix',
      valorCentavos: 15_000,
      taxaCentavos: 99,
    })
  })

  it('isolamento entre espaços, pagamento divergente em cobrança cancelada/paga e zero dados pessoais em logs e Sentry', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()
    const logsWarn: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((msg: unknown) => {
      logsWarn.push(String(msg))
    })

    const idExternoA = `falso_cob_iso_${gerarId().slice(0, 8)}`
    const cobrancaIdA = await ctx.criarCobrancaComProvedor({
      espacoId: DEMO_IDS.espacoA,
      idExterno: idExternoA,
      valorCentavos: 18_000,
      estadoProvedor: 'criada',
    })

    // 1. Aviso dizendo espacoB tentando pagar idExterno pertencente ao espacoA não altera nada em A.
    const avisoCruzado = montarAvisoPagamentoFalso({
      idEvento: `evt_cruzado_${gerarId().slice(0, 8)}`,
      idExterno: idExternoA,
      espacoId: DEMO_IDS.espacoB,
      estado: 'recebida',
      valorRecebidoCentavos: 18_000,
      taxaCentavos: 100,
      forma: 'pix',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinadoCruzado = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoCruzado)
    const rCruzado = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoCruzado.assinatura,
        },
        body: assinadoCruzado.corpoTexto,
      }),
      env,
    )
    expect(rCruzado.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [cobrancaAAposCruzado] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaIdA))
    expect(cobrancaAAposCruzado).toMatchObject({ situacao: 'aberta', estadoProvedor: 'criada' })

    // 2. Pagamento divergente em cobrança cancelada vira pendência sem violar integridade do banco.
    const idExternoCancelada = `falso_cob_canc_${gerarId().slice(0, 8)}`
    const cobrancaCanceladaId = await ctx.criarCobrancaComProvedor({
      espacoId: DEMO_IDS.espacoA,
      idExterno: idExternoCancelada,
      valorCentavos: 12_000,
      situacao: 'cancelada',
      estadoProvedor: 'criada',
    })
    const avisoDivergente = montarAvisoPagamentoFalso({
      idEvento: `evt_div_${gerarId().slice(0, 8)}`,
      idExterno: idExternoCancelada,
      espacoId: DEMO_IDS.espacoA,
      estado: 'recebida',
      valorRecebidoCentavos: 12_000,
      taxaCentavos: 50,
      forma: 'outro',
      data: DATA_PAGAMENTO_FIXA,
    })
    const assinadoDiv = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, avisoDivergente)
    const rDiv = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.91',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinadoDiv.assinatura,
        },
        body: assinadoDiv.corpoTexto,
      }),
      env,
    )
    expect(rDiv.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const [canceladaApos] = await ctx.banco.db
      .select()
      .from(cobrancas)
      .where(eq(cobrancas.id, cobrancaCanceladaId))
    expect(canceladaApos).toMatchObject({
      situacao: 'cancelada',
      estadoProvedor: 'recebida',
      pendenciaProvedor: 'pagamento_divergente',
    })
    expect(
      await ctx.banco.db.select().from(recebimentos).where(eq(recebimentos.cobrancaId, cobrancaCanceladaId)),
    ).toEqual([])

    // 3. Nenhum dado pessoal em logs nem no evento do Sentry.
    const textoLogs = logsWarn.join('\n')
    expect(textoLogs).toContain('COBRANCA_NAO_ENCONTRADA')
    expect(textoLogs).toContain('PAGAMENTO_DIVERGENTE')
    expect(textoLogs).not.toContain('Carla')
    expect(textoLogs).not.toContain('@demo.example')
    expect(textoLogs).not.toContain(SEGREDO_WEBHOOK_TESTE)

    const eventoSentry = sanitizarEventoSentry({
      message: 'AVISO_VALOR_INVALIDO',
      request: {
        method: 'POST',
        url: `/api/cobrancas/${cobrancaIdA}/conferir-pendencia`,
      },
      tags: {
        origem: 'webhook',
        codigo: 'AVISO_VALOR_INVALIDO',
      },
    })
    expect(eventoSentry?.message).toBe('AVISO_VALOR_INVALIDO')
    expect(eventoSentry?.request?.url).toBe('/api/cobrancas/:param/conferir-pendencia')
    expect(eventoSentry?.tags?.codigo).toBe('AVISO_VALOR_INVALIDO')
  })

  it('pior caso e propriedades: monotonicidade de estado, mapeamento de forma, limites extremos, valores inválidos e múltiplos estornos no Hoje', async () => {
    // Propriedade: estado_provedor nunca recua para qualquer par (atual, novo).
    const estadosPossiveis: Array<EstadoProvedorCobranca | null> = [null, ...ESTADOS_PROVEDOR_COBRANCA]
    for (const atual of estadosPossiveis) {
      for (const novo of ESTADOS_PROVEDOR_COBRANCA) {
        const resultado = avancarEstadoProvedor(atual, novo)
        expect(obterOrdemEstadoProvedor(resultado)).toBeGreaterThanOrEqual(
          obterOrdemEstadoProvedor(atual),
        )
        expect(obterOrdemEstadoProvedor(resultado)).toBeGreaterThanOrEqual(
          obterOrdemEstadoProvedor(novo),
        )
      }
    }

    // Mapeamento fechado de formas do provedor para formas aceitas em public.recebimentos.
    expect(mapearFormaPagamentoProvedor('pix')).toBe('pix')
    expect(mapearFormaPagamentoProvedor('boleto')).toBe('boleto')
    expect(mapearFormaPagamentoProvedor('cartao')).toBe('cartao')
    expect(mapearFormaPagamentoProvedor('outro')).toBe('transferencia')
    expect(mapearFormaPagamentoProvedor(undefined)).toBe('transferencia')

    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()
    const cookieDonoA = await ctx.autenticar(DEMO_EMAILS.donoA, env)

    // Pior caso realista: valores nos limites máximos do schema, IDs no limite máximo de caracteres e data antiga.
    const idExternoLimite = 'x'.repeat(LIMITE_ID_EXTERNO_COBRANCA)
    const idPagamentoLimite = 'p'.repeat(LIMITE_ID_EXTERNO_RECEBIMENTO)
    const cobrancaLimiteId = await ctx.criarCobrancaComProvedor({
      idExterno: idExternoLimite,
      valorCentavos: LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
      estadoProvedor: null,
    })

    const resLimite = await comTransacaoSistemaNoBanco(ctx.banco.db, DEMO_IDS.espacoA, (tx) =>
      processarAvisoPagamentoProvedorNoBanco(
        tx as unknown as TransacaoNodePg,
        {
          espacoId: DEMO_IDS.espacoA,
          idEventoExterno: 'evt_limite',
          idExterno: idExternoLimite,
          idPagamentoExterno: idPagamentoLimite,
          estado: 'recebida',
          valorRecebidoCentavos: LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
          taxaCentavos: LIMITE_MAX_VALOR_CENTAVOS,
          data: new Date('2020-01-01T00:00:00.000Z'),
          forma: 'outro',
        },
        { agora: MOMENTO_FIXO },
      ),
    )
    expect(resLimite.acao).toBe('pagamento_recebido')
    const [recLimite] = await ctx.banco.db
      .select()
      .from(recebimentos)
      .where(eq(recebimentos.cobrancaId, cobrancaLimiteId))
    expect(recLimite).toMatchObject({
      valorCentavos: LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
      taxaCentavos: LIMITE_MAX_VALOR_CENTAVOS,
      forma: 'transferencia',
      idExterno: idPagamentoLimite,
    })

    // Valores inválidos lançam ErroTarefaCodigo('AVISO_VALOR_INVALIDO') sem mutar cobrança.
    for (const valorInvalido of [null, 0, -100, LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS + 1]) {
      await expect(
        comTransacaoSistemaNoBanco(ctx.banco.db, DEMO_IDS.espacoA, (tx) =>
          processarAvisoPagamentoProvedorNoBanco(tx as unknown as TransacaoNodePg, {
            espacoId: DEMO_IDS.espacoA,
            idEventoExterno: 'evt_invalido',
            idExterno: idExternoLimite,
            estado: 'recebida',
            valorRecebidoCentavos: valorInvalido,
            taxaCentavos: 0,
            data: DATA_PAGAMENTO_FIXA,
          }),
        ),
      ).rejects.toThrow(ErroTarefaCodigo)
    }

    // Múltiplos estornos (2 itens) no Hoje com valor alto em R$ formatado em pt-BR e plural correto.
    const cobEst1 = await ctx.criarCobrancaComProvedor({
      idExterno: `falso_est_1_${gerarId().slice(0, 8)}`,
      valorCentavos: 1_250_000,
    })
    const cobEst2 = await ctx.criarCobrancaComProvedor({
      idExterno: `falso_est_2_${gerarId().slice(0, 8)}`,
      valorCentavos: 18_000,
    })
    await ctx.banco.db
      .update(cobrancas)
      .set({ pendenciaProvedor: 'estorno', pendenciaProvedorEm: MOMENTO_FIXO })
      .where(eq(cobrancas.id, cobEst1))
    await ctx.banco.db
      .update(cobrancas)
      .set({ pendenciaProvedor: 'estorno', pendenciaProvedorEm: MOMENTO_FIXO })
      .where(eq(cobrancas.id, cobEst2))

    const rHoje = await ctx.app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    expect(rHoje.status).toBe(200)
    const hoje = (await rHoje.json()) as {
      cartoes: Array<{
        id: string
        titulo: string
        conteudo: { tipo: string; itens?: Array<{ titulo: string; detalhe?: string }> }
      }>
    }
    const cartaoLista = hoje.cartoes.find((c) => c.id === ID_ENCAIXE_PENDENCIAS_PROVEDOR)
    expect(cartaoLista?.titulo).toBe('Estornos do provedor para conferir (2)')
    expect(cartaoLista?.conteudo.tipo).toBe('lista')
    expect(cartaoLista?.conteudo.itens).toHaveLength(2)
    const detalhes = cartaoLista?.conteudo.itens?.map((i) => i.detalhe ?? '').join(' | ') ?? ''
    expect(detalhes).toContain('R$ 12.500,00')
    expect(detalhes).not.toContain('undefined')
    expect(detalhes).not.toContain('NaN')
  })
})
