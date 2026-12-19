import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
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
import { cobrancas, recebimentos } from '../dinheiro/index.ts'
import { avisosRecebidos, gerarId, tarefas } from '../nucleo/index.ts'
import {
  assinarAvisoPagamentoFalso,
  CABECALHO_ASSINATURA_PAGAMENTO_FALSO,
  criarProvedorPagamentoFalso,
  montarAvisoPagamentoFalso,
  NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
  TIPO_TAREFA_WEBHOOK_PAGAMENTO_FALSO,
} from './index.ts'

const SEGREDO_AUTH_TESTE = 'a'.repeat(40)
const SEGREDO_WEBHOOK_TESTE = ['segredo', 'webhook', 'pagamento', 'int1'].join('-')
const CHAVE_RESEND_SINTETICA = ['re', 'int1', 'teste', 'sintetico'].join('_')
const MOMENTO_FIXO = new Date('2026-12-19T15:00:00.000Z')

function criarEnvTeste(overrides: Partial<Bindings> = {}): Bindings {
  return {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_AUTH_TESTE,
    RESEND_API_KEY: CHAVE_RESEND_SINTETICA,
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    WEBHOOK_TESTE_SEGREDO: SEGREDO_WEBHOOK_TESTE,
    // CONEXOES_CHAVE_CIFRA intencionalmente omitida: provedor falso e rota pagar não dependem dela.
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    ...overrides,
  }
}

async function montarAmbienteHttp() {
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
    return new Response(JSON.stringify({ id: 'email_int1_teste' }), { status: 200 })
  }

  const app = criarApp({
    agora: () => MOMENTO_FIXO,
    fetchEmail,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    processarTarefaAgora: (_env, alvo, opcoes) =>
      processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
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
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.88' },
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
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.88' },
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
      ip: '198.51.100.88',
    })
  }

  return { banco, app, autenticar, drenarSegundoPlano }
}

