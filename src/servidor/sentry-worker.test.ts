import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../tests/banco/segundo-fator-teste.ts'
import { espacos, gerarId, tarefas } from '../blocos/nucleo/index.ts'
import { EXECUTORES_PRODUCAO } from '../rotinas/index.ts'
import { CODIGO_ERRO_SANITIZADO } from '../lib/sanitizar-sentry.ts'
import { executarRodadaAgendadorNoBanco } from './agendador.ts'
import { criarApp } from './app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from './autenticacao.ts'
import type { Bindings } from './bindings.ts'
import {
  capturarErroWorker,
  criarErroSeguroParaSentry,
  criarOpcoesSentryWorker,
  type ContextoErroWorker,
} from './sentry-worker.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from './transacao.ts'
import worker, { ehRotaSaudeSemSentry } from './worker.ts'

const SEGREDO_AUTH_SINTETICO = ['segredo', 'auth', 'sentry', 'worker', 'fun11', '0123456789'].join('-')
const CHAVE_RESEND_SINTETICA = ['re', 'teste', 'sentry', 'worker', 'fun11'].join('_')
const DSN_SINTETICO = 'https://00000000000000000000000000000000@o0.ingest.us.sentry.io/1'

async function autenticarNoApp(
  app: ReturnType<typeof criarApp>,
  env: Bindings,
  banco: BancoTeste,
  email: string,
  drenar: () => Promise<void>,
  codigos: Array<{ email: string; codigo: string }>,
  origemUrl = 'https://rahz-escola.workers.dev',
): Promise<string> {
  const pedido = await app.request(
    `${origemUrl}/api/auth/pedir-codigo`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.88',
      },
      body: JSON.stringify({ email }),
    },
    env,
  )
  expect(pedido.status).toBe(200)
  await drenar()
  const ultimo = codigos.filter((c) => c.email === email).at(-1)
  expect(ultimo).toBeDefined()

  const verificacao = await app.request(
    `${origemUrl}/api/auth/verificar-codigo`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.88',
      },
      body: JSON.stringify({ email, codigo: ultimo!.codigo }),
    },
    env,
  )
  expect(verificacao.status).toBe(200)
  return concluirSegundoFatorSeNecessarioHttp({
    app,
    env,
    banco,
    email,
    respostaVerificarCodigo: verificacao,
    origem: origemUrl,
    ip: '198.51.100.88',
  })
}

