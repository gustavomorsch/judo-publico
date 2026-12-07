import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import { comTransacaoNoBanco, comTransacaoUsuarioNoBanco, type TransacaoNodePg } from '../src/servidor/transacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import { prepararBanco } from '../tests/banco/preparar.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { GRADUACAO_PIOR_CASO } from '../tests/fixtures/graduacao.pior-caso.ts'

async function prepararAmbiente() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  const codigos = new Map<string, string>(), pendentes: Promise<unknown>[] = []
  const env: Bindings = { AMBIENTE: 'teste', BETTER_AUTH_SECRET: 'x'.repeat(40), RESEND_API_KEY: 're_teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', LIMITE_SAUDE: { limit: async () => ({ success: true }) } }
  const app = criarApp({
    agora: () => new Date('2026-11-30T15:00:00Z'),
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, id, fn) => comTransacaoUsuarioNoBanco(banco.db, id, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body)) as { to: string[]; text: string }
      const codigo = corpo.text.match(/\b\d{6}\b/)?.[0]
      if (codigo) codigos.set(corpo.to[0]!, codigo)
      return Response.json({ id: 'email-sintetico' })
    },
    agendarSegundoPlano: (p) => { pendentes.push(p) },
  })
  const raiz = resolve('dist/web')
  const servidor = createServer(async (req, res) => {
    try {
      const origem = `http://${req.headers.host}`
      if (req.url?.startsWith('/api/')) {
        const headers = new Headers()
        for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(', ') : v)
        const partes: Buffer[] = []
        for await (const parte of req) partes.push(Buffer.from(parte))
        const body = Buffer.concat(partes)
        const resposta = await app.fetch(new Request(`${origem}${req.url}`, { method: req.method, headers, body: body.length ? body : undefined }), env)
        resposta.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v) })
        if (resposta.headers.getSetCookie().length) res.setHeader('set-cookie', resposta.headers.getSetCookie())
        res.writeHead(resposta.status); res.end(Buffer.from(await resposta.arrayBuffer())); return
      }
      const caminho = resolve(raiz, `.${new URL(req.url ?? '/', origem).pathname}`)
      if (!caminho.startsWith(`${raiz}${sep}`)) { res.writeHead(403).end(); return }
      const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' }
      let corpo: Buffer
      try { corpo = await readFile(caminho); res.setHeader('Content-Type', mime[extname(caminho)] ?? 'application/octet-stream') }
      catch { corpo = await readFile(resolve(raiz, 'index.html')); res.setHeader('Content-Type', 'text/html') }
      res.end(corpo)
    } catch { res.writeHead(500).end('Falha no ambiente de teste.') }
  })
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Servidor de teste indisponível')
  const base = `http://127.0.0.1:${endereco.port}`
  return {
    base, banco,
    async autenticar(page: Page, email: string) {
      const pedir = await page.request.post(`${base}/api/auth/pedir-codigo`, { data: { email } })
      expect(pedir.status()).toBe(200)
      await Promise.all(pendentes.splice(0))
      const verificar = await page.request.post(`${base}/api/auth/verificar-codigo`, { data: { email, codigo: codigos.get(email) } })
      expect(verificar.status()).toBe(200)
      const selecionar = await page.request.post(`${base}/api/espacos/ativo`, { data: { espacoId: DEMO_IDS.espacoA } })
      expect(selecionar.status()).toBe(200)
    },
    async fechar() { await new Promise<void>((r) => servidor.close(() => r())); await banco.fechar() },
  }
}

