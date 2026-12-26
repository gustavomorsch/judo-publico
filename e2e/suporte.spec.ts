import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { gerarChaveCifraConexaoBase64 } from '../src/blocos/integracoes/index.ts'
import { MENSAGEM_MOTIVO_OBRIGATORIO } from '../src/lib/suporte.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { processarTarefaAgoraNoBanco } from '../src/servidor/agendador.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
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

async function subirServidorSuporteE2e() {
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
    CONEXOES_CHAVE_CIFRA: gerarChaveCifraConexaoBase64(),
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
    // Graph API simulada (COM.3), com dados fictícios: aceita a conexão e bloqueia o envio.
    buscarGraph: async (_url, init) =>
      init.method === 'POST'
        ? Response.json({ error: { code: 130497 } }, { status: 400 })
        : Response.json({ data: [{ id: '100000000000001', display_phone_number: '+55 11 90000-0001' }] }),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'email_e2e_nuc9' }), { status: 200 })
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
      headers.set('CF-Connecting-IP', '198.51.100.91')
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

test('NUC.9: operador entra em suporte com motivo, vê "Modo suporte" em todas as telas, dono consulta histórico e vencimento devolve 403', async ({
  browser,
}) => {
  const srv = await subirServidorSuporteE2e()
  const contextoOperador = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    const pageOp = await contextoOperador.newPage()
    await entrarComCodigo(pageOp, srv.urlBase, DEMO_EMAILS.operadorSuporte, srv.aguardarCodigo, srv.banco)
    await pageOp.goto(`${srv.urlBase}/rahz/espacos`)
    await expect(pageOp.getByRole('heading', { name: 'Espaços da Rahz' })).toBeVisible()

    // Clica em "Entrar em suporte" no card de "Judô Exemplo".
    const itemJudo = pageOp.locator('li', { hasText: 'Judô Exemplo' })
    await itemJudo.getByRole('link', { name: 'Entrar em suporte' }).click()
    await expect(pageOp.getByRole('heading', { name: 'Acesso de suporte' })).toBeVisible()

    // CA4: tentar entrar sem motivo recusa com "Informe o motivo do acesso".
    await pageOp.getByRole('button', { name: 'Entrar em modo suporte' }).click()
    await expect(pageOp.getByText(MENSAGEM_MOTIVO_OBRIGATORIO)).toBeVisible()

    // Checa ausência de rolagem horizontal a 375 px com fonte 200% no formulário.
    await pageOp.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageOp.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    // CA1: informa o motivo e entra em modo suporte.
    const motivo = 'Ajudar a conferir os locais cadastrados'
    await pageOp.getByLabel('Motivo do acesso').fill(motivo)
    await pageOp.getByRole('button', { name: 'Entrar em modo suporte' }).click()

    await expect(pageOp.getByRole('status').filter({ hasText: 'Modo suporte' })).toContainText('Modo suporte: Judô Exemplo')
    await expect(pageOp.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()
    expect(
      await pageOp.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    // Navega para /locais e confirma que a faixa "Modo suporte" permanece no topo sem rolagem horizontal.
    await pageOp.goto(`${srv.urlBase}/locais`)
    await expect(pageOp.getByRole('status').filter({ hasText: 'Modo suporte' })).toContainText('Modo suporte: Judô Exemplo')
    await pageOp.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageOp.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    // CA2: dono entra, abre Configurações > Acessos da Rahz e vê data, operador e motivo.
    const pageDono = await contextoDono.newPage()
    await entrarComCodigo(pageDono, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()

    await pageDono.goto(`${srv.urlBase}/configuracoes/acessos-rahz`)
    await expect(pageDono.getByRole('heading', { name: 'Acessos da Rahz' })).toBeVisible()
    await expect(pageDono.getByText('Suporte Rahz').first()).toBeVisible()
    await expect(pageDono.getByText(motivo)).toBeVisible()
    await expect(pageDono.getByText('Em andamento')).toBeVisible()

    await pageDono.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    expect(
      await pageDono.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)

    // CA3: após 2 horas (vencimento no banco), a API devolve 403 para o operador naquele espaço.
    await srv.banco.db.execute(sql`
      update public.acessos_suporte
      set inicio_em = pg_catalog.now() - interval '3 hours',
          fim_em = pg_catalog.now() - interval '1 hour'
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and operador_id = ${DEMO_IDS.operadorSuporte}::uuid
        and fim_em > pg_catalog.now()
    `)

    const statusAposVencer = await pageOp.evaluate(async () => {
      const resposta = await fetch('/api/hoje', { credentials: 'same-origin' })
      return resposta.status
    })
    expect(statusAposVencer).toBe(403)
  } finally {
    await contextoOperador.close()
    await contextoDono.close()
    await srv.fechar()
  }
})

test('COM.3: operador em suporte liga o WhatsApp, vê o número e entende a falha do teste, sem rolagem horizontal', async ({
  page,
}) => {
  const srv = await subirServidorSuporteE2e()
  const semRolagem = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
    ).toBe(false)

  try {
    await entrarComCodigo(page, srv.urlBase, DEMO_EMAILS.operadorSuporte, srv.aguardarCodigo, srv.banco)
    await page.goto(`${srv.urlBase}/rahz/espacos`)
    await page.getByRole('link', { name: 'Conexões de Judô Exemplo' }).click()
    await page.getByRole('link', { name: 'Entrar em suporte' }).click()
    await page.getByLabel('Motivo do acesso').fill('Ligar o WhatsApp da escola')
    await page.getByRole('button', { name: 'Entrar em modo suporte' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Modo suporte' })).toBeVisible()

    await page.goto(`${srv.urlBase}/rahz/espacos/${DEMO_IDS.espacoA}/conexoes`)
    await expect(page.getByText(/Nenhum número ligado/)).toBeVisible()
    await page.getByLabel('ID do número').fill('100000000000001')
    await page.getByLabel('ID da conta').fill('200000000000001')
    await page.getByLabel('Token').fill('token-ficticio-do-e2e')
    await semRolagem()
    await page.getByRole('button', { name: 'Ligar WhatsApp' }).click()
    await expect(page.getByText('WhatsApp ligado')).toBeVisible()
    await expect(page.getByText('+55 11 90000-0001')).toBeVisible()

    await page.getByLabel('Celular para o teste').fill('(11) 90000-0077')
    await page.getByRole('button', { name: 'Enviar mensagem de teste' }).click()
    await expect(page.getByText(/código 130497/)).toBeVisible()
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    await semRolagem()
  } finally {
    await srv.fechar()
  }
})
