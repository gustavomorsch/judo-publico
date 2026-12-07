import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import {
  acordos,
  cobrancaItens,
  cobrancas,
  obterDiaIsoNoFuso,
  somarDiasIso,
  subtrairDiasIso,
} from '../src/blocos/dinheiro/index.ts'
import { formatarDataIsoBr } from '../src/lib/dinheiro.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din9-atrasos-123456'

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

async function subirServidorAtrasosE2e() {
  const banco: BancoTeste = await prepararBanco()
  const agora = new Date()
  const hojeSp = obterDiaIsoNoFuso(agora, 'America/Sao_Paulo')
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora })

  // Cria uma cobrança vencida há 5 dias para Clara Exemplo (maeA), garantindo em qualquer dia do ano
  // ao menos dois responsáveis em atraso em ordem determinística: Marina Exemplo (>=12 dias, R$ 324,00)
  // antes de Clara Exemplo (5 dias, R$ 180,00, dependente Gabriel Exemplo).
  const cobrancaMaeAtrasoId = gerarId()
  const vencimentoMaeOriginal = subtrairDiasIso(hojeSp, 5)
  const competenciaMae = `${vencimentoMaeOriginal.slice(0, 7)}-01`
  await banco.db.transaction(async (tx) => {
    await tx.insert(cobrancas).values({
      id: cobrancaMaeAtrasoId,
      espacoId: DEMO_IDS.espacoA,
      pagadorId: DEMO_IDS.maeA,
      vencimento: vencimentoMaeOriginal,
      valorTotalCentavos: 18000,
      situacao: 'aberta',
      estadoProvedor: null,
      idExterno: null,
      linkPagamento: null,
      motivoCancelamento: null,
    })
    await tx.insert(cobrancaItens).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: cobrancaMaeAtrasoId,
      assinaturaId: null,
      tipo: 'regular',
      descricao: 'Mensal Sede em atraso',
      competencia: competenciaMae,
      motivoAjuste: null,
      valorCentavos: 18000,
    })
  })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_din9',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agora,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_atrasos' }), { status: 200 })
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
    hojeSp,
    cobrancaMaeAtrasoId,
    vencimentoMaeOriginal,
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
  servidor: Awaited<ReturnType<typeof subirServidorAtrasosE2e>>,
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

