import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { MENSAGEM_PESQUISA_JA_RESPONDIDA } from '../src/lib/pesquisa-saida.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-ret3-pesquisa-saida-1'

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
  const cabecalhosExtras: Record<string, string> =
    limpo.startsWith('/l/') || limpo === '/l'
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
      return { success: atual <= 30 }
    },
  }
}

async function subirServidorPesquisaSaidaE2e() {
  let agoraAtual = new Date('2026-12-25T15:00:00.000Z')
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraAtual })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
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
    agora: () => agoraAtual,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_ret3' }), { status: 200 })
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
    await expect(page).toHaveURL(new RegExp(`^${baseUrl}/`))
  }

  return {
    baseUrl,
    autenticarNaTela,
    definirAgora: (novaData: Date) => {
      agoraAtual = novaData
    },
    fechar: async () => {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

async function conferirSemRolagemHorizontal(page: Page) {
  const medidas = await page.evaluate(() => ({
    larguraJanela: window.innerWidth,
    larguraConteudo: document.documentElement.scrollWidth,
  }))
  expect(medidas.larguraConteudo).toBeLessThanOrEqual(medidas.larguraJanela)
}

test.describe('pesquisa de saída em 375px (RET.3)', () => {
  test('CA1 a CA4: encerrar matrícula, avançar 2 dias, abrir link, responder uma vez e conferir os dois motivos na ficha', async ({
    page,
    browser,
  }) => {
    const ambiente = await subirServidorPesquisaSaidaE2e()
    try {
      await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)

      // 1. Confere a saída respondida do seed na ficha da Helena Oliveira.
      await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.exAlunoA}`)
      await expect(page.getByRole('heading', { name: 'Pesquisa de saída' })).toBeVisible()
      await expect(page.getByText('Motivo informado pela família:')).toBeVisible()
      await expect(page.getByText('Financeiro')).toBeVisible()
      await expect(page.getByText('Motivo registrado ao encerrar:')).toBeVisible()
      await expect(page.getByText('Horário')).toBeVisible()
      await conferirSemRolagemHorizontal(page)

      // 2. Encerra matrícula da Ana Souza com motivo "Horário" em 25/12/2026.
      await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.anaA}`)
      await expect(page.getByRole('heading', { name: 'Ana Souza' })).toBeVisible()
      await page.getByRole('button', { name: /Encerrar matrícula/i }).click()
      await page.getByLabel('Motivo da saída').selectOption('horario')
      await page.getByLabel('Data de saída').fill('2026-12-25')
      await page.getByRole('button', { name: 'Confirmar saída' }).click()
      await expect(page.getByText('Matrícula encerrada.')).toBeVisible()

      // 3. Avança 2 dias e dispara o preparo da pesquisa de saída.
      ambiente.definirAgora(new Date('2026-12-27T15:00:00.000Z'))
      const respPreparo = await page.request.post(`${ambiente.baseUrl}/api/demo/retencao/pesquisas-saida`, {
        data: { data: '2026-12-27' },
      })
      expect(respPreparo.status()).toBe(200)

      // 4. Abre "Mensagens a enviar" filtrando origem=retencao e extrai o link da pesquisa preparada para Carla Souza.
      await page.goto(`${ambiente.baseUrl}/mensagens?origem=retencao`)
      await expect(page.getByText('Carla Souza').first()).toBeVisible()
      await page.getByText('Carla Souza').first().click()
      const textoMensagem = await page.getByLabel(/Texto da mensagem/i).inputValue()
      const matchLink = textoMensagem.match(/https?:\/\/[^\s]+\/l\/[A-Za-z0-9_-]+/)
      expect(matchLink?.[0]).toBeTruthy()
      const linkPesquisa = matchLink![0]!

      // 5. Abre o link como família (contexto sem sessão) em 375x812 e responde.
      const contextoPublico = await browser.newContext({ viewport: { width: 375, height: 812 } })
      try {
        const paginaPublica = await contextoPublico.newPage()
        await paginaPublica.goto(linkPesquisa)
        await expect(paginaPublica.getByRole('heading', { name: 'Por que Ana saiu?' })).toBeVisible()
        await expect(paginaPublica).toHaveURL(`${ambiente.baseUrl}/l`)
        await expect(paginaPublica.getByText('Troca de turma')).toHaveCount(0)
        await conferirSemRolagemHorizontal(paginaPublica)

        await paginaPublica.getByRole('radio', { name: 'Financeiro' }).check()
        await paginaPublica
          .getByLabel('Comentário (opcional)')
          .fill('Adoramos as aulas, mas o orçamento apertou.')
        await paginaPublica.getByRole('button', { name: 'Enviar resposta' }).click()
        await expect(
          paginaPublica.getByRole('heading', { name: 'Obrigado pela sua resposta' }),
        ).toBeVisible()

        // 6. CA4: abrir o mesmo link de novo mostra que já foi respondida.
        await paginaPublica.goto(linkPesquisa)
        await expect(
          paginaPublica.getByRole('heading', { name: MENSAGEM_PESQUISA_JA_RESPONDIDA }),
        ).toBeVisible()
        await conferirSemRolagemHorizontal(paginaPublica)
      } finally {
        await contextoPublico.close()
      }

      // 7. Dono reabre a ficha da Ana e vê os dois motivos e o comentário sem rolagem horizontal.
      await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.anaA}`)
      await expect(page.getByRole('heading', { name: 'Pesquisa de saída' })).toBeVisible()
      await expect(page.getByText('Motivo informado pela família:')).toBeVisible()
      await expect(page.getByText('Financeiro', { exact: true })).toBeVisible()
      await expect(page.getByText('Motivo registrado ao encerrar:')).toBeVisible()
      await expect(page.getByText('Horário', { exact: true })).toBeVisible()
      await expect(page.getByText('Adoramos as aulas, mas o orçamento apertou.')).toBeVisible()
      await conferirSemRolagemHorizontal(page)
    } finally {
      await ambiente.fechar()
    }
  })
})
