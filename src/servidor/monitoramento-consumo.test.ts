import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { alertasOperacao } from '../blocos/nucleo/index.ts'
import { executarRodadaAgendadorNoBanco } from './agendador.ts'
import type { Bindings } from './bindings.ts'
import {
  consultarConsumoDiarioCloudflare,
  executarMonitoramentoConsumoNoBanco,
  LIMITE_GRUPOS_GRAPHQL,
  MEDIDA_CLOUDFLARE_WORKERS_DIA,
  QUERY_CONSUMO_DIARIO_CLOUDFLARE,
  URL_CLOUDFLARE_GRAPHQL,
} from './monitoramento-consumo.ts'
import type { ContextoErroWorker } from './sentry-worker.ts'

const CONTA_TESTE = '00000000000000000000000000000001'
const TOKEN_CF_SINTETICO = ['cf', 'analytics', 'token', 'teste', 'fun11'].join('-')
const CHAVE_RESEND_SINTETICA = ['re', 'alerta', 'consumo', 'teste', 'fun11'].join('_')
const EMAIL_OPERACAO_SINTETICO = 'operacao-teste@demo.example'

function criarEnvOperacao(overrides: Partial<Bindings> = {}): Bindings {
  return {
    CLOUDFLARE_ACCOUNT_ID: CONTA_TESTE,
    CLOUDFLARE_ANALYTICS_TOKEN: TOKEN_CF_SINTETICO,
    RESEND_API_KEY: CHAVE_RESEND_SINTETICA,
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    EMAIL_ALERTAS_OPERACAO: EMAIL_OPERACAO_SINTETICO,
    ...overrides,
  }
}

