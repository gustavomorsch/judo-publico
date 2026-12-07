import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, semearEspacosDemo } from '../scripts/seed-demo.ts'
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

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-agd1-locais-12345'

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

async function subirServidorLocaisE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_locais' }), { status: 200 })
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

test('AGD.1 (375px): dono cria local ligado ao Colégio X, edita, desativa sem apagar e reativa', async ({ page }) => {
  const ambiente = await subirServidorLocaisE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Locais' }).click()
    await expect(page).toHaveURL(/\/locais$/)
    await expect(page.getByRole('heading', { name: 'Locais' })).toBeVisible()
    await expect(page.getByText('Sede Judô Exemplo')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA1: criar local "Colégio X, unidade Tijuca" do tipo colégio parceiro ligado ao "Colégio X".
    await page.getByRole('button', { name: 'Novo local' }).click()
    await page.getByLabel('Nome').fill('Colégio X, unidade Tijuca')
    await page.getByLabel('Tipo').selectOption('colegio_parceiro')
    await expect(page.getByLabel('Organização (opcional)').locator('option', { hasText: 'Colégio X' })).toHaveCount(1)
    await page.getByLabel('Organização (opcional)').selectOption({ label: 'Colégio X' })
    await page.getByLabel('Endereço (opcional)').fill('Rua Conde de Bonfim, 500')
    await page.getByRole('button', { name: 'Salvar' }).click()

    await expect(page.getByText('Colégio X, unidade Tijuca')).toBeVisible()
    const cartaoCriado = page.getByRole('listitem').filter({ hasText: 'Colégio X, unidade Tijuca' })
    await expect(cartaoCriado.getByText('Colégio parceiro · Colégio X')).toBeVisible()
    await expect(cartaoCriado.getByText('Rua Conde de Bonfim, 500')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Editar endereço do local criado.
    await cartaoCriado.getByRole('button', { name: 'Editar' }).click()
    await page.getByLabel('Endereço (opcional)').fill('Rua Conde de Bonfim, 510')
    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByText('Rua Conde de Bonfim, 510')).toBeVisible()

    // CA2: desativar tira da lista de ativos sem apagar; reativar traz de volta.
    await cartaoCriado.getByRole('button', { name: 'Desativar' }).click()
    await expect(page.getByText('Local desativado.')).toBeVisible()
    await expect(page.getByText('Colégio X, unidade Tijuca')).toHaveCount(0)

    await page.getByLabel('Mostrar inativos').check()
    await expect(page.getByText('Colégio X, unidade Tijuca')).toBeVisible()
    await expect(cartaoCriado.getByText('Inativo')).toBeVisible()

    await cartaoCriado.getByRole('button', { name: 'Reativar' }).click()
    await expect(page.getByText('Local reativado.')).toBeVisible()

    await page.getByLabel('Mostrar inativos').uncheck()
    await expect(page.getByText('Colégio X, unidade Tijuca')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('AGD.1 CA4 (375px): Rodolfo (papel equipe) vê a lista de locais sem botões de criar e editar', async ({ page }) => {
  const ambiente = await subirServidorLocaisE2e()
  const chamadasOrganizacoes: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/locais/organizacoes')) chamadasOrganizacoes.push(req.url())
  })
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Locais' }).click()
    await expect(page).toHaveURL(/\/locais$/)
    await expect(page.getByRole('heading', { name: 'Locais' })).toBeVisible()
    await expect(page.getByText('Sede Judô Exemplo')).toBeVisible()

    await expect(page.getByRole('button', { name: 'Novo local' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Editar' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Desativar' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Reativar' })).toHaveCount(0)
    expect(chamadasOrganizacoes).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})
