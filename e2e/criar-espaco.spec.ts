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
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'x'.repeat(40)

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

async function subirServidorCriarEspacoE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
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
      return new Response(JSON.stringify({ id: 'email_e2e_nuc5' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const urlPath = req.url ?? '/'
    if (urlPath.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(', '))
      }
      headers.set('CF-Connecting-IP', '198.51.100.99')
      const resposta = await app.fetch(
        new Request(`http://127.0.0.1${urlPath}`, {
          method: req.method,
          headers,
          body: corpo ? new Uint8Array(corpo) : undefined,
        }),
        env,
      )
      const setCookies =
        typeof resposta.headers.getSetCookie === 'function'
          ? resposta.headers.getSetCookie()
          : []
      const cabecalhosSaida: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          cabecalhosSaida[chave] = valor
        }
      })
      if (setCookies.length > 0) {
        cabecalhosSaida['set-cookie'] = setCookies
      }
      res.writeHead(resposta.status, cabecalhosSaida)
      const bytes = Buffer.from(await resposta.arrayBuffer())
      res.end(bytes)
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', () => resolver()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Porta do servidor E2E indisponível.')
  }

  return {
    banco,
    urlBase: `http://127.0.0.1:${endereco.port}`,
    aguardarCodigo: async (email: string) => {
      await Promise.all(tarefas.splice(0))
      const item = [...codigosEnviados].reverse().find((c) => c.email === email.toLowerCase())
      if (!item) throw new Error(`Código não encontrado para ${email}`)
      return item.codigo
    },
    fechar: async () => {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

async function entrarComCodigo(
  page: Page,
  urlBase: string,
  email: string,
  aguardarCodigo: (email: string) => Promise<string>,
  banco: BancoTeste,
) {
  await page.goto(`${urlBase}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  const codigo = await aguardarCodigo(email)
  await page.getByLabel('Código de 6 dígitos').fill(codigo)
  await clicarEntrarEConcluirSegundoFatorNavegador({
    page,
    banco,
    segredoAuth: SEGREDO_E2E,
    email,
  })
}

test('NUC.5: operador cria "Judô Teste", vê em /rahz/espacos, sai, dono entra vendo o Hoje e não operador recebe acesso negado sem consultar dados', async ({
  browser,
}) => {
  const srv = await subirServidorCriarEspacoE2e()
  const contextoOperador = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    const pageOp = await contextoOperador.newPage()
    await entrarComCodigo(pageOp, srv.urlBase, DEMO_EMAILS.membroAmbos, srv.aguardarCodigo, srv.banco)
    await expect(pageOp.getByRole('heading', { name: 'Escolher espaço' })).toBeVisible()

    // Abre /rahz/espacos/novo a 375 px com fonte 200% e valida ausência de rolagem horizontal.
    await pageOp.goto(`${srv.urlBase}/rahz/espacos/novo`)
    await expect(pageOp.getByRole('heading', { name: 'Novo espaço' })).toBeVisible()
    await pageOp.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const overflowForm = await pageOp.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflowForm).toBe(false)

    // Preenche e cria "Judô Teste" com e-mail de dono novo.
    await pageOp.getByLabel('Nome do espaço').fill('Judô Teste')
    await pageOp.getByLabel('Cor principal', { exact: true }).fill('#0F766E')
    await pageOp.getByLabel('Telefone (opcional)').fill('(21) 98888-7777')
    await pageOp.getByLabel('E-mail do dono').fill('dono-judo-teste@demo.example')
    await pageOp.getByRole('button', { name: 'Criar espaço' }).click()

    // CA1: redireciona para /rahz/espacos e mostra "Judô Teste" na lista sem rolagem horizontal.
    await expect(pageOp.getByRole('heading', { name: 'Espaços da Rahz' })).toBeVisible()
    await expect(pageOp.getByText('Judô Teste')).toBeVisible()
    const overflowLista = await pageOp.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflowLista).toBe(false)

    // Sai como operador.
    await pageOp.getByRole('button', { name: 'Sair' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Entrar' })).toBeVisible()

    // CA2: dono convidado entra com código e abre o Hoje de "Judô Teste".
    await entrarComCodigo(pageOp, srv.urlBase, 'dono-judo-teste@demo.example', srv.aguardarCodigo, srv.banco)
    await expect(pageOp.getByRole('heading', { name: 'Implantação: 0 de 7' })).toBeVisible()
    await expect(pageOp.getByText('Judô Teste').first()).toBeVisible()

    // CA4: quem não é operador recebe "Você não tem acesso a esta tela" sem consultar /api/rahz/espacos.
    const pageDonoExistente = await contextoDono.newPage()
    const chamadasEspacosRahz: string[] = []
    pageDonoExistente.on('request', (req) => {
      if (req.url().includes('/api/rahz/espacos')) {
        chamadasEspacosRahz.push(req.url())
      }
    })

    await entrarComCodigo(pageDonoExistente, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await expect(pageDonoExistente.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()

    await pageDonoExistente.goto(`${srv.urlBase}/rahz/espacos/novo`)
    await expect(pageDonoExistente.getByText('Você não tem acesso a esta tela')).toBeVisible()

    await pageDonoExistente.goto(`${srv.urlBase}/rahz/espacos`)
    await expect(pageDonoExistente.getByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(chamadasEspacosRahz).toEqual([])
  } finally {
    await contextoOperador.close()
    await contextoDono.close()
    await srv.fechar()
  }
})
