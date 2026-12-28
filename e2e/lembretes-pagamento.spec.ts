import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { cobrancas } from '../src/blocos/dinheiro/index.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din15-lembretes-123456'
const AGORA_FIXO = new Date('2026-12-17T12:00:00.000Z')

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

async function subirServidorLembretesE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_din15',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: () => AGORA_FIXO,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_din15' }), { status: 200 })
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

  return {
    banco,
    baseUrl: `http://127.0.0.1:${endereco.port}`,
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
  ambiente: Awaited<ReturnType<typeof subirServidorLembretesE2e>>,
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

test.describe('DIN.15: Lembrete de pagamento pelo WhatsApp do dono', () => {
  test('fluxo completo do Como testar em 375 px (e conferência em 320, 768 e 1280 px): 3 dias antes com link, Enviar, baixa e sem lembrete após pago', async ({
    page,
  }) => {
    const ambiente = await subirServidorLembretesE2e()
    try {
      await page.context().route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp simulado.' }))
      await entrarComo(page, ambiente, DEMO_EMAILS.donoA)

      // Navega pelo menu para "Lembretes de hoje".
      await page.getByRole('link', { name: 'Lembretes de hoje' }).click()
      await expect(page).toHaveURL(/\/cobrancas\/lembretes$/)
      await expect(page.getByRole('heading', { name: 'Lembretes de hoje' })).toBeVisible()

      // Dispara a rotina com data simulada 2026-12-17 (3 dias antes de 20/12 e 1 dia depois de 16/12).
      await page.getByLabel('Data simulada (demonstração)').fill('2026-12-17')
      await page.getByRole('button', { name: 'Preparar lembretes do dia' }).click()
      await expect(page.getByText('2 lembretes preparados.')).toBeVisible()

      // Reexecutar no mesmo dia não duplica (CA4).
      await page.getByRole('button', { name: 'Preparar lembretes do dia' }).click()
      await expect(page.getByText('Nenhum lembrete novo para esta data.')).toBeVisible()

      // Confere sem rolagem horizontal em 375, 320, 768 e 1280 px.
      for (const largura of [375, 320, 768, 1280]) {
        await page.setViewportSize({ width: largura, height: 812 })
        const temRolagem = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        )
        expect(temRolagem, `rolagem horizontal em ${largura}px`).toBe(false)
      }
      await page.setViewportSize({ width: 375, height: 812 })

      // Abre na fila o lembrete da cobrança da Carla com link de pagamento (20/12/2026).
      const cartaoAntesNaFila = page
        .locator('section[aria-label="Próximas da fila"] li')
        .filter({ hasText: 'https://pag.exemplo.invalid/cobranca-carla-antes' })
        .first()
      if (await cartaoAntesNaFila.isVisible()) {
        await cartaoAntesNaFila.getByRole('button', { name: 'Abrir agora' }).click()
      }

      const campoTexto = page.getByLabel('Texto da mensagem')
      await expect(campoTexto).toHaveValue(/Oi, Carla!/)
      await expect(campoTexto).toHaveValue(/Ana/)
      await expect(campoTexto).toHaveValue(/R\$ 180,00/)
      await expect(campoTexto).toHaveValue(/20\/12\/2026/)
      await expect(campoTexto).toHaveValue(/https:\/\/pag\.exemplo\.invalid\/cobranca-carla-antes/)

      // Tocar em Enviar abre wa.me da Carla com o texto pronto e marca como enviada (CA2).
      const linkEnviar = page.getByRole('link', { name: 'Enviar', exact: true })
      const href = await linkEnviar.getAttribute('href')
      expect(href).toBe('#enviar')
      const aberta = page.waitForEvent('popup')
      await linkEnviar.click()
      const janela = await aberta
      await expect(janela).toHaveURL(/^https:\/\/wa\.me\/5521999990020\?text=/)
      expect(decodeURIComponent(janela.url())).toContain('https://pag.exemplo.invalid/cobranca-carla-antes')
      await janela.close()
      await expect(page.getByText(/Marcada como enviada\./)).toBeVisible()

      // Dá baixa na cobrança de R$ 180,00 (vence 20/12) via API autenticada no navegador e confere no banco.
      const statusBaixa = await page.evaluate(async (cobrancaId) => {
        const resp = await fetch(`/api/cobrancas/${cobrancaId}/recebimentos`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ valorCentavos: 18000, forma: 'pix' }),
        })
        return resp.status
      }, DEMO_IDS.cobrancaLembreteAntesA)
      expect(statusBaixa).toBe(201)

      const [cobAtualizada] = await ambiente.banco.db
        .select({ situacao: cobrancas.situacao })
        .from(cobrancas)
        .where(
          and(
            eq(cobrancas.espacoId, DEMO_IDS.espacoA),
            eq(cobrancas.id, DEMO_IDS.cobrancaLembreteAntesA),
          ),
        )
      expect(cobAtualizada?.situacao).toBe('paga')

      // Com relógio simulado 1 dia depois do vencimento (2026-12-21), a cobrança já paga não gera lembrete (CA3).
      await page.getByLabel('Data simulada (demonstração)').fill('2026-12-21')
      await page.getByRole('button', { name: 'Preparar lembretes do dia' }).click()
      await expect(page.getByText('Nenhum lembrete novo para esta data.')).toBeVisible()

      // O1: o segundo lembrete (cobrança de R$ 150,00 vencida em 16/12) ainda está preparado na tela.
      // Ao dar baixa nessa cobrança, o lembrete preparado desaparece imediatamente da lista de pendentes.
      const cartaoDepoisNaFila = page
        .locator('section[aria-label="Próximas da fila"] li')
        .filter({ hasText: 'R$ 150,00' })
        .first()
      if (await cartaoDepoisNaFila.isVisible()) {
        await cartaoDepoisNaFila.getByRole('button', { name: 'Abrir agora' }).click()
      }
      await expect(page.getByLabel('Texto da mensagem')).toHaveValue(/R\$ 150,00/)

      const statusBaixaDepois = await page.evaluate(async (cobrancaId) => {
        const resp = await fetch(`/api/cobrancas/${cobrancaId}/recebimentos`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ valorCentavos: 15000, forma: 'pix' }),
        })
        return resp.status
      }, DEMO_IDS.cobrancaLembreteDepoisA)
      expect(statusBaixaDepois).toBe(201)

      await page.reload()
      await expect(page.getByRole('heading', { name: 'Lembretes de hoje' })).toBeVisible()
      await expect(page.getByText('R$ 150,00')).toHaveCount(0)
      const campoAposBaixa = page.getByLabel('Texto da mensagem')
      if (await campoAposBaixa.isVisible()) {
        await expect(campoAposBaixa).not.toHaveValue(/R\$ 150,00/)
      }
    } finally {
      await ambiente.fechar()
    }
  })

  test('equipe não vê Lembretes de hoje no menu, não acessa a tela e recebe 403 nas APIs', async ({ page }) => {
    const ambiente = await subirServidorLembretesE2e()
    try {
      await entrarComo(page, ambiente, DEMO_EMAILS.equipeA)

      await expect(page.getByRole('link', { name: 'Lembretes de hoje' })).toHaveCount(0)

      await page.goto(`${ambiente.baseUrl}/cobrancas/lembretes`)
      await expect(page.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()

      const statusDemo = await page.evaluate(async () => {
        const resp = await fetch('/api/demo/cobrancas/lembretes', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        return resp.status
      })
      expect(statusDemo).toBe(403)

      const statusMensagens = await page.evaluate(async () => {
        const resp = await fetch('/api/comunicacao/mensagens?origem=dinheiro', {
          credentials: 'same-origin',
        })
        return resp.status
      })
      expect(statusMensagens).toBe(403)
    } finally {
      await ambiente.fechar()
    }
  })
})
