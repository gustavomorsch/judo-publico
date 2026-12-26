import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { expect, test } from '@playwright/test'
import { DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { avaliacoes, criarPedidoAvaliacao } from '../src/blocos/reputacao/index.ts'
import { MENSAGEM_AVALIACAO_JA_REGISTRADA } from '../src/lib/reputacao.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings, RateLimitBinding } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../tests/isolamento/motor.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-rep1-'.padEnd(40, '0')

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
  const ehPublico =
    limpo.startsWith('/l/') || limpo === '/l' || limpo.startsWith('/e/') || limpo === '/e'
  const cabecalhosExtras: Record<string, string> = ehPublico
    ? { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }
    : {}
  const relativo = limpo === '/' ? 'index.html' : limpo.replace(/^\/+/, '')
  const candidato = resolve(PASTA_WEB, relativo)
  if (!candidato.startsWith(PASTA_WEB)) {
    res.writeHead(403).end()
    return
  }

  try {
    const conteudo = await readFile(candidato)
    const tipo = TIPOS_MIME[extname(candidato)] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': tipo, ...cabecalhosExtras })
    res.end(conteudo)
  } catch {
    const html = await readFile(resolve(PASTA_WEB, 'index.html'))
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...cabecalhosExtras })
    res.end(html)
  }
}

function criarRateLimitFalso(): RateLimitBinding {
  const contagem = new Map<string, number>()
  return {
    limit: async ({ key }) => {
      const atual = (contagem.get(key) ?? 0) + 1
      contagem.set(key, atual)
      return { success: atual <= 30 }
    },
  }
}

