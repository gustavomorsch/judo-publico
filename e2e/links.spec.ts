import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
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

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-nuc10-links-98765'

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
  const cabecalhosExtras: Record<string, string> = limpo.startsWith('/l/') || limpo === '/l'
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

async function subirServidorLinksE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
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
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_links' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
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
      const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
      const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          res.setHeader(chave, valor)
        }
      })
      if (cookies.length > 0) {
        res.setHeader('set-cookie', cookies)
      }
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

  async function autenticarNaTela(page: Page, email: string) {
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefas.splice(0))
    const ultimo = codigosEnviados.at(-1)
    expect(ultimo?.email).toBe(email)
    await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return { baseUrl, autenticarNaTela, fechar }
}

test('NUC.10: wrangler dev aplica _headers em /l/qualquer-coisa com Referrer-Policy e X-Robots-Tag', async ({ request }) => {
  const resposta = await request.get('/l/qualquer-coisa')
  expect(resposta.status()).toBe(200)
  expect(resposta.headers()['referrer-policy']).toBe('no-referrer')
  expect(resposta.headers()['x-robots-tag']).toBe('noindex, nofollow')
  expect(resposta.headers()['cache-control']).toBe('no-store')
})

test('NUC.10 (375px): dono gera link de demonstração, abre no celular limpando a URL, revoga e vê "Link inválido ou expirado"', async ({ page, browser }) => {
  const ambiente = await subirServidorLinksE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Links de demonstração' }).click()
    await expect(page).toHaveURL(/\/demo\/links$/)
    await expect(page.getByRole('heading', { name: 'Links de demonstração' })).toBeVisible()

    await page.getByRole('button', { name: 'Gerar link de demonstração' }).click()
    const linkAbrir = page.getByRole('link', { name: 'Abrir link agora' })
    await expect(linkAbrir).toBeVisible()
    const caminhoLink = await linkAbrir.getAttribute('href')
    expect(caminhoLink).toMatch(/^\/l\/[A-Za-z0-9_-]{43}$/)

    // Abre o link num contexto anônimo (sem cookies de sessão) simulando a responsável no celular.
    const contextoResponsavel = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const paginaResponsavel = await contextoResponsavel.newPage()
    const chamadasSessao: string[] = []
    paginaResponsavel.on('request', (req) => {
      if (req.url().includes('/api/auth/sessao')) chamadasSessao.push(req.url())
    })

    await paginaResponsavel.goto(`${ambiente.baseUrl}${caminhoLink}`)
    await expect(paginaResponsavel.getByRole('heading', { name: 'Página de teste do link pessoal' })).toBeVisible()
    expect(new URL(paginaResponsavel.url()).pathname).toBe('/l')
    expect(chamadasSessao).toEqual([])
    expect(await paginaResponsavel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Volta ao dono e revoga o link recém-gerado (o primeiro da lista).
    await page.getByRole('button', { name: 'Revogar' }).first().click()
    await expect(page.getByText('Revogado').first()).toBeVisible()

    // Reabrir o link revogado mostra "Link inválido ou expirado", igual a um token inventado.
    await paginaResponsavel.goto(`${ambiente.baseUrl}${caminhoLink}`)
    await expect(paginaResponsavel.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible()
    expect(new URL(paginaResponsavel.url()).pathname).toBe('/l')
    const textoRevogado = await paginaResponsavel.locator('main').innerText()

    await paginaResponsavel.goto(`${ambiente.baseUrl}/l/${'tk' + 'n'.repeat(41)}`)
    await expect(paginaResponsavel.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible()
    const textoInventado = await paginaResponsavel.locator('main').innerText()
    expect(textoRevogado).toBe(textoInventado)
    expect(await paginaResponsavel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await contextoResponsavel.close()
  } finally {
    await ambiente.fechar()
  }
})
