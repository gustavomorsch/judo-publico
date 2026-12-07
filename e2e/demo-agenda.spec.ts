import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { executarRodadaAgendadorNoBanco } from '../src/servidor/agendador.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-demo-agenda-'.padEnd(40, '0')
// Segunda-feira 2026-11-30 09:00 em America/Sao_Paulo: semana de 30/11 a 06/12 com Ter (01/12) e Qui (03/12).
const RELOGIO_E2E = new Date('2026-11-30T12:00:00.000Z')

const TIPOS_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

async function lerCorpo(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const partes: Buffer[] = []
  for await (const parte of req) {
    partes.push(typeof parte === 'string' ? Buffer.from(parte) : parte)
  }
  return Buffer.concat(partes)
}

async function servirArquivoEstatico(caminhoUrl: string, res: ServerResponse): Promise<void> {
  const limpo = caminhoUrl.split('?')[0] ?? '/'
  const relativo = limpo === '/' ? 'index.html' : limpo.replace(/^\/+/, '')
  const candidato = resolve(PASTA_WEB, relativo)
  if (!candidato.startsWith(PASTA_WEB)) {
    res.writeHead(403).end()
    return
  }

  try {
    const conteudo = await readFile(candidato)
    const tipo = TIPOS_MIME[extname(candidato)] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': tipo })
    res.end(conteudo)
  } catch {
    const html = await readFile(resolve(PASTA_WEB, 'index.html'))
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
  }
}

async function subirServidorDemoAgendaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: RELOGIO_E2E })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefasPendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_agenda',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: () => RELOGIO_E2E,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarAgendador: (_env, opcoes) => executarRodadaAgendadorNoBanco(banco.db, opcoes),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_demo_agenda' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefasPendentes.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const caminho = req.url ?? '/'
    if (caminho.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [chave, valor] of Object.entries(req.headers)) {
        if (Array.isArray(valor)) {
          for (const item of valor) headers.append(chave, item)
        } else if (valor !== undefined) {
          headers.set(chave, valor)
        }
      }
      const urlCompleta = `http://127.0.0.1:${porta}${caminho}`
      const resposta = await app.fetch(
        new Request(urlCompleta, {
          method: req.method,
          headers,
          body: corpo ? new Uint8Array(corpo) : undefined,
        }),
        env,
      )
      const setCookies = resposta.headers.getSetCookie()
      const cabecalhosSaida: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() === 'set-cookie') return
        cabecalhosSaida[chave] = valor
      })
      if (setCookies.length > 0) {
        cabecalhosSaida['set-cookie'] = setCookies
      }
      res.writeHead(resposta.status, cabecalhosSaida)
      const buf = Buffer.from(await resposta.arrayBuffer())
      res.end(buf)
      return
    }
    await servirArquivoEstatico(caminho, res)
  })

  await new Promise<void>((resolveOk) => servidor.listen(0, '127.0.0.1', resolveOk))
  const endereco = servidor.address()
  const porta = typeof endereco === 'object' && endereco ? endereco.port : 0

  return {
    banco,
    baseUrl: `http://127.0.0.1:${porta}`,
    codigosEnviados,
    aguardarEmails: async () => {
      await Promise.all(tarefasPendentes.splice(0))
    },
    fechar: async () => {
      await new Promise<void>((resolveOk) => servidor.close(() => resolveOk()))
      await banco.fechar()
    },
  }
}

async function entrarComoRahz(
  page: Page,
  servidor: Awaited<ReturnType<typeof subirServidorDemoAgendaE2e>>,
) {
  await page.goto(`${servidor.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(DEMO_EMAILS.membroAmbos)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await servidor.aguardarEmails()

  const ultimo = [...servidor.codigosEnviados]
    .reverse()
    .find((item) => item.email === DEMO_EMAILS.membroAmbos)
  expect(ultimo?.codigo).toBeDefined()

  await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
  await clicarEntrarEConcluirSegundoFatorNavegador({
    page,
    banco: servidor.banco,
    segredoAuth: SEGREDO_E2E,
    email: DEMO_EMAILS.membroAmbos,
  })
  await page.waitForURL(/\/espacos$/)
  await page.getByRole('button', { name: /Judô Exemplo/i }).click()
  await page.waitForURL(/\/hoje$/)
}

test('dispara rotina diária, vê semana da turma, muda dia de terça para quarta e cabe em 375px com fonte 200%', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const servidor = await subirServidorDemoAgendaE2e()
  try {
    await entrarComoRahz(page, servidor)

    await page.getByRole('link', { name: 'Agenda (demonstração)' }).click()
    await page.waitForURL(/\/demo\/agenda$/)

    await expect(page.getByRole('heading', { name: 'Agenda da semana (demonstração)' })).toBeVisible()
    await expect(page.getByText('Semana de 30/11 a 06/12')).toBeVisible()

    // Dispara rotina diária pela tela (idempotente).
    await page.getByRole('button', { name: 'Disparar rotina diária' }).click()
    await expect(page.getByRole('status')).toContainText('Rotina diária executada')

    // Filtra pela turma Infantil 6 a 9 (Ter 01/12 e Qui 03/12 às 17:00).
    await page.getByLabel('Turma').selectOption(DEMO_IDS.grupoA)
    await expect(page.getByRole('heading', { name: 'Ter, 01/12' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Qui, 03/12' })).toBeVisible()

    // Muda o dia da turma de terça/quinta para quarta [3] às 18:00 e confere a semana atualizada.
    const statusPatch = await page.evaluate(async (grupoId) => {
      const res = await fetch(`/api/grupos/${grupoId}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diasSemana: [3], horaInicio: '18:00' }),
      })
      return res.status
    }, DEMO_IDS.grupoA)
    expect(statusPatch).toBe(200)

    await page.reload()
    await page.getByLabel('Turma').selectOption(DEMO_IDS.grupoA)
    await expect(page.getByRole('heading', { name: 'Qua, 02/12' })).toBeVisible()
    await expect(page.getByText('18:00')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Ter, 01/12' })).toHaveCount(0)

    // Sem estouro horizontal em 375 px com fonte em 200%.
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const estouro = await page.evaluate(() => ({
      larguraDocumento: document.documentElement.scrollWidth,
      larguraJanela: window.innerWidth,
    }))
    expect(estouro.larguraDocumento).toBeLessThanOrEqual(estouro.larguraJanela)
  } finally {
    await servidor.fechar()
  }
})
