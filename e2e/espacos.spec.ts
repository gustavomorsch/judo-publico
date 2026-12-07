import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { test, expect, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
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
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'
import { CENARIOS_PAPEIS } from '../tests/fixtures/papeis.pior-caso.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-fun5-espacos-98765'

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

async function subirServidorE2e() {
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
    await clicarEntrarEConcluirSegundoFatorNavegador({
      page,
      banco,
      segredoAuth: SEGREDO_E2E,
      email,
    })
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return { baseUrl, autenticarNaTela, fechar, banco, env }
}

test('papéis: equipe não vê funções restritas nem busca dados ao abrir os endereços diretamente', async ({ page }) => {
  const ambiente = await subirServidorE2e()
  const dadosRestritos: string[] = []
  page.on('request', (r) => {
    if (/\/api\/(fila\/|admin\/|teste\/papeis\/dono)/.test(r.url())) dadosRestritos.push(r.url())
  })
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Prova de acesso do dono' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Demonstração da fila' })).toHaveCount(0)
    for (const caminho of ['/demo/fila', '/demo/operacao', '/teste/papeis/dono']) {
      await page.goto(`${ambiente.baseUrl}${caminho}`)
      await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    }
    expect(dadosRestritos).toEqual([])
  } finally { await ambiente.fechar() }
})

test('papéis: dono em A vira equipe em B, cancela permissões antigas e mantém a negação após recarregar', async ({ page }) => {
  const ambiente = await subirServidorE2e()
  try {
    await ambiente.banco.db.execute(sql`update public.membros set papel = case when espaco_id = ${DEMO_IDS.espacoA}::uuid then 'dono' else 'equipe' end where usuario_id = ${DEMO_IDS.membroAmbos}::uuid`)
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.membroAmbos)
    await page.getByRole('button', { name: /Judô Exemplo/ }).click()
    await page.getByRole('link', { name: 'Prova de acesso do dono' }).click()
    await expect(page.getByText('Conteúdo de teste restrito ao dono')).toBeVisible()
    await page.getByRole('link', { name: 'Trocar espaço' }).click()
    await page.getByRole('button', { name: /Judô Filial Demo/ }).click()
    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.getByRole('link', { name: 'Prova de acesso do dono' })).toHaveCount(0)
    await expect(page.getByText('Conteúdo de teste restrito ao dono')).toHaveCount(0)
    const dadosRestritos: string[] = []
    page.on('request', (r) => { if (r.url().endsWith('/api/teste/papeis/dono')) dadosRestritos.push(r.url()) })
    await page.goto(`${ambiente.baseUrl}/teste/papeis/dono`)
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    expect(dadosRestritos).toEqual([])
  } finally { await ambiente.fechar() }
})

for (const largura of [320, 375, 768, 1280]) {
  test(`pior caso de papéis em ${largura}px e fonte 200%`, async ({ page }, testInfo) => {
    const ambiente = await subirServidorE2e()
    try {
      await page.setViewportSize({ width: largura, height: 812 })
      await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
      await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
      await testInfo.attach(`normal-${largura}`, { body: await page.screenshot(), contentType: 'image/png' })
      for (const [cenario, dados] of Object.entries(CENARIOS_PAPEIS)) {
        await page.route('**/api/espacos/ativo', (rota) => rota.fulfill({ json: dados }))
        await page.goto(`${ambiente.baseUrl}/membros`)
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
        await expect(page.getByRole('heading', { name: 'Membros', exact: true })).toBeVisible()
        await expect(page.getByRole('region', { name: 'Membros do espaço' }).getByRole('listitem')).toHaveCount(dados.membros.length)
        expect(await page.evaluate(() => document.documentElement.scrollWidth), cenario).toBeLessThanOrEqual(largura)
        await expect(page.getByRole('link', { name: 'Trocar espaço' })).toBeVisible()
        if (cenario === 'pior') await testInfo.attach(`pior-${largura}`, { body: await page.screenshot(), contentType: 'image/png' })
        await page.unroute('**/api/espacos/ativo')
      }
    } finally { await ambiente.fechar() }
  })
}

