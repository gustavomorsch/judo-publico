import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { inArray } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { grupos } from '../src/blocos/agenda/index.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-agd3-turmas-12345'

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

async function subirServidorTurmasE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  // O seed põe estas duas turmas em dias da semana relativos a hoje: o sábado as tira dos dias conferidos na Semana.
  const movidas = await banco.db
    .update(grupos)
    .set({ diasSemana: [6] })
    .where(inArray(grupos.id, [DEMO_IDS.grupoPaginaResponsavelManha, DEMO_IDS.grupoPaginaResponsavelTarde]))
    .returning({ id: grupos.id })
  expect(movidas).toHaveLength(2)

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
      return new Response(JSON.stringify({ id: 'e2e_turmas' }), { status: 200 })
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

test('AGD.3 (375px): dono vê turmas por local, cria "Adulto, Sede, Seg e Qua 19h" pelos chips e confere a segunda na visão Semana', async ({ page }) => {
  const ambiente = await subirServidorTurmasE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Turmas', exact: true }).click()
    await expect(page).toHaveURL(/\/grupos$/)
    await expect(page.getByRole('heading', { name: 'Turmas', level: 1 })).toBeVisible()
    const colegio = page.getByRole('region', { name: 'Colégio X' })
    await expect(colegio.getByText('Infantil 6 a 9')).toBeVisible()
    await expect(colegio.getByText('Ter e Qui, 17h00')).toBeVisible()
    await expect(colegio.getByText('6 a 9 anos · 2 de 20 alunos')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await page.getByRole('button', { name: 'Nova turma' }).click()
    const formulario = page.getByRole('form', { name: 'Nova turma' })
    await formulario.getByLabel('Local').selectOption({ label: 'Sede Judô Exemplo' })
    await formulario.getByLabel('Nome').fill('Adulto')
    await formulario.getByRole('button', { name: 'Segunda' }).click()
    await formulario.getByRole('button', { name: 'Quarta' }).click()
    await formulario.getByRole('button', { name: '19h00' }).click()
    await formulario.getByRole('button', { name: 'A partir de 18 anos' }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await formulario.getByRole('button', { name: 'Salvar' }).click()

    await expect(page.getByRole('status')).toHaveText('Turma criada.')
    const sede = page.getByRole('region', { name: 'Sede Judô Exemplo' })
    await expect(sede.getByText('Adulto')).toBeVisible()
    await expect(sede.getByText('Seg e Qua, 19h00')).toBeVisible()
    await expect(sede.getByText('A partir de 18 anos · 0 alunos')).toBeVisible()

    await page.getByRole('button', { name: 'Semana' }).click()
    const segunda = page.getByRole('region', { name: 'Segunda' })
    await expect(segunda.getByRole('listitem')).toHaveText(['19h00Adulto · Sede Judô Exemplo', '19h30Iniciação, demonstração do dia · Sede Judô Exemplo'])
    const terca = page.getByRole('region', { name: 'Terça' })
    await expect(terca.getByRole('listitem')).toHaveText(['17h00Infantil 6 a 9 · Colégio X'])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('AGD.3 (375px): Rodolfo (papel equipe) vê as turmas e a semana sem criar nem editar', async ({ page }) => {
  const ambiente = await subirServidorTurmasE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Turmas', exact: true }).click()
    await expect(page.getByText('6 a 9 anos · 2 de 20 alunos')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Nova turma' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Editar/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Semana' }).click()
    await expect(page.getByRole('region', { name: 'Quinta' }).getByRole('listitem')).toHaveText(['17h00Infantil 6 a 9 · Colégio X'])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})