test('DIN.9 em 375 px: lista ordenada, nova data com histórico, parcelamento de R$ 324,00 em 2x de R$ 162,00 e equipe bloqueada', async ({
  page,
  context,
}) => {
  const servidor = await subirServidorAtrasosE2e()
  try {
    // 1. Dono navega de /cobrancas para /cobrancas/atrasos.
    await entrarComo(page, servidor, DEMO_EMAILS.donoA)
    await page.getByRole('link', { name: 'Mensalidades' }).click()
    await expect(page).toHaveURL(/\/cobrancas$/)
    await page.getByRole('link', { name: 'Ver atrasos' }).click()
    await expect(page).toHaveURL(/\/cobrancas\/atrasos$/)
    await expect(page.getByRole('heading', { name: 'Atrasos e acordos' })).toBeVisible()

    // Sem rolagem horizontal em 375 px.
    const temRolagem = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(temRolagem).toBe(false)

    // CA1: lista ordenada do maior atraso para o menor (Marina Exemplo >= 12 dias antes de Clara Exemplo 5 dias).
    const lista = page.getByRole('list', { name: 'Responsáveis em atraso' })
    const linhas = lista.locator('> li')
    await expect(linhas.first()).toContainText('Marina Exemplo')
    await expect(linhas.first()).toContainText('R$ 324,00')

    const textosOrdem = await linhas.allTextContents()
    const idxMarina = textosOrdem.findIndex((t) => t.includes('Marina Exemplo'))
    const idxClara = textosOrdem.findIndex((t) => t.includes('Clara Exemplo'))
    expect(idxMarina).toBe(0)
    expect(idxClara).toBeGreaterThan(idxMarina)

    // CA2: Acordo de nova data para Clara Exemplo (hoje + 10 dias) e conferência do histórico.
    const dataNovaMae = somarDiasIso(servidor.hojeSp, 10)
    const cardClara = linhas.filter({ hasText: 'Clara Exemplo' }).first()
    await cardClara.getByRole('button', { name: /Abrir detalhes e acordos/ }).click()
    await cardClara.getByRole('button', { name: 'Nova data' }).click()
    await cardClara.getByLabel('Nova data de vencimento').fill(dataNovaMae)
    await cardClara.getByRole('button', { name: 'Confirmar nova data' }).click()

    await expect.poll(async () => {
      const res = await servidor.banco.db
        .select({ vencimento: cobrancas.vencimento })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, servidor.cobrancaMaeAtrasoId)))
      return res[0]?.vencimento
    }).toBe(dataNovaMae)

    const painelHistorico = page.getByLabel('Histórico de acordos da cobrança')
    await expect(painelHistorico).toContainText(
      `Vencimento original: ${formatarDataIsoBr(servidor.vencimentoMaeOriginal)}`,
    )
    await expect(painelHistorico).toContainText(`Novo vencimento: ${formatarDataIsoBr(dataNovaMae)}`)
    await painelHistorico.getByRole('button', { name: 'Fechar histórico' }).click()

    // CA3: Parcelamento de R$ 324,00 em 2 vezes (R$ 162,00 cada) na cobrança de Marina Exemplo.
    const dataParcela1 = somarDiasIso(servidor.hojeSp, 15)
    const dataParcela2 = somarDiasIso(servidor.hojeSp, 45)
    const cardMarina = linhas.filter({ hasText: 'Marina Exemplo' }).first()
    await cardMarina.getByRole('button', { name: /Abrir detalhes e acordos/ }).click()
    await cardMarina.getByRole('button', { name: 'Parcelar' }).click()
    await expect(cardMarina.getByLabel('Data da parcela 1 (R$ 162,00)')).toBeVisible()
    await expect(cardMarina.getByLabel('Data da parcela 2 (R$ 162,00)')).toBeVisible()
    await cardMarina.getByLabel('Data da parcela 1 (R$ 162,00)').fill(dataParcela1)
    await cardMarina.getByLabel('Data da parcela 2 (R$ 162,00)').fill(dataParcela2)
    await cardMarina.getByRole('button', { name: 'Confirmar parcelamento' }).click()

    await expect.poll(async () => {
      const res = await servidor.banco.db
        .select({ situacao: cobrancas.situacao, motivo: cobrancas.motivoCancelamento })
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoAntigoA)))
      return res[0]
    }).toEqual({ situacao: 'cancelada', motivo: 'acordo' })

    // Confere no histórico da tela a cobrança cancelada por acordo e as duas parcelas de R$ 162,00.
    await expect(painelHistorico).toContainText('Substituída por acordo')
    await expect(painelHistorico).toContainText(`R$ 162,00 · vence em ${formatarDataIsoBr(dataParcela1)}`)
    await expect(painelHistorico).toContainText(`R$ 162,00 · vence em ${formatarDataIsoBr(dataParcela2)}`)

    // Confere no banco que o acordo de parcelamento foi gravado.
    const acordosMarina = await servidor.banco.db
      .select({ tipo: acordos.tipo })
      .from(acordos)
      .where(and(eq(acordos.espacoId, DEMO_IDS.espacoA), eq(acordos.cobrancaId, DEMO_IDS.cobrancaAtrasoAntigoA)))
    expect(acordosMarina.map((a) => a.tipo)).toContain('parcelamento')

    // Sem rolagem horizontal após abrir o histórico em 375 px.
    const temRolagemFinal = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(temRolagemFinal).toBe(false)

    // CA5: Equipe (Rodolfo) recebe 403 nas rotas da API e não acessa /cobrancas/atrasos.
    const paginaEquipe = await context.newPage()
    await paginaEquipe.setViewportSize({ width: 375, height: 812 })
    await context.clearCookies()
    await entrarComo(paginaEquipe, servidor, DEMO_EMAILS.equipeA)

    const statusEquipe = await paginaEquipe.evaluate(async (cobrancaId) => {
      const r1 = await fetch('/api/cobrancas/atrasos', { credentials: 'same-origin' })
      const r2 = await fetch(`/api/cobrancas/${cobrancaId}/acordos`, { credentials: 'same-origin' })
      const r3 = await fetch(`/api/cobrancas/${cobrancaId}/acordos`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'nova_data', vencimentoNovo: '2099-01-10' }),
      })
      return [r1.status, r2.status, r3.status]
    }, DEMO_IDS.cobrancaAtrasoA)
    expect(statusEquipe).toEqual([403, 403, 403])

    await paginaEquipe.goto(`${servidor.baseUrl}/cobrancas/atrasos`)
    await expect(paginaEquipe.getByRole('heading', { name: 'Atrasos e acordos' })).toHaveCount(0)
  } finally {
    await servidor.fechar()
  }
})
