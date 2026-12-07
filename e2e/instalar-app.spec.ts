import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { eventos } from '../src/blocos/nucleo/index.ts'
import { TIPO_EVENTO_APP_INSTALADO } from '../src/lib/implantacao.ts'
import {
  MENSAGEM_APP_JA_INSTALADO,
  MENSAGEM_IOS_OUTRO_NAVEGADOR,
  TITULO_CARTAO_INSTALAR_APP,
} from '../src/lib/instalar-app.ts'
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
const SEGREDO_E2E = 'x'.repeat(40)
const AGORA_FIXO = new Date('2026-11-28T15:00:00.000Z')

const UA_ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
const UA_IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const UA_IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.108 Mobile/15E148 Safari/604.1'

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

async function subirServidorInstalarE2e() {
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
    agora: () => AGORA_FIXO,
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
      return new Response(JSON.stringify({ id: 'email_e2e_nuc16' }), { status: 200 })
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
      headers.set('CF-Connecting-IP', '198.51.100.71')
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
        if (chave.toLowerCase() !== 'set-cookie') cabecalhosSaida[chave] = valor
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
    banco,
    urlBase,
    entrarComCodigo,
    async fechar() {
      await Promise.all(tarefas.splice(0))
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

async function verificarSemEstouro375e200(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = ''
  })
}