async function subirServidorAvaliacaoE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: criarRateLimitFalso(),
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
  })

  const servidor = createServer(async (req, res) => {
    const urlPath = req.url ?? '/'
    if (urlPath.startsWith('/api/')) {
      const origin = `http://${req.headers.host ?? '127.0.0.1'}`
      const headers = new Headers()
      for (const [chave, valor] of Object.entries(req.headers)) {
        if (typeof valor === 'string') headers.set(chave, valor)
        else if (Array.isArray(valor)) headers.set(chave, valor.join(', '))
      }
      const corpo = await lerCorpo(req)
      const requisicao = new Request(`${origin}${urlPath}`, {
        method: req.method,
        headers,
        body: corpo ? new Uint8Array(corpo) : undefined,
      })
      const resposta = await app.fetch(requisicao, env)
      resposta.headers.forEach((valor, chave) => {
        res.setHeader(chave, valor)
      })
      res.writeHead(resposta.status)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir servidor local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  return {
    banco,
    baseUrl,
    async fechar() {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

test.describe('tela de avaliação (REP.1)', () => {
  test('CA1 a CA5: link geral em 320 e 375 px com nota 2, link pessoal com nota 5, clique no Google gravado e bloqueio da segunda avaliação', async ({
    page,
    context,
  }) => {
    const srv = await subirServidorAvaliacaoE2e()
    try {
      // Intercepta navegação externa ao Google para não sair para a internet durante o E2E.
      await context.route('https://g.page/**', (rota) =>
        rota.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' }),
      )

      // 1. Link geral em 320 px: sem rolagem horizontal, nota 2 mostra "Avaliar no Google" e grava sem pessoa.
      await page.setViewportSize({ width: 320, height: 640 })
      await page.goto(`${srv.baseUrl}/e/judo-exemplo/avaliar`)
      await expect(page.getByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
      await expect(page.getByText('Judô Exemplo', { exact: true })).toBeVisible()

      const semRolagem320 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(semRolagem320).toBe(true)

      await page.setViewportSize({ width: 375, height: 812 })
      const semRolagem375 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(semRolagem375).toBe(true)

      await page.locator('label', { hasText: /^2$/ }).click()
      await page.getByLabel('Comentário (opcional)').fill('Avaliação geral com nota 2 no celular.')
      await page.getByRole('button', { name: 'Enviar avaliação' }).click()

      await expect(page.getByRole('heading', { name: 'Obrigado pela sua avaliação' })).toBeVisible()
      const botaoGoogleGeral = page.getByRole('link', { name: 'Avaliar no Google' })
      await expect(botaoGoogleGeral).toBeVisible()
      await expect(botaoGoogleGeral).toHaveAttribute('href', 'https://g.page/r/judo-exemplo-demo/review')

      const cliqueGeralPromise = page.waitForResponse(
        (res) => res.url().endsWith('/api/publico/avaliacao/clique-google') && res.status() === 200,
      )
      const popupGeralPromise = context.waitForEvent('page')
      await botaoGoogleGeral.click()
      await cliqueGeralPromise
      const popupGeral = await popupGeralPromise
      await popupGeral.close()

      const geraisSalvas = await srv.banco.db
        .select()
        .from(avaliacoes)
        .where(
          sql`${avaliacoes.espacoId} = ${DEMO_IDS.espacoA}::uuid and ${avaliacoes.pedidoId} is null and ${avaliacoes.nota} = 2`,
        )
      expect(geraisSalvas).toHaveLength(1)
      expect(geraisSalvas[0]).toMatchObject({
        pedidoId: null,
        pessoaId: null,
        nota: 2,
        comentario: 'Avaliação geral com nota 2 no celular.',
        clicouGoogle: true,
      })

      // 2. Link pessoal para Carla: grava ligada ao responsável, registra clique e recusa segunda avaliação ao reabrir.
      const pedidoCriado = await criarPedidoAvaliacao(
        (ctx, fn) => comTransacaoNoBanco(srv.banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
        CENARIO_DEMO.donoA,
        { pessoaId: DEMO_IDS.carlaA, motivo: 'manual', canal: 'whatsapp' },
      )
      expect(pedidoCriado.ok).toBe(true)
      const urlPessoal = pedidoCriado.ok ? pedidoCriado.dados.link.url : ''
      const pedidoId = pedidoCriado.ok ? pedidoCriado.dados.pedido.id : ''

      await page.goto(`${srv.baseUrl}${urlPessoal}`)
      await expect(page.getByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
      expect(new URL(page.url()).pathname).toBe('/l')

      await page.locator('label', { hasText: /^5$/ }).click()
      await page.getByLabel('Comentário (opcional)').fill('Avaliação pessoal ligada à responsável.')
      await page.getByRole('button', { name: 'Enviar avaliação' }).click()

      await expect(page.getByRole('heading', { name: 'Obrigado pela sua avaliação' })).toBeVisible()
      const botaoGooglePessoal = page.getByRole('link', { name: 'Avaliar no Google' })
      await expect(botaoGooglePessoal).toBeVisible()

      const cliquePessoalPromise = page.waitForResponse(
        (res) => res.url().endsWith('/api/publico/avaliacao/clique-google') && res.status() === 200,
      )
      const popupPessoalPromise = context.waitForEvent('page')
      await botaoGooglePessoal.click()
      await cliquePessoalPromise
      const popupPessoal = await popupPessoalPromise
      await popupPessoal.close()

      const pessoaisSalvas = await srv.banco.db
        .select()
        .from(avaliacoes)
        .where(eq(avaliacoes.pedidoId, pedidoId))
      expect(pessoaisSalvas).toHaveLength(1)
      expect(pessoaisSalvas[0]).toMatchObject({
        pedidoId,
        pessoaId: DEMO_IDS.carlaA,
        nota: 5,
        clicouGoogle: true,
      })

      // Reabrir o mesmo link pessoal recusa segunda avaliação com a mensagem exata e ainda exibe o botão "Avaliar no Google".
      await page.goto(`${srv.baseUrl}${urlPessoal}`)
      await expect(
        page.getByRole('heading', { name: MENSAGEM_AVALIACAO_JA_REGISTRADA }),
      ).toBeVisible()
      await expect(page.getByRole('link', { name: 'Avaliar no Google' })).toHaveAttribute(
        'href',
        'https://g.page/r/judo-exemplo-demo/review',
      )

      // 3. Apelido inexistente não revela outras escolas.
      await page.goto(`${srv.baseUrl}/e/nao-existe-demo/avaliar`)
      await expect(page.getByRole('heading', { name: 'Página de avaliação não encontrada' })).toBeVisible()
      await expect(page.locator('body')).not.toContainText('Judô Exemplo')
    } finally {
      await srv.fechar()
    }
  })
})
