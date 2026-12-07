import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { cobrancaItens, cobrancas } from '../src/blocos/dinheiro/index.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din10-avulsa-123456'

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

async function subirServidorAvulsaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_avulsa',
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
      return new Response(JSON.stringify({ id: 'e2e_avulsa' }), { status: 200 })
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
  servidor: Awaited<ReturnType<typeof subirServidorAvulsaE2e>>,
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

test('DIN.10 em 375 px: dono escolhe oferta "Taxa de exame", cria "Judogi" pela ficha, vê marca "Avulsa" em Mensalidades e dá baixa; equipe sem botão e 403', async ({
  page,
  context,
}) => {
  const servidor = await subirServidorAvulsaE2e()
  try {
    // 1. Dono entra e abre a ficha da aluna Ana Souza (responsável financeira: Carla Souza).
    await entrarComo(page, servidor, DEMO_EMAILS.donoA)
    await page.goto(`${servidor.baseUrl}/clientes/${DEMO_IDS.anaA}`)
    await expect(page.getByRole('heading', { name: 'Ana Souza' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plano e pagamento' })).toBeVisible()

    // 2. Abre "Nova cobrança avulsa" na ficha: responsável financeira Carla Souza já vem selecionada.
    await page.getByRole('button', { name: 'Nova cobrança avulsa' }).click()
    await expect(page.getByLabel('Pagador')).toHaveValue(DEMO_IDS.carlaA)

    // Sem rolagem horizontal em 375 px com o formulário aberto na ficha.
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)

    // 3. CA2: escolhe a oferta avulsa "Taxa de exame" e confere descrição e valor vigente preenchidos.
    await page.getByLabel('Oferta avulsa (opcional)').selectOption(DEMO_IDS.ofertaAvulsaA)
    await expect(page.getByLabel('Descrição')).toHaveValue('Taxa de exame')
    await expect(page.getByLabel('Valor (R$)')).toHaveValue('120,00')

    // 4. CA1: limpa a seleção de oferta e cria a cobrança avulsa "Judogi" de R$ 120,00 para Carla.
    await page.getByLabel('Oferta avulsa (opcional)').selectOption('')
    await page.getByLabel('Descrição').fill('Judogi')
    await page.getByLabel('Valor (R$)').fill('120,00')
    await page.getByRole('button', { name: 'Criar cobrança avulsa' }).click()
    await expect(page.getByText('Cobrança avulsa criada.')).toBeVisible()

    // Confirma no banco que o item foi gravado como tipo 'avulsa' sem assinatura nem competência.
    const itensJudogi = await servidor.banco.db
      .select({
        cobrancaId: cobrancaItens.cobrancaId,
        tipo: cobrancaItens.tipo,
        valorCentavos: cobrancaItens.valorCentavos,
        assinaturaId: cobrancaItens.assinaturaId,
        competencia: cobrancaItens.competencia,
      })
      .from(cobrancaItens)
      .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancas.pagadorId, DEMO_IDS.carlaA),
          eq(cobrancaItens.descricao, 'Judogi'),
        ),
      )
    expect(itensJudogi).toHaveLength(1)
    expect(itensJudogi[0]).toMatchObject({
      tipo: 'avulsa',
      valorCentavos: 12_000,
      assinaturaId: null,
      competencia: null,
    })
    const cobrancaJudogiId = itensJudogi[0]!.cobrancaId

    // 5. Abre Mensalidades, encontra "Judogi" com a marca "Avulsa" e dá baixa (CA3).
    await page.getByRole('link', { name: 'Mensalidades' }).click()
    await expect(page).toHaveURL(/\/cobrancas/)
    await expect(page.getByRole('heading', { name: 'Mensalidades' })).toBeVisible()

    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)

    const itemJudogi = page
      .locator('li')
      .filter({ hasText: 'Carla Souza' })
      .filter({ hasText: 'Judogi' })
      .filter({ hasText: 'Avulsa' })
      .filter({ hasText: 'R$ 120,00' })
      .first()
    await expect(itemJudogi).toBeVisible()

    await itemJudogi.getByRole('button', { name: 'Pago' }).click()
    await itemJudogi.getByRole('button', { name: 'Confirmar' }).click()

    await expect.poll(async () => {
      const linhas = await servidor.banco.db
        .select({ situacao: cobrancas.situacao })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, cobrancaJudogiId)))
      return linhas[0]?.situacao
    }).toBe('paga')

    // 6. Equipe (professor Rodolfo) não vê o botão na ficha e recebe 403 em POST /api/cobrancas/avulsas.
    const paginaEquipe = await context.newPage()
    await paginaEquipe.setViewportSize({ width: 375, height: 812 })
    await context.clearCookies()
    await entrarComo(paginaEquipe, servidor, DEMO_EMAILS.equipeA)

    await paginaEquipe.goto(`${servidor.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(paginaEquipe.getByRole('heading', { name: 'Gabriel Exemplo' })).toBeVisible()
    await expect(paginaEquipe.getByRole('button', { name: 'Nova cobrança avulsa' })).toHaveCount(0)

    const hojeIso = new Date().toISOString().slice(0, 10)
    const statusApiEquipe = await paginaEquipe.evaluate(
      async ({ pagadorId, vencimento }) => {
        const res = await fetch('/api/cobrancas/avulsas', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pagadorId,
            descricao: 'Judogi',
            valorCentavos: 12000,
            vencimento,
          }),
        })
        return res.status
      },
      { pagadorId: DEMO_IDS.carlaA, vencimento: hojeIso },
    )
    expect(statusApiEquipe).toBe(403)
  } finally {
    await servidor.fechar()
  }
})
