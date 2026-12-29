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

async function subirServidorEnvioAssistidoE2e(agora = new Date('2026-12-23T15:00:00Z')) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: () => agora,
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
      return new Response(JSON.stringify({ id: 'e2e_com2' }), { status: 200 })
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
      resposta.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'set-cookie') cabecalhos[k] = v
      })
      const cookies = resposta.headers.getSetCookie?.() ?? []
      if (cookies.length > 0) cabecalhos['set-cookie'] = cookies
      res.writeHead(resposta.status, cabecalhos)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', () => ok()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao obter porta do servidor E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  return {
    baseUrl,
    codigosEnviados,
    aguardarEmails: () => Promise.allSettled(tarefas),
    fechar: async () => {
      await new Promise<void>((ok) => servidor.close(() => ok()))
      await banco.fechar()
    },
  }
}

async function entrarComo(
  page: Page,
  ambiente: Awaited<ReturnType<typeof subirServidorEnvioAssistidoE2e>>,
  email: string,
) {
  await page.goto(`${ambiente.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await ambiente.aguardarEmails()
  const codigo = ambiente.codigosEnviados.findLast((item) => item.email === email)?.codigo
  expect(codigo).toMatch(/^\d{6}$/)
  await page.getByLabel('Código de 6 dígitos').fill(codigo!)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await page.waitForURL((url) => url.pathname === '/hoje' || url.pathname === '/espacos')
}

test.describe('COM.2: Envio assistido pelo WhatsApp no celular (375x812)', () => {
  test('prepara 5 mensagens pela rota de demonstração, envia em sequência com Próxima e confere em Enviadas sem rolagem horizontal', async ({
    page,
  }) => {
    const ambiente = await subirServidorEnvioAssistidoE2e()
    try {
      // Impede navegação externa real para wa.me mantendo verificação do link montado.
      await page.context().route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp simulado.' }))
      await entrarComo(page, ambiente, DEMO_EMAILS.donoA)

      await page.goto(`${ambiente.baseUrl}/mensagens`)
      await expect(page.getByRole('heading', { name: 'Mensagens a enviar' })).toBeVisible()

      // Sem rolagem horizontal em 375 px.
      const temRolagem = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      )
      expect(temRolagem).toBe(false)

      // Prepara 5 mensagens de teste pela rota de demonstração.
      await page.getByRole('button', { name: 'Preparar 5 mensagens de teste' }).click()
      await expect(page.getByText('5 mensagens de teste preparadas.')).toBeVisible()

      // A fila agora tem 6 mensagens (1 do seed + 5 da demonstração).
      // Envia todas em sequência clicando em Enviar e depois em Próxima sem voltar à lista.
      for (let i = 0; i < 6; i += 1) {
        const linkEnviar = page.getByRole('link', { name: 'Enviar', exact: true })
        await expect(linkEnviar).toBeVisible()
        const href = await linkEnviar.getAttribute('href')
        expect(href).toBe('#enviar')

        // Impede abrir aba externa real no navegador headless enquanto exercita o clique real.
        await linkEnviar.evaluate((el) => {
          el.addEventListener('click', (e) => e.preventDefault(), { once: true })
        })
        const aberta = page.waitForEvent('popup')
        await linkEnviar.click()
        const janela = await aberta
        await expect(janela).toHaveURL(/^https:\/\/wa\.me\/\d+\?text=.+/)
        await janela.close()
        await expect(page.getByText(/Marcada como enviada\./)).toBeVisible()
        await expect(page.getByRole('button', { name: /Desfazer/ })).toBeVisible()

        if (i === 0) {
          // Exercita Desfazer na primeira mensagem e envia novamente.
          await page.getByRole('button', { name: /Desfazer/ }).click()
          await expect(page.getByText('Envio desfeito. A mensagem voltou para a fila.')).toBeVisible()
          const linkReenviar = page.getByRole('link', { name: 'Enviar', exact: true })
          await linkReenviar.evaluate((el) => {
            el.addEventListener('click', (e) => e.preventDefault(), { once: true })
          })
          const reaberta = page.waitForEvent('popup')
          await linkReenviar.click()
          const janela = await reaberta
          await expect(janela).toHaveURL(/^https:\/\/wa\.me\/\d+\?text=.+/)
          await janela.close()
          await expect(page.getByText(/Marcada como enviada\./)).toBeVisible()
        }

        if (i < 5) {
          await page.getByRole('button', { name: 'Próxima' }).click()
        } else {
          await page.getByRole('button', { name: 'Ver enviadas' }).click()
        }
      }

      // Confere que todas ficaram na aba Enviadas (1 do seed + 6 enviadas = 7).
      await expect(page.getByRole('tab', { name: 'Enviadas (7)' })).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByRole('list', { name: 'Mensagens enviadas' }).getByRole('listitem')).toHaveCount(7)
    } finally {
      await ambiente.fechar()
    }
  })

  test('equipe não tem acesso a /mensagens nem à API de envio assistido', async ({ page }) => {
    const ambiente = await subirServidorEnvioAssistidoE2e()
    try {
      await entrarComo(page, ambiente, DEMO_EMAILS.equipeA)
      await page.goto(`${ambiente.baseUrl}/mensagens`)
      await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
      const statusApi = await page.evaluate(async () => {
        const resp = await fetch('/api/comunicacao/mensagens', { credentials: 'same-origin' })
        return resp.status
      })
      expect(statusApi).toBe(403)
    } finally {
      await ambiente.fechar()
    }
  })
})


test('COM.6: clique no silêncio mantém a mensagem pendente e fecha a aba sem abrir WhatsApp', async ({ page }) => {
  const ambiente = await subirServidorEnvioAssistidoE2e(new Date('2026-12-24T01:00:00Z'))
  const externos: string[] = []
  try {
    await page.context().route('https://wa.me/**', (route) => {
      externos.push(route.request().url())
      return route.fulfill({ body: 'WhatsApp simulado.' })
    })
    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)
    await page.goto(`${ambiente.baseUrl}/mensagens`)
    await page.getByRole('link', { name: 'Enviar', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Horário de silêncio.')
    await expect(page.getByRole('alert')).toContainText('08:00')
    await expect.poll(() => page.context().pages().filter((p) => p !== page).length).toBe(0)
    expect(externos).toEqual([])
    await expect(page.getByRole('button', { name: /Desfazer/ })).toHaveCount(0)
    const resposta = await page.request.get(`${ambiente.baseUrl}/api/comunicacao/mensagens?situacao=preparada`)
    expect(resposta.status()).toBe(200)
    expect((await resposta.json()).mensagens).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: DEMO_IDS.mensagemPreparadaA1, situacao: 'preparada', enviadaEm: null }),
    ]))
  } finally { await ambiente.fechar() }
})

test('COM.7 CA4: no assistido em 375 px para quem saiu, mostra aviso antes do envio, fecha aba sem confirmação e permite confirmar', async ({
  page,
}) => {
  const ambiente = await subirServidorEnvioAssistidoE2e()
  const externos: string[] = []
  try {
    await page.context().route('https://wa.me/**', (route) => {
      externos.push(route.request().url())
      return route.fulfill({ body: 'WhatsApp simulado.' })
    })
    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)

    // Desliga lembretes_pagamento de Carla pela rota real de preferências.
    const putResp = await page.request.put(
      `${ambiente.baseUrl}/api/comunicacao/pessoas/${DEMO_IDS.carlaA}/preferencias`,
      {
        data: { tipo: 'lembretes_pagamento', recebe: false },
      },
    )
    expect(putResp.status()).toBe(200)

    await page.goto(`${ambiente.baseUrl}/mensagens`)
    await expect(page.getByText('Esta pessoa pediu para não receber mensagens.')).toBeVisible()

    // Sem rolagem horizontal em 375 px.
    const temRolagem = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(temRolagem).toBe(false)

    // Sem marcar a confirmação explícita: aba fecha e mensagem continua preparada.
    await page.getByRole('link', { name: 'Enviar', exact: true }).click()
    await expect(
      page.getByRole('alert').filter({
        hasText: 'Esta pessoa pediu para não receber mensagens. Confirme se deseja enviar mesmo assim.',
      }),
    ).toBeVisible()
    await expect.poll(() => page.context().pages().filter((p) => p !== page).length).toBe(0)
    expect(externos).toEqual([])

    // Com confirmação explícita: envia e abre o link simulado do WhatsApp.
    await page.getByRole('checkbox', { name: 'Confirmo que quero enviar esta mensagem mesmo assim.' }).check()
    const popup = page.waitForEvent('popup')
    await page.getByRole('link', { name: 'Enviar', exact: true }).click()
    const janela = await popup
    await expect(janela).toHaveURL(/^https:\/\/wa\.me\/\d+\?text=.+/)
    await janela.close()
    await expect(page.getByText(/Marcada como enviada\./)).toBeVisible()
    expect(externos).toHaveLength(1)
  } finally {
    await ambiente.fechar()
  }
})
