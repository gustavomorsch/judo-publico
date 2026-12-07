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
const SEGREDO_E2E = 'e2e-dicionario-'.padEnd(40, '0')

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

async function subirServidorDicionarioE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_dicionario' }), { status: 200 })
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
      const origem = `http://${req.headers.host ?? '127.0.0.1'}`
      const requisicao = new Request(`${origem}${url}`, {
        method: req.method,
        headers,
        body: corpo ? new Uint8Array(corpo) : undefined,
      })
      const resposta = await app.fetch(requisicao, env)
      const cookies = resposta.headers.getSetCookie?.() ?? []
      const cabecalhos: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') cabecalhos[chave] = valor
      })
      if (cookies.length > 0) cabecalhos['set-cookie'] = cookies
      res.writeHead(resposta.status, cabecalhos)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(url, res)
  })

  await new Promise<void>((resolvePromise) => {
    servidor.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const endereco = servidor.address()
  const porta = typeof endereco === 'object' && endereco ? endereco.port : 0
  const baseUrl = `http://127.0.0.1:${porta}`

  async function entrarCom(page: Page, email: string) {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await expect
      .poll(() => codigosEnviados.findLast((item) => item.email === email)?.codigo)
      .toBeTruthy()
    const codigo = codigosEnviados.findLast((item) => item.email === email)!.codigo
    await page.getByLabel('Código de 6 dígitos').fill(codigo)
    await clicarEntrarEConcluirSegundoFatorNavegador({
      page,
      banco,
      segredoAuth: SEGREDO_E2E,
      email,
    })
  }

  return {
    baseUrl,
    entrarCom,
    async fechar() {
      await Promise.allSettled(tarefas)
      await new Promise<void>((resolvePromise) => servidor.close(() => resolvePromise()))
      await banco.fechar()
    },
  }
}

test('NUC.4 CA1, CA2 e CA3: escola fala "Alunos", dono troca para "Estudantes", recarrega, blocos acompanham e equipe recebe 403', async ({
  browser,
}) => {
  const amb = await subirServidorDicionarioE2e()
  const ctxDono = await browser.newContext()
  const ctxRahz = await browser.newContext()
  const ctxEquipe = await browser.newContext()
  try {
    // 1. Dono entra na escola Judô Exemplo, vê "Alunos" e troca para "estudante" / "estudantes".
    const pageDono = await ctxDono.newPage()
    await amb.entrarCom(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await pageDono.getByRole('link', { name: 'Configurações > Nomes', exact: true }).click()
    await expect(pageDono.getByRole('heading', { name: 'Configurações de nomes' })).toBeVisible()

    const itemCliente = pageDono.locator('[data-termo="cliente"]')
    await expect(itemCliente.getByText('Alunos', { exact: true })).toBeVisible()
    await expect(itemCliente.getByText('Nas telas: o aluno / os alunos')).toBeVisible()

    // Sem overflow horizontal em 375 px.
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await itemCliente.getByRole('button', { name: 'Editar Cliente' }).click()
    await itemCliente.getByLabel('Singular').fill('estudante')
    await itemCliente.getByLabel('Plural').fill('estudantes')
    await itemCliente.getByRole('button', { name: 'Salvar' }).click()

    await expect(pageDono.getByRole('status')).toContainText('Estudantes')
    await expect(itemCliente.getByText('Estudantes', { exact: true })).toBeVisible()

    // Recarga completa mantém "Estudantes".
    await pageDono.reload()
    await expect(pageDono.getByRole('heading', { name: 'Configurações de nomes' })).toBeVisible()
    await expect(pageDono.locator('[data-termo="cliente"]').getByText('Estudantes', { exact: true })).toBeVisible()

    // 2. Rahz entra em Judô Exemplo e vê os rótulos dos blocos vindos do dicionário ("Estudantes", "Chamada", "Faixas").
    const pageRahz = await ctxRahz.newPage()
    await amb.entrarCom(pageRahz, DEMO_EMAILS.membroAmbos)
    await expect(pageRahz).toHaveURL(/\/espacos$/)
    await pageRahz.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(pageRahz.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await pageRahz.getByRole('link', { name: 'Blocos do espaço' }).click()
    await expect(pageRahz.getByRole('button', { name: 'Desligar Estudantes', exact: true })).toBeVisible()
    await expect(pageRahz.getByRole('button', { name: 'Desligar Chamada', exact: true })).toBeVisible()
    await expect(pageRahz.getByRole('button', { name: 'Desligar Faixas', exact: true })).toBeVisible()

    // 3. Dono restaura para o padrão do pacote e volta a ver "Alunos".
    await pageDono.locator('[data-termo="cliente"]').getByRole('button', { name: 'Voltar ao padrão para Cliente' }).click()
    await expect(pageDono.locator('[data-termo="cliente"]').getByText('Alunos', { exact: true })).toBeVisible()

    // 4. Equipe não vê o link no menu, recebe bloqueio visual em /configuracoes/nomes e 403 na API.
    const pageEquipe = await ctxEquipe.newPage()
    await amb.entrarCom(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageEquipe.getByRole('link', { name: 'Configurações > Nomes' })).toHaveCount(0)
    await pageEquipe.goto(`${amb.baseUrl}/configuracoes/nomes`)
    await expect(pageEquipe.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    const respostaEquipe = await pageEquipe.request.patch(`${amb.baseUrl}/api/nucleo/dicionario/cliente`, {
      data: { singular: 'membro', plural: 'membros', genero: 'm' },
    })
    expect(respostaEquipe.status()).toBe(403)
  } finally {
    await ctxDono.close()
    await ctxRahz.close()
    await ctxEquipe.close()
    await amb.fechar()
  }
})
