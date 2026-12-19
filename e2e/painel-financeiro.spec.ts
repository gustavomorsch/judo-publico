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
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-ges2-painel-financeiro'
const AGORA_E2E = new Date('2026-06-15T15:00:00.000Z')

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

async function subirServidorPainelFinanceiroE2e(agoraFixo: Date) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraFixo })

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
    agora: () => agoraFixo,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) =>
        fn(tx as unknown as TransacaoNodePg),
      ),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) =>
        fn(tx as unknown as TransacaoNodePg),
      ),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_painel_financeiro' }), { status: 200 })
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
      const cabecalhos: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() === 'set-cookie') return
        cabecalhos[chave] = valor
      })
      const cookies = (
        resposta.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie?.()
      if (cookies && cookies.length > 0) {
        cabecalhos['set-cookie'] = cookies
      }
      const bytes = Buffer.from(await resposta.arrayBuffer())
      res.writeHead(resposta.status, cabecalhos)
      res.end(bytes)
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolveOk) => servidor.listen(0, '127.0.0.1', () => resolveOk()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Porta do servidor E2E indisponível.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  return {
    baseUrl,
    banco,
    codigosEnviados,
    tarefas,
    async fechar() {
      await new Promise<void>((resolveOk, reject) =>
        servidor.close((erro) => (erro ? reject(erro) : resolveOk())),
      )
      await banco.fechar()
    },
  }
}

async function entrarComo(
  page: Page,
  ambiente: Awaited<ReturnType<typeof subirServidorPainelFinanceiroE2e>>,
  email: string,
) {
  await page.goto(`${ambiente.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await Promise.all(ambiente.tarefas.splice(0))
  const codigo = ambiente.codigosEnviados.filter((c) => c.email === email).at(-1)?.codigo
  expect(codigo).toMatch(/^\d{6}$/)

  await page.getByLabel('Código de 6 dígitos').fill(codigo!)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/hoje$/)
}

async function conferirSemRolagemHorizontal(page: Page) {
  const excesso = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(excesso).toBeLessThanOrEqual(1)
}

test('GES.2 em 375 px: dono confere soma do seed e mês anterior no painel; equipe não vê Painel e recebe 403', async ({
  browser,
}) => {
  const ambiente = await subirServidorPainelFinanceiroE2e(AGORA_E2E)
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const paginaDono = await contextoDono.newPage()
    await entrarComo(paginaDono, ambiente, DEMO_EMAILS.donoA)

    const navDono = paginaDono.getByRole('navigation', { name: 'Funções do espaço' })
    await navDono.getByRole('link', { name: 'Painel', exact: true }).click()
    await expect(paginaDono).toHaveURL(/\/painel\/financeiro$/)
    await expect(paginaDono.getByRole('heading', { name: 'Painel financeiro', exact: true })).toBeVisible()

    // Soma à mão do seed em 2026-06 (agora = 15/06/2026):
    // Entrou R$ 2.730,00 · Saiu R$ 2.180,00 · Resultado R$ 550,00
    await expect(
      paginaDono.getByText('Entrou R$ 2.730,00 · Saiu R$ 2.180,00 · Resultado R$ 550,00', { exact: true }),
    ).toBeVisible()
    await expect(paginaDono.getByText('No azul', { exact: true })).toBeVisible()
    await expect(
      paginaDono.getByText('Resultado: R$ 550,00 (maio: R$ 680,00)', { exact: true }),
    ).toBeVisible()

    // Previsto até o fim do mês
    const secaoPrevisto = paginaDono.getByRole('region', { name: 'Previsto até o fim do mês', exact: true })
    await expect(secaoPrevisto).toContainText('Mensalidades a vencer: R$ 242,00 (maio: R$ 0,00)')
    await expect(secaoPrevisto).toContainText('Contas a pagar abertas: R$ 1.500,00 (maio: R$ 0,00)')
    await expect(secaoPrevisto).toContainText('Fechamento previsto: -R$ 708,00 (maio: R$ 680,00)')

    // Despesas por categoria em ordem decrescente
    const secaoDespesas = paginaDono.getByRole('region', { name: 'Despesas por categoria', exact: true })
    const itensDespesas = secaoDespesas.locator('li')
    await expect(itensDespesas).toHaveCount(3)
    await expect(itensDespesas.nth(0)).toContainText('Aluguel')
    await expect(itensDespesas.nth(0)).toContainText('R$ 1.500,00')
    await expect(itensDespesas.nth(0)).toContainText('(69%)')
    await expect(itensDespesas.nth(1)).toContainText('Professores')
    await expect(itensDespesas.nth(1)).toContainText('(28%)')
    await expect(itensDespesas.nth(2)).toContainText('Material')
    await expect(itensDespesas.nth(2)).toContainText('(4%)')

    await conferirSemRolagemHorizontal(paginaDono)

    // Trocar para o mês anterior (maio de 2026)
    await paginaDono.getByRole('button', { name: 'Mês anterior', exact: true }).click()
    await expect(
      paginaDono.getByText('Entrou R$ 2.380,00 · Saiu R$ 1.700,00 · Resultado R$ 680,00', { exact: true }),
    ).toBeVisible()
    await expect(itensDespesas).toHaveCount(2)
    await expect(itensDespesas.nth(0)).toContainText('Aluguel')
    await expect(itensDespesas.nth(0)).toContainText('(88%)')
    await expect(itensDespesas.nth(1)).toContainText('Material')
    await expect(itensDespesas.nth(1)).toContainText('(12%)')

    await conferirSemRolagemHorizontal(paginaDono)

    // Equipe não vê menu Painel e recebe 403 na API
    const paginaEquipe = await contextoEquipe.newPage()
    await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)

    const navEquipe = paginaEquipe.getByRole('navigation', { name: 'Funções do espaço' })
    await expect(navEquipe.getByRole('link', { name: 'Painel', exact: true })).toHaveCount(0)

    await paginaEquipe.goto(`${ambiente.baseUrl}/painel/financeiro`)
    await expect(paginaEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()

    const statusApi = await paginaEquipe.evaluate(async () => {
      const r = await fetch('/api/painel/financeiro', { credentials: 'same-origin' })
      return r.status
    })
    expect(statusApi).toBe(403)
  } finally {
    await contextoDono.close()
    await contextoEquipe.close()
    await ambiente.fechar()
  }
})