test('NIV.2: dono gradua seis pessoas, vê a ficha e desfaz preservando o histórico', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    const niveis = await ambiente.banco.db.execute<{ id: string }>(sql`select id::text as id from public.niveis where espaco_id = ${DEMO_IDS.espacoA}::uuid order by ordem limit 3`)
    const grupo = await ambiente.banco.db.execute<{ id: string; local_id: string; nome: string }>(sql`select id::text as id, local_id::text as local_id, nome from public.grupos where id = ${DEMO_IDS.grupoA}::uuid`)
    const g = grupo.rows[0]!
    const pessoas = []
    for (let i = 0; i < 6; i++) {
      const id = gerarId(), nome = i === 0 ? GRADUACAO_PIOR_CASO.candidatos[0]!.nome : `Graduando sintético ${i}`
      pessoas.push({ id, nome })
      await ambiente.banco.db.execute(sql`insert into public.pessoas(id, espaco_id, nome) values (${id}::uuid, ${DEMO_IDS.espacoA}::uuid, ${nome})`)
      await ambiente.banco.db.execute(sql`insert into public.vinculos(id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em) values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${id}::uuid, ${g.id}::uuid, ${g.local_id}::uuid, '2026-08-01')`)
      await ambiente.banco.db.execute(sql`insert into public.progressoes(id, espaco_id, pessoa_id, nivel_id, concedida_em, origem, criado_em) values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${id}::uuid, ${niveis.rows[i % 2]!.id}::uuid, '2026-08-01', 'manual', '2026-08-01T15:00:00Z')`)
    }
    expect((await page.request.get(`${ambiente.base}/api/niveis/graduacoes`)).status()).toBe(401)
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await page.goto(`${ambiente.base}/graduacoes`)
    await page.getByRole('combobox', { name: 'Turma', exact: true }).selectOption(g.id)
    for (const pessoa of pessoas) await page.getByRole('checkbox', { name: pessoa.nome, exact: true }).check()
    await page.getByRole('button', { name: 'Registrar graduação (6)' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Graduação registrada' })).toBeVisible()
    const contagem = await ambiente.banco.db.execute<{ total: number }>(sql`select count(*)::integer as total from public.eventos where tipo = 'niveis.progressao_registrada' and pessoa_id = any(${`{${pessoas.map((p) => p.id).join(',')}}`}::uuid[])`)
    expect(contagem.rows[0]?.total).toBe(6)
    for (const [i, pessoa] of pessoas.entries()) {
      const resposta = await page.request.get(`${ambiente.base}/api/niveis/pessoas/${pessoa.id}/progressoes`)
      expect(resposta.status()).toBe(200)
      expect(await resposta.json()).toMatchObject({ atual: { nivel: { id: niveis.rows[(i % 2) + 1]!.id }, concedidaEm: '2026-11-30' } })
    }
    await page.goto(`${ambiente.base}/clientes/${pessoas[0]!.id}`)
    await expect(page.getByText('desde 11/2026 (0 meses)')).toBeVisible()
    await page.getByRole('button', { name: 'Desfazer graduação de hoje' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Graduação desfeita' })).toBeVisible()
    await expect(page.getByText('desde 08/2026 (3 meses)')).toBeVisible()
    await expect(page.getByRole('list', { name: 'Histórico de graduações' }).getByText('30/11/2026 · Correção')).toBeVisible()
    await expect(page.getByText('Correção de graduação: Faixa Branca')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Desfazer graduação de hoje' })).toHaveCount(0)
    for (const largura of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width: largura, height: 812 })
      for (const fonte of ['16px', '32px']) {
        await page.evaluate((valor) => { document.documentElement.style.fontSize = valor }, fonte)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
      }
    }
    await page.screenshot({ path: 'test-results/pior-caso/graduacao-ficha.png', fullPage: true })
  } finally { await ambiente.fechar() }
})

test('NIV.2: pior caso no formulário real e equipe sem ação de graduação', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await page.route('**/api/niveis/graduacoes*', (rota) => rota.fulfill({ json: GRADUACAO_PIOR_CASO }))
    await page.goto(`${ambiente.base}/graduacoes`)
    await page.getByRole('combobox', { name: 'Turma', exact: true }).selectOption(GRADUACAO_PIOR_CASO.grupos[0]!.id)
    await page.getByRole('checkbox', { name: GRADUACAO_PIOR_CASO.candidatos[0]!.nome }).check()
    for (const largura of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width: largura, height: 812 })
      for (const fonte of ['16px', '32px']) {
        await page.evaluate((valor) => { document.documentElement.style.fontSize = valor }, fonte)
        for (const familia of ['', 'Arial, sans-serif']) {
          await page.evaluate((valor) => { document.body.style.fontFamily = valor }, familia)
          const diagnostico = await page.evaluate((limite) => [...document.querySelectorAll('body *')]
            .filter((e) => e.getBoundingClientRect().right > limite + 0.5 || e.scrollWidth > e.clientWidth + 0.5)
            .map((e) => ({ tag: e.tagName, classe: e.className, texto: e.textContent?.slice(0, 50), direita: e.getBoundingClientRect().right, largura: e.clientWidth, conteudo: e.scrollWidth })).slice(-20), largura)
          expect(await page.evaluate(() => document.documentElement.scrollWidth), JSON.stringify({ fonte, familia, diagnostico })).toBeLessThanOrEqual(largura)
        }
      }
    }
    await page.screenshot({ path: 'test-results/pior-caso/graduacao-formulario.png', fullPage: true })
    await page.unroute('**/api/niveis/graduacoes*')
    await ambiente.autenticar(page, DEMO_EMAILS.equipeA)
    expect((await page.request.post(`${ambiente.base}/api/niveis/graduacoes`, { data: {} })).status()).toBe(403)
    await page.goto(`${ambiente.base}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Faixa', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /Registrar graduação|Desfazer graduação/ })).toHaveCount(0)
  } finally { await ambiente.fechar() }
})
