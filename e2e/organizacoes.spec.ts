import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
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
const SEGREDO_E2E = 'e2e-organizacoes-'.padEnd(40, '0')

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

async function subirServidorOrganizacoesE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_orgs' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [chave, valor] of Object.entries(req.headers)) {
        if (Array.isArray(valor)) {
          for (const item of valor) headers.append(chave, item)
        } else if (valor !== undefined) {
          headers.set(chave, valor)
        }
      }
      const requisicao = new Request(`http://127.0.0.1${url}`, {
        method: req.method,
        headers,
        body: corpo ? new Uint8Array(corpo) : undefined,
      })
      const resposta = await app.fetch(requisicao, env)
      const setCookies = resposta.headers.getSetCookie()
      const cabecalhos: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') cabecalhos[chave] = valor
      })
      if (setCookies.length > 0) cabecalhos['set-cookie'] = setCookies
      res.writeHead(resposta.status, cabecalhos)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(url, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', () => resolver()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir porta local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function entrarCom(page: Page, email: string) {
    await page.setViewportSize({ width: 375, height: 812 })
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

  return { baseUrl, entrarCom, fechar }
}

test('PES.9 (375px + fonte 200%): dono abre Colégios parceiros, adiciona 2 contatos com WhatsApp, vê 2 endereços, sem excluir, e equipe recebe 403', async ({
  browser,
}) => {
  const amb = await subirServidorOrganizacoesE2e()
  const ctxDono = await browser.newContext()
  const ctxEquipe = await browser.newContext()
  try {
    const pageDono = await ctxDono.newPage()
    await amb.entrarCom(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Cria um segundo local (unidade Tijuca) ligado ao Colégio X e o desativa para provar CA2 com 2 endereços e selo Inativo.
    const criarSegundoLocal = await pageDono.request.post(`${amb.baseUrl}/api/locais`, {
      data: {
        nome: 'Colégio X - Unidade Tijuca',
        tipo: 'colegio_parceiro',
        endereco: 'Rua Conde de Bonfim, 500',
        organizacaoId: DEMO_IDS.organizacaoColegioX,
      },
    })
    expect(criarSegundoLocal.status()).toBe(201)
    const { local: segundoLocal } = (await criarSegundoLocal.json()) as { local: { id: string } }
    const desativarSegundo = await pageDono.request.patch(`${amb.baseUrl}/api/locais/${segundoLocal.id}`, {
      data: { ativo: false },
    })
    expect(desativarSegundo.status()).toBe(200)

    // Abre "Colégios parceiros" pelo menu e verifica lista em 375 px.
    await pageDono.getByRole('link', { name: 'Colégios parceiros', exact: true }).click()
    await expect(pageDono).toHaveURL(/\/organizacoes$/)
    await expect(pageDono.getByRole('heading', { name: 'Colégios parceiros', exact: true })).toBeVisible()
    await expect(pageDono.getByRole('button', { name: /excluir|apagar|remover/i })).toHaveCount(0)
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Abre "Colégio X" e adiciona dois contatos com telefone.
    await pageDono.getByRole('link', { name: 'Colégio X', exact: true }).click()
    await expect(pageDono).toHaveURL(new RegExp(`/organizacoes/${DEMO_IDS.organizacaoColegioX}$`))
    await expect(pageDono.getByRole('heading', { name: 'Colégio X', exact: true })).toBeVisible()
    await expect(pageDono.getByRole('button', { name: /excluir|apagar|remover/i })).toHaveCount(0)

    for (const [nome, telefone, digitos] of [
      ['Ana Diretora', '(21) 98888-1111', '5521988881111'],
      ['Carlos Coordenador', '(21) 98888-2222', '5521988882222'],
    ] as const) {
      await pageDono.getByRole('button', { name: 'Novo contato', exact: true }).click()
      await pageDono.getByLabel('Nome do contato').fill(nome)
      await pageDono.getByLabel('Telefone').fill(telefone)
      await pageDono.getByRole('button', { name: 'Salvar contato', exact: true }).click()
      const linkWa = pageDono.getByRole('link', { name: `Abrir WhatsApp de ${nome}`, exact: true })
      await expect(linkWa).toBeVisible()
      await expect(linkWa).toHaveAttribute('href', `https://wa.me/${digitos}`)
      await expect(linkWa).toHaveAttribute('target', '_blank')
      await expect(linkWa).toHaveAttribute('rel', 'noopener noreferrer')
    }

    // CA2: os dois locais/endereços ligados aparecem, inclusive o inativo com selo "Inativo".
    const secaoLocais = pageDono.getByRole('region', { name: 'Locais ligados' })
    await expect(secaoLocais.getByText('Av. das Américas, 300')).toBeVisible()
    await expect(secaoLocais.getByText('Rua Conde de Bonfim, 500')).toBeVisible()
    await expect(secaoLocais.getByText('Inativo', { exact: true })).toBeVisible()

    // Sem overflow horizontal em 375 px normal e com fonte em 200%.
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // CA4: equipe não vê menu "Colégios parceiros", vê acesso negado na tela e recebe 403 nas APIs.
    const pageEquipe = await ctxEquipe.newPage()
    await amb.entrarCom(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageEquipe.getByRole('link', { name: 'Colégios parceiros' })).toHaveCount(0)

    await pageEquipe.goto(`${amb.baseUrl}/organizacoes`)
    await expect(pageEquipe.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()

    const respListaEquipe = await pageEquipe.request.get(`${amb.baseUrl}/api/organizacoes`)
    expect(respListaEquipe.status()).toBe(403)
    const respContatoEquipe = await pageEquipe.request.post(
      `${amb.baseUrl}/api/organizacoes/${DEMO_IDS.organizacaoColegioX}/contatos`,
      { data: { nome: 'Bloqueado', telefone: '(21) 98888-3333' } },
    )
    expect(respContatoEquipe.status()).toBe(403)
  } finally {
    await ctxDono.close()
    await ctxEquipe.close()
    await amb.fechar()
  }
})
