import { execFile, spawnSync } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { avisosRecebidos, gerarId, tarefas } from '../blocos/nucleo/index.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from './agendador.ts'
import { criarApp } from './app.ts'
import type { Bindings } from './bindings.ts'
import { comTransacaoSistemaNoBanco, type TransacaoNodePg } from './transacao.ts'
import {
  assinarCorpoHmacSha256,
  CABECALHO_ASSINATURA_WEBHOOK_TESTE,
  conferirAssinaturaHmacSha256,
  criarOrigemWebhookTeste,
  LIMITE_BYTES_CORPO_WEBHOOK,
  type DefinicaoOrigemWebhook,
} from './webhooks.ts'

const CHAVE_TESTE_SINTETICA = ['chave', 'hmac', 'webhook', 'teste', 'fun9'].join('-')

function criarEnvWebhook(overrides: Partial<Bindings> = {}): Bindings {
  return {
    AMBIENTE: 'teste',
    WEBHOOK_TESTE_SEGREDO: CHAVE_TESTE_SINTETICA,
    LIMITE_WEBHOOK: {
      limit: async () => ({ success: true }),
    },
    ...overrides,
  }
}

async function montarContextoWebhook(opcoes?: {
  origens?: ReadonlyMap<string, DefinicaoOrigemWebhook>
  agora?: () => Date
  executarWaitUntil?: boolean
}) {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db)

  const pendencias: Promise<unknown>[] = []
  const executarWaitUntil = opcoes?.executarWaitUntil ?? true

  const app = criarApp({
    origensWebhook: opcoes?.origens,
    agora: opcoes?.agora,
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    processarTarefaAgora: (_env, alvo, opts) =>
      executarWaitUntil
        ? processarTarefaAgoraNoBanco(banco.db, alvo, opts)
        : Promise.resolve({ processada: false }),
    agendarSegundoPlano: (promessa) => {
      pendencias.push(promessa)
    },
  })

  async function drenarSegundoPlano() {
    await Promise.all(pendencias.splice(0, pendencias.length))
  }

  return { banco, app, pendencias, drenarSegundoPlano }
}

async function enviarPostAssinado(
  app: ReturnType<typeof criarApp>,
  caminho: string,
  corpoTexto: string,
  env: Bindings,
  opcoes?: {
    chave?: string
    cabecalhoAssinatura?: string | null
    ip?: string
  },
) {
  const bytes = new TextEncoder().encode(corpoTexto)
  const assinatura =
    opcoes?.cabecalhoAssinatura !== undefined
      ? opcoes.cabecalhoAssinatura
      : await assinarCorpoHmacSha256(opcoes?.chave ?? CHAVE_TESTE_SINTETICA, bytes)

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'CF-Connecting-IP': opcoes?.ip ?? '198.51.100.20',
  }
  if (assinatura !== null) {
    headers[CABECALHO_ASSINATURA_WEBHOOK_TESTE] = assinatura
  }

  return app.request(
    caminho,
    {
      method: 'POST',
      headers,
      body: corpoTexto,
    },
    env,
  )
}

