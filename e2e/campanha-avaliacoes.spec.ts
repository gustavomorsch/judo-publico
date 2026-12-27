import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../src/blocos/pessoas/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { executarRodadaAgendadorNoBanco } from '../src/servidor/agendador.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings, RateLimitBinding } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-rep4-'.padEnd(40, '0')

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
  const ehPublico =
    limpo.startsWith('/l/') || limpo === '/l' || limpo.startsWith('/e/') || limpo === '/e'
  const cabecalhosExtras: Record<string, string> = ehPublico
    ? { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }
    : {}
  const relativo = limpo === '/' ? 'index.html' : limpo.replace(/^\/+/, '')
  const candidato = resolve(PASTA_WEB, relativo)
  if (!candidato.startsWith(PASTA_WEB)) {
    res.writeHead(403).end()
    return
  }
  try {
    const conteudo = await readFile(candidato)
    const tipo = TIPOS_MIME[extname(candidato)] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': tipo, ...cabecalhosExtras })
    res.end(conteudo)
  } catch {
    const html = await readFile(resolve(PASTA_WEB, 'index.html'))
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...cabecalhosExtras })
    res.end(html)
  }
}

function criarRateLimitFalso(): RateLimitBinding {
  const contagem = new Map<string, number>()
  return {
    limit: async ({ key }) => {
      const atual = (contagem.get(key) ?? 0) + 1
      contagem.set(key, atual)
      return { success: atual <= 60 }
    },
  }
}