test('NUC.16 (375px + fonte 200%): Android prompt, Safari iOS 3 passos com SVGs, Chrome iOS aviso, standalone grava evento e cartão some do Hoje', async ({
  browser,
}) => {
  const srv = await subirServidorInstalarE2e()
  const ctxAndroid = await browser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_ANDROID_CHROME,
  })
  const ctxSafari = await browser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_IPHONE_SAFARI,
  })
  const ctxChromeIos = await browser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_IPHONE_CHROME,
  })
  const ctxRahz = await browser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_ANDROID_CHROME,
  })

  try {
    // CA1 + CA4 (parte 1): equipeA no Android vê o cartão no Hoje, abre /instalar, dispara beforeinstallprompt e vê o botão "Instalar".
    const pageAndroid = await ctxAndroid.newPage()
    await srv.entrarComCodigo(pageAndroid, DEMO_EMAILS.equipeA)
    await expect(pageAndroid.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageAndroid.getByRole('heading', { name: TITULO_CARTAO_INSTALAR_APP })).toBeVisible()

    // /instalar não aparece no menu "Funções do espaço".
    const navFuncoes = pageAndroid.getByRole('navigation', { name: 'Funções do espaço' })
    await expect(navFuncoes.getByRole('link', { name: 'Instalar o app' })).toHaveCount(0)

    await pageAndroid.getByRole('link', { name: 'Instalar o app' }).click()
    await expect(pageAndroid).toHaveURL(/\/instalar$/)
    await expect(pageAndroid.getByRole('heading', { name: 'Instalar o app', exact: true })).toBeVisible()

    // Simula o evento beforeinstallprompt do Chrome Android.
    await pageAndroid.evaluate(() => {
      const evento = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
      }
      ;(window as unknown as { __promptChamado?: number }).__promptChamado = 0
      evento.prompt = async () => {
        ;(window as unknown as { __promptChamado: number }).__promptChamado += 1
      }
      evento.userChoice = Promise.resolve({ outcome: 'accepted' })
      window.dispatchEvent(evento)
    })

    const botaoInstalar = pageAndroid.getByRole('button', { name: 'Instalar' })
    await expect(botaoInstalar).toBeVisible()
    const caixaBotao = await botaoInstalar.boundingBox()
    expect(caixaBotao?.height ?? 0).toBeGreaterThanOrEqual(44)
    await verificarSemEstouro375e200(pageAndroid)

    await botaoInstalar.click()
    await expect(pageAndroid.getByText('Instalação iniciada')).toBeVisible()
    expect(
      await pageAndroid.evaluate(() => (window as unknown as { __promptChamado: number }).__promptChamado),
    ).toBe(1)

    // Manifesto PWA confirma abertura em tela cheia (standalone).
    const manifesto = (await (await pageAndroid.request.get(`${srv.urlBase}/manifest.webmanifest`)).json()) as {
      display: string
      start_url: string
    }
    expect(manifesto.display).toBe('standalone')
    expect(manifesto.start_url).toBe('/hoje')

    // CA4 (parte 2): aberto pelo ícone (display-mode: standalone), grava nucleo.app_instalado e o cartão some do Hoje.
    await ctxAndroid.addInitScript(() => {
      const original = window.matchMedia.bind(window)
      window.matchMedia = (consulta: string) => {
        if (consulta === '(display-mode: standalone)') {
          return {
            matches: true,
            media: consulta,
            onchange: null,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            addListener: () => undefined,
            removeListener: () => undefined,
            dispatchEvent: () => false,
          } as MediaQueryList
        }
        return original(consulta)
      }
    })
    // EQP.2: o estado vazio pressupõe ausência de alocações vigentes.
    await srv.banco.db.execute(sql`update public.alocacoes set fim_em=(now() at time zone 'America/Sao_Paulo')::date where espaco_id=${DEMO_IDS.espacoA}::uuid`)
    const pageStandalone = await ctxAndroid.newPage()
    await pageStandalone.goto(`${srv.urlBase}/hoje`)

    await expect(pageStandalone.getByText('Nada marcado para hoje')).toBeVisible()
    await expect(pageStandalone.getByRole('heading', { name: TITULO_CARTAO_INSTALAR_APP })).toHaveCount(0)

    await expect
      .poll(async () => {
        const linhas = await srv.banco.db
          .select()
          .from(eventos)
          .where(
            sql`${eventos.espacoId} = ${DEMO_IDS.espacoA}::uuid
              and ${eventos.tipo} = ${TIPO_EVENTO_APP_INSTALADO}
              and ${eventos.alvoId} = ${DEMO_IDS.equipeA}::uuid`,
          )
        return linhas.length
      })
      .toBe(1)

    await pageStandalone.goto(`${srv.urlBase}/instalar`)
    await expect(pageStandalone.getByText(MENSAGEM_APP_JA_INSTALADO)).toBeVisible()
    await verificarSemEstouro375e200(pageStandalone)

    // CA2: Safari do iPhone mostra os 3 passos e as ilustrações de Compartilhar e "Adicionar à Tela de Início".
    const pageSafari = await ctxSafari.newPage()
    await srv.entrarComCodigo(pageSafari, DEMO_EMAILS.donoA)
    await pageSafari.goto(`${srv.urlBase}/instalar`)
    await expect(pageSafari.getByText('Siga estes 3 passos no Safari')).toBeVisible()
    await expect(pageSafari.getByText(/Toque em Compartilhar/i)).toBeVisible()
    await expect(pageSafari.getByText(/Role a lista e toque em "Adicionar à Tela de Início"/)).toBeVisible()
    await expect(pageSafari.getByRole('img')).toHaveCount(3)
    await expect(pageSafari.getByRole('img', { name: /Compartilhar/i })).toBeVisible()
    await expect(pageSafari.getByRole('img', { name: /Adicionar à Tela de Início/i })).toBeVisible()
    await verificarSemEstouro375e200(pageSafari)

    // CA3: Chrome do iPhone mostra "Abra este endereço no Safari para instalar" e botão "Copiar endereço".
    const pageChromeIos = await ctxChromeIos.newPage()
    await srv.entrarComCodigo(pageChromeIos, DEMO_EMAILS.donoA)
    await pageChromeIos.goto(`${srv.urlBase}/instalar`)
    await expect(pageChromeIos.getByText(MENSAGEM_IOS_OUTRO_NAVEGADOR)).toBeVisible()
    await expect(pageChromeIos.getByRole('button', { name: 'Copiar endereço' })).toBeVisible()
    await verificarSemEstouro375e200(pageChromeIos)

    // Rahz nunca vê o cartão de instalação no Hoje.
    const pageRahz = await ctxRahz.newPage()
    await srv.entrarComCodigo(pageRahz, DEMO_EMAILS.membroAmbos)
    await expect(pageRahz).toHaveURL(/\/espacos$/)
    await pageRahz.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(pageRahz.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageRahz.getByRole('heading', { name: TITULO_CARTAO_INSTALAR_APP })).toHaveCount(0)
  } finally {
    await ctxAndroid.close()
    await ctxSafari.close()
    await ctxChromeIos.close()
    await ctxRahz.close()
    await srv.fechar()
  }
})