describe('Webhooks com idempotência (FUN.9, PGlite)', () => {
  let bancoAtual: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (bancoAtual) {
      await bancoAtual.fechar()
      bancoAtual = undefined
    }
  })

  it('CA1 e CA2: aceita aviso válido com 200 sem sessão, gera tarefa, processa uma só vez e deduplica reenvio', async () => {
    const processados: Array<{ avisoId: string; espacoId: string; idExterno: string }> = []
    const origens = new Map<string, DefinicaoOrigemWebhook>([
      [
        'teste',
        criarOrigemWebhookTeste(async ({ aviso, espacoId }) => {
          processados.push({ avisoId: aviso.id, espacoId, idExterno: aviso.idExterno })
        }),
      ],
    ])
    const ctx = await montarContextoWebhook({ origens })
    bancoAtual = ctx.banco
    const env = criarEnvWebhook()

    const payload = JSON.stringify({
      id: 'ext-ca1-001',
      espacoId: DEMO_IDS.espacoA,
      evento: 'matricula.confirmada',
    })

    const r1 = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env)
    expect(r1.status).toBe(200)
    expect(r1.headers.get('cache-control')).toBe('no-store')
    expect(await r1.json()).toEqual({ ok: true })
    await ctx.drenarSegundoPlano()

    // Reenvio idêntico -> 200, sem nova linha e sem novo processamento.
    const r2 = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env)
    expect(r2.status).toBe(200)
    expect(await r2.json()).toEqual({ ok: true })
    await ctx.drenarSegundoPlano()

    const linhasAviso = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-ca1-001'))
    expect(linhasAviso).toHaveLength(1)
    expect(linhasAviso[0]?.espacoId).toBe(DEMO_IDS.espacoA)
    expect(linhasAviso[0]?.processadoEm).not.toBeNull()

    const linhasTarefa = await ctx.banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.tipo, 'webhook.teste'))
    expect(linhasTarefa).toHaveLength(1)
    expect(linhasTarefa[0]?.situacao).toBe('feita')
    expect(linhasTarefa[0]?.espacoId).toBe(DEMO_IDS.espacoA)
    expect(processados).toHaveLength(1)
  })

  it('CA3: assinatura errada/ausente recebe 401 sem gravar; origem desconhecida ou teste em produção recebe 404; sem segredo fecha com 503', async () => {
    const ctx = await montarContextoWebhook()
    bancoAtual = ctx.banco
    const spyErro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = criarEnvWebhook()

    const payload = JSON.stringify({
      id: 'ext-ca3-invalido',
      espacoId: DEMO_IDS.espacoA,
      segredoNoCorpo: 'texto-confidencial-nunca-logar',
    })

    const errada = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env, {
      chave: 'outra-chave-diferente',
    })
    expect(errada.status).toBe(401)
    expect(await errada.json()).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Assinatura inválida.' },
    })

    const semHeader = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env, {
      cabecalhoAssinatura: null,
    })
    expect(semHeader.status).toBe(401)

    const hexMalformado = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env, {
      cabecalhoAssinatura: 'sha256=invalido',
    })
    expect(hexMalformado.status).toBe(401)

    // Origens desconhecidas e nomes herdados de Object recebem 404.
    for (const nome of ['desconhecida', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const resp = await enviarPostAssinado(ctx.app, `/webhooks/${nome}`, payload, env)
      expect(resp.status).toBe(404)
    }

    // Origem teste só existe em desenvolvimento e teste.
    for (const ambiente of ['producao', undefined, '', 'homologacao']) {
      const resp = await enviarPostAssinado(
        ctx.app,
        '/webhooks/teste',
        payload,
        criarEnvWebhook({ AMBIENTE: ambiente }),
      )
      expect(resp.status).toBe(404)
    }

    // Sem WEBHOOK_TESTE_SEGREDO em ambiente teste -> falha fechada 503.
    const semSegredo = await enviarPostAssinado(
      ctx.app,
      '/webhooks/teste',
      payload,
      criarEnvWebhook({ WEBHOOK_TESTE_SEGREDO: '' }),
    )
    expect(semSegredo.status).toBe(503)

    const gravados = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-ca3-invalido'))
    expect(gravados).toHaveLength(0)

    // Logs nunca contêm corpo, assinatura nem segredo.
    const textoLogs = spyErro.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(textoLogs).not.toContain('texto-confidencial-nunca-logar')
    expect(textoLogs).not.toContain(CHAVE_TESTE_SINTETICA)
    expect(textoLogs).not.toContain('sha256=')
  })

  it('CA4: com processador de teste demorando 5 segundos, o 200 chega em menos de 1 segundo e processa em waitUntil', async () => {
    let concluiuProcessador = false
    const origens = new Map<string, DefinicaoOrigemWebhook>([
      [
        'teste',
        criarOrigemWebhookTeste(async () => {
          await new Promise((resolver) => setTimeout(resolver, 5_000))
          concluiuProcessador = true
        }),
      ],
    ])
    const ctx = await montarContextoWebhook({ origens })
    bancoAtual = ctx.banco
    const env = criarEnvWebhook()

    const payload = JSON.stringify({
      id: 'ext-ca4-lento',
      espacoId: DEMO_IDS.espacoA,
    })

    const inicio = performance.now()
    const resposta = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env)
    const duracaoRespostaMs = performance.now() - inicio

    expect(resposta.status).toBe(200)
    expect(duracaoRespostaMs).toBeLessThan(1_000)
    expect(concluiuProcessador).toBe(false)
    expect(ctx.pendencias).toHaveLength(1)

    await ctx.drenarSegundoPlano()
    expect(concluiuProcessador).toBe(true)

    const aviso = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-ca4-lento'))
    expect(aviso[0]?.processadoEm).not.toBeNull()

    const tarefa = await ctx.banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.tipo, 'webhook.teste'))
    expect(tarefa[0]?.situacao).toBe('feita')
  }, 15_000)

  it('CA5: o 61o aviso no mesmo minuto do mesmo IP recebe 429 com Retry-After e não grava no banco', async () => {
    const ctx = await montarContextoWebhook()
    bancoAtual = ctx.banco
    const contagens = new Map<string, number>()
    const env = criarEnvWebhook({
      LIMITE_WEBHOOK: {
        limit: async ({ key }) => {
          const proximo = (contagens.get(key) ?? 0) + 1
          contagens.set(key, proximo)
          return { success: proximo <= 60 }
        },
      },
    })

    for (let i = 1; i <= 60; i += 1) {
      const payload = JSON.stringify({ id: `ext-ca5-${i}`, espacoId: DEMO_IDS.espacoA })
      const resp = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env, {
        ip: '198.51.100.60',
      })
      expect(resp.status).toBe(200)
    }

    const payload61 = JSON.stringify({ id: 'ext-ca5-61', espacoId: DEMO_IDS.espacoA })
    const resp61 = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload61, env, {
      ip: '198.51.100.60',
    })
    expect(resp61.status).toBe(429)
    expect(resp61.headers.get('retry-after')).toBe('60')
    expect(resp61.headers.get('cache-control')).toBe('no-store')
    await ctx.drenarSegundoPlano()

    const gravado61 = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-ca5-61'))
    expect(gravado61).toHaveLength(0)
  })

  it('pior caso: corpo vazio, corpo gigante (com e sem Content-Length), JSON inválido e espaço inexistente', async () => {
    const ctx = await montarContextoWebhook()
    bancoAtual = ctx.banco
    const spyErro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = criarEnvWebhook()

    // 1. Corpo vazio com assinatura válida -> 400; sem assinatura -> 401.
    const vazioAssinado = await enviarPostAssinado(ctx.app, '/webhooks/teste', '', env)
    expect(vazioAssinado.status).toBe(400)
    const vazioSemAssinatura = await enviarPostAssinado(ctx.app, '/webhooks/teste', '', env, {
      cabecalhoAssinatura: null,
    })
    expect(vazioSemAssinatura.status).toBe(401)

    // 2. JSON inválido assinado -> 400.
    const jsonInvalido = await enviarPostAssinado(ctx.app, '/webhooks/teste', '{quebrado', env)
    expect(jsonInvalido.status).toBe(400)

    // 3. Corpo gigante com Content-Length -> 413.
    const gigante = JSON.stringify({
      id: 'ext-gigante',
      espacoId: DEMO_IDS.espacoA,
      enchimento: 'x'.repeat(LIMITE_BYTES_CORPO_WEBHOOK + 100),
    })
    const respGigante = await enviarPostAssinado(ctx.app, '/webhooks/teste', gigante, env)
    expect(respGigante.status).toBe(413)

    // 4. Corpo gigante sem Content-Length (stream) -> 413.
    const streamGigante = new ReadableStream<Uint8Array>({
      start(controller) {
        const bloco = new Uint8Array(16_384).fill(65)
        for (let i = 0; i < 6; i += 1) {
          controller.enqueue(bloco)
        }
        controller.close()
      },
    })
    const requisicaoStream = new Request('http://localhost/webhooks/teste', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.70',
      },
      body: streamGigante,
      duplex: 'half',
    } as RequestInit)
    const respStreamGigante = await ctx.app.request(requisicaoStream, undefined, env)
    expect(respStreamGigante.status).toBe(413)

    // 5. Espaço inexistente -> 200 neutro sem gravar nem revelar existência.
    const espacoInexistente = gerarId()
    const payloadOrfao = JSON.stringify({
      id: 'ext-espaco-inexistente',
      espacoId: espacoInexistente,
    })
    const respOrfao = await enviarPostAssinado(ctx.app, '/webhooks/teste', payloadOrfao, env)
    expect(respOrfao.status).toBe(200)
    expect(await respOrfao.json()).toEqual({ ok: true })
    await ctx.drenarSegundoPlano()

    const gravadosOrfao = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-espaco-inexistente'))
    expect(gravadosOrfao).toHaveLength(0)

    const tarefasOrfao = await ctx.banco.db
      .select()
      .from(tarefas)
      .where(eq(tarefas.tipo, 'webhook.teste'))
    expect(tarefasOrfao).toHaveLength(0)

    // Confere log técnico sem vazar segredo.
    const logs = spyErro.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logs).toContain('ESPACO_NAO_ENCONTRADO')
    expect(logs).not.toContain(CHAVE_TESTE_SINTETICA)
  })

  it('pior caso: mesmo id_externo em origens diferentes grava ambos; aviso repetido em paralelo grava 1 e processa 1 vez', async () => {
    const execucoes: string[] = []
    const origemTeste = criarOrigemWebhookTeste(async ({ aviso }) => {
      execucoes.push(`${aviso.origem}:${aviso.idExterno}`)
    })
    const origemSecundaria: DefinicaoOrigemWebhook = {
      ...criarOrigemWebhookTeste(async ({ aviso }) => {
        execucoes.push(`${aviso.origem}:${aviso.idExterno}`)
      }),
      nome: 'secundaria',
    }
    const origens = new Map<string, DefinicaoOrigemWebhook>([
      ['teste', origemTeste],
      ['secundaria', origemSecundaria],
    ])
    const ctx = await montarContextoWebhook({ origens })
    bancoAtual = ctx.banco
    const env = criarEnvWebhook()

    // Mesmo id_externo em duas origens diferentes -> ambos gravam e processam.
    const payloadCompartilhado = JSON.stringify({
      id: 'ext-mesmo-id',
      espacoId: DEMO_IDS.espacoA,
    })
    const rA = await enviarPostAssinado(ctx.app, '/webhooks/teste', payloadCompartilhado, env)
    const rB = await enviarPostAssinado(ctx.app, '/webhooks/secundaria', payloadCompartilhado, env)
    expect(rA.status).toBe(200)
    expect(rB.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const linhasMesmoId = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-mesmo-id'))
    expect(linhasMesmoId).toHaveLength(2)
    expect(linhasMesmoId.map((l) => l.origem).sort()).toEqual(['secundaria', 'teste'])
    expect(execucoes.sort()).toEqual(['secundaria:ext-mesmo-id', 'teste:ext-mesmo-id'])

    // Mesmo (origem, id_externo) repetido em paralelo -> 1 linha e 1 processamento.
    const payloadParalelo = JSON.stringify({
      id: 'ext-paralelo-001',
      espacoId: DEMO_IDS.espacoB,
    })
    const [p1, p2] = await Promise.all([
      enviarPostAssinado(ctx.app, '/webhooks/teste', payloadParalelo, env),
      enviarPostAssinado(ctx.app, '/webhooks/teste', payloadParalelo, env),
    ])
    expect(p1.status).toBe(200)
    expect(p2.status).toBe(200)
    await ctx.drenarSegundoPlano()

    const linhasParalelo = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-paralelo-001'))
    expect(linhasParalelo).toHaveLength(1)
    expect(execucoes.filter((e) => e === 'teste:ext-paralelo-001')).toHaveLength(1)

    // Reenvio do mesmo (origem, id_externo) apontando para outro espaço -> absorvido sem erro nem duplicata.
    const payloadOutroEspaco = JSON.stringify({
      id: 'ext-paralelo-001',
      espacoId: DEMO_IDS.espacoA,
    })
    const rOutroEspaco = await enviarPostAssinado(ctx.app, '/webhooks/teste', payloadOutroEspaco, env)
    expect(rOutroEspaco.status).toBe(200)
    await ctx.drenarSegundoPlano()
    expect(execucoes.filter((e) => e === 'teste:ext-paralelo-001')).toHaveLength(1)
  })

  it('rede de segurança pelo cron do FUN.8 e limpeza do corpo bruto após 30 dias com relógio simulado', async () => {
    const momentoRecebimento = new Date('2026-11-01T12:00:00.000Z')
    const ctx = await montarContextoWebhook({
      agora: () => momentoRecebimento,
      executarWaitUntil: false,
    })
    bancoAtual = ctx.banco
    const env = criarEnvWebhook()

    const payload = JSON.stringify({
      id: 'ext-cron-e-limpeza',
      espacoId: DEMO_IDS.espacoA,
      detalhe: 'corpo-que-sera-limpo-apos-30-dias',
    })
    const resp = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env)
    expect(resp.status).toBe(200)
    await ctx.drenarSegundoPlano()

    // Sem waitUntil rodando, a tarefa ficou pendente e processado_em está nulo.
    const antesCron = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-cron-e-limpeza'))
    expect(antesCron[0]?.processadoEm).toBeNull()

    // Cron horário processa a tarefa de webhook pendente como rede de segurança e não limpa corpos.
    const rodadaHora = await executarRodadaAgendadorNoBanco(ctx.banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-11-01T13:00:00.000Z'),
      rotinas: [],
    })
    expect(rodadaHora.feitas).toBe(1)
    expect(rodadaHora.avisosLimpos).toBe(0)

    const depoisCron = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-cron-e-limpeza'))
    expect(depoisCron[0]?.processadoEm).not.toBeNull()
    expect(depoisCron[0]?.corpo).not.toBeNull()

    // Com 29 dias no disparo diário: mantém o corpo bruto.
    const dia29 = new Date(momentoRecebimento.getTime() + 29 * 24 * 60 * 60 * 1000)
    const rodadaDia29 = await executarRodadaAgendadorNoBanco(ctx.banco.db, {
      gatilho: 'diaria',
      agora: dia29,
      rotinas: [],
    })
    expect(rodadaDia29.avisosLimpos).toBe(0)
    const aindaComCorpo = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-cron-e-limpeza'))
    expect(aindaComCorpo[0]?.corpo).not.toBeNull()

    // Com 30 dias + 1 minuto no disparo diário: apaga apenas o corpo bruto e mantém a linha de idempotência.
    const dia30Mais1Min = new Date(momentoRecebimento.getTime() + (30 * 24 * 60 + 1) * 60 * 1000)
    const rodadaDia30 = await executarRodadaAgendadorNoBanco(ctx.banco.db, {
      gatilho: 'diaria',
      agora: dia30Mais1Min,
      rotinas: [],
    })
    expect(rodadaDia30.avisosLimpos).toBeGreaterThanOrEqual(1)

    const aposLimpeza = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-cron-e-limpeza'))
    expect(aposLimpeza).toHaveLength(1)
    expect(aposLimpeza[0]?.corpo).toBeNull()
    expect(aposLimpeza[0]?.processadoEm).not.toBeNull()

    // Reenvio após 30 dias continua deduplicado pela chave única (origem, id_externo).
    const reenvioTardio = await enviarPostAssinado(ctx.app, '/webhooks/teste', payload, env)
    expect(reenvioTardio.status).toBe(200)
    const aindaUm = await ctx.banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.idExterno, 'ext-cron-e-limpeza'))
    expect(aindaUm).toHaveLength(1)
  })

  it('scripts/enviar-aviso-teste.ts exige WEBHOOK_TESTE_SEGREDO, assina em HMAC SHA-256 e nunca imprime o segredo', async () => {
    const envSemSegredo = { ...process.env }
    delete envSemSegredo.WEBHOOK_TESTE_SEGREDO
    const semSegredo = spawnSync(process.execPath, ['scripts/enviar-aviso-teste.ts'], {
      encoding: 'utf8',
      env: envSemSegredo,
    })
    expect(semSegredo.status).toBe(1)
    expect(semSegredo.stderr).toContain('WEBHOOK_TESTE_SEGREDO')

    let assinaturaRecebida = ''
    let corpoRecebido = new Uint8Array()
    let caminhoRecebido = ''

    const servidor = createServer((req: IncomingMessage, res: ServerResponse) => {
      caminhoRecebido = req.url ?? ''
      assinaturaRecebida = String(req.headers['x-webhook-assinatura'] ?? '')
      const pedacos: Buffer[] = []
      req.on('data', (chunk: Buffer) => pedacos.push(chunk))
      req.on('end', () => {
        corpoRecebido = new Uint8Array(Buffer.concat(pedacos))
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true }))
      })
    })

    await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', () => resolver()))
    try {
      const endereco = servidor.address()
      if (!endereco || typeof endereco === 'string') {
        throw new Error('Endereço de teste inválido.')
      }

      const execFileAsync = promisify(execFile)
      const exec = await execFileAsync(
        process.execPath,
        [
          'scripts/enviar-aviso-teste.ts',
          '--url',
          `http://127.0.0.1:${endereco.port}`,
          '--id',
          'script-aviso-001',
          '--espaco',
          DEMO_IDS.espacoA,
          '--timeout-ms',
          '5000',
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            WEBHOOK_TESTE_SEGREDO: CHAVE_TESTE_SINTETICA,
          },
        },
      )

      expect(caminhoRecebido).toBe('/webhooks/teste')
      expect(await conferirAssinaturaHmacSha256(CHAVE_TESTE_SINTETICA, corpoRecebido, assinaturaRecebida)).toBe(true)

      const saidaCompleta = `${exec.stdout}\n${exec.stderr}`
      expect(saidaCompleta).toContain('script-aviso-001')
      expect(saidaCompleta).not.toContain(CHAVE_TESTE_SINTETICA)
      expect(saidaCompleta).not.toContain(assinaturaRecebida)
    } finally {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
    }
  })
})
