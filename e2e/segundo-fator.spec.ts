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
import { gerarCodigoTotpParaTeste } from '../tests/banco/segundo-fator-teste.ts'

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

async function subirServidorSegundoFatorE2e() {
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
      return new Response(JSON.stringify({ id: 'email_e2e_nuc15' }), { status: 200 })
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
      headers.set('CF-Connecting-IP', '198.51.100.95')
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

async function enviarCodigoEmail(
  page: Page,
  urlBase: string,
  email: string,
  aguardarCodigo: (email: string) => Promise<string>,
) {
  await page.goto(`${urlBase}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  const codigo = await aguardarCodigo(email)
  await page.getByLabel('Código de 6 dígitos').fill(codigo)
  await page.getByRole('button', { name: 'Entrar' }).click()
}

test('NUC.15: operador configura 2FA antes de /rahz, login pede TOTP, código de recuperação recusa reuso e dono liga 2FA em Configurações > Segurança', async ({
  browser,
}) => {
  const srv = await subirServidorSegundoFatorE2e()
  const contextoOperador = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    const pageOp = await contextoOperador.newPage()

    // CA1: operador sem 2FA entra e tenta abrir /rahz/espacos -> cai em /seguranca/segundo-fator.
    await enviarCodigoEmail(pageOp, srv.urlBase, DEMO_EMAILS.membroAmbos, srv.aguardarCodigo)
    await expect(pageOp.getByRole('heading', { name: 'Configurar segundo fator' })).toBeVisible()

    await pageOp.goto(`${srv.urlBase}/rahz/espacos`)
    await expect(pageOp.getByRole('heading', { name: 'Configurar segundo fator' })).toBeVisible()

    // Configura QR + chave em texto e confirma TOTP, verificando ausência de overflow em 375 px e 200%.
    await pageOp.getByRole('button', { name: 'Configurar aplicativo autenticador' }).click()
    await expect(pageOp.getByRole('img', { name: 'QR code para o aplicativo autenticador' })).toBeVisible()
    const chaveOperador = (await pageOp.locator('code').first().textContent())?.trim() ?? ''
    expect(chaveOperador.length).toBeGreaterThan(10)

    await pageOp.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageOp.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    const totpOp = await gerarCodigoTotpParaTeste(srv.banco, SEGREDO_E2E, chaveOperador)
    await pageOp.getByLabel('2. Digite o código de 6 dígitos gerado pelo aplicativo').fill(totpOp)
    await pageOp.getByRole('button', { name: 'Ativar segundo fator' }).click()

    // Mostra 10 códigos de recuperação uma vez com aviso.
    await expect(pageOp.getByText('Guarde estes 10 códigos de recuperação agora.')).toBeVisible()
    const itensCodigos = pageOp.locator('ol[aria-label="Códigos de recuperação"] li')
    await expect(itensCodigos).toHaveCount(10)
    const primeiroCodigoRecuperacao = (await itensCodigos.first().textContent())?.trim() ?? ''
    expect(primeiroCodigoRecuperacao.length).toBeGreaterThan(5)

    await pageOp.getByRole('button', { name: 'Já guardei os códigos, continuar' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Espaços da Rahz' })).toBeVisible()

    // Sai e entra novamente usando o 1º código de recuperação (CA2 + CA3).
    await pageOp.getByRole('button', { name: 'Sair' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Entrar' })).toBeVisible()

    await enviarCodigoEmail(pageOp, srv.urlBase, DEMO_EMAILS.membroAmbos, srv.aguardarCodigo)
    await expect(pageOp.getByLabel('Código do aplicativo')).toBeVisible()

    await pageOp.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageOp.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    await pageOp.getByRole('button', { name: 'Usar código de recuperação' }).click()
    await pageOp.getByLabel('Código de recuperação').fill(primeiroCodigoRecuperacao)
    await pageOp.getByRole('button', { name: 'Confirmar código' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Escolher espaço' })).toBeVisible()

    // Sai e tenta reutilizar o mesmo código de recuperação -> recusado; entra com TOTP.
    await pageOp.getByRole('button', { name: 'Sair' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Entrar' })).toBeVisible()
    await enviarCodigoEmail(pageOp, srv.urlBase, DEMO_EMAILS.membroAmbos, srv.aguardarCodigo)
    await pageOp.getByRole('button', { name: 'Usar código de recuperação' }).click()
    await pageOp.getByLabel('Código de recuperação').fill(primeiroCodigoRecuperacao)
    await pageOp.getByRole('button', { name: 'Confirmar código' }).click()
    await expect(pageOp.getByText('Código de recuperação inválido ou já utilizado.')).toBeVisible()

    await pageOp.getByRole('button', { name: 'Usar código do aplicativo' }).click()
    const totpOp2 = await gerarCodigoTotpParaTeste(srv.banco, SEGREDO_E2E, chaveOperador)
    await pageOp.getByLabel('Código do aplicativo').fill(totpOp2)
    await pageOp.getByRole('button', { name: 'Confirmar código' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Escolher espaço' })).toBeVisible()

    // CA4: dono liga o segundo fator em Configurações > Segurança e o login dele passa a pedir o código.
    const pageDono = await contextoDono.newPage()
    await enviarCodigoEmail(pageDono, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo)
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()

    await pageDono.goto(`${srv.urlBase}/configuracoes/seguranca`)
    await expect(pageDono.getByRole('heading', { name: 'Segurança' })).toBeVisible()
    await pageDono.getByRole('button', { name: 'Configurar aplicativo autenticador' }).click()
    await expect(pageDono.getByRole('img', { name: 'QR code para o aplicativo autenticador' })).toBeVisible()
    const chaveDono = (await pageDono.locator('code').first().textContent())?.trim() ?? ''

    await pageDono.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageDono.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    const totpDono = await gerarCodigoTotpParaTeste(srv.banco, SEGREDO_E2E, chaveDono)
    await pageDono.getByLabel('2. Digite o código de 6 dígitos gerado pelo aplicativo').fill(totpDono)
    await pageDono.getByRole('button', { name: 'Ativar segundo fator' }).click()
    await expect(pageDono.getByText('Guarde estes 10 códigos de recuperação agora.')).toBeVisible()
    await pageDono.getByRole('button', { name: 'Já guardei os códigos' }).click()
    await expect(pageDono.getByText(/Segundo fator ativo nesta conta/)).toBeVisible()

    // Dono sai e entra de novo -> login pede o código do aplicativo.
    await pageDono.getByRole('button', { name: 'Sair' }).click()
    await expect(pageDono.getByRole('heading', { name: 'Entrar' })).toBeVisible()
    await enviarCodigoEmail(pageDono, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo)
    await expect(pageDono.getByLabel('Código do aplicativo')).toBeVisible()

    const totpDono2 = await gerarCodigoTotpParaTeste(srv.banco, SEGREDO_E2E, chaveDono)
    await pageDono.getByLabel('Código do aplicativo').fill(totpDono2)
    await pageDono.getByRole('button', { name: 'Confirmar código' }).click()
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()
  } finally {
    await contextoOperador.close()
    await contextoDono.close()
    await srv.fechar()
  }
})
