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
import { idNivelDemo } from '../scripts/seed/niveis.ts'
import { ELEGIBILIDADE_PIOR_CASO } from '../tests/fixtures/elegibilidade.pior-caso.ts'

const AGORA = new Date('2026-12-01T15:00:00Z')

async function prepararAmbiente() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })
  const codigos = new Map<string, string>(), pendentes: Promise<unknown>[] = []
  const env: Bindings = { AMBIENTE: 'teste', BETTER_AUTH_SECRET: 'x'.repeat(40), RESEND_API_KEY: 're_teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', LIMITE_SAUDE: { limit: async () => ({ success: true }) } }
  const app = criarApp({
    agora: () => AGORA,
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

async function conferirLarguras(page: Page, larguras = [320, 375, 768, 1280]) {
  for (const largura of larguras) {
    await page.setViewportSize({ width: largura, height: 812 })
    for (const fonte of ['16px', '32px']) {
      await page.evaluate((valor) => { document.documentElement.style.fontSize = valor }, fonte)
      const alem = await page.evaluate((limite) => [...document.querySelectorAll('body *')]
        .filter((e) => e.getBoundingClientRect().right > limite + 0.5).map((e) => `${e.tagName} ${e.textContent?.slice(0, 40)}`), largura)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${largura}px com fonte ${fonte}: ${alem.join(' | ')}`).toBeLessThanOrEqual(largura)
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  await page.setViewportSize({ width: 375, height: 812 })
}

async function abrirLista(page: Page, base: string) {
  await page.goto(`${base}/graduacoes/montar-exame`)
  await page.getByLabel('Data do exame de faixa').fill('2026-12-15')
  await page.getByRole('button', { name: 'Ver lista' }).click()
}

test('NIV.3: dono monta o exame, confirma com duas mudanças e o critério novo vale na lista seguinte', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    const amarela = idNivelDemo(1, 6), pessoaId = gerarId(), nome = 'Pessoa sintética da amarela'
    await ambiente.banco.db.execute(sql`insert into public.pessoas(id, espaco_id, nome, data_nascimento) values (${pessoaId}::uuid, ${DEMO_IDS.espacoA}::uuid, ${nome}, '2015-01-01')`)
    await ambiente.banco.db.execute(sql`insert into public.vinculos(id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em) select ${gerarId()}::uuid, espaco_id, ${pessoaId}::uuid, id, local_id, '2026-02-01' from public.grupos where id = ${DEMO_IDS.grupoA}::uuid`)
    await ambiente.banco.db.execute(sql`insert into public.progressoes(id, espaco_id, pessoa_id, nivel_id, concedida_em, origem) values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${pessoaId}::uuid, ${amarela}::uuid, '2026-06-29', 'manual')`)
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await abrirLista(page, ambiente.base)
    const aptos = page.getByRole('region', { name: 'Aptos', exact: true })
    const quase = page.getByRole('region', { name: 'Quase aptos' })
    const bento = aptos.getByRole('checkbox', { name: 'Bento Souza' })
    const ana = quase.getByRole('checkbox', { name: 'Ana Souza' })
    await expect(bento).toBeChecked()
    await expect(ana).not.toBeChecked()
    await expect(quase.getByText(/^Frequência de \d+%, mínimo 80% \(\d+ de \d+ aulas\)$/)).toBeVisible()
    await expect(quase.getByText('Faltam 2 semanas de faixa (completa em 29/12/2026)')).toBeVisible()
    await bento.uncheck()
    await ana.check()
    // Mudar a data sem abrir a lista nova não deixa confirmar a antiga.
    const confirmar = page.getByRole('button', { name: /^Confirmar lista/ })
    await page.getByLabel('Data do exame de faixa').fill('2027-02-20')
    await expect(page.getByText(/esta lista ainda é de 15\/12\/2026/)).toBeVisible()
    await expect(confirmar).toBeDisabled()
    await page.getByLabel('Data do exame de faixa').fill('2026-12-15')
    await confirmar.click()
    await expect(page.getByRole('status').filter({ hasText: '1 sugestão desmarcada, 1 fora da sugestão' })).toBeVisible()
    const itens = await ambiente.banco.db.execute<{ pessoa_id: string; sugerido: boolean; incluido: boolean }>(sql`
      select i.pessoa_id::text, i.sugerido, i.incluido from public.listas_elegibilidade_itens i
      join public.listas_elegibilidade l on l.id = i.lista_id where l.data_avaliacao = '2026-12-15' and l.espaco_id = ${DEMO_IDS.espacoA}::uuid`)
    expect(itens.rows).toContainEqual({ pessoa_id: DEMO_IDS.bentoA, sugerido: true, incluido: false })
    expect(itens.rows).toContainEqual({ pessoa_id: DEMO_IDS.anaA, sugerido: false, incluido: true })

    await page.goto(`${ambiente.base}/configuracoes/niveis`)
    await page.getByRole('button', { name: 'Conferir critério de Amarela', exact: true }).click()
    await page.getByLabel('Tempo mínimo de faixa (meses)').fill('5')
    // Em 320 px com a letra em 200%, o botão "Desativar" do NIV.1 já passava da largura.
    await conferirLarguras(page, [375, 768, 1280])
    await page.getByRole('button', { name: 'Salvar critério' }).click()
    await expect(page.getByText('Critério de Amarela salvo.')).toBeVisible()
    await conferirLarguras(page, [375, 768, 1280])
    await page.screenshot({ path: 'test-results/pior-caso/criterios-niveis.png', fullPage: true })

    await abrirLista(page, ambiente.base)
    await expect(page.getByText(/Você confirmou esta lista em/)).toBeVisible()
    await expect(bento).not.toBeChecked()
    await expect(ana).toBeChecked()
    await expect(page.getByText('5 meses de faixa (mínimo 5)')).toBeVisible()
    await expect(page.getByText(/Faltam 2 semanas/)).toHaveCount(0)
  } finally { await ambiente.fechar() }
})

test('NIV.3: pior caso sem rolagem horizontal e equipe sem acesso aos critérios', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    expect((await page.request.get(`${ambiente.base}/api/niveis/elegibilidade?dataAvaliacao=2026-12-15`)).status()).toBe(401)
    await ambiente.autenticar(page, DEMO_EMAILS.equipeA)
    expect((await page.request.get(`${ambiente.base}/api/niveis/criterios`)).status()).toBe(403)
    const lista = await page.request.get(`${ambiente.base}/api/niveis/elegibilidade?dataAvaliacao=2026-12-15`)
    expect(lista.status()).toBe(200)
    // Bento e Ana são de um grupo em que esta equipe não é titular.
    expect(JSON.stringify(await lista.json())).not.toContain(DEMO_IDS.bentoA)
    await page.route('**/api/niveis/elegibilidade*', (rota) => rota.fulfill({ json: ELEGIBILIDADE_PIOR_CASO }))
    await abrirLista(page, ambiente.base)
    await expect(page.getByRole('button', { name: 'Confirmar lista (2)' })).toBeVisible()
    await expect(page.getByText(/pode ser diferente da que o dono vê/)).toBeVisible()
    await page.getByLabel('Data do exame de faixa').fill('2027-02-20')
    await expect(page.getByText(/esta lista ainda é de 15\/12\/2026/)).toBeVisible()
    await conferirLarguras(page)
    await page.screenshot({ path: 'test-results/pior-caso/montar-exame.png', fullPage: true })
  } finally { await ambiente.fechar() }
})
