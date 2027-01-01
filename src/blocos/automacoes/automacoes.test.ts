import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  formatarFalhasSemana,
  formatarUltimaExecucaoRotina,
  resolverNomeRotina,
} from '../../lib/automacoes.ts'
import { criarTradutorDoEspaco } from '../../lib/dicionario.ts'
import { ROTINAS_PRODUCAO } from '../../rotinas/index.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  executarMonitoramentoConsumoNoBanco,
  MEDIDA_CLOUDFLARE_WORKERS_DIA,
} from '../../servidor/monitoramento-consumo.ts'
import {
  executarResumoFalhasRotinasNoBanco,
  MEDIDA_FALHAS_ROTINAS_DIA,
  montarChaveIdempotenciaResumoFalhas,
} from '../../servidor/resumo-falhas-rotinas.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  cobrancaItens,
  cobrancas,
  TIPO_TAREFA_GERAR_COBRANCAS,
  TIPO_TAREFA_GERAR_CONTAS_PAGAR,
} from '../dinheiro/index.ts'
import {
  alertasOperacao,
  authUsers,
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  espacos,
  eventos,
  gerarId,
  membros,
  operadoresRahz,
  tarefas,
  TIPO_TAREFA_BATIMENTO,
} from '../nucleo/index.ts'
import {
  listarRotinasOperadorNoBanco,
  reenfileirarTarefaComoOperador,
  TIPO_EVENTO_TAREFA_REENFILEIRADA,
} from './index.ts'

const SEGREDO_TESTE = 's'.repeat(40)
const CHAVE_RESEND_SINTETICA = ['re', 'aut1', 'teste', 'sintetico'].join('_')
const EMAIL_ALERTAS_SINTETICO = 'alertas-rahz@demo.example'
const CONTA_CF_TESTE = '00000000000000000000000000000002'
const TOKEN_CF_SINTETICO = ['cf', 'aut1', 'token', 'teste'].join('-')

function criarEnvTeste(overrides: Partial<Bindings> = {}): Bindings {
  return {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: CHAVE_RESEND_SINTETICA,
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    EMAIL_ALERTAS_OPERACAO: EMAIL_ALERTAS_SINTETICO,
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    ...overrides,
  }
}

function extrairCookies(headers: Headers): string {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : []
  return lista.map((c) => c.split(';', 1)[0]).join('; ')
}

function mesclarCookies(atual: string, novo: string): string {
  const mapa = new Map<string, string>()
  for (const origem of [atual, novo]) {
    for (const parte of origem.split(';')) {
      const limpa = parte.trim()
      const idx = limpa.indexOf('=')
      if (idx > 0) mapa.set(limpa.slice(0, idx), limpa.slice(idx + 1))
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function autenticarComumHttp(
  app: ReturnType<typeof criarApp>,
  env: Bindings,
  banco: BancoTeste,
  email: string,
  codigos: Map<string, string>,
  pendencias: Promise<unknown>[],
): Promise<string> {
  const resPedir = await app.fetch(
    new Request('http://localhost/api/auth/pedir-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
      body: JSON.stringify({ email }),
    }),
    env,
  )
  expect(resPedir.status).toBe(200)
  await Promise.all(pendencias.splice(0))
  const codigo = codigos.get(email)
  expect(codigo).toMatch(/^\d{6}$/)

  const resVerificar = await app.fetch(
    new Request('http://localhost/api/auth/verificar-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
      body: JSON.stringify({ email, codigo }),
    }),
    env,
  )
  expect(resVerificar.status).toBe(200)
  return concluirSegundoFatorSeNecessarioHttp({
    app,
    env,
    banco,
    email,
    respostaVerificarCodigo: resVerificar,
    ip: '198.51.100.77',
  })
}

function criarAppComBanco(
  banco: BancoTeste,
  opcoes: {
    agora?: () => Date
    codigos?: Map<string, string>
    pendencias?: Promise<unknown>[]
    emailsResumo?: Array<{ headers: Record<string, string>; body: Record<string, unknown> }>
  } = {},
) {
  const codigos = opcoes.codigos ?? new Map<string, string>()
  const pendencias = opcoes.pendencias ?? []
  const emailsResumo = opcoes.emailsResumo ?? []

  const fetchEmail = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      to?: string[]
      subject?: string
      text?: string
    }
    const headers = (init?.headers ?? {}) as Record<string, string>
    const match = body.text?.match(/\b(\d{6})\b/)
    if (body.subject === 'Seu código de acesso' && body.to?.[0] && match?.[1]) {
      codigos.set(body.to[0], match[1])
    } else {
      emailsResumo.push({ headers, body })
    }
    return new Response(JSON.stringify({ id: 'email_aut1_teste' }), { status: 200 })
  }

  return criarApp({
    agora: opcoes.agora,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarResumoFalhasRotinas: (env, opts) =>
      executarResumoFalhasRotinasNoBanco(banco.db, {
        env,
        agora: opts.agora,
        simulacao: opts.simulacao,
        fetchEmail,
      }),
    fetchEmail,
    agendarSegundoPlano: (p) => {
      pendencias.push(p)
    },
  })
}

