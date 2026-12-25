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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-pes4-cadastro-rapido-1'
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

async function subirServidorCadastroE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_cliente_novo',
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
      return new Response(JSON.stringify({ id: 'e2e_cliente_novo' }), { status: 200 })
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

  return { baseUrl, autenticarNaTela, fechar }
}

test('PES.4 (375px): equipe cadastra Bia com o telefone da Clara, ligando à responsável já cadastrada, sem overflow horizontal', async ({
  page,
}) => {
  const ambiente = await subirServidorCadastroE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Alunos', exact: true }).click()
    await page.getByRole('link', { name: 'Novo aluno' }).click()
    await expect(page).toHaveURL(/\/clientes\/novo$/)
    await expect(page.getByRole('heading', { name: 'Novo aluno' })).toBeVisible()

    await page.getByLabel('Nome', { exact: true }).fill('Bia Exemplo')
    await page.getByLabel('Data de nascimento').fill('2019-06-15')
    await page.getByLabel('Turma', { exact: true }).selectOption(DEMO_IDS.grupoA)

    const telefone = page.getByLabel('Telefone')
    await expect(telefone).toHaveAttribute('inputmode', 'tel')
    await telefone.fill('(21) 99999-0010')
    await expect(
      page.getByText('Telefone já cadastrado: Clara Exemplo, responsável por Davi Exemplo e Gabriel Exemplo'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Ligar a Clara Exemplo' }).click()
    await expect(page.getByRole('button', { name: 'Ligado a Clara Exemplo' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByText('Bia Exemplo cadastrado em Infantil 6 a 9.')).toBeVisible()
    await expect(page.getByText('Responsável: Clara Exemplo')).toBeVisible()

    // A matrícula aparece na lista de alunos.
    await page.getByRole('link', { name: 'Ver alunos' }).click()
    await page.getByLabel('Buscar por nome ou responsável').fill('bia')
    await expect(page.getByRole('list', { name: 'Lista de alunos' }).getByText('Bia Exemplo')).toBeVisible()

    // Fonte 200% no celular (375px): zero overflow horizontal no formulário.
    await page.goto(`${ambiente.baseUrl}/clientes/novo`)
    await expect(page.getByRole('heading', { name: 'Novo aluno' })).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})
