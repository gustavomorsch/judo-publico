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
import { OBSERVACOES_PIOR_CASO } from '../tests/fixtures/observacoes.pior-caso.ts'

async function prepararAmbiente() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  const codigos = new Map<string, string>(), pendentes: Promise<unknown>[] = []
  const env: Bindings = { AMBIENTE: 'teste', BETTER_AUTH_SECRET: 'segredo-sintetico-e2e-observacoes-mais-de-32-caracteres', RESEND_API_KEY: 're_teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', LIMITE_SAUDE: { limit: async () => ({ success: true }) } }
  const app = criarApp({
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

test('PES.7: Rodolfo escreve, corrige e registra saúde; dono abre com auditoria e outra equipe vê somente contagem', async ({ page, browser }) => {
  const ambiente = await prepararAmbiente()
  const donoContexto = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const outraContexto = await browser.newContext()
  try {
    const semSessao = await page.request.get(`${ambiente.base}/api/pessoas/${DEMO_IDS.filhoA1}/observacoes`)
    expect(semSessao.status()).toBe(401)
    await ambiente.autenticar(page, DEMO_EMAILS.equipeA)
    await page.goto(`${ambiente.base}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Observações', exact: true })).toBeVisible()
    await page.getByLabel('Observação', { exact: true }).fill('Participou com atenção no encontro.')
    await page.getByRole('button', { name: 'Salvar observação' }).click()
    const lista = page.getByRole('list', { name: 'Observações registradas' })
    await expect(lista.getByText('Participou com atenção no encontro.')).toBeVisible()
    await expect(lista.getByText(/Rodolfo/)).toBeVisible()
    await lista.getByRole('button', { name: 'Escrever correção' }).click()
    await page.getByLabel('Observação', { exact: true }).fill('Correção: participou até o encerramento.')
    await page.getByRole('button', { name: 'Salvar observação' }).click()
    await expect(lista.getByRole('listitem').first()).toContainText('Correção: participou até o encerramento.')
    await page.getByLabel('Observação', { exact: true }).fill('Relato de saúde sintético e restrito.')
    await page.getByRole('checkbox', { name: 'É sobre saúde' }).check()
    await page.getByRole('button', { name: 'Salvar observação' }).click()
    await expect(page.getByText('1 observação de saúde (acesso restrito)')).toBeVisible()
    await expect(page.getByText('Relato de saúde sintético e restrito.')).toHaveCount(0)
    const dono = await donoContexto.newPage()
    await ambiente.autenticar(dono, DEMO_EMAILS.donoA)
    await dono.goto(`${ambiente.base}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(dono.getByText('Relato de saúde sintético e restrito.')).toBeVisible()
    await dono.reload()
    await expect(dono.getByText('Relato de saúde sintético e restrito.')).toBeVisible()
    const leituras = await ambiente.banco.db.execute<{ leitor_id: string }>(sql`select l.leitor_id from public.leituras_saude l join public.observacoes o on o.id = l.observacao_id and o.espaco_id = l.espaco_id where o.pessoa_id = ${DEMO_IDS.filhoA1}::uuid`)
    expect(leituras.rows).toEqual([{ leitor_id: DEMO_IDS.donoA }, { leitor_id: DEMO_IDS.donoA }])
    // Outro membro de equipe, sem transformar um operador global da Rahz em professor.
    await ambiente.banco.db.execute(sql`insert into public.membros(espaco_id, usuario_id, papel, nome) values (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.equipeB}::uuid, 'equipe', 'Carlos Filial')`)
    // EQP.2: a outra equipe é auxiliar da mesma turma, com contrato e alocação vigentes.
    await ambiente.banco.db.execute(sql`insert into public.pessoas(id,espaco_id,nome) values ('019a0000-0000-7000-8000-000000009901',${DEMO_IDS.espacoA}::uuid,'Carlos Filial')`)
    await ambiente.banco.db.execute(sql`insert into public.contratos_equipe(id,espaco_id,pessoa_id,usuario_id,funcao,forma,inicio_em) values ('019a0000-0000-7000-8000-000000009902',${DEMO_IDS.espacoA}::uuid,'019a0000-0000-7000-8000-000000009901',${DEMO_IDS.equipeB}::uuid,'auxiliar','clt','2026-01-01')`)
    await ambiente.banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values ('019a0000-0000-7000-8000-000000009903',${DEMO_IDS.espacoA}::uuid,'019a0000-0000-7000-8000-000000009901',${DEMO_IDS.grupoA}::uuid,'auxiliar','2026-01-01')`)
    const outra = await outraContexto.newPage()
    await ambiente.autenticar(outra, DEMO_EMAILS.equipeB)
    const resposta = await outra.request.get(`${ambiente.base}/api/pessoas/${DEMO_IDS.filhoA1}/observacoes`)
    expect(resposta.status()).toBe(200)
    expect(await resposta.json()).toMatchObject({ restritas: 1, total: 2 })
    expect(await resposta.text()).not.toContain('Relato de saúde')
    for (const largura of [320, 375, 768, 1280]) {
      await dono.setViewportSize({ width: largura, height: 812 })
      await dono.evaluate(() => { document.documentElement.style.fontSize = '32px' })
      expect(await dono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
    }
  } finally { await donoContexto.close(); await outraContexto.close(); await ambiente.fechar() }
})

test('PES.7: pior caso na ficha real, sem rota adicional publicada, resiste a 320px e fonte 200%', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await page.route('**/api/pessoas/*/observacoes?*', (rota) => rota.fulfill({ json: OBSERVACOES_PIOR_CASO.pior }))
    await page.goto(`${ambiente.base}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByText(OBSERVACOES_PIOR_CASO.pior.observacoes[0]!.texto, { exact: true })).toBeVisible()
    for (const largura of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width: largura, height: 812 })
      for (const fonte of ['16px', '32px']) {
        await page.evaluate((tamanho) => { document.documentElement.style.fontSize = tamanho }, fonte)
        const diagnostico = await page.evaluate((limite) => [...document.querySelectorAll('body *')]
          .filter((e) => e.getBoundingClientRect().right > limite + 1 || e.scrollWidth > e.clientWidth + 1)
          .map((e) => ({ tag: e.tagName, classe: e.className, texto: e.textContent?.slice(0, 70) })), largura)
        await page.screenshot({ path: `test-results/pior-caso/observacoes-${largura}-${fonte}.png`, fullPage: true })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), JSON.stringify(diagnostico)).toBeLessThanOrEqual(largura)
      }
    }
    await page.screenshot({ path: 'test-results/pior-caso/observacoes.png', fullPage: true })
  } finally { await ambiente.fechar() }
})
