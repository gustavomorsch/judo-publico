import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { cobrancas, recebimentos } from '../src/blocos/dinheiro/index.ts'
import {
  formatarResumoTopoMes,
  obterDiaIsoNoFuso,
  somarDiasIso,
  subtrairDiasIso,
} from '../src/lib/dinheiro.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din8-cobrancas-123456'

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

async function subirServidorCobrancasE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_cobrancas' }), { status: 200 })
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
        res.setHeader('Set-Cookie', cookies)
      }
      res.statusCode = resposta.status
      const buffer = Buffer.from(await resposta.arrayBuffer())
      res.end(buffer)
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolveOk) => servidor.listen(0, '127.0.0.1', resolveOk))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Endereço do servidor E2E indisponível.')

  return {
    banco,
    baseUrl: `http://127.0.0.1:${endereco.port}`,
    codigosEnviados,
    tarefas,
    async fechar() {
      await new Promise<void>((resolveOk) => servidor.close(() => resolveOk()))
      await banco.fechar()
    },
  }
}

async function entrarComo(
  page: Page,
  servidor: Awaited<ReturnType<typeof subirServidorCobrancasE2e>>,
  email: string,
) {
  await page.goto(`${servidor.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await Promise.all(servidor.tarefas.splice(0))

  const registro = [...servidor.codigosEnviados].reverse().find((c) => c.email === email)
  expect(registro).toBeDefined()
  await page.getByLabel('Código de 6 dígitos').fill(registro!.codigo)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/hoje/)
}

test('DIN.8 em 375 px: dono dá baixa cheia, baixa parcial e desfaz; professor não vê o menu e recebe 403', async ({
  page,
  context,
}) => {
  const servidor = await subirServidorCobrancasE2e()
  try {
    // 1. Dono acessa Mensalidades pelo menu em 375 px.
    await entrarComo(page, servidor, DEMO_EMAILS.donoA)
    await page.getByRole('link', { name: 'Mensalidades' }).click()
    await expect(page).toHaveURL(/\/cobrancas/)
    await expect(page.getByRole('heading', { name: 'Mensalidades' })).toBeVisible()

    // Sem rolagem horizontal em 375 px.
    const temRolagem = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(temRolagem).toBe(false)

    // Topo e situações iniciais do mês atual na escola de demonstração (paga, parcial e aberta),
    // contabilizando as cobranças de lembrete do DIN.15 quando seus vencimentos caem no mês atual.
    const hojeSp = obterDiaIsoNoFuso(new Date(), 'America/Sao_Paulo')
    const mesAtual = hojeSp.slice(0, 7)
    const antesMesAtual = somarDiasIso(hojeSp, 3).slice(0, 7) === mesAtual
    const depoisMesAtual = subtrairDiasIso(hojeSp, 1).slice(0, 7) === mesAtual
    const previstoCentavos =
      46200 + (antesMesAtual ? 18000 : 0) + (depoisMesAtual ? 15000 + 13000 : 0)
    const recebidoCentavos = 28000 + (depoisMesAtual ? 13000 : 0)
    const emAbertoCentavos = previstoCentavos - recebidoCentavos
    await expect(
      page.getByText(
        formatarResumoTopoMes({ previstoCentavos, recebidoCentavos, emAbertoCentavos }),
      ),
    ).toBeVisible()
    await expect(page.getByText('Pago', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Parcial · faltam R$ 62,00').first()).toBeVisible()
    await expect(page.getByText('Em aberto', { exact: true }).first()).toBeVisible()

    // 2. Baixa parcial: R$ 50,00 na cobrança aberta de R$ 120,00 -> "Parcial · faltam R$ 70,00".
    const itemAberta = page
      .locator('li')
      .filter({ hasText: 'Carla Souza' })
      .filter({ hasText: 'R$ 120,00' })
      .filter({ hasText: 'Em aberto' })
      .first()
    await itemAberta.getByRole('button', { name: 'Pago' }).click()
    await itemAberta.getByLabel('Valor recebido (R$)').fill('50,00')
    await itemAberta.getByRole('button', { name: 'Confirmar' }).click()

    await expect.poll(async () => {
      const linhas = await servidor.banco.db
        .select({ situacao: cobrancas.situacao })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoA)))
      return linhas[0]?.situacao
    }).toBe('parcial')
    await expect(page.getByText('Parcial · faltam R$ 70,00')).toBeVisible()

    // 3. Baixa cheia em 2 toques no saldo restante da cobrança parcial de R$ 162,00 (faltam R$ 62,00) -> "Pago".
    const itemParcial = page
      .locator('li')
      .filter({ hasText: 'Carla Souza' })
      .filter({ hasText: 'Parcial · faltam R$ 62,00' })
      .first()
    await itemParcial.getByRole('button', { name: 'Pago' }).click()
    await itemParcial.getByRole('button', { name: 'Confirmar' }).click()

    await expect.poll(async () => {
      const linhas = await servidor.banco.db
        .select({ situacao: cobrancas.situacao })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, DEMO_IDS.cobrancaParcialA)))
      return linhas[0]?.situacao
    }).toBe('paga')

    // 4. Desfazer o pagamento parcial registrado hoje na cobrança de R$ 120,00 -> volta para "Em aberto".
    const itemParcialHoje = page
      .locator('li')
      .filter({ hasText: 'Parcial · faltam R$ 70,00' })
      .first()
    await itemParcialHoje.getByRole('button', { name: 'Desfazer' }).click()
    await itemParcialHoje.getByRole('button', { name: 'Confirmar desfazer' }).click()

    await expect.poll(async () => {
      const linhas = await servidor.banco.db
        .select({ situacao: cobrancas.situacao })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoA)))
      return linhas[0]?.situacao
    }).toBe('aberta')

    const recsDesfeitos = await servidor.banco.db
      .select({ desfeitoEm: recebimentos.desfeitoEm })
      .from(recebimentos)
      .where(
        and(
          eq(recebimentos.espacoId, DEMO_IDS.espacoA),
          eq(recebimentos.cobrancaId, DEMO_IDS.cobrancaAtrasoA),
        ),
      )
    expect(recsDesfeitos).toHaveLength(1)
    expect(recsDesfeitos[0]!.desfeitoEm).not.toBeNull()

    // 5. Filtros Em aberto e Pagos funcionam.
    const esperadasPagas = 2 + (depoisMesAtual ? 1 : 0)
    const esperadasEmAberto = 1 + (antesMesAtual ? 1 : 0) + (depoisMesAtual ? 1 : 0)
    await page.getByRole('button', { name: /^Pagos \(/ }).click()
    await expect(page.locator('li')).toHaveCount(esperadasPagas)
    await expect(page.getByText('Em aberto', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /^Em aberto \(/ }).click()
    await expect(page.locator('li')).toHaveCount(esperadasEmAberto)
    await expect(page.getByText('Clara Exemplo')).toHaveCount(0)
    await expect(page.getByText('Em aberto', { exact: true })).toHaveCount(esperadasEmAberto)

    // 6. CA5: Professor Rodolfo (equipeA) não vê o menu Mensalidades e recebe 403 na rota da API.
    const paginaEquipe = await context.newPage()
    await paginaEquipe.setViewportSize({ width: 375, height: 812 })
    // Limpa cookies do dono antes de autenticar a equipe numa nova aba isolada.
    await context.clearCookies()
    await entrarComo(paginaEquipe, servidor, DEMO_EMAILS.equipeA)
    await expect(paginaEquipe.getByRole('link', { name: 'Mensalidades' })).toHaveCount(0)

    const statusApiEquipe = await paginaEquipe.evaluate(async () => {
      const res = await fetch('/api/cobrancas', { credentials: 'same-origin' })
      return res.status
    })
    expect(statusApiEquipe).toBe(403)
  } finally {
    await servidor.fechar()
  }
})