async function subirServidorCampanhaE2e() {
  const banco: BancoTeste = await prepararBanco()
  const agoraFixo = new Date('2026-12-28T09:00:00Z') // Segunda-feira em America/Sao_Paulo
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraFixo })

  // Adiciona 2 ex-alunos com telefone para validar a rotina de segunda-feira na fila de envio assistido.
  const ex1 = gerarId()
  const ex2 = gerarId()
  await banco.db.insert(pessoas).values([
    { id: ex1, espacoId: DEMO_IDS.espacoA, nome: 'Helena Antiga', telefone: '+5521999970001' },
    { id: ex2, espacoId: DEMO_IDS.espacoA, nome: 'Rafael Recente', telefone: '+5521999970002' },
  ])
  await banco.db.insert(vinculos).values([
    {
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: ex1,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-10',
      fimEm: '2026-08-15',
      motivoSaida: 'horario',
    },
    {
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: ex2,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-10',
      fimEm: '2026-11-20',
      motivoSaida: 'horario',
    },
  ])

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: criarRateLimitFalso(),
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_rep4' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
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
  env.APP_URL = baseUrl

  async function autenticarNaTela(page: Page, email: string) {
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(pendentes.splice(0))
    const ultimo = codigosEnviados.at(-1)
    expect(ultimo?.email).toBe(email)
    await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page).toHaveURL(new RegExp(`^${baseUrl}/`))
  }

  return {
    banco,
    env,
    baseUrl,
    agoraFixo,
    autenticarNaTela,
    async fechar() {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

test.describe('campanha de avaliações (REP.4)', () => {
  test('CA1 a CA4: tela em 375 e 320 px, QR code abre o link geral, avaliação soma na semana, rotina de segunda abastece a fila e equipe recebe 403', async ({
    page,
    context,
  }) => {
    const srv = await subirServidorCampanhaE2e()
    try {
      await context.route('https://g.page/**', (rota) =>
        rota.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' }),
      )

      // Roda o agendador numa segunda-feira para abastecer a fila de envio assistido (CA2).
      await executarRodadaAgendadorNoBanco(srv.banco.db, {
        gatilho: 'diaria',
        agora: srv.agoraFixo,
        env: srv.env,
      })

      // 1. Login como dono e abre "Campanha de avaliações" em 375 px (celular).
      await page.setViewportSize({ width: 375, height: 812 })
      await srv.autenticarNaTela(page, DEMO_EMAILS.donoA)
      await page.goto(`${srv.baseUrl}/avaliacoes/campanha`)

      await expect(page.getByRole('heading', { name: 'Campanha de avaliações' })).toBeVisible()
      const urlEsperada = `${srv.baseUrl}/e/judo-exemplo/avaliar`
      await expect(page.getByTestId('link-geral-campanha')).toContainText(urlEsperada)
      await expect(page.getByTestId('texto-grupos-campanha')).toContainText(urlEsperada)

      // Confere QR code, ações de baixar/imprimir e sem rolagem horizontal em 375 px e 320 px.
      const qr = page.getByRole('img', { name: 'QR code do link geral de avaliação' })
      await expect(qr).toBeVisible()
      await expect(page.getByRole('button', { name: 'Baixar QR code' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Imprimir QR code' })).toBeVisible()
      const qrUrl = await qr.getAttribute('data-qr-valor')
      expect(qrUrl).toBe(urlEsperada)

      const rolagem375 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      )
      expect(rolagem375).toBe(false)

      await page.setViewportSize({ width: 320, height: 640 })
      const rolagem320 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      )
      expect(rolagem320).toBe(false)
      await page.setViewportSize({ width: 375, height: 812 })

      // Item 1 (impressão A4): em media print aparecem só nome da escola, chamada, QR code grande e link; menu e outros cartões somem; PDF A4 tem 1 página.
      await page.emulateMedia({ media: 'print' })
      const cartazImpressao = page.locator('[data-impressao-qr-campanha="true"]')
      await expect(cartazImpressao).toBeVisible()
      await expect(cartazImpressao.getByRole('heading', { name: 'Judô Exemplo' })).toBeVisible()
      await expect(
        cartazImpressao.getByRole('img', { name: 'QR code para impressão do link geral de avaliação' }),
      ).toBeVisible()
      await expect(cartazImpressao.getByTestId('link-impressao-qr-campanha')).toContainText(urlEsperada)
      await expect(page.locator('header')).toBeHidden()
      await expect(page.getByRole('navigation', { name: 'Principal' })).toBeHidden()
      await expect(page.getByRole('navigation', { name: 'Funções do espaço' })).toBeHidden()
      await expect(page.getByRole('button', { name: 'Imprimir QR code' })).toBeHidden()
      await expect(page.getByText('Texto pronto para grupos')).toBeHidden()
      await expect(page.getByText('Ritmo semanal e fila de envio assistido')).toBeHidden()
      await expect(page.getByText('Avaliações pelo link geral por semana')).toBeHidden()

      const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true })
      const paginasPdf = pdfBuffer.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0
      expect(paginasPdf).toBe(1)
      await page.emulateMedia({ media: 'screen' })

      // CA2: fila de envio assistido recebeu os ex-alunos da segunda-feira (Rafael primeiro, por ter saído mais recentemente).
      await page.getByRole('link', { name: 'Abrir mensagens a enviar' }).click()
      await expect(page).toHaveURL(`${srv.baseUrl}/mensagens`)
      await expect(page.getByText('Rafael Recente')).toBeVisible()
      await expect(page.getByText(urlEsperada).first()).toBeVisible()

      // CA4 + CA3: abre o link codificado no QR code em contexto anônimo, envia avaliação e confere contagem semanal atualizada.
      const paginaPublica = await context.newPage()
      await paginaPublica.goto(qrUrl!)
      await expect(paginaPublica.getByRole('heading', { name: 'Como foi a sua experiência?' })).toBeVisible()
      await paginaPublica.locator('label', { hasText: /^5$/ }).click()
      await paginaPublica.getByRole('button', { name: 'Enviar avaliação' }).click()
      await expect(paginaPublica.getByRole('heading', { name: 'Obrigado pela sua avaliação' })).toBeVisible()
      await paginaPublica.close()

      await page.goto(`${srv.baseUrl}/avaliacoes/campanha`)
      await expect(page.getByText('Total acumulado: 2 avaliações.')).toBeVisible()

      // Equipe recebe 403 na API e bloqueio na rota da tela.
      const paginaEquipe = await context.newPage()
      await paginaEquipe.context().clearCookies()
      await srv.autenticarNaTela(paginaEquipe, DEMO_EMAILS.equipeA)
      const statusApiEquipe = await paginaEquipe.evaluate(async () => {
        const res = await fetch('/api/reputacao/campanha', { credentials: 'same-origin' })
        return res.status
      })
      expect(statusApiEquipe).toBe(403)
      await paginaEquipe.goto(`${srv.baseUrl}/avaliacoes/campanha`)
      await expect(paginaEquipe.getByRole('heading', { name: 'Campanha de avaliações' })).toHaveCount(0)
      await paginaEquipe.close()
    } finally {
      await srv.fechar()
    }
  })
})
