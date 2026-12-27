import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { authSessions } from '../src/blocos/nucleo/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'
import { conferirSoArquivosDoApp, lerBancosLocais } from './estado-local.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-para-teste-123456'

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

async function subirServidor({ pausarPrecache = false } = {}) {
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
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_msg' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  // Com a pausa, o precache para depois do quinto arquivo e só continua com `liberarPrecache`.
  let liberarPrecache = () => {}
  const precacheLiberado = new Promise<void>((resolver) => { liberarPrecache = resolver })
  if (!pausarPrecache) liberarPrecache()
  let arquivosPrecache = 0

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
      const bytes = Buffer.from(await resposta.arrayBuffer())
      res.end(bytes)
      return
    }
    // Só o service worker busca arquivo estático com destino vazio; a página usa script, style e image.
    if (req.headers['sec-fetch-dest'] === 'empty' && ++arquivosPrecache > 5) await precacheLiberado
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir servidor local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function fechar() {
    liberarPrecache()
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return { banco, codigosEnviados, tarefas, baseUrl, liberarPrecache, fechar }
}

test('fluxo completo no celular (375 x 812): /entrar, código, /hoje e Sair sem deixar sessão nem dado pessoal no aparelho', async ({ page }, testInfo) => {
  const { banco, codigosEnviados, tarefas, baseUrl, fechar } = await subirServidor()

  try {
    // 1. Sem sessão, /hoje redireciona para /entrar.
    await page.goto(`${baseUrl}/hoje`)
    await expect(page).toHaveURL(/\/entrar$/)
    await expect(page.getByRole('heading', { name: 'Entrar', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // 2. Não membro vê a mesma mensagem e nenhum e-mail sai.
    await page.getByLabel('E-mail').fill('nao-membro@demo.example')
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefas.splice(0))
    expect(codigosEnviados).toHaveLength(0)

    // 3. Volta, informa e-mail de membro e recebe o código.
    await page.getByRole('button', { name: 'Usar outro e-mail' }).click()
    await page.getByLabel('E-mail').fill(DEMO_EMAILS.donoA)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await Promise.all(tarefas.splice(0))
    expect(codigosEnviados).toHaveLength(1)
    const { codigo } = codigosEnviados[0]!

    await testInfo.attach('tela-codigo-celular', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })

    // 4. Informa código de 6 dígitos e entra em /hoje sem rolagem horizontal.
    await page.getByLabel('Código de 6 dígitos').fill(codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()

    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sair' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    expect(await banco.db.select().from(authSessions)).toHaveLength(1)

    await testInfo.attach('tela-hoje-celular', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })
    await page.screenshot({ path: 'test-results/hoje-375.png', fullPage: true })

    // 5. Com o app já instalado para uso sem rede, cria dados em IndexedDB, armazenamento local e caches antes de sair.
    // Dois caches têm nome parecido com o dos arquivos do app e também precisam sumir.
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.evaluate(async () => {
      await new Promise<void>((resolver, rejeitar) => {
        const req = indexedDB.open('banco-demo-sair', 1)
        req.onupgradeneeded = () => {
          req.result.createObjectStore('itens')
        }
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction('itens', 'readwrite')
          tx.objectStore('itens').put('dado', 'chave')
          tx.oncomplete = () => {
            db.close()
            resolver()
          }
          tx.onerror = () => rejeitar(tx.error)
        }
        req.onerror = () => rejeitar(req.error)
      })
      localStorage.setItem('demo-sair', 'dado')
      sessionStorage.setItem('demo-sair', 'dado')
      for (const nome of ['cache-demo-sair', `workbox-runtime-${location.origin}/`, `workbox-precache-v2-${location.origin}/api/`]) {
        const cache = await caches.open(nome)
        await cache.put('/api/item-demo', new Response('dado'))
      }
    })

    // 6. Clica em Sair: sessão some do banco, no aparelho só ficam os arquivos do app, e /hoje volta para /entrar.
    await page.getByRole('button', { name: 'Sair' }).click()
    await expect(page).toHaveURL(/\/entrar$/)
    await expect(page.getByRole('heading', { name: 'Entrar', exact: true })).toBeVisible()

    expect(await banco.db.select().from(authSessions)).toHaveLength(0)

    await conferirSoArquivosDoApp(page, { completo: true })

    await page.goto(`${baseUrl}/hoje`)
    await expect(page).toHaveURL(/\/entrar$/)
  } finally {
    await fechar()
  }
})

test('Sair com a instalação do service worker parada termina na hora, e outra conta entra e abre sem rede sem ver nada da anterior', async ({ page, context }) => {
  const { codigosEnviados, tarefas, baseUrl, liberarPrecache, fechar } = await subirServidor({ pausarPrecache: true })

  async function entrar(email: string, nomeEspaco: string) {
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefas.splice(0))
    await page.getByLabel('Código de 6 dígitos').fill(codigosEnviados.at(-1)!.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.getByTitle(nomeEspaco)).toBeVisible()
  }
  const estadoInstalacao = () =>
    page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.installing?.state)

  try {
    await page.goto(`${baseUrl}/entrar`)
    await entrar(DEMO_EMAILS.donoA, 'Judô Exemplo')
    expect(await lerBancosLocais(page)).toContain(DEMO_IDS.espacoA)

    // O download está parado no meio, com parte dos arquivos gravada, e continua parado depois do Sair.
    await page.waitForFunction(async () => (await caches.keys()).length > 0)
    expect(await estadoInstalacao()).toBe('installing')
    await page.getByRole('button', { name: 'Sair' }).click()
    await expect(page).toHaveURL(/\/entrar$/)
    expect(await estadoInstalacao()).toBe('installing')
    await conferirSoArquivosDoApp(page, { completo: false })

    // A instalação termina depois do Sair: o cache fica inteiro e só com arquivos do app.
    liberarPrecache()
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await conferirSoArquivosDoApp(page, { completo: true })

    // Outra conta entra na mesma página e abre sem rede, sem nada da conta anterior.
    await entrar(DEMO_EMAILS.donoB, 'Judô Filial Demo')
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByTitle('Judô Filial Demo')).toBeVisible()
    await expect(page.locator('body')).not.toContainText(/Judô Exemplo|Mestre Exemplo/)
    const bancosLocais = await lerBancosLocais(page)
    expect(bancosLocais).toContain(DEMO_IDS.espacoB)
    expect(bancosLocais).not.toContain(DEMO_IDS.espacoA)
    expect(bancosLocais).not.toContain(DEMO_IDS.donoA)
  } finally {
    await context.setOffline(false)
    await fechar()
  }
})