function respostaGraphqlRequisicoes(requisicoes: number): Response {
  return new Response(
    JSON.stringify({
      data: {
        viewer: {
          accounts: [
            {
              workersInvocationsAdaptive: [{ sum: { requests: requisicoes } }],
            },
          ],
        },
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

describe('Monitoramento de consumo Cloudflare e alertas de operação (FUN.11, PGlite)', () => {
  let bancoAtual: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (bancoAtual) {
      await bancoAtual.fechar()
      bancoAtual = undefined
    }
  })

  it('envia query GraphQL compatível com o schema da Cloudflare (accountTag: string!, Time!, conta inteira sem scriptName nem dimensions)', async () => {
    let urlChamada = ''
    let payloadEnviado: { query?: string; variables?: Record<string, string> } = {}

    const leitura = await consultarConsumoDiarioCloudflare({
      contaId: CONTA_TESTE,
      token: TOKEN_CF_SINTETICO,
      agora: new Date('2026-11-22T15:30:45.789Z'),
      fetchImpl: async (url, init) => {
        urlChamada = url
        payloadEnviado = JSON.parse(String(init?.body ?? '{}')) as typeof payloadEnviado
        return respostaGraphqlRequisicoes(42_000)
      },
    })

    expect(urlChamada).toBe(URL_CLOUDFLARE_GRAPHQL)
    expect(leitura.requisicoes).toBe(42_000)
    expect(payloadEnviado.query).toBe(QUERY_CONSUMO_DIARIO_CLOUDFLARE)
    expect(payloadEnviado.query).toContain('$accountTag: string!')
    expect(payloadEnviado.query).not.toContain('$accountTag: String')
    expect(payloadEnviado.query).toContain('$inicio: Time!')
    expect(payloadEnviado.query).toContain('$fim: Time!')
    expect(payloadEnviado.query).toContain('accounts(filter: { accountTag: $accountTag })')
    expect(payloadEnviado.query).toContain('workersInvocationsAdaptive(')
    expect(payloadEnviado.query).toContain('datetime_geq: $inicio, datetime_leq: $fim')
    expect(payloadEnviado.query).toContain('sum {')
    expect(payloadEnviado.query).toContain('requests')
    expect(payloadEnviado.query).not.toContain('scriptName')
    expect(payloadEnviado.query).not.toContain('dimensions')

    expect(payloadEnviado.variables).toEqual({
      accountTag: CONTA_TESTE,
      inicio: '2026-11-22T00:00:00Z',
      fim: '2026-11-22T15:30:45Z',
    })
  })

  it('CA4: 69% e 70% não disparam; 71% dispara 1 e-mail com Idempotency-Key; reexecução e concorrência não duplicam; novo dia UTC permite novo aviso', async () => {
    // Banco propositalmente SEM nenhum espaço cadastrado (conta sem espaços).
    bancoAtual = await prepararBanco()
    const env = criarEnvOperacao()
    const emailsEnviados: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = []

    const fetchEmail = vi.fn(async (_url: string, init?: RequestInit) => {
      emailsEnviados.push({
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(JSON.stringify({ id: 'email-alerta-1' }), { status: 200 })
    })

    const dia1Hora10 = new Date('2026-11-22T13:00:00.000Z')

    // 69% (69.000 / 100.000) -> sem alerta.
    const r69 = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: dia1Hora10,
      fetchCloudflare: async () => respostaGraphqlRequisicoes(69_000),
      fetchEmail,
    })
    expect(r69).toMatchObject({ executado: true, requisicoes: 69_000, percentual: 69, alertasCriados: 0, alertasEnviados: 0 })

    // 70% exato (70.000 / 100.000) -> ainda não ultrapassou 70%.
    const r70 = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: dia1Hora10,
      fetchCloudflare: async () => respostaGraphqlRequisicoes(70_000),
      fetchEmail,
    })
    expect(r70).toMatchObject({ executado: true, requisicoes: 70_000, percentual: 70, alertasCriados: 0, alertasEnviados: 0 })
    expect(emailsEnviados).toHaveLength(0)

    // 71% (71.000 / 100.000) em concorrência + integração direta no gatilho horário do agendador sem espaços.
    const [rodadaA, rodadaB] = await Promise.all([
      executarRodadaAgendadorNoBanco(bancoAtual.db, {
        gatilho: 'hora',
        agora: dia1Hora10,
        env,
        fetchCloudflare: async () => respostaGraphqlRequisicoes(71_000),
        fetchEmail,
      }),
      executarRodadaAgendadorNoBanco(bancoAtual.db, {
        gatilho: 'hora',
        agora: dia1Hora10,
        env,
        fetchCloudflare: async () => respostaGraphqlRequisicoes(71_000),
        fetchEmail,
      }),
    ])
    expect(rodadaA.espacosAvaliados).toBe(0)
    expect(rodadaB.espacosAvaliados).toBe(0)
    expect(
      (rodadaA.monitoramentoConsumo?.alertasCriados ?? 0) +
        (rodadaB.monitoramentoConsumo?.alertasCriados ?? 0),
    ).toBe(1)
    expect(
      (rodadaA.monitoramentoConsumo?.alertasEnviados ?? 0) +
        (rodadaB.monitoramentoConsumo?.alertasEnviados ?? 0),
    ).toBe(1)

    // Reexecução mais tarde no mesmo dia UTC com 85% -> não cria novo alerta nem reenvia.
    const rMesmoDia = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: new Date('2026-11-22T18:00:00.000Z'),
      fetchCloudflare: async () => respostaGraphqlRequisicoes(85_000),
      fetchEmail,
    })
    expect(rMesmoDia.alertasCriados).toBe(0)
    expect(rMesmoDia.alertasEnviados).toBe(0)
    expect(emailsEnviados).toHaveLength(1)
    expect(emailsEnviados[0]?.headers['Idempotency-Key']).toBe(
      `operacao:${MEDIDA_CLOUDFLARE_WORKERS_DIA}:${CONTA_TESTE}:2026-11-22`,
    )
    expect(String(emailsEnviados[0]?.body.subject)).toContain('71%')
    expect(emailsEnviados[0]?.body.to).toEqual([EMAIL_OPERACAO_SINTETICO])

    // Virada para novo dia UTC (2026-11-23) com 72% -> cria novo alerta e envia novo e-mail.
    const rDiaSeguinte = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: new Date('2026-11-23T10:00:00.000Z'),
      fetchCloudflare: async () => respostaGraphqlRequisicoes(72_000),
      fetchEmail,
    })
    expect(rDiaSeguinte.alertasCriados).toBe(1)
    expect(rDiaSeguinte.alertasEnviados).toBe(1)
    expect(emailsEnviados).toHaveLength(2)
    expect(emailsEnviados[1]?.headers['Idempotency-Key']).toBe(
      `operacao:${MEDIDA_CLOUDFLARE_WORKERS_DIA}:${CONTA_TESTE}:2026-11-23`,
    )

    const linhas = await bancoAtual.db.select().from(alertasOperacao)
    expect(linhas).toHaveLength(2)
    expect(linhas.every((l) => l.situacao === 'enviado')).toBe(true)
  })

  it('nunca trata erros ou ausência de dados da GraphQL Cloudflare como consumo zero e reporta código sanitizado', async () => {
    const agora = new Date('2026-11-22T14:00:00.000Z')

    // HTTP 500
    await expect(
      consultarConsumoDiarioCloudflare({
        contaId: CONTA_TESTE,
        token: TOKEN_CF_SINTETICO,
        agora,
        fetchImpl: async () => new Response('erro', { status: 500 }),
      }),
    ).rejects.toMatchObject({ code: 'CLOUDFLARE_API_HTTP_500' })

    // Erros GraphQL
    await expect(
      consultarConsumoDiarioCloudflare({
        contaId: CONTA_TESTE,
        token: TOKEN_CF_SINTETICO,
        agora,
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: null, errors: [{ message: 'forbidden' }] }), { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: 'CLOUDFLARE_GRAPHQL_ERRO' })

    // Conta ausente
    await expect(
      consultarConsumoDiarioCloudflare({
        contaId: CONTA_TESTE,
        token: TOKEN_CF_SINTETICO,
        agora,
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: { viewer: { accounts: [] } } }), { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: 'CLOUDFLARE_CONTA_NAO_ENCONTRADA' })

    // Dataset nulo
    await expect(
      consultarConsumoDiarioCloudflare({
        contaId: CONTA_TESTE,
        token: TOKEN_CF_SINTETICO,
        agora,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: null }] } } }),
            { status: 200 },
          ),
      }),
    ).rejects.toMatchObject({ code: 'CLOUDFLARE_RESPOSTA_INVALIDA' })

    // Resposta truncada no limite de grupos
    await expect(
      consultarConsumoDiarioCloudflare({
        contaId: CONTA_TESTE,
        token: TOKEN_CF_SINTETICO,
        agora,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: {
                viewer: {
                  accounts: [
                    {
                      workersInvocationsAdaptive: Array.from({ length: LIMITE_GRUPOS_GRAPHQL }, () => ({
                        sum: { requests: 1 },
                      })),
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          ),
      }),
    ).rejects.toMatchObject({ code: 'CLOUDFLARE_RESPOSTA_TRUNCADA' })
  })

  it('retoma envio após falha do Resend com o mesmo Idempotency-Key e desiste na 4a falha reportando ao Sentry', async () => {
    bancoAtual = await prepararBanco()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = criarEnvOperacao()
    const reportados: ContextoErroWorker[] = []

    const t0 = new Date('2026-11-22T12:00:00.000Z')
    let tentativasResend = 0
    const chavesUsadas: string[] = []

    // 1a tentativa falha no Resend -> fica em falhou (+5 min).
    const r1 = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: t0,
      fetchCloudflare: async () => respostaGraphqlRequisicoes(75_000),
      fetchEmail: async (_url, init) => {
        tentativasResend += 1
        const headers = (init?.headers ?? {}) as Record<string, string>
        chavesUsadas.push(headers['Idempotency-Key'] ?? '')
        return new Response('erro temporario', { status: 503 })
      },
      reportarErro: (_e, ctx) => reportados.push(ctx),
    })
    expect(r1).toMatchObject({ alertasCriados: 1, alertasEnviados: 0, alertasFalharam: 1, alertasDesistiram: 0 })
    expect(reportados).toHaveLength(0)

    // Mesmo se a API da Cloudflare falhar depois, o alerta já criado é retomado e enviado após 5 min.
    const r2 = await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
      env,
      agora: new Date(t0.getTime() + 6 * 60 * 1000),
      fetchCloudflare: async () => new Response('cf indisponivel', { status: 502 }),
      fetchEmail: async (_url, init) => {
        tentativasResend += 1
        const headers = (init?.headers ?? {}) as Record<string, string>
        chavesUsadas.push(headers['Idempotency-Key'] ?? '')
        return new Response(JSON.stringify({ id: 'email-retomado' }), { status: 200 })
      },
      reportarErro: (_e, ctx) => reportados.push(ctx),
    })
    expect(r2.motivo).toBe('ERRO_LEITURA')
    expect(r2.alertasEnviados).toBe(1)
    expect(tentativasResend).toBe(2)
    expect(chavesUsadas[0]).toBe(chavesUsadas[1])
    // Reportou apenas o erro da leitura Cloudflare.
    expect(reportados).toHaveLength(1)
    expect(reportados[0]?.codigo).toBe('CLOUDFLARE_API_HTTP_502')

    // Novo dia com 4 falhas consecutivas no Resend -> desiste e reporta ao Sentry na 4a falha.
    const d2 = new Date('2026-11-23T12:00:00.000Z')
    const momentos = [
      d2,
      new Date(d2.getTime() + 6 * 60 * 1000),
      new Date(d2.getTime() + 40 * 60 * 1000),
      new Date(d2.getTime() + 170 * 60 * 1000),
    ]
    for (const momento of momentos) {
      await executarMonitoramentoConsumoNoBanco(bancoAtual.db, {
        env,
        agora: momento,
        fetchCloudflare: async () => respostaGraphqlRequisicoes(75_000),
        fetchEmail: async () => new Response('erro permanente', { status: 500 }),
        reportarErro: (_e, ctx) => reportados.push(ctx),
      })
    }

    const [alertaDia2] = await bancoAtual.db
      .select()
      .from(alertasOperacao)
      .where(eq(alertasOperacao.diaUtc, '2026-11-23'))
    expect(alertaDia2?.situacao).toBe('desistiu')
    expect(alertaDia2?.tentativas).toBe(4)
    expect(alertaDia2?.ultimoErro).toBe('RESEND_ERRO')
    expect(reportados).toHaveLength(2)
    expect(reportados[1]?.codigo).toBe('RESEND_ERRO')
  })
})