describe('porta do provedor de pagamento, provedor falso e rota pagar (INT.1)', () => {
  let bancoAtual: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (bancoAtual) {
      await bancoAtual.fechar()
      bancoAtual = undefined
    }
  })

  it('CA1: provedor falso cria cliente e cobrança de teste com link, Pix copia-e-cola, endereço de boleto, idempotência, consulta e cancelamento', async () => {
    const provedor = criarProvedorPagamentoFalso()
    const cobrancaId = gerarId()

    const cliente = await provedor.criarCliente({
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.maeA,
      nome: 'Responsável Teste',
      chaveIdempotencia: DEMO_IDS.maeA,
    })
    expect(cliente.idExterno).toMatch(/^falso_cli_[0-9a-f]{24}$/)

    const c1 = await provedor.criarCobranca({
      espacoId: DEMO_IDS.espacoA,
      cobrancaId,
      clienteIdExterno: cliente.idExterno,
      valorCentavos: 18_000,
      vencimento: '2027-01-10',
      descricao: 'Mensalidade de teste',
      chaveIdempotencia: cobrancaId,
    })

    expect(c1.idExterno).toMatch(/^falso_cob_[0-9a-f]{24}$/)
    expect(c1.linkPagamento).toContain(c1.idExterno)
    expect(c1.pixCopiaECola).toContain('br.gov.bcb.pix')
    expect(c1.pixCopiaECola).toContain('180.00')
    expect(c1.enderecoBoleto).toMatch(/\.pdf$/)
    expect(c1.estado).toBe('criada')

    // Chamada repetida com a mesma chave de idempotência devolve exatamente a mesma cobrança.
    const c2 = await provedor.criarCobranca({
      espacoId: DEMO_IDS.espacoA,
      cobrancaId,
      clienteIdExterno: cliente.idExterno,
      valorCentavos: 18_000,
      vencimento: '2027-01-10',
      descricao: 'Mensalidade de teste',
      chaveIdempotencia: cobrancaId,
    })
    expect(c2).toEqual(c1)

    const consulta = await provedor.consultar({ espacoId: DEMO_IDS.espacoA, idExterno: c1.idExterno })
    expect(consulta).toMatchObject({
      idExterno: c1.idExterno,
      estado: 'criada',
      valorCentavos: 18_000,
      linkPagamento: c1.linkPagamento,
      pixCopiaECola: c1.pixCopiaECola,
      enderecoBoleto: c1.enderecoBoleto,
    })

    // Isolamento de consulta por espaço.
    expect(
      await provedor.consultar({ espacoId: DEMO_IDS.espacoB, idExterno: c1.idExterno }),
    ).toBeNull()

    const cancelamento = await provedor.cancelarCobranca({
      espacoId: DEMO_IDS.espacoA,
      idExterno: c1.idExterno,
      chaveIdempotencia: `cancelar:${cobrancaId}`,
    })
    expect(cancelamento).toEqual({ idExterno: c1.idExterno, cancelada: true })

    const aposCancelar = await provedor.consultar({
      espacoId: DEMO_IDS.espacoA,
      idExterno: c1.idExterno,
    })
    expect(aposCancelar?.estado).toBe('cancelada')
  })

  it('CA1 + CA2: operador Rahz cria cobrança de teste e chama rota pagar entregando aviso assinado pelo mesmo webhook da FUN.9, com idempotência e sem baixar cobrança', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()
    const cookieOperador = await ctx.autenticar(DEMO_EMAILS.membroAmbos, env)

    const cobrancasAntes = await ctx.banco.db.select().from(cobrancas)
    const recebimentosAntes = await ctx.banco.db.select().from(recebimentos)

    // 1. Criar cobrança pelo provedor falso via rota de teste da Rahz.
    const resCriar = await ctx.app.fetch(
      new Request('http://localhost/api/rahz/teste/cobrancas', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieOperador,
          'CF-Connecting-IP': '198.51.100.88',
        },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          valorCentavos: 18_000,
          vencimento: '2027-01-10',
          descricao: 'Cobrança de teste INT.1',
        }),
      }),
      env,
    )
    expect(resCriar.status).toBe(201)
    const corpoCriar = (await resCriar.json()) as {
      cobranca: {
        idExterno: string
        linkPagamento: string
        pixCopiaECola: string
        enderecoBoleto: string
        estado: string
      }
    }
    expect(corpoCriar.cobranca.idExterno).toMatch(/^falso_cob_/)
    expect(corpoCriar.cobranca.linkPagamento).toContain(corpoCriar.cobranca.idExterno)
    expect(corpoCriar.cobranca.pixCopiaECola).toContain('br.gov.bcb.pix')
    expect(corpoCriar.cobranca.enderecoBoleto).toMatch(/\.pdf$/)

    // 2. Chamar rota pagar/:id -> assina e entrega ao POST /webhooks/pagamento-falso.
    const idEvento = `evt_int1_${gerarId()}`
    const resPagar1 = await ctx.app.fetch(
      new Request(`http://localhost/api/rahz/teste/pagar/${corpoCriar.cobranca.idExterno}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieOperador,
          'CF-Connecting-IP': '198.51.100.88',
        },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          valorRecebidoCentavos: 18_000,
          taxaCentavos: 199,
          forma: 'pix',
          estado: 'recebida',
          idEvento,
        }),
      }),
      env,
    )
    expect(resPagar1.status).toBe(200)
    expect(await resPagar1.json()).toEqual({
      ok: true,
      origem: NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
      idEventoExterno: idEvento,
      idExterno: corpoCriar.cobranca.idExterno,
      estado: 'recebida',
      webhookStatus: 200,
    })
    await ctx.drenarSegundoPlano()

    // 3. Repetir o mesmo aviso -> deduplicado pela mesma chave única (origem, id_externo) do FUN.9.
    const resPagar2 = await ctx.app.fetch(
      new Request(`http://localhost/api/rahz/teste/pagar/${corpoCriar.cobranca.idExterno}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieOperador,
          'CF-Connecting-IP': '198.51.100.88',
        },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          valorRecebidoCentavos: 18_000,
          taxaCentavos: 199,
          forma: 'pix',
          estado: 'recebida',
          idEvento,
        }),
      }),
      env,
    )
    expect(resPagar2.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // Confirma gravação em privado.avisos_recebidos e tarefa webhook.pagamento-falso processada 1 vez só.
    const avisos = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, idEvento))
    expect(avisos).toHaveLength(1)
    expect(avisos[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      origem: NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO,
      idExterno: idEvento,
    })
    expect(avisos[0]?.processadoEm).not.toBeNull()

    const tarefasGeradas = await ctx.banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.tipo, TIPO_TAREFA_WEBHOOK_PAGAMENTO_FALSO))
    expect(tarefasGeradas).toHaveLength(1)
    expect(tarefasGeradas[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPO_TAREFA_WEBHOOK_PAGAMENTO_FALSO,
      situacao: 'feita',
    })

    // Escopo da INT.1: nenhuma cobrança é marcada como paga e nenhum recebimento é criado (fica para INT.3).
    expect(await ctx.banco.db.select().from(cobrancas)).toEqual(cobrancasAntes)
    expect(await ctx.banco.db.select().from(recebimentos)).toEqual(recebimentosAntes)
  })

  it('POST /webhooks/pagamento-falso recusa assinatura inválida (401), aceita válida (200) e responde 404 em produção', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const env = criarEnvTeste()

    const aviso = montarAvisoPagamentoFalso({
      idEvento: `evt_direto_${gerarId()}`,
      idExterno: 'falso_cob_direto_001',
      espacoId: DEMO_IDS.espacoA,
      valorRecebidoCentavos: 15_000,
      taxaCentavos: 100,
      data: MOMENTO_FIXO,
      forma: 'pix',
    })
    const assinado = await assinarAvisoPagamentoFalso(SEGREDO_WEBHOOK_TESTE, aviso)

    // Assinatura errada -> 401.
    const rInvalida = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: `sha256=${'0'.repeat(64)}`,
        },
        body: assinado.corpoTexto,
      }),
      env,
    )
    expect(rInvalida.status).toBe(401)

    // Produção -> 404 (origem falsa desativada em produção).
    const rProducao = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado.assinatura,
        },
        body: assinado.corpoTexto,
      }),
      criarEnvTeste({ AMBIENTE: 'producao' }),
    )
    expect(rProducao.status).toBe(404)

    // Assinatura válida em teste -> 200.
    const rValida = await ctx.app.fetch(
      new Request(`http://localhost/webhooks/${NOME_ORIGEM_WEBHOOK_PAGAMENTO_FALSO}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
          [CABECALHO_ASSINATURA_PAGAMENTO_FALSO]: assinado.assinatura,
        },
        body: assinado.corpoTexto,
      }),
      env,
    )
    expect(rValida.status).toBe(200)
    await ctx.drenarSegundoPlano()
  })

  it('rotas /api/rahz/teste/* devolvem 404 em produção e sem AMBIENTE, 401 sem sessão e 403 para dono e equipe', async () => {
    const ctx = await montarAmbienteHttp()
    bancoAtual = ctx.banco
    const envTeste = criarEnvTeste()
    const envProducao = criarEnvTeste({ AMBIENTE: 'producao' })
    const envSemAmbiente = criarEnvTeste({ AMBIENTE: undefined })

    const cookieOperador = await ctx.autenticar(DEMO_EMAILS.membroAmbos, envTeste)
    const cookieDono = await ctx.autenticar(DEMO_EMAILS.donoA, envTeste)
    const cookieEquipe = await ctx.autenticar(DEMO_EMAILS.equipeA, envTeste)

    const rotas = [
      {
        caminho: '/api/rahz/teste/pagar/falso_cob_123',
        corpo: { espacoId: DEMO_IDS.espacoA },
      },
      {
        caminho: '/api/rahz/teste/cobrancas',
        corpo: { espacoId: DEMO_IDS.espacoA },
      },
    ]

    for (const rota of rotas) {
      // Produção (mesmo com cookie de operador Rahz) -> 404.
      const rProd = await ctx.app.fetch(
        new Request(`http://localhost${rota.caminho}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieOperador },
          body: JSON.stringify(rota.corpo),
        }),
        envProducao,
      )
      expect(rProd.status, `producao ${rota.caminho}`).toBe(404)

      // Sem AMBIENTE -> 404.
      const rSemAmb = await ctx.app.fetch(
        new Request(`http://localhost${rota.caminho}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieOperador },
          body: JSON.stringify(rota.corpo),
        }),
        envSemAmbiente,
      )
      expect(rSemAmb.status, `sem ambiente ${rota.caminho}`).toBe(404)

      // Sem sessão em teste -> 401.
      const rAnonimo = await ctx.app.fetch(
        new Request(`http://localhost${rota.caminho}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rota.corpo),
        }),
        envTeste,
      )
      expect(rAnonimo.status, `anonimo ${rota.caminho}`).toBe(401)

      // Dono e equipe em teste -> 403.
      for (const [papel, cookie] of [
        ['dono', cookieDono],
        ['equipe', cookieEquipe],
      ] as const) {
        const rPapel = await ctx.app.fetch(
          new Request(`http://localhost${rota.caminho}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify(rota.corpo),
          }),
          envTeste,
        )
        expect(rPapel.status, `${papel} ${rota.caminho}`).toBe(403)
      }
    }
  })
})