describe('helpers puros de automações (AUT.1)', () => {
  it('resolve nomes de rotina usando o dicionário do espaço e respeita trocas customizadas', () => {
    const tPadrao = criarTradutorDoEspaco({ pacoteId: 'artes-marciais' })
    expect(resolverNomeRotina(TIPO_TAREFA_GERAR_COBRANCAS, tPadrao)).toBe('Gerar mensalidades')
    expect(resolverNomeRotina('agenda.gerar_compromissos', tPadrao)).toBe('Gerar aulas')
    expect(resolverNomeRotina('automacoes.expirar_aprovacao', tPadrao)).toBe('Cancelar aprovações vencidas')
    expect(resolverNomeRotina('gestao.resumo_semana', tPadrao)).toBe('Preparar o resumo da semana')
    expect(resolverNomeRotina('gestao.enviar_resumo_semana', tPadrao)).toBe('Avisar sobre o resumo da semana')

    const tCustom = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: {
        cobranca: { singular: 'fatura', plural: 'faturas', genero: 'f' },
      },
    })
    expect(resolverNomeRotina(TIPO_TAREFA_GERAR_COBRANCAS, tCustom)).toBe('Gerar faturas')
  })

  it('formata última execução no fuso do espaço corretamente na virada do dia', () => {
    // 06:00 BRT em 18/12/2026 = 09:00 UTC.
    const seisHorasSp = '2026-12-18T09:00:00.000Z'

    // Mesmo dia local às 22:30 BRT (já 19/12 01:30 UTC): ainda é "hoje às 06:00".
    expect(
      formatarUltimaExecucaoRotina(seisHorasSp, '2026-12-19T01:30:00.000Z', 'America/Sao_Paulo'),
    ).toBe('rodou hoje às 06:00')

    // Após a meia-noite local (19/12 00:05 BRT = 19/12 03:05 UTC): vira "ontem às 06:00".
    expect(
      formatarUltimaExecucaoRotina(seisHorasSp, '2026-12-19T03:05:00.000Z', 'America/Sao_Paulo'),
    ).toBe('rodou ontem às 06:00')

    // Data anterior a ontem: formato DD/MM/AAAA às HH:MM.
    expect(
      formatarUltimaExecucaoRotina(
        '2026-11-14T09:00:00.000Z',
        '2026-12-18T15:00:00.000Z',
        'America/Sao_Paulo',
      ),
    ).toBe('rodou em 14/11/2026 às 06:00')

    // Fuso diferente (America/Manaus = UTC-4): 09:00 UTC = 05:00 em Manaus.
    expect(
      formatarUltimaExecucaoRotina(seisHorasSp, '2026-12-18T15:00:00.000Z', 'America/Manaus'),
    ).toBe('rodou hoje às 05:00')

    expect(formatarUltimaExecucaoRotina(null, '2026-12-18T15:00:00.000Z', 'America/Sao_Paulo')).toBe(
      'ainda não rodou',
    )
  })

  it('formata falhas em aberto na semana com singular, plural e separador brasileiro', () => {
    expect(formatarFalhasSemana(0)).toBe('Nenhuma falha em aberto na semana')
    expect(formatarFalhasSemana(1)).toBe('1 falha em aberto na semana')
    expect(formatarFalhasSemana(3)).toBe('3 falhas em aberto na semana')
    expect(formatarFalhasSemana(1250)).toBe('1.250 falhas em aberto na semana')
  })
})