test('no celular (375 x 812): membro dos dois espaços escolhe em /espacos, troca de A para B pelo cabeçalho e recarrega vendo só B', async ({ page }, testInfo) => {
  const ambiente = await subirServidorE2e()
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.membroAmbos)

    // Sem cookie de espaço ativo, cai em /espacos e mostra os dois espaços sem rolagem horizontal.
    await expect(page).toHaveURL(/\/espacos$/)
    await expect(page.getByRole('heading', { name: 'Escolher espaço' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Judô Exemplo/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Judô Filial Demo/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await testInfo.attach('tela-espacos-celular', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })

    // Escolhe espaço A e vê cabeçalho e membros só de A.
    await page.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.locator('header').getByText('Judô Exemplo')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.getByRole('link', { name: 'Membros', exact: true }).click()
    await expect(page).toHaveURL(/\/membros$/)
    await expect(page.getByText('Mestre Exemplo')).toBeVisible()
    await expect(page.getByText('Mestre Filial')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Troca de A para B pelo atalho no cabeçalho.
    await page.getByRole('link', { name: 'Trocar espaço' }).click()
    await expect(page).toHaveURL(/\/espacos$/)
    await page.getByRole('button', { name: /Judô Filial Demo/ }).click()

    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.locator('header').getByText('Judô Filial Demo')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await testInfo.attach('tela-hoje-espaco-b-celular', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })

    await page.getByRole('link', { name: 'Membros', exact: true }).click()
    await expect(page.getByText('Mestre Filial')).toBeVisible()
    await expect(page.getByText('Mestre Exemplo')).toHaveCount(0)

    // Recarrega e confirma que continua mostrando só dados do espaço B.
    await page.reload()
    await expect(page).toHaveURL(/\/membros$/)
    await expect(page.locator('header').getByText('Judô Filial Demo')).toBeVisible()
    await expect(page.getByText('Mestre Filial')).toBeVisible()
    await expect(page.getByText('Mestre Exemplo')).toHaveCount(0)
  } finally {
    await ambiente.fechar()
  }
})

test('no celular (375 x 812): cookie espaco_ativo de espaço alheio ou malformado devolve 403, apaga cookie e volta para /espacos', async ({ page, context }) => {
  const ambiente = await subirServidorE2e()
  try {
    // Membro de 1 espaço só entra direto em /hoje sem passar por /espacos.
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page).toHaveURL(/\/hoje$/)
    await expect(page.locator('header').getByText('Judô Exemplo')).toBeVisible()

    // Forja cookie de espaço B (alheio ao dono A) e confere 403 + retorno para /espacos.
    await context.addCookies([
      {
        name: 'espaco_ativo',
        value: DEMO_IDS.espacoB,
        url: ambiente.baseUrl,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])

    const respostaAlheio = await page.request.get(`${ambiente.baseUrl}/api/espacos/ativo`)
    expect(respostaAlheio.status()).toBe(403)

    // Recoloca o cookie alheio para conferir o comportamento completo na tela.
    await context.addCookies([
      {
        name: 'espaco_ativo',
        value: DEMO_IDS.espacoB,
        url: ambiente.baseUrl,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    await page.goto(`${ambiente.baseUrl}/hoje`)
    await expect(page).toHaveURL(/\/espacos$/)
    await expect(page.getByRole('heading', { name: 'Escolher espaço' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Judô Exemplo/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Judô Filial Demo/ })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Cookie malformado também devolve 403, limpa o cookie e volta para /espacos.
    await context.addCookies([
      {
        name: 'espaco_ativo',
        value: 'nao-e-uuid',
        url: ambiente.baseUrl,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    await page.goto(`${ambiente.baseUrl}/hoje`)
    await expect(page).toHaveURL(/\/espacos$/)
    const cookiesDepois = await context.cookies(ambiente.baseUrl)
    expect(cookiesDepois.find((c) => c.name === 'espaco_ativo')).toBeUndefined()
  } finally {
    await ambiente.fechar()
  }
})
