import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { gerarLinkSuporteRahz, ROTULO_BOTAO_FALAR_RAHZ } from '../src/lib/contato-rahz.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { NOMES_DEMO_FILA } from '../src/web/demo-fila.tsx'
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

async function subirServidorContatoRahzE2e() {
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
      return new Response(JSON.stringify({ id: 'email_e2e_nuc8' }), { status: 200 })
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
      headers.set('CF-Connecting-IP', '198.51.100.88')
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
      if (setCookies.length > 0) cabecalhosSaida['set-cookie'] = setCookies
      res.writeHead(resposta.status, cabecalhosSaida)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Endereço inválido.')
  const urlBase = `http://127.0.0.1:${endereco.port}`

  async function entrarComCodigo(page: Page, email: string) {
    const antes = codigosEnviados.length
    await page.goto(`${urlBase}/entrar`)
    await expect(page.getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })).toHaveCount(0)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await expect
      .poll(async () => {
        await Promise.all(tarefas.splice(0))
        return codigosEnviados.length
      })
      .toBeGreaterThan(antes)
    const ultimo = codigosEnviados.at(-1)!
    await page.getByLabel('Código de 6 dígitos').fill(ultimo.codigo)
    await clicarEntrarEConcluirSegundoFatorNavegador({
      page,
      banco,
      segredoAuth: SEGREDO_E2E,
      email,
    })
  }

  return {
    urlBase,
    entrarComCodigo,
    async fechar() {
      await Promise.all(tarefas.splice(0))
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

test('NUC.8 (375px + fonte 200%): Falar com a Rahz no menu de todas as telas e href limpo na Chamada', async ({
  browser,
}) => {
  const srv = await subirServidorContatoRahzE2e()
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const page = await ctx.newPage()
    await srv.entrarComCodigo(page, DEMO_EMAILS.membroAmbos)

    // Sem espaço ativo em /espacos: botão aparece no menu sem espaço na mensagem.
    await expect(page).toHaveURL(/\/espacos$/)
    const navPrincipal = page.getByRole('navigation', { name: 'Principal' })
    const linkRahz = navPrincipal.getByRole('link', { name: ROTULO_BOTAO_FALAR_RAHZ })
    await expect(linkRahz).toBeVisible()
    await expect(linkRahz).toHaveAttribute(
      'href',
      gerarLinkSuporteRahz({ nomeTela: 'Espaços', nomeEspaco: null, generoEspaco: 'f' }),
    )
    await expect(linkRahz).toHaveAttribute('target', '_blank')
    await expect(linkRahz).toHaveAttribute('rel', 'noopener noreferrer')

    // Seleciona "Judô Exemplo" e verifica no Hoje (incluindo 375 px com fonte a 200%).
    await page.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(linkRahz).toHaveAttribute(
      'href',
      gerarLinkSuporteRahz({ nomeTela: 'Hoje', nomeEspaco: 'Judô Exemplo', generoEspaco: 'f' }),
    )
    const caixaHoje = await linkRahz.boundingBox()
    expect(caixaHoje?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect((caixaHoje?.x ?? 0) + (caixaHoje?.width ?? 0)).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    const caixaHoje200 = await linkRahz.boundingBox()
    expect(caixaHoje200?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect((caixaHoje200?.x ?? 0) + (caixaHoje200?.width ?? 0)).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // Abre tela de chamada de demonstração (/demo/presenca) com os nomes fictícios de alunos visíveis.
    await page.goto(`${srv.urlBase}/demo/presenca`)
    await expect(page.getByText(NOMES_DEMO_FILA[0]!.nome)).toBeVisible()

    const hrefChamada = await linkRahz.getAttribute('href')
    expect(hrefChamada).toBe(
      gerarLinkSuporteRahz({ nomeTela: 'Chamada', nomeEspaco: 'Judô Exemplo', generoEspaco: 'f' }),
    )
    const decodificado = decodeURIComponent(hrefChamada ?? '')
    expect(decodificado).toContain('Olá, estou na tela Chamada da Judô Exemplo.')
    for (const item of NOMES_DEMO_FILA) {
      expect(decodificado).not.toContain(item.nome)
    }

    // Altura mínima de 44 px e zero estouro de largura no cabeçalho em 375 px (100% e 200%).
    const caixa = await linkRahz.boundingBox()
    expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    const caixa200 = await linkRahz.boundingBox()
    expect(caixa200?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect((caixa200?.x ?? 0) + (caixa200?.width ?? 0)).toBeLessThanOrEqual(375)
    expect(
      await page.evaluate(() => document.querySelector('header')?.scrollWidth ?? 0),
    ).toBeLessThanOrEqual(375)
  } finally {
    await ctx.close()
    await srv.fechar()
  }
})
