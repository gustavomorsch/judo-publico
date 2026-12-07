import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'

test('sem sessão, a raiz e /hoje levam para /entrar e o Worker responde em /api/saude', async ({ page, request }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/entrar$/)
  await expect(page.getByRole('heading', { name: 'Entrar', exact: true })).toBeVisible()

  await page.goto('/hoje')
  await expect(page).toHaveURL(/\/entrar$/)

  const resposta = await request.get('/api/saude')
  expect(resposta.status()).toBe(200)
  expect(await resposta.json()).toEqual({ ok: true, versao: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() })

  const sessaoSemCookie = await request.get('/api/auth/sessao')
  expect(sessaoSemCookie.status()).toBe(401)
})

test('/entrar cabe em 375 px sem rolagem horizontal', async ({ page }, testInfo) => {
  await page.goto('/entrar')
  await expect(page.getByRole('heading', { name: 'Entrar', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await testInfo.attach('tela-entrar-celular', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
  await page.screenshot({ path: 'test-results/entrar-375.png', fullPage: true })
})

test('a PWA tem manifest instalável e abre a casca sem rede sem guardar API', async ({ page, context, request }) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json()
  expect(manifest).toMatchObject({ name: 'Rahz Escola', display: 'standalone', start_url: '/hoje' })
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: '192x192' }),
    expect.objectContaining({ sizes: '512x512', purpose: 'maskable' }),
  ]))
  for (const icone of manifest.icons) {
    expect((await request.get(icone.src)).status()).toBe(200)
  }
  await page.goto('/entrar')
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  // Mesmo cuidado do e2e da fila: se o service worker não assumir a página sozinho em 5 s, recarregar garante o controle.
  const controlada = () =>
    page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { polling: 200, timeout: 5_000 })
  if (!(await controlada().then(() => true, () => false))) {
    await page.reload()
    await controlada()
  }
  await page.evaluate(async () => { await fetch('/api/saude') })
  const urls = await page.evaluate(async () => {
    const nomes = await caches.keys()
    return (await Promise.all(nomes.map(async (nome) => (await (await caches.open(nome)).keys()).map((req) => req.url)))).flat()
  })
  expect(urls.length).toBeGreaterThan(0)
  expect(urls.some((url) => new URL(url).pathname.startsWith('/api/'))).toBe(false)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Entrar', exact: true })).toBeVisible()
  expect(await page.evaluate(async () => {
    try { await fetch('/api/saude'); return true } catch { return false }
  })).toBe(false)
})