describe('Sentry no Worker e captura de falhas internas do agendador (FUN.11)', () => {
  let bancoAtual: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (bancoAtual) {
      await bancoAtual.fechar()
      bancoAtual = undefined
    }
  })

  it('desliga Sentry sem SENTRY_DSN, configura errors-only com DSN, sanitiza mensagem livre e deduplica mesma instância', () => {
    expect(criarOpcoesSentryWorker({})).toBeUndefined()
    expect(criarOpcoesSentryWorker({ SENTRY_DSN: '   ' })).toBeUndefined()

    const opcoes = criarOpcoesSentryWorker({
      SENTRY_DSN: DSN_SINTETICO,
      AMBIENTE: 'teste',
    })
    expect(opcoes).toBeDefined()
    expect(opcoes?.dsn).toBe(DSN_SINTETICO)
    expect(opcoes?.environment).toBe('teste')
    expect(opcoes?.release).toBe(__COMMIT__)
    expect(opcoes?.sendDefaultPii).toBe(false)
    expect(opcoes?.beforeBreadcrumb()).toBeNull()
    expect('tracesSampleRate' in (opcoes ?? {})).toBe(false)

    // Mensagem livre com dado pessoal vira código sanitizado.
    const erroComPii = new Error('Falha no cadastro de João da Silva (joao@escola.example)')
    const erroSeguro = criarErroSeguroParaSentry(erroComPii, 'INTERNAL')
    expect(erroSeguro.message).toBe('INTERNAL')
    expect(erroSeguro.message).not.toContain('João')
    expect(erroSeguro.message).not.toContain('joao@escola.example')

    const erroComCodigoLivre = criarErroSeguroParaSentry(erroComPii, 'mensagem livre inválida')
    expect(erroComCodigoLivre.message).toBe(CODIGO_ERRO_SANITIZADO)

    // Deduplicação: a mesma instância de erro só é capturada uma vez.
    const recebidos: Array<{ erro: Error; ctx: ContextoErroWorker }> = []
    const instancia = new Error('Erro de instância única')
    const primeira = capturarErroWorker(instancia, { origem: 'agendador', codigo: 'FALHA_UNICA' }, (e, ctx) =>
      recebidos.push({ erro: e, ctx }),
    )
    const segunda = capturarErroWorker(instancia, { origem: 'agendador', codigo: 'FALHA_UNICA' }, (e, ctx) =>
      recebidos.push({ erro: e, ctx }),
    )
    expect(primeira).toBe(true)
    expect(segunda).toBe(false)
    expect(recebidos).toHaveLength(1)
  })

  it('CA3: GET /api/saude responde 200 sem tocar banco nem chamar Sentry sincronamente mesmo com SENTRY_DSN', async () => {
    const reqSaude = new Request('https://rahz-escola.workers.dev/api/saude', { method: 'GET' })
    expect(ehRotaSaudeSemSentry(reqSaude)).toBe(true)
    expect(ehRotaSaudeSemSentry(new Request('https://rahz-escola.workers.dev/api/saude/banco'))).toBe(false)

    const fetchGlobal = vi.spyOn(globalThis, 'fetch')
    const resposta = await worker.fetch(reqSaude, {
      AMBIENTE: 'producao',
      SENTRY_DSN: DSN_SINTETICO,
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    })

    expect(resposta.status).toBe(200)
    expect(await resposta.json()).toEqual({ ok: true, versao: __COMMIT__ })
    expect(fetchGlobal).not.toHaveBeenCalled()
  })

  it('CA2: rotas de erro de prova existem só em dev/teste para rahz (404 em produção, 403 abaixo de rahz) e capturam HTTP e agendador', async () => {
    bancoAtual = await prepararBanco()
    await semearEspacosDemo(bancoAtual.db)

    const pendencias: Promise<unknown>[] = []
    const codigos: Array<{ email: string; codigo: string }> = []
    const capturados: Array<{ erro: unknown; contexto: ContextoErroWorker }> = []
    const spyErro = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const app = criarApp({
      executarBancoAuth: (_env, fn) =>
        comBancoAuthNoBanco(bancoAtual!.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(bancoAtual!.db, usuarioId, (tx) =>
          fn(tx as unknown as TransacaoNodePg),
        ),
      executarTransacao: (_env, contexto, fn) =>
        comTransacaoNoBanco(bancoAtual!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
      capturarErro: (erro, contexto) => {
        capturados.push({ erro, contexto })
      },
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
        if (corpo.to?.[0] && codigo) codigos.push({ email: corpo.to[0], codigo })
        return new Response(JSON.stringify({ id: 'email-ok' }), { status: 200 })
      },
      agendarSegundoPlano: (p) => pendencias.push(p),
    })

    const drenar = async () => {
      await Promise.all(pendencias.splice(0, pendencias.length))
    }

    const envTeste: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: SEGREDO_AUTH_SINTETICO,
      RESEND_API_KEY: CHAVE_RESEND_SINTETICA,
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    }

    // Sem sessão -> 401.
    const semSessao = await app.request(
      'https://rahz-escola.workers.dev/api/admin/operacao/erro-teste',
      { method: 'POST' },
      envTeste,
    )
    expect(semSessao.status).toBe(401)

    const cookieDono = await autenticarNoApp(app, envTeste, bancoAtual, DEMO_EMAILS.donoA, drenar, codigos)
    const cookieRahz = await autenticarNoApp(app, envTeste, bancoAtual, DEMO_EMAILS.membroAmbos, drenar, codigos)

    // Papel dono -> 403 em ambas as rotas de prova.
    for (const rota of ['/api/admin/operacao/erro-teste', '/api/admin/operacao/erro-agendador-teste']) {
      const respDono = await app.request(
        `https://rahz-escola.workers.dev${rota}`,
        { method: 'POST', headers: { Cookie: `${cookieDono}; espaco_ativo=${DEMO_IDS.espacoA}` } },
        envTeste,
      )
      expect(respDono.status).toBe(403)
    }

    // Produção e sem AMBIENTE -> 404 mesmo para rahz (mecanismos de prova não existem em produção).
    for (const ambiente of ['producao', undefined, '']) {
      for (const rota of ['/api/admin/operacao/erro-teste', '/api/admin/operacao/erro-agendador-teste']) {
        const respProd = await app.request(
          `https://rahz-escola.workers.dev${rota}`,
          { method: 'POST', headers: { Cookie: `${cookieRahz}; espaco_ativo=${DEMO_IDS.espacoA}` } },
          { ...envTeste, AMBIENTE: ambiente },
        )
        expect(respProd.status).toBe(404)
      }
    }

    // Papel rahz em teste: erro HTTP controlado -> 500 + captura no Sentry sem PII.
    const respHttp = await app.request(
      'https://rahz-escola.workers.dev/api/admin/operacao/erro-teste',
      { method: 'POST', headers: { Cookie: `${cookieRahz}; espaco_ativo=${DEMO_IDS.espacoA}` } },
      envTeste,
    )
    expect(respHttp.status).toBe(500)
    expect(await respHttp.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Não foi possível concluir o pedido.' },
    })

    // Papel rahz em teste: erro controlado do agendador -> 200 + captura com origem agendador.
    const respAgendador = await app.request(
      'https://rahz-escola.workers.dev/api/admin/operacao/erro-agendador-teste',
      { method: 'POST', headers: { Cookie: `${cookieRahz}; espaco_ativo=${DEMO_IDS.espacoA}` } },
      envTeste,
    )
    expect(respAgendador.status).toBe(200)

    expect(capturados).toHaveLength(2)
    expect(capturados[0]?.contexto).toMatchObject({
      origem: 'http',
      rota: '/api/admin/operacao/erro-teste',
      espacoId: DEMO_IDS.espacoA,
      usuarioId: DEMO_IDS.membroAmbos,
    })
    expect(capturados[1]?.contexto).toMatchObject({
      origem: 'agendador',
      codigo: 'ERRO_PROVA_AGENDADOR',
      espacoId: DEMO_IDS.espacoA,
      usuarioId: DEMO_IDS.membroAmbos,
      gatilho: 'hora',
    })
    expect(spyErro).toHaveBeenCalled()
  })

  it('agendador captura falhas inesperadas e desistências sem duplicar nem transformar FUSO_INVALIDO em alerta', async () => {
    bancoAtual = await prepararBanco()
    await semearEspacosDemo(bancoAtual.db)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    // Acrescenta um espaço com fuso inválido (erro esperado que não deve virar alerta no Sentry).
    await bancoAtual.db.insert(espacos).values({
      id: gerarId(),
      nome: 'Espaço Fuso Inválido',
      fuso: 'Fuso/Inexistente',
    })

    const tarefaId = gerarId()
    const base = new Date('2026-11-22T15:00:00.000Z')
    await bancoAtual.db.insert(tarefas).values({
      id: tarefaId,
      espacoId: DEMO_IDS.espacoA,
      tipo: 'teste.falha_inesperada',
      chaveIdempotencia: 'teste:falha-inesperada-sentry',
      situacao: 'pendente',
      tentativas: 0,
      proximaTentativaEm: base,
      criadoEm: base,
      atualizadoEm: base,
    })

    const reportados: ContextoErroWorker[] = []
    const executores = {
      ...EXECUTORES_PRODUCAO,
      'teste.falha_inesperada': async () => {
        throw new Error('Falha inesperada com nome Maria Silva')
      },
    }

    // 1a falha inesperada -> reportada (tentativa 1). FUSO_INVALIDO -> ignorado.
    await executarRodadaAgendadorNoBanco(bancoAtual.db, {
      gatilho: 'hora',
      agora: base,
      executores,
      reportarErro: (_erro, ctx) => reportados.push(ctx),
    })
    expect(reportados).toHaveLength(1)
    expect(reportados[0]).toMatchObject({
      origem: 'agendador',
      espacoId: DEMO_IDS.espacoA,
      tarefaId,
      tipoTarefa: 'teste.falha_inesperada',
    })

    // 2a e 3a tentativas intermediárias -> não duplicam alerta.
    await executarRodadaAgendadorNoBanco(bancoAtual.db, {
      gatilho: 'hora',
      agora: new Date(base.getTime() + 6 * 60 * 1000),
      rotinas: [],
      executores,
      reportarErro: (_erro, ctx) => reportados.push(ctx),
    })
    await executarRodadaAgendadorNoBanco(bancoAtual.db, {
      gatilho: 'hora',
      agora: new Date(base.getTime() + 40 * 60 * 1000),
      rotinas: [],
      executores,
      reportarErro: (_erro, ctx) => reportados.push(ctx),
    })
    expect(reportados).toHaveLength(1)

    // 4a tentativa -> desistiu -> reporta alerta definitivo.
    await executarRodadaAgendadorNoBanco(bancoAtual.db, {
      gatilho: 'hora',
      agora: new Date(base.getTime() + 170 * 60 * 1000),
      rotinas: [],
      executores,
      reportarErro: (_erro, ctx) => reportados.push(ctx),
    })
    expect(reportados).toHaveLength(2)

    const [tarefaFinal] = await bancoAtual.db.select().from(tarefas).where(eq(tarefas.id, tarefaId))
    expect(tarefaFinal?.situacao).toBe('desistiu')
  })
})
