import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { PAGINA_RESPONSAVEL_CENARIOS } from '../tests/fixtures/pagina-responsavel.pior-caso.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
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
import { CENARIO_DEMO } from '../tests/isolamento/motor.ts'
import { cancelarCompromisso, remarcarCompromisso } from '../src/blocos/agenda/index.ts'
import { gerarLink } from '../src/blocos/nucleo/index.ts'
import type { ContextoSessao } from '../src/servidor/transacao.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = randomBytes(48).toString('base64url')
const AGORA = new Date('2026-12-29T12:00:00Z')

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

async function subirServidorResponsavelE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })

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
    agora: () => AGORA,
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

  return { baseUrl, autenticarNaTela, fechar, banco }
}

test('COM.10 em 375 px: demonstração gera link da Carla, família acompanha, altera mensagens por teclado e recarregar /l fica inválido', async ({ page, browser }, testInfo) => {
  const ambiente = await subirServidorResponsavelE2e()
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await page.goto(`${ambiente.baseUrl}/demo/links`)
    await page.getByRole('combobox', { name: 'Finalidade', exact: true }).selectOption('pagina_responsavel')
    await page.getByRole('button', { name: 'Gerar link de demonstração' }).click()
    const abrir = page.getByRole('link', { name: 'Abrir link agora' })
    await expect(abrir).toBeVisible()
    await expect(page.getByText('Expira em: Sem prazo, até revogação').first()).toBeVisible()
    const caminho = (await abrir.getAttribute('href'))!
    const contexto = await browser.newContext({ viewport: { width: 375, height: 812 } })
    try {
      const celular = await contexto.newPage()
      await celular.goto(`${ambiente.baseUrl}${caminho}`)
      await expect(celular.getByRole('heading', { name: 'Acompanhamento da família' })).toBeVisible()
      expect(new URL(celular.url()).pathname).toBe('/l')
      for (const nome of ['Ana','Bento']) {
        const regiao = celular.getByRole('region', { name: nome, exact: true })
        await expect(regiao.getByRole('heading', { name: 'Faixa atual' })).toBeVisible()
        await expect(regiao.getByText('Cinza', { exact: true })).toBeVisible()
        await expect(regiao.getByText(/Frequência no mês: .*%/)).toBeVisible()
      }
      await expect(celular.getByText('Cancelada: chuva')).toBeVisible()
      await expect(celular.getByText('Iniciação da manhã', { exact: true })).toBeVisible()
      await expect(celular.getByText('Iniciação da tarde', { exact: true })).toBeVisible()
      expect(await celular.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
      await celular.route('**/api/publico/responsavel/preferencias', async (rota) => {
        await rota.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
        await celular.unroute('**/api/publico/responsavel/preferencias')
      })
      const aniversario = celular.getByRole('checkbox', { name: 'Aniversário' })
      await aniversario.focus()
      await aniversario.press('Space')
      await expect(celular.getByRole('alert')).toContainText('Não foi possível salvar')
      await expect(aniversario).toBeChecked()
      await celular.getByRole('button', { name: 'Tentar de novo' }).click()
      await expect(celular.getByText('Preferência salva.')).toBeVisible()
      await expect(aniversario).not.toBeChecked()
      const gravada = await ambiente.banco.db.execute(sql`select recebe, canal from public.preferencias_envio where pessoa_id = ${DEMO_IDS.carlaA}::uuid and tipo = 'aniversario'`)
      expect(gravada.rows).toEqual([{ recebe: false, canal: 'link' }])
      const cachesPessoais = await celular.evaluate(async () => {
        const chaves = await caches.keys()
        const urls: string[] = []
        for (const chave of chaves) for (const pedido of await (await caches.open(chave)).keys()) urls.push(new URL(pedido.url).pathname)
        return urls.filter((url) => url.startsWith('/api/') || /^\/l(?:\/|$)/.test(url))
      })
      expect(cachesPessoais).toEqual([])
      expect(await celular.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
      await celular.reload()
      await expect(celular.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible()
      await celular.goto(`${ambiente.baseUrl}${caminho}`)
      await expect(celular.getByRole('checkbox', { name: 'Aniversário' })).not.toBeChecked()
      await celular.screenshot({ path: testInfo.outputPath('com10-pagina-375.png'), fullPage: true })
    } finally { await contexto.close() }
  } finally { await ambiente.fechar() }
})

for (const motivo of ['chuva', 'remarcada'] as const) {
  test(`COM.10 em 375 px: ${motivo} na agenda oculta o horário da data cancelada e feriado não cria aula`, async ({ page }) => {
    const ambiente = await subirServidorResponsavelE2e()
    try {
      const dono = CENARIO_DEMO.donoA
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        comTransacaoNoBanco(ambiente.banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
      const regular = await ambiente.banco.db.execute<{ id: string }>(sql`select id from public.compromissos
        where espaco_id = ${dono.espacoId}::uuid and grupo_id = ${DEMO_IDS.grupoPaginaResponsavelManha}::uuid
          and dia = '2026-12-31' and tipo = 'grupo' and situacao = 'prevista'`)
      expect(regular.rows).toHaveLength(1)
      const id = regular.rows[0]!.id
      const resultado = motivo === 'chuva'
        ? await cancelarCompromisso(executar, dono, id, { motivo }, { agora: AGORA })
        : await remarcarCompromisso(executar, dono, id, { dia: '2027-01-02', horaInicio: '11:30' }, { agora: AGORA })
      expect(resultado.ok).toBe(true)
      const link = await gerarLink(executar, dono, { pessoaId: DEMO_IDS.carlaA, finalidade: 'pagina_responsavel' })
      if (!link.ok) throw new Error('Falha ao gerar link para a regressão do CA3.')
      await page.goto(`${ambiente.baseUrl}${link.dados.url}`)
      const ana = page.getByRole('region', { name: 'Ana', exact: true })
      await expect(ana.getByText('Quinta, 10:00 (60 min)')).toBeVisible()
      await expect(ana.getByText(motivo === 'chuva' ? 'Cancelada: chuva' : 'Cancelada: remarcada para outro dia')).toBeVisible()
      await expect(ana.getByText(/31\/12\/2026/)).toHaveCount(1)
      await expect(ana.getByText('10:00', { exact: true })).toHaveCount(0)
      expect(await page.locator('body').textContent()).not.toMatch(/31\/12\/2026,\s*10:00/)
      await expect(page.getByText(/01\/01\/2027/)).toHaveCount(0)
      await expect(page.getByText('Sexta, 16:00 (60 min)')).toBeVisible()
      if (motivo === 'remarcada') {
        await expect(ana.getByText(/02\/01\/2027/)).toBeVisible()
        await expect(ana.getByText('11:30', { exact: true })).toBeVisible()
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    } finally { await ambiente.fechar() }
  })
}

test('COM.10: três crianças, nomes longos, campos ausentes e fonte 200% cabem em 320, 375, 768 e 1280 px', async ({ page }) => {
  await page.route('**/api/publico/link', (rota) => rota.fulfill({ json: { valido: true, finalidade: 'pagina_responsavel', paginaResponsavel: PAGINA_RESPONSAVEL_CENARIOS.pior } }))
  await page.goto(`/l/${randomBytes(32).toString('base64url')}`)
  await expect(page.getByRole('heading', { name: 'Acompanhamento da família' })).toBeVisible()
  for (const largura of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width: largura, height: 812 })
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
    await expect(page.getByRole('region', { name: 'Lu' })).toContainText('Nenhuma aula realizada neste mês.')
    await expect(page.getByRole('checkbox', { name: 'Aniversário' })).toBeEnabled()
  }
})
