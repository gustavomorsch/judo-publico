import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { ofertas, precosOferta } from '../src/blocos/dinheiro/index.ts'
import { deslocarDataIso } from '../src/lib/agenda.ts'
import { formatarDataIsoBr } from '../src/lib/dinheiro.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din3-ofertas-123456'

const TIPOS_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

function hojeSaoPauloIso(): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const ano = partes.find((p) => p.type === 'year')!.value
  const mes = partes.find((p) => p.type === 'month')!.value
  const dia = partes.find((p) => p.type === 'day')!.value
  return `${ano}-${mes}-${dia}`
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

async function subirServidorOfertasE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_ofertas' }), { status: 200 })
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
        res.setHeader('set-cookie', cookies)
      }
      res.writeHead(resposta.status)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir servidor local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function autenticarNaTela(page: Page, email: string) {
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

  return { banco, baseUrl, autenticarNaTela, fechar }
}

test('DIN.3 (375px): dono abre Planos, cria "Anual Colégio X", programa reajuste, edita, desativa e mantém zero overflow mesmo em fonte 200%', async ({
  page,
}) => {
  const ambiente = await subirServidorOfertasE2e()
  try {
    const hojeIso = hojeSaoPauloIso()
    const dataReajusteIso = deslocarDataIso(hojeIso, 90)
    const dataReajusteBr = formatarDataIsoBr(dataReajusteIso)

    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Abrir "Planos" pelo menu (dicionário).
    await page.getByRole('link', { name: 'Planos', exact: true }).click()
    await expect(page).toHaveURL(/\/ofertas$/)
    await expect(page.getByRole('heading', { name: 'Planos', exact: true })).toBeVisible()

    // CA1: plano do seed aparece com tipo e preço vigente.
    await expect(page.getByText('Mensal Sede · R$ 180,00 por mês')).toBeVisible()
    await expect(page.getByText('Pacote 10 aulas · R$ 320,00')).toBeVisible()
    await expect(page.getByText('Taxa de exame · R$ 120,00')).toBeVisible()
    await expect(page.getByRole('button', { name: /Excluir/i })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA4 (parte 1): criar "Anual Colégio X" com valor "180,50" -> 18050 centavos no banco.
    await page.getByRole('button', { name: 'Novo plano' }).click()
    await page.getByLabel('Nome').fill('Anual Colégio X')
    await page.getByLabel('Periodicidade').selectOption('anual')
    await page.getByLabel('Valor (R$)').fill('180,50')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.getByRole('button', { name: 'Salvar plano' }).click()
    await expect(page.getByRole('status')).toHaveText('Plano "Anual Colégio X" criado.')
    await expect(page.getByText('Anual Colégio X · R$ 180,50 por ano')).toBeVisible()

    await expect
      .poll(
        async () => {
          const [criada] = await ambiente.banco.db
            .select()
            .from(ofertas)
            .where(eq(ofertas.nome, 'Anual Colégio X'))
          if (!criada) return null
          const [preco] = await ambiente.banco.db
            .select()
            .from(precosOferta)
            .where(eq(precosOferta.ofertaId, criada.id))
          return preco?.valorCentavos ?? null
        },
        { timeout: 5_000 },
      )
      .toBe(18_050)

    // CA2 + CA4 (parte 2): programar reajuste com "200" (20000 centavos) na data futura calculada.
    await page.getByRole('button', { name: 'Reajustar Anual Colégio X' }).click()
    await page.getByLabel('Novo valor (R$)').fill('200')
    await page.getByLabel('Vale a partir de').fill(dataReajusteIso)
    await page.getByRole('button', { name: 'Salvar reajuste' }).click()
    await expect(page.getByText(`Passa a R$ 200,00 em ${dataReajusteBr}`)).toBeVisible()

    // Erro de data repetida vindo do servidor (409).
    await page.getByRole('button', { name: 'Reajustar Anual Colégio X' }).click()
    await page.getByLabel('Novo valor (R$)').fill('210')
    await page.getByLabel('Vale a partir de').fill(dataReajusteIso)
    await page.getByRole('button', { name: 'Salvar reajuste' }).click()
    await expect(page.getByText('Já existe um preço cadastrado para esta data.')).toBeVisible()
    await page.getByRole('button', { name: 'Cancelar' }).click()

    // Recarregar e conferir persistência do reajuste.
    await page.reload()
    await expect(page.getByText('Anual Colégio X · R$ 180,50 por ano')).toBeVisible()
    await expect(page.getByText(`Passa a R$ 200,00 em ${dataReajusteBr}`)).toBeVisible()

    // Editar nome com pior caso (120 caracteres sem espaço) e desativar/reativar.
    const nomeLongo = 'AnualColegioXSemEspacosParaValidarQuebraDeLinhaEmCelularDe375PxSemRolagem'.padEnd(
      120,
      'A',
    )
    await page.getByRole('button', { name: 'Editar Anual Colégio X' }).click()
    await page.getByLabel('Nome').fill(nomeLongo)
    await page.getByRole('button', { name: 'Salvar alterações' }).click()
    await expect(page.getByRole('status')).toHaveText(`Plano "${nomeLongo}" atualizado.`)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA3: desativar e reativar (sem botão Excluir).
    await page.getByRole('button', { name: `Desativar ${nomeLongo}` }).click()
    await expect(page.getByRole('status')).toHaveText(`Plano "${nomeLongo}" desativado.`)
    await expect(page.getByText('Desativado', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: `Reativar ${nomeLongo}` }).click()
    await expect(page.getByRole('status')).toHaveText(`Plano "${nomeLongo}" reativado.`)
    await expect(page.getByRole('button', { name: /Excluir/i })).toHaveCount(0)

    // Fonte 200% no celular: zero overflow horizontal.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('DIN.3 (375px): Rodolfo (papel equipe) não vê Planos no menu, não abre /ofertas e recebe 403 nas APIs', async ({
  page,
}) => {
  const ambiente = await subirServidorOfertasE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Planos', exact: true })).toHaveCount(0)

    const ofertaIdSeed = DEMO_IDS.ofertaMensalSedeA
    const dataFutura = deslocarDataIso(hojeSaoPauloIso(), 120)

    const statusApi = await page.evaluate(
      async ({ id, valeDesde }) => {
        const getResp = await fetch('/api/ofertas', { credentials: 'same-origin' })
        const postResp = await fetch('/api/ofertas', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nome: 'Bloqueado',
            tipo: 'avulsa',
            valorCentavos: 10_000,
          }),
        })
        const patchResp = await fetch(`/api/ofertas/${id}`, {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nome: 'Alterado' }),
        })
        const precoResp = await fetch(`/api/ofertas/${id}/precos`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ valorCentavos: 22_000, valeDesde }),
        })
        return {
          get: getResp.status,
          post: postResp.status,
          patch: patchResp.status,
          preco: precoResp.status,
        }
      },
      { id: ofertaIdSeed, valeDesde: dataFutura },
    )
    expect(statusApi).toEqual({ get: 403, post: 403, patch: 403, preco: 403 })

    await page.goto(`${ambiente.baseUrl}/ofertas`)
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
  } finally {
    await ambiente.fechar()
  }
})
