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
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din11-ferias-pausas'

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

function calcularMesFuturoIso(mesesAFrente: number): { inicio: string; fim: string; inicioBr: string; fimBr: string } {
  const agora = new Date()
  const ano = agora.getUTCFullYear()
  const mes = agora.getUTCMonth() + mesesAFrente
  const inicioDate = new Date(Date.UTC(ano, mes, 1))
  const fimDate = new Date(Date.UTC(ano, mes + 1, 0))
  const fmt = (d: Date) =>
    `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
  const fmtBr = (d: Date) =>
    `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCFullYear()).padStart(4, '0')}`
  return {
    inicio: fmt(inicioDate),
    fim: fmt(fimDate),
    inicioBr: fmtBr(inicioDate),
    fimBr: fmtBr(fimDate),
  }
}

async function subirServidorFeriasPausasE2e() {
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
      return new Response(JSON.stringify({ id: 'e2e_ferias_pausas' }), { status: 200 })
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
  ambiente: Awaited<ReturnType<typeof subirServidorFeriasPausasE2e>>,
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

test('dono cria regra de férias, pausa plano na ficha, confere ambas em Configurações > Férias e pausas e equipe não tem acesso', async ({
  page,
  browser,
}) => {
  const ambiente = await subirServidorFeriasPausasE2e()
  const mesRegra = calcularMesFuturoIso(15)
  const mesPausa = calcularMesFuturoIso(14)

  try {
    // 1. Dono acessa Configurações > Férias e pausas e cria nova regra de férias.
    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)
    await page.getByRole('link', { name: 'Configurações > Férias e pausas' }).click()
    await expect(page).toHaveURL(/\/configuracoes\/ferias-e-pausas$/)
    await expect(page.getByRole('heading', { name: 'Férias e pausas' })).toBeVisible()
    await expect(page.getByText('Férias de julho')).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    await page.getByRole('button', { name: 'Nova regra' }).click()
    await page.getByLabel('Nome').fill('Recesso especial de outono')
    await page.getByLabel('Início').fill(mesRegra.inicio)
    await page.getByLabel('Fim').fill(mesRegra.fim)
    await page.getByLabel('Tipo de regra').selectOption('desconto')
    await page.getByLabel('Percentual de desconto (%)').fill('50')
    await page.getByRole('button', { name: 'Salvar regra' }).click()

    await expect(page.getByText('Regra "Recesso especial de outono" criada.')).toBeVisible()
    await expect(page.getByText('Recesso especial de outono', { exact: true })).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // 2. Dono abre ficha do Gabriel (filhoA1), pausa o plano por lesão e vê a pausa na ficha.
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('button', { name: 'Pausar plano' })).toBeVisible()
    await page.getByRole('button', { name: 'Pausar plano' }).click()
    await page.getByLabel('Início da pausa').fill(mesPausa.inicio)
    await page.getByLabel('Fim da pausa').fill(mesPausa.fim)
    await page.getByLabel('Motivo (opcional)').selectOption('lesao')
    await page.getByRole('button', { name: 'Confirmar pausa' }).click()

    await expect(
      page.getByText(`Pausa programada: ${mesPausa.inicioBr} a ${mesPausa.fimBr}`),
    ).toBeVisible()
    await expect(page.getByText('Motivo: Lesão')).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // 3. Volta para Configurações > Férias e pausas e vê a regra criada e a pausa do Gabriel juntas.
    await page.goto(`${ambiente.baseUrl}/configuracoes/ferias-e-pausas`)
    await expect(page.getByText('Recesso especial de outono', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Gabriel Exemplo' })).toBeVisible()
    await expect(page.getByText(`${mesPausa.inicioBr} a ${mesPausa.fimBr}`)).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // 4. Equipe não vê o link no menu e é bloqueada na tela.
    const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const paginaEquipe = await contextoEquipe.newPage()
    try {
      await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)
      await expect(
        paginaEquipe.getByRole('link', { name: 'Configurações > Férias e pausas' }),
      ).toHaveCount(0)

      await paginaEquipe.goto(`${ambiente.baseUrl}/configuracoes/ferias-e-pausas`)
      await expect(
        paginaEquipe.getByRole('heading', { name: 'Você não tem acesso a esta tela' }),
      ).toBeVisible()
      await conferirSemRolagemHorizontal(paginaEquipe)
    } finally {
      await contextoEquipe.close()
    }
  } finally {
    await ambiente.fechar()
  }
})
