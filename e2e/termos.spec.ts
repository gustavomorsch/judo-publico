import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { TERMO_LONGO_DOC4 } from '../tests/fixtures/documentos.pior-caso.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-doc1-termos-12345'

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

async function subirServidorTermosE2e() {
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
    LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarTransacaoPublicaSemLink: (_env, fn) => comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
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
      return new Response(JSON.stringify({ id: 'e2e_termos' }), { status: 200 })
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

test('DOC.1 (375px): dono abre Configurações > Termos, lê o consentimento e publica a versão 2, que deixa pendente quem aceitou a 1', async ({
  page,
}) => {
  const ambiente = await subirServidorTermosE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    const situacaoGabriel = () =>
      page.evaluate(async (pessoaId) => {
        const resposta = await fetch(`/api/documentos/pessoas/${pessoaId}/situacao`, { credentials: 'same-origin' })
        return ((await resposta.json()) as { termos: Array<{ versaoAtual: number; versaoAceita: number | null; pendente: boolean }> }).termos
      }, DEMO_IDS.filhoA1)
    expect(await situacaoGabriel()).toEqual([expect.objectContaining({ versaoAtual: 1, versaoAceita: 1, pendente: false })])

    await page.getByRole('link', { name: 'Configurações > Termos' }).click()
    await expect(page).toHaveURL(/\/configuracoes\/termos$/)
    await expect(page.getByRole('heading', { name: 'Termos', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Consentimento para os dados da criança' })).toBeVisible()
    await expect(page.getByText(/^Versão 1, publicada em/)).toHaveCount(4)
    await page.getByText('Ler o texto').first().click()
    await expect(page.getByText(/Lei 13\.709\/2018/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await page.getByRole('button', { name: 'Publicar nova versão' }).first().click()
    const campo = page.getByLabel('Texto da versão 2')
    await campo.fill(`${await campo.inputValue()}\n\nAs fotos de treino ficam fora deste consentimento.`)
    await page.getByRole('button', { name: 'Publicar versão 2' }).click()
    await expect(page.getByRole('group', { name: 'Confirmar publicação' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.getByRole('button', { name: 'Sim, publicar a versão 2' }).click()
    await expect(page.getByRole('status')).toHaveText('Versão 2 publicada.')

    await page.reload()
    await expect(page.getByText(/^Versão 2, publicada em/)).toBeVisible()
    expect(await situacaoGabriel()).toEqual([expect.objectContaining({ versaoAtual: 2, versaoAceita: 1, pendente: true })])

    // Fonte 200% no celular: zero overflow horizontal.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('DOC.1 (375px): Rodolfo (papel equipe) não vê Termos no menu nem abre a tela', async ({ page }) => {
  const ambiente = await subirServidorTermosE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Configurações > Termos' })).toHaveCount(0)
    await page.goto(`${ambiente.baseUrl}/configuracoes/termos`)
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
  } finally {
    await ambiente.fechar()
  }
})


test('DOC.4 (375px): cria regulamento, filtra imagem e aceita mensagens pessoais; viagem fica fora do link', async ({ page, browser }) => {
  const ambiente = await subirServidorTermosE2e()
  const contextoPublico = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await page.goto(`${ambiente.baseUrl}/configuracoes/termos`)
    await expect(page.getByRole('heading', { name: 'Receber mensagens da escola pelo WhatsApp' })).toBeVisible()
    await expect(page.getByText(/Exige confirmação/)).toBeVisible()
    await page.getByRole('button', { name: 'Criar termo' }).click()
    await page.getByLabel('Título do termo').fill('Regulamento da escola')
    await page.getByLabel('Texto da versão 1').fill('Regras de convivência da escola.')
    await expect(page.getByRole('checkbox', { name: 'Obrigatório para todas as famílias' })).toBeChecked()
    await page.getByRole('button', { name: 'Criar e publicar versão 1' }).click()
    await expect(page.getByRole('heading', { name: 'Regulamento da escola' })).toBeVisible()
    const statusLongo = await page.evaluate(async (termo) => {
      const r = await fetch('/api/documentos/termos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titulo: termo.titulo, texto: termo.versaoAtual.texto, obrigatorio: false }) })
      return r.status
    }, TERMO_LONGO_DOC4)
    expect(statusLongo).toBe(201)
    await page.reload()
    await expect(page.getByRole('heading', { name: TERMO_LONGO_DOC4.titulo })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.goto(`${ambiente.baseUrl}/termos/pendentes`)
    await page.getByLabel('Filtrar por termo').selectOption({ label: 'Regulamento da escola' })
    await expect(page.getByText('Regulamento da escola: 4 pendentes')).toBeVisible()
    await page.getByLabel('Filtrar por termo').selectOption({ label: 'Uso de imagem' })
    await expect(page.getByText('Uso de imagem: 4 pendentes')).toBeVisible()
    await page.getByLabel('Filtrar por termo').selectOption({ label: TERMO_LONGO_DOC4.titulo })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.getByLabel('Filtrar por termo').scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/doc4-filtro-375.png' })
    const link = await page.evaluate(async (criancaId) => {
      const r = await fetch('/api/documentos/links-aceite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ criancaId }) })
      return (await r.json()).link.url as string
    }, DEMO_IDS.anaA)
    const celular = await contextoPublico.newPage()
    await celular.goto(`${ambiente.baseUrl}${link}`)
    const pessoal = celular.getByRole('region', { name: 'Para você' })
    await expect(pessoal).toBeVisible()
    await celular.screenshot({ path: 'test-results/doc4-link-375.png' })
    await expect(pessoal.getByRole('button', { name: /Li e aceito:.*para mim/ })).toHaveCount(1)
    await expect(celular.getByRole('button', { name: /Li e aceito: Viagem/ })).toHaveCount(0)
    await pessoal.getByRole('button', { name: /Li e aceito:.*para mim/ }).click()
    await expect(pessoal.getByRole('status')).toContainText('Aceite registrado em')
    await page.getByLabel('Filtrar por termo').selectOption({ label: 'Receber mensagens da escola pelo WhatsApp' })
    await expect(page.getByText('Receber mensagens da escola pelo WhatsApp: 1 pendente')).toBeVisible()
    await celular.goto(`${ambiente.baseUrl}${link}`)
    await expect(celular.getByRole('region', { name: 'Para você' })).toHaveCount(0)
    await expect(celular.getByRole('heading', { name: /Viagem/ })).toHaveCount(0)
    await expect(celular.getByText(/Exige confirmação/)).toHaveCount(0)
    for (const largura of [320, 375, 768, 1280]) {
      await celular.setViewportSize({ width: largura, height: 812 })
      await celular.evaluate(() => { document.documentElement.style.fontSize = '32px' })
      expect(await celular.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
    }
  } finally {
    await contextoPublico.close()
    await ambiente.fechar()
  }
})