describe('AUT.1: registro de rotinas, visão Rahz, Configurações > Automações e e-mail diário (PGlite)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: /api/rahz/rotinas mostra por espaço cada rotina, última execução e falhas da semana no fuso local (incluindo virada do dia) e bloqueia quem não é operador com 403', async () => {
    banco = await prepararBanco()
    const agoraBase = new Date('2026-12-18T15:00:00.000Z') // 12:00 BRT
    await semearEspacosDemo(banco.db, { agora: agoraBase })

    // Falha exatamente antes da meia-noite de 6 dias atrás em SP (11/12 23:59 BRT = 12/12 02:59 UTC): FORA da semana em 18/12.
    const foraSemanaId = gerarId()
    // Falha logo após a meia-noite de 6 dias atrás em SP (12/12 00:01 BRT = 12/12 03:01 UTC): DENTRO da semana em 18/12, FORA em 19/12 00:01 BRT.
    const bordaSemanaId = gerarId()

    await banco.db.insert(tarefas).values([
      {
        id: foraSemanaId,
        espacoId: DEMO_IDS.espacoA,
        tipo: TIPO_TAREFA_GERAR_COBRANCAS,
        chaveIdempotencia: 'dinheiro.gerar_cobrancas:fora-semana',
        situacao: 'desistiu',
        tentativas: 4,
        ultimoErro: 'ERRO_ANTIGO',
        proximaTentativaEm: new Date('2026-12-12T02:59:00.000Z'),
        criadoEm: new Date('2026-12-12T02:59:00.000Z'),
        atualizadoEm: new Date('2026-12-12T02:59:00.000Z'),
        concluidaEm: new Date('2026-12-12T02:59:00.000Z'),
      },
      {
        id: bordaSemanaId,
        espacoId: DEMO_IDS.espacoA,
        tipo: TIPO_TAREFA_GERAR_COBRANCAS,
        chaveIdempotencia: 'dinheiro.gerar_cobrancas:borda-semana',
        situacao: 'desistiu',
        tentativas: 4,
        ultimoErro: 'ERRO_BORDA_SEMANA',
        proximaTentativaEm: new Date('2026-12-12T03:01:00.000Z'),
        criadoEm: new Date('2026-12-12T03:01:00.000Z'),
        atualizadoEm: new Date('2026-12-12T03:01:00.000Z'),
        concluidaEm: new Date('2026-12-12T03:01:00.000Z'),
      },
    ])

    // Em 18/12 22:00 BRT (19/12 01:00 UTC), bordaSemanaId entra na janela e foraSemanaId não.
    const visaoDia18 = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.membroAmbos, (tx) =>
      listarRotinasOperadorNoBanco(tx, {
        rotinas: ROTINAS_PRODUCAO,
        agora: new Date('2026-12-19T01:00:00.000Z'),
      }),
    )
    expect(visaoDia18.espacos.map((e) => e.nome)).toEqual(['Judô Exemplo', 'Judô Filial Demo'])
    const espacoA18 = visaoDia18.espacos.find((e) => e.id === DEMO_IDS.espacoA)!
    const cobrancas18 = espacoA18.rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)!
    expect(cobrancas18.nome).toBe('Gerar mensalidades')
    expect(cobrancas18.falhasSemana).toBe(1)
    expect(cobrancas18.ultimaExecucaoEm).toBe('2026-12-18T09:00:00.000Z')

    const contasPagar18 = espacoA18.rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_CONTAS_PAGAR)!
    expect(contasPagar18.falhasSemana).toBe(1)
    expect(contasPagar18.tarefasParaTentarNovamente.some((t) => t.id === DEMO_IDS.tarefaDesistiuA)).toBe(true)

    // Após a virada do dia local (19/12 00:01 BRT = 19/12 03:01 UTC), bordaSemanaId sai da janela de 7 dias.
    const visaoDia19 = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.membroAmbos, (tx) =>
      listarRotinasOperadorNoBanco(tx, {
        rotinas: ROTINAS_PRODUCAO,
        agora: new Date('2026-12-19T03:01:00.000Z'),
      }),
    )
    const cobrancas19 = visaoDia19.espacos
      .find((e) => e.id === DEMO_IDS.espacoA)!
      .rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)!
    expect(cobrancas19.falhasSemana).toBe(0)

    // Confere HTTP 200 para operador global e 403 para dono, equipe e membro papel 'rahz' fora de privado.operadores_rahz.
    const rahzSemOperadorId = gerarId()
    const emailRahzLocal = 'rahz-local@demo.example'
    await banco.db.insert(authUsers).values({
      id: rahzSemOperadorId,
      name: 'Rahz Local',
      email: emailRahzLocal,
      emailVerified: true,
    })
    await banco.db.insert(membros).values({
      espacoId: DEMO_IDS.espacoA,
      usuarioId: rahzSemOperadorId,
      nome: 'Rahz Local',
      papel: 'rahz',
    })

    const env = criarEnvTeste()
    const codigos = new Map<string, string>()
    const pendencias: Promise<unknown>[] = []
    const app = criarAppComBanco(banco, { agora: () => agoraBase, codigos, pendencias })

    const cookieOperador = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.membroAmbos, codigos, pendencias)
    const cookieDonoA = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.donoA, codigos, pendencias)
    const cookieEquipeA = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.equipeA, codigos, pendencias)
    const cookieRahzLocal = await autenticarComumHttp(app, env, banco, emailRahzLocal, codigos, pendencias)

    const resOk = await app.fetch(
      new Request('http://localhost/api/rahz/rotinas', {
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resOk.status).toBe(200)
    const corpoOk = (await resOk.json()) as { espacos: Array<{ id: string }> }
    expect(corpoOk.espacos).toHaveLength(2)

    for (const cookieNegado of [cookieDonoA, cookieEquipeA, cookieRahzLocal]) {
      const rGet = await app.fetch(
        new Request('http://localhost/api/rahz/rotinas', { headers: { Cookie: cookieNegado } }),
        env,
      )
      expect(rGet.status).toBe(403)

      const rRetry = await app.fetch(
        new Request(
          `http://localhost/api/rahz/rotinas/tarefas/${DEMO_IDS.tarefaDesistiuA}/tentar-novamente`,
          { method: 'POST', headers: { Cookie: cookieNegado } },
        ),
        env,
      )
      expect(rRetry.status).toBe(403)

      const rResumo = await app.fetch(
        new Request('http://localhost/api/rahz/rotinas/resumo-diario', {
          method: 'POST',
          headers: { Cookie: cookieNegado },
        }),
        env,
      )
      expect(rResumo.status).toBe(403)
    }
  })

  it('CA2: e-mail diário da Rahz lista tarefas em desistiu com espaço, rotina e erro sem PII, respeita idempotência por dia e convive com FUN.11', async () => {
    banco = await prepararBanco()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const dia1 = new Date('2026-12-18T14:00:00.000Z') // 11:00 BRT
    await semearEspacosDemo(banco.db, { agora: dia1 })

    const env = criarEnvTeste({
      CLOUDFLARE_ACCOUNT_ID: CONTA_CF_TESTE,
      CLOUDFLARE_ANALYTICS_TOKEN: TOKEN_CF_SINTETICO,
    })

    // Acrescenta uma 2a tarefa em desistiu no espaço B para provar agrupamento entre espaços.
    const tarefaDesistiuBId = gerarId()
    await banco.db.insert(tarefas).values({
      id: tarefaDesistiuBId,
      espacoId: DEMO_IDS.espacoB,
      tipo: TIPO_TAREFA_GERAR_COBRANCAS,
      chaveIdempotencia: 'dinheiro.gerar_cobrancas:falha-b',
      situacao: 'desistiu',
      tentativas: 4,
      ultimoErro: 'ERRO_PROVEDOR_PAGAMENTO',
      proximaTentativaEm: dia1,
      criadoEm: dia1,
      atualizadoEm: dia1,
      concluidaEm: dia1,
    })

    const emails: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = []
    const fetchEmail = vi.fn(async (_url: string, init?: RequestInit) => {
      emails.push({
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(JSON.stringify({ id: 'resend_aut1_1' }), { status: 200 })
    })

    const r1 = await executarResumoFalhasRotinasNoBanco(banco.db, {
      env,
      agora: dia1,
      fetchEmail,
    })
    expect(r1).toMatchObject({
      diaReferencia: '2026-12-18',
      tarefasDesistidas: 2,
      alertaCriado: true,
      alertaEnviado: true,
      alertaFalhou: false,
      alertaDesistiu: false,
    })
    expect(emails).toHaveLength(1)
    expect(emails[0]?.headers['Idempotency-Key']).toBe(
      montarChaveIdempotenciaResumoFalhas('2026-12-18'),
    )
    expect(emails[0]?.body.to).toEqual([EMAIL_ALERTAS_SINTETICO])

    expect(emails[0]?.body.subject).toBe('Tarefas em desistiu em 18/12/2026: 2')

    const textoEmail = String(emails[0]?.body.text ?? '')
    expect(textoEmail).toContain(
      'Resumo diário das tarefas atualmente em "desistiu" em 18/12/2026 (inclui pendências abertas de dias anteriores):',
    )
    expect(textoEmail).toContain('Judô Exemplo')
    expect(textoEmail).toContain('Judô Filial Demo')
    expect(textoEmail).toContain('Gerar contas a pagar')
    expect(textoEmail).toContain('Gerar mensalidades')
    expect(textoEmail).toContain('CONEXAO_BANCO_ERRO')
    expect(textoEmail).toContain('ERRO_PROVEDOR_PAGAMENTO')
    expect(textoEmail).toContain(DEMO_IDS.tarefaDesistiuA)
    expect(textoEmail).toContain(tarefaDesistiuBId)
    // Nenhum dado pessoal (nome/e-mail/telefone de pessoas do seed) entra no e-mail.
    expect(textoEmail).not.toContain('Carla Souza')
    expect(textoEmail).not.toContain('Ana Souza')
    expect(textoEmail).not.toContain(DEMO_EMAILS.donoA)
    expect(textoEmail).not.toContain('+5521999990020')
    expect(textoEmail).not.toContain('\u2014')

    // Segunda execução no mesmo dia local (22:30 BRT = 19/12 01:30 UTC): não reenvia.
    const rMesmoDia = await executarResumoFalhasRotinasNoBanco(banco.db, {
      env,
      agora: new Date('2026-12-19T01:30:00.000Z'),
      fetchEmail,
    })
    expect(rMesmoDia).toMatchObject({
      diaReferencia: '2026-12-18',
      alertaCriado: false,
      alertaEnviado: false,
      motivo: 'JA_ENVIADO_HOJE',
    })
    expect(emails).toHaveLength(1)

    // Convivência com FUN.11: monitoramento de consumo só reserva medida própria e não toca falhas_rotinas_dia.
    const rConsumo = await executarMonitoramentoConsumoNoBanco(banco.db, {
      env,
      agora: dia1,
      fetchCloudflare: async () =>
        new Response(
          JSON.stringify({
            data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 75_000 } }] }] } },
          }),
          { status: 200 },
        ),
      fetchEmail,
    })
    expect(rConsumo.alertasCriados).toBe(1)
    expect(rConsumo.alertasEnviados).toBe(1)
    expect(emails).toHaveLength(2)

    const linhasAlerta = await banco.db.select().from(alertasOperacao)
    expect(linhasAlerta.map((l) => l.medida).sort()).toEqual([
      MEDIDA_CLOUDFLARE_WORKERS_DIA,
      MEDIDA_FALHAS_ROTINAS_DIA,
    ])

    // Virada para o dia seguinte em SP (19/12 06:00 BRT = 09:00 UTC) com falha no Resend -> retoma depois com mesmo Idempotency-Key.
    // Confirma também que uma tarefa antiga (de 18/12) ainda em "desistiu" aparece no e-mail de 19/12 com seu momento original.
    const dia2 = new Date('2026-12-19T09:00:00.000Z')
    let tentativaDia2 = 0
    const chavesDia2: string[] = []
    const corposDia2: Array<{ subject?: string; text?: string }> = []
    const fetchFalhaDepoisOk = async (_url: string, init?: RequestInit) => {
      tentativaDia2 += 1
      chavesDia2.push(((init?.headers ?? {}) as Record<string, string>)['Idempotency-Key'] ?? '')
      corposDia2.push(JSON.parse(String(init?.body ?? '{}')) as { subject?: string; text?: string })
      if (tentativaDia2 === 1) return new Response('erro temporario', { status: 503 })
      return new Response(JSON.stringify({ id: 'resend_aut1_dia2' }), { status: 200 })
    }

    const rDia2Falha = await executarResumoFalhasRotinasNoBanco(banco.db, {
      env,
      agora: dia2,
      fetchEmail: fetchFalhaDepoisOk,
    })
    expect(rDia2Falha).toMatchObject({
      diaReferencia: '2026-12-19',
      alertaCriado: true,
      alertaEnviado: false,
      alertaFalhou: true,
    })

    const rDia2Retomada = await executarResumoFalhasRotinasNoBanco(banco.db, {
      env,
      agora: new Date(dia2.getTime() + 6 * 60 * 1000),
      fetchEmail: fetchFalhaDepoisOk,
    })
    expect(rDia2Retomada).toMatchObject({
      diaReferencia: '2026-12-19',
      alertaCriado: false,
      alertaEnviado: true,
    })
    expect(chavesDia2).toEqual([
      'operacao:falhas_rotinas_dia:2026-12-19',
      'operacao:falhas_rotinas_dia:2026-12-19',
    ])
    const emailDia2 = corposDia2[1]
    expect(emailDia2?.subject).toBe('Tarefas em desistiu em 19/12/2026: 2')
    expect(emailDia2?.text).toContain(
      'Resumo diário das tarefas atualmente em "desistiu" em 19/12/2026 (inclui pendências abertas de dias anteriores):',
    )
    expect(emailDia2?.text).toContain(DEMO_IDS.tarefaDesistiuA)
    expect(emailDia2?.text).toContain(tarefaDesistiuBId)
    expect(emailDia2?.text).toContain('Momento: 18/12/2026 11:00')

    // Sem tarefas em desistiu em um novo dia: não cria alerta nem envia e-mail.
    await banco.db
      .update(tarefas)
      .set({ situacao: 'feita', ultimoErro: null })
      .where(eq(tarefas.situacao, 'desistiu'))
    const rSemFalhas = await executarResumoFalhasRotinasNoBanco(banco.db, {
      env,
      agora: new Date('2026-12-20T12:00:00.000Z'),
      fetchEmail,
    })
    expect(rSemFalhas).toMatchObject({
      diaReferencia: '2026-12-20',
      tarefasDesistidas: 0,
      alertaCriado: false,
      alertaEnviado: false,
      motivo: 'SEM_FALHAS',
    })
  })

  it('CA2 + agendador: tarefa que chega a desistiu na 4a tentativa dispara resumo diário na mesma rodada do agendador', async () => {
    banco = await prepararBanco()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const t0 = new Date('2026-12-18T12:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: t0 })

    // Limpa a desistência do seed para provar o disparo gerado pela nova tarefa.
    await banco.db
      .update(tarefas)
      .set({ situacao: 'feita', ultimoErro: null })
      .where(eq(tarefas.id, DEMO_IDS.tarefaDesistiuA))

    const tarefaFalha = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      enfileirarTarefaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        {
          tipo: 'teste.falha_aut1',
          chaveIdempotencia: 'teste.falha_aut1:2026-12-18',
          dados: { origem: 'teste' },
        },
        t0,
      ),
    )
    expect(tarefaFalha.criada).toBe(true)

    const env = criarEnvTeste()
    const emails: string[] = []
    const fetchEmail = async (_url: string, init?: RequestInit) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { text?: string }
      emails.push(corpo.text ?? '')
      return new Response(JSON.stringify({ id: 'resend_agendador_aut1' }), { status: 200 })
    }

    const momentos = [
      t0,
      new Date(t0.getTime() + 6 * 60 * 1000),
      new Date(t0.getTime() + 40 * 60 * 1000),
      new Date(t0.getTime() + 170 * 60 * 1000),
    ]
    for (const instante of momentos) {
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: instante,
        rotinas: [],
        executores: {
          'teste.falha_aut1': () => {
            throw new ErroTarefaCodigo('FALHA_SIMULADA_AUT1')
          },
        },
        env,
        fetchEmail,
      })
    }

    expect(emails).toHaveLength(1)
    expect(emails[0]).toContain('FALHA_SIMULADA_AUT1')
    expect(emails[0]).toContain('teste.falha_aut1')
    expect(emails[0]).toContain('Judô Exemplo')
  })

  it('CA3: "Tentar de novo" muda tarefa desistiu para pendente mantendo chave_idempotencia, grava evento sem PII e reexecução real de dinheiro.gerar_cobrancas não duplica cobranças', async () => {
    banco = await prepararBanco()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const agora = new Date('2026-12-25T09:00:00.000Z') // 06:00 BRT
    await semearEspacosDemo(banco.db, { agora })

    // 1. Roda a rotina real dinheiro.gerar_cobrancas uma primeira vez para criar as cobranças elegíveis.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora,
    })

    const cobrancasAntes = await banco.db
      .select({ id: cobrancas.id })
      .from(cobrancas)
      .where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    const itensAntes = await banco.db
      .select({ id: cobrancaItens.id })
      .from(cobrancaItens)
      .where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    expect(cobrancasAntes.length).toBeGreaterThan(0)

    // 2. Simula uma tarefa de dinheiro.gerar_cobrancas que chegou a "desistiu" mantendo uma chave conhecida.
    const chaveOriginal = `${TIPO_TAREFA_GERAR_COBRANCAS}:2026-12-25-retry-prova`
    const tarefaId = gerarId()
    await banco.db.insert(tarefas).values({
      id: tarefaId,
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPO_TAREFA_GERAR_COBRANCAS,
      chaveIdempotencia: chaveOriginal,
      dados: { dataLocal: '2026-12-25' },
      situacao: 'desistiu',
      tentativas: 4,
      ultimoErro: 'ERRO_TEMPORARIO_TESTE',
      proximaTentativaEm: agora,
      criadoEm: agora,
      atualizadoEm: agora,
      concluidaEm: agora,
    })

    // 3. Operador da Rahz aciona "Tentar de novo" via HTTP.
    const env = criarEnvTeste()
    const codigos = new Map<string, string>()
    const pendencias: Promise<unknown>[] = []
    const app = criarAppComBanco(banco, { agora: () => agora, codigos, pendencias })

    const cookieOperador = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.membroAmbos, codigos, pendencias)

    const resRetry = await app.fetch(
      new Request(`http://localhost/api/rahz/rotinas/tarefas/${tarefaId}/tentar-novamente`, {
        method: 'POST',
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resRetry.status).toBe(200)
    const corpoRetry = (await resRetry.json()) as {
      tarefa: {
        id: string
        situacao: string
        tentativas: number
        chaveIdempotencia: string
      }
    }
    expect(corpoRetry.tarefa).toMatchObject({
      id: tarefaId,
      situacao: 'pendente',
      tentativas: 0,
      chaveIdempotencia: chaveOriginal,
    })

    // Confere estado no banco após "Tentar de novo".
    const [tarefaPendente] = await banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.id, tarefaId))
    expect(tarefaPendente).toMatchObject({
      situacao: 'pendente',
      tentativas: 0,
      chaveIdempotencia: chaveOriginal,
      ultimoErro: null,
      concluidaEm: null,
    })

    // Confere evento de auditoria gravado sem PII e visível para dono, bloqueado para equipe.
    const eventosDono = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      (tx) =>
        tx
          .select()
          .from(eventos)
          .where(
            and(
              eq(eventos.espacoId, DEMO_IDS.espacoA),
              eq(eventos.tipo, TIPO_EVENTO_TAREFA_REENFILEIRADA),
            ),
          ),
    )
    expect(eventosDono).toHaveLength(1)
    expect(eventosDono[0]?.alvoTipo).toBe('tarefa')
    expect(eventosDono[0]?.alvoId).toBe(tarefaId)
    expect(eventosDono[0]?.dados).toEqual({
      operadorId: DEMO_IDS.membroAmbos,
      tipoTarefa: TIPO_TAREFA_GERAR_COBRANCAS,
      situacaoAnterior: 'desistiu',
      chaveIdempotencia: chaveOriginal,
    })

    const eventosEquipe = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' },
      (tx) =>
        tx
          .select()
          .from(eventos)
          .where(
            and(
              eq(eventos.espacoId, DEMO_IDS.espacoA),
              eq(eventos.tipo, TIPO_EVENTO_TAREFA_REENFILEIRADA),
            ),
          ),
    )
    expect(eventosEquipe).toHaveLength(0)

    // Tentar de novo enquanto já está pendente devolve 409 CONFLICT; inexistente devolve 404; UUID inválido devolve 400.
    const resConflito = await app.fetch(
      new Request(`http://localhost/api/rahz/rotinas/tarefas/${tarefaId}/tentar-novamente`, {
        method: 'POST',
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resConflito.status).toBe(409)

    const resNotFound = await app.fetch(
      new Request(`http://localhost/api/rahz/rotinas/tarefas/${gerarId()}/tentar-novamente`, {
        method: 'POST',
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resNotFound.status).toBe(404)

    const resInvalido = await app.fetch(
      new Request('http://localhost/api/rahz/rotinas/tarefas/nao-e-uuid/tentar-novamente', {
        method: 'POST',
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resInvalido.status).toBe(400)

    // 4. Roda o agendador real: a tarefa reenfileirada executa, vira "feita" e NÃO duplica cobranças nem itens.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date(agora.getTime() + 60_000),
      rotinas: [],
    })

    const [tarefaFeita] = await banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.id, tarefaId))
    expect(tarefaFeita?.situacao).toBe('feita')
    expect(tarefaFeita?.chaveIdempotencia).toBe(chaveOriginal)

    const cobrancasDepois = await banco.db
      .select({ id: cobrancas.id })
      .from(cobrancas)
      .where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    const itensDepois = await banco.db
      .select({ id: cobrancaItens.id })
      .from(cobrancaItens)
      .where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    expect(cobrancasDepois).toHaveLength(cobrancasAntes.length)
    expect(itensDepois).toHaveLength(itensAntes.length)

    // 5. Operador global sem linha em public.membros do espaço também consegue reenfileirar sem quebrar FK de eventos.
    const operadorSemVinculoId = gerarId()
    await banco.db.insert(authUsers).values({
      id: operadorSemVinculoId,
      name: 'Operador Global Sem Vinculo',
      email: 'operador-sem-vinculo@demo.example',
      emailVerified: true,
    })
    await banco.db.insert(operadoresRahz).values({ usuarioId: operadorSemVinculoId })

    const resSemVinculo = await reenfileirarTarefaComoOperador(
      (usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      operadorSemVinculoId,
      DEMO_IDS.tarefaDesistiuA,
      { agora },
    )
    expect(resSemVinculo.ok).toBe(true)

    // 6. "Tentar de novo" também aceita tarefa em "falhou", voltando para pendente com tentativas 0 e a mesma chave_idempotencia.
    const tarefaFalhouId = gerarId()
    const chaveFalhou = `${TIPO_TAREFA_GERAR_CONTAS_PAGAR}:2026-12-25-falhou-retry`
    const proximaFutura = new Date(agora.getTime() + 60 * 60 * 1000)
    await banco.db.insert(tarefas).values({
      id: tarefaFalhouId,
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPO_TAREFA_GERAR_CONTAS_PAGAR,
      chaveIdempotencia: chaveFalhou,
      dados: { dataLocal: '2026-12-25' },
      situacao: 'falhou',
      tentativas: 2,
      ultimoErro: 'ERRO_REDE_TEMPORARIO',
      proximaTentativaEm: proximaFutura,
      criadoEm: agora,
      atualizadoEm: agora,
      concluidaEm: null,
    })

    const resRetryFalhou = await app.fetch(
      new Request(`http://localhost/api/rahz/rotinas/tarefas/${tarefaFalhouId}/tentar-novamente`, {
        method: 'POST',
        headers: { Cookie: cookieOperador },
      }),
      env,
    )
    expect(resRetryFalhou.status).toBe(200)
    const corpoRetryFalhou = (await resRetryFalhou.json()) as {
      tarefa: {
        id: string
        situacao: string
        tentativas: number
        chaveIdempotencia: string
        proximaTentativaEm: string
      }
    }
    expect(corpoRetryFalhou.tarefa).toMatchObject({
      id: tarefaFalhouId,
      situacao: 'pendente',
      tentativas: 0,
      chaveIdempotencia: chaveFalhou,
      proximaTentativaEm: agora.toISOString(),
    })

    const [tarefaFalhouDepois] = await banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.id, tarefaFalhouId))
    expect(tarefaFalhouDepois).toMatchObject({
      situacao: 'pendente',
      tentativas: 0,
      chaveIdempotencia: chaveFalhou,
      ultimoErro: null,
      concluidaEm: null,
    })

    const eventosFalhou = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.alvoId, tarefaFalhouId), eq(eventos.tipo, TIPO_EVENTO_TAREFA_REENFILEIRADA)))
    expect(eventosFalhou).toHaveLength(1)
    expect(eventosFalhou[0]?.dados).toMatchObject({
      situacaoAnterior: 'falhou',
      chaveIdempotencia: chaveFalhou,
    })
  })

  it('CA4: dono vê em GET /api/automacoes/rotinas "Gerar mensalidades" com última execução do espaço ativo, equipe recebe 403 e isolamento entre espaços é mantido', async () => {
    banco = await prepararBanco()
    const agora = new Date('2026-12-18T14:00:00.000Z') // 11:00 BRT
    await semearEspacosDemo(banco.db, { agora })

    // Ajusta tarefa do espaço B para outro horário (08:30 BRT = 11:30 UTC) para provar isolamento entre espaços.
    await banco.db
      .update(tarefas)
      .set({ concluidaEm: new Date('2026-12-18T11:30:00.000Z') })
      .where(eq(tarefas.id, DEMO_IDS.tarefaGerarCobrancasB))

    const env = criarEnvTeste()
    const codigos = new Map<string, string>()
    const pendencias: Promise<unknown>[] = []
    const app = criarAppComBanco(banco, { agora: () => agora, codigos, pendencias })

    const cookieDonoA = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.donoA, codigos, pendencias)
    const cookieEquipeA = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.equipeA, codigos, pendencias)
    const cookieDonoB = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.donoB, codigos, pendencias)
    const cookieAmbosBase = await autenticarComumHttp(app, env, banco, DEMO_EMAILS.membroAmbos, codigos, pendencias)

    // Dono A vê "Gerar mensalidades: rodou hoje às 06:00" e nenhum dado de falha.
    const resDonoA = await app.fetch(
      new Request('http://localhost/api/automacoes/rotinas', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(resDonoA.status).toBe(200)
    const corpoA = (await resDonoA.json()) as {
      fuso: string
      referenciaEm: string
      rotinas: Array<{ tipo: string; nome: string; ultimaExecucaoEm: string | null }>
    }
    const gerarMensalidadesA = corpoA.rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)!
    expect(gerarMensalidadesA.nome).toBe('Gerar mensalidades')
    expect(
      `${gerarMensalidadesA.nome}: ${formatarUltimaExecucaoRotina(gerarMensalidadesA.ultimaExecucaoEm, corpoA.referenciaEm, corpoA.fuso)}`,
    ).toBe('Gerar mensalidades: rodou hoje às 06:00')
    // Dispara de hora em hora para acertar as 7h locais, mas para o dono é uma vez por semana (GES.6).
    expect(corpoA.rotinas.find((r) => r.tipo === 'gestao.resumo_semana')).toMatchObject({ frequencia: 'segunda' })
    expect(JSON.stringify(corpoA)).not.toContain('CONEXAO_BANCO_ERRO')

    // Equipe A recebe 403 (mesmo com RLS de public.tarefas permitindo SELECT de membros).
    const resEquipe = await app.fetch(
      new Request('http://localhost/api/automacoes/rotinas', {
        headers: { Cookie: cookieEquipeA },
      }),
      env,
    )
    expect(resEquipe.status).toBe(403)

    // Dono B vê o horário do espaço B (08:30), nunca o do espaço A.
    const resDonoB = await app.fetch(
      new Request('http://localhost/api/automacoes/rotinas', {
        headers: { Cookie: cookieDonoB },
      }),
      env,
    )
    expect(resDonoB.status).toBe(200)
    const corpoB = (await resDonoB.json()) as typeof corpoA
    const gerarMensalidadesB = corpoB.rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)!
    expect(
      `${gerarMensalidadesB.nome}: ${formatarUltimaExecucaoRotina(gerarMensalidadesB.ultimaExecucaoEm, corpoB.referenciaEm, corpoB.fuso)}`,
    ).toBe('Gerar mensalidades: rodou hoje às 08:30')

    // Membro dos dois espaços trocando de espaço ativo vê apenas os dados do espaço ativo selecionado.
    const resAtivarB = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAmbosBase },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoB }),
      }),
      env,
    )
    expect(resAtivarB.status).toBe(200)
    const cookieAmbosB = mesclarCookies(cookieAmbosBase, extrairCookies(resAtivarB.headers))

    const resAmbosB = await app.fetch(
      new Request('http://localhost/api/automacoes/rotinas', {
        headers: { Cookie: cookieAmbosB },
      }),
      env,
    )
    expect(resAmbosB.status).toBe(200)
    const corpoAmbosB = (await resAmbosB.json()) as typeof corpoA
    const gerarAmbosB = corpoAmbosB.rotinas.find((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)!
    expect(
      formatarUltimaExecucaoRotina(gerarAmbosB.ultimaExecucaoEm, corpoAmbosB.referenciaEm, corpoAmbosB.fuso),
    ).toBe('rodou hoje às 08:30')

    // Se o espaço desliga o bloco dinheiro, rotinas de dinheiro não aparecem na lista.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: sql`array['nucleo', 'pessoas', 'agenda']::text[]` })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const resSemDinheiro = await app.fetch(
      new Request('http://localhost/api/automacoes/rotinas', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(resSemDinheiro.status).toBe(200)
    const corpoSemDinheiro = (await resSemDinheiro.json()) as typeof corpoA
    expect(corpoSemDinheiro.rotinas.some((r) => r.tipo === TIPO_TAREFA_GERAR_COBRANCAS)).toBe(false)
    expect(corpoSemDinheiro.rotinas.some((r) => r.tipo === TIPO_TAREFA_BATIMENTO)).toBe(true)
  })
})
