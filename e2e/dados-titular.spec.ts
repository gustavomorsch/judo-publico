import { DADOS_TITULAR_PIOR_CASO } from '../tests/fixtures/dados-titular.pior-caso.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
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

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 't'.repeat(40)
const AGORA_E2E = new Date('2026-11-28T15:00:00.000Z')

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

function responderComGzip(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  corpo: Buffer,
): void {
  const aceitaGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip')
  if (aceitaGzip && corpo.byteLength > 256) {
    const comprimido = gzipSync(corpo)
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' })
    res.end(comprimido)
    return
  }
  res.writeHead(status, headers)
  res.end(corpo)
}

async function servirArquivoEstatico(
  req: IncomingMessage,
  caminhoUrl: string,
  res: ServerResponse,
): Promise<void> {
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
    responderComGzip(req, res, 200, { 'Content-Type': tipo }, conteudo)
  } catch {
    const html = await readFile(resolve(PASTA_WEB, 'index.html'))
    responderComGzip(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8' }, html)
  }
}

async function subirServidorFichaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_ficha',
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
      return new Response(JSON.stringify({ id: 'e2e_ficha' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
    agora: () => AGORA_E2E,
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
      const cabecalhos: Record<string, string> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          cabecalhos[chave] = valor
        }
      })
      if (cookies.length > 0) {
        res.setHeader('set-cookie', cookies)
      }
      const bytes = Buffer.from(await resposta.arrayBuffer())
      responderComGzip(req, res, resposta.status, cabecalhos, bytes)
      return
    }
    await servirArquivoEstatico(req, urlPath, res)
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

test('NUC.14: dono exporta JSON/CSV, confirma nome e apaga sem deixar o cadastro na busca ou na chamada', async ({ page }) => {
  const ambiente = await subirServidorFichaE2e()
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Gabriel Exemplo', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Gerenciar dados pessoais' }).click()
    await expect(page.getByRole('list', { name: 'Registros afetados' })).toContainText('Marcações de presença: 8')
    await expect(page.getByRole('button', { name: 'Apagar dados pessoais', exact: true })).toBeDisabled()
    const baixarJson = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Exportar', exact: true }).click()
    const json = await baixarJson
    const arquivoJson = await json.path()
    expect(arquivoJson).not.toBeNull()
    const exportado = JSON.parse(await readFile(arquivoJson!, 'utf8'))
    expect(exportado.blocos.pessoas.cadastro[0].nome).toBe('Gabriel Exemplo')
    expect(exportado.blocos.presenca.presencas).toHaveLength(8)
    expect(exportado.blocos.documentos.aceites).toHaveLength(1)
    expect(JSON.stringify(exportado)).not.toContain('tokenHash')
    const baixarCsv = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Baixar CSV' }).click()
    const csv = await baixarCsv
    const arquivoCsv = await csv.path()
    expect(await readFile(arquivoCsv!, 'utf8')).toContain('Gabriel Exemplo')
    await page.getByRole('button', { name: 'Ver registro de pedidos' }).click()
    await expect(page.getByRole('region', { name: 'Registro de pedidos' })).toContainText('Mestre Exemplo')
    await page.getByLabel('Nome para confirmar a exclusão').fill('Gabriel')
    await expect(page.getByRole('button', { name: 'Apagar dados pessoais', exact: true })).toBeDisabled()
    await page.getByLabel('Nome para confirmar a exclusão').fill('Gabriel Exemplo')
    await page.getByRole('button', { name: 'Apagar dados pessoais', exact: true }).click()
    await expect(page).toHaveURL(`${ambiente.baseUrl}/clientes`)
    await expect(page.getByRole('link', { name: 'Gabriel Exemplo', exact: true })).toHaveCount(0)
    const busca = await page.request.get(`${ambiente.baseUrl}/api/pessoas/lista?busca=Gabriel`)
    expect(busca.ok()).toBe(true)
    expect(await busca.text()).not.toContain('Gabriel Exemplo')
    const chamada = await page.request.get(`${ambiente.baseUrl}/api/presencas/compromissos/${DEMO_IDS.aulaPassadaA}`)
    expect(chamada.ok()).toBe(true)
    expect(await chamada.text()).not.toContain(DEMO_IDS.filhoA1)
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByText('Aluno não encontrado neste espaço')).toBeVisible()
    const apagado = await ambiente.banco.pglite.query('select id from public.pessoas where id = $1', [DEMO_IDS.filhoA1])
    expect(apagado.rows).toEqual([])
  } finally { await ambiente.fechar() }
})

test('NUC.14: seção de dados pessoais resiste ao pior caso com fonte 200% e mantém ações acessíveis', async ({ page }) => {
  const ambiente = await subirServidorFichaE2e()
  try {
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await page.route(`**/api/dados-titular/${DEMO_IDS.filhoA1}`, (route) => route.fulfill({ json: DADOS_TITULAR_PIOR_CASO.pior }))
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await page.getByRole('button', { name: 'Gerenciar dados pessoais' }).click()
    await expect(page.getByRole('heading', { name: DADOS_TITULAR_PIOR_CASO.pior!.nome })).toBeVisible()
    await expect(page.getByText('Observações: 1.284', { exact: true })).toBeVisible()
    for (const largura of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width: largura, height: 900 })
      for (const tamanho of [16, 32]) {
        await page.evaluate((fonte) => { document.documentElement.style.fontSize = `${fonte}px` }, tamanho)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
        await expect(page.getByRole('button', { name: 'Exportar', exact: true })).toBeVisible()
        await expect(page.getByLabel('Nome para confirmar a exclusão')).toBeVisible()
      }
    }
    await page.setViewportSize({ width: 375, height: 900 })
    await page.screenshot({ path: 'test-results/nuc14-pior-caso.png', fullPage: true })
  } finally { await ambiente.fechar() }
})
