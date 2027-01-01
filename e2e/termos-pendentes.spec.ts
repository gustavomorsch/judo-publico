import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { linksAcesso } from '../src/blocos/nucleo/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings, RateLimitBinding } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-doc3-pendencias-aceite-com-mais-de-32-chars'
// O prazo do link é conferido pelo relógio do banco: o cenário parte do dia real.
const AGORA_FIXO = new Date()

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

async function subirServidorDoc3E2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_doc3',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: criarRateLimitFalso(),
  }

  const app = criarApp({
    agora: () => AGORA_FIXO,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_doc3' }), { status: 200 })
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
        if (chave.toLowerCase() !== 'set-cookie') res.setHeader(chave, valor)
      })
      if (cookies.length > 0) res.setHeader('set-cookie', cookies)
      res.writeHead(resposta.status)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Falha ao abrir servidor E2E.')
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function entrar(page: Page, email: string) {
    const anteriores = codigosEnviados.length
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await expect.poll(() => codigosEnviados.length, { timeout: 5_000 }).toBeGreaterThan(anteriores)
    const ultimo = codigosEnviados.at(-1)!
    await page.getByLabel('Código de 6 dígitos').fill(ultimo.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page).toHaveURL(/\/hoje$/)
  }

  return {
    banco,
    baseUrl,
    entrar,
    async fechar() {
      await Promise.allSettled(tarefas)
      await new Promise<void>((resolver, rejeitar) => servidor.close((err) => (err ? rejeitar(err) : resolver())))
      await banco.fechar()
    },
  }
}

test('DOC.3: ficha, WhatsApp, lista /termos/pendentes, aceite pelo link, checklist concluído e restrição de equipe em 375px', async ({
  browser,
}) => {
  const amb = await subirServidorDoc3E2e()
  const ctxDono = await browser.newContext()
  const ctxEquipe = await browser.newContext()
  const ctxPublico = await browser.newContext()

  try {
    const pageDono = await ctxDono.newPage()
    await amb.entrar(pageDono, DEMO_EMAILS.donoA)

    // Hoje do dono mostra o cartão "Consentimentos pendentes" com 2 famílias (Carla e Clara).
    await expect(pageDono.getByRole('heading', { name: 'Consentimentos pendentes' })).toBeVisible()
    await expect(pageDono.getByRole('link', { name: 'Ver pendentes' })).toHaveAttribute('href', '/termos/pendentes')

    // CA1 e CA2: abre ficha da Ana Souza, vê "Consentimento: pendente" + "Enviar link", gera link e confere href do WhatsApp sem abrir.
    await pageDono.goto(`${amb.baseUrl}/clientes/${DEMO_IDS.anaA}`)
    await expect(pageDono.getByRole('heading', { name: 'Ana Souza' })).toBeVisible()
    await expect(pageDono.getByText('Consentimento: pendente')).toBeVisible()
    await pageDono.getByRole('button', { name: 'Enviar link' }).click()

    const linkWaAna = pageDono.getByRole('link', { name: 'Abrir WhatsApp para Carla Souza' })
    await expect(linkWaAna).toBeVisible()
    const hrefAna = await linkWaAna.getAttribute('href')
    expect(hrefAna).toMatch(/^https:\/\/wa\.me\/5521999990020\?text=/)
    const textoAna = decodeURIComponent(hrefAna!.split('?text=')[1]!)
    expect(textoAna).toContain('Olá, Carla! Para a matrícula de Ana, precisamos do seu aceite:')
    expect(textoAna).toContain(`${amb.baseUrl}/l/`)

    // Confere no banco (com expect.poll) que o link de aceite foi persistido para Carla.
    await expect
      .poll(async () => {
        const linhas = await amb.banco.db
          .select({ id: linksAcesso.id })
          .from(linksAcesso)
          .where(eq(linksAcesso.pessoaId, DEMO_IDS.carlaA))
        return linhas.length
      })
      .toBeGreaterThanOrEqual(1)

    // Ficha do Gabriel (já aceito) mostra "Consentimento: aceito em ..." sem botão Enviar link.
    await pageDono.goto(`${amb.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(pageDono.getByText(/Consentimento: aceito em \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/)).toBeVisible()
    await expect(pageDono.getByRole('button', { name: 'Enviar link' })).toHaveCount(0)

    // CA3: abre /termos/pendentes, vê 1 linha por família (Carla com Ana e Bento; Clara com Davi) sem overflow em 375px e 200%.
    await pageDono.goto(`${amb.baseUrl}/termos/pendentes`)
    await expect(pageDono.getByRole('heading', { name: 'Termos pendentes' })).toBeVisible()
    await expect(pageDono.getByText('2 famílias (3 alunos)')).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // Gera 1 único link para Carla (Ana e Bento) e 1 link para Clara (Davi).
    await pageDono.getByRole('button', { name: 'Enviar link para Carla Souza' }).click()
    const waCarla = pageDono.getByRole('link', { name: 'Abrir WhatsApp para Carla Souza' })
    await expect(waCarla).toBeVisible()
    const textoCarla = decodeURIComponent((await waCarla.getAttribute('href'))!.split('?text=')[1]!)
    expect(textoCarla).toContain('Olá, Carla! Para as matrículas de Ana e Bento, precisamos do seu aceite:')
    const urlLinkCarla = textoCarla.match(/http:\/\/[^\s]+/)![0]!

    await pageDono.getByRole('button', { name: 'Enviar link para Clara Exemplo' }).click()
    const waClara = pageDono.getByRole('link', { name: 'Abrir WhatsApp para Clara Exemplo' })
    await expect(waClara).toBeVisible()
    const textoClara = decodeURIComponent((await waClara.getAttribute('href'))!.split('?text=')[1]!)
    const urlLinkClara = textoClara.match(/http:\/\/[^\s]+/)![0]!

    // Responsável Carla abre o link único e aceita por Ana e Bento; Clara aceita por Davi.
    const pagePub = await ctxPublico.newPage()
    await pagePub.goto(urlLinkCarla)
    await expect(pagePub.getByRole('heading', { name: 'Ana', exact: true })).toBeVisible()
    await expect(pagePub.getByRole('heading', { name: 'Bento', exact: true })).toBeVisible()
    await pagePub.getByRole('button', { name: 'Li e aceito: Consentimento para os dados da criança, por Ana' }).click()
    await pagePub.getByRole('button', { name: 'Li e aceito: Consentimento para os dados da criança, por Bento' }).click()
    await expect(pagePub.getByText(/Aceite registrado em/)).toHaveCount(2)

    await pagePub.goto(urlLinkClara)
    await expect(pagePub.getByRole('heading', { name: 'Davi', exact: true })).toBeVisible()
    await pagePub.getByRole('button', { name: 'Li e aceito: Consentimento para os dados da criança, por Davi' }).click()
    await expect(pagePub.getByText(/Aceite registrado em/)).toHaveCount(1)

    // CA4: agora todos os alunos ativos aceitaram -> /termos/pendentes fica vazio, cartão some do Hoje e passo "Enviar consentimentos" fica Concluído.
    await pageDono.reload()
    await expect(pageDono.getByText('Nenhuma pendência de aceite')).toBeVisible()

    await pageDono.goto(`${amb.baseUrl}/hoje`)
    await expect(pageDono.getByRole('heading', { name: 'Consentimentos pendentes' })).toHaveCount(0)

    await pageDono.goto(`${amb.baseUrl}/implantacao`)
    const itemConsentimentos = pageDono
      .getByRole('list', { name: 'Passos da implantação' })
      .getByRole('listitem')
      .filter({ hasText: 'Enviar consentimentos' })
    await expect(itemConsentimentos.getByText('Concluído')).toBeVisible()

    // Opcionais usam as pendências do filtro e não condicionam matrícula ao aceite.
    await pageDono.goto(`${amb.baseUrl}/termos/pendentes`)
    await pageDono.getByLabel('Filtrar por termo').selectOption({ label: 'Uso de imagem' })
    await expect(pageDono.getByText('Uso de imagem: 4 pendentes')).toBeVisible()
    await pageDono.getByRole('button', { name: 'Enviar link para Carla Souza' }).click()
    const waOpcional = pageDono.getByRole('link', { name: 'Abrir WhatsApp para Carla Souza' })
    await expect(waOpcional).toBeVisible()
    const mensagemOpcional = new URL((await waOpcional.getAttribute('href'))!).searchParams.get('text')!
    expect(mensagemOpcional).toContain('Ana e Bento')
    expect(mensagemOpcional).toContain('opcionais')
    expect(mensagemOpcional).not.toMatch(/matrícula|precisamos/i)
    await pageDono.getByLabel('Filtrar por termo').selectOption({ label: 'Viagem e eventos fora da escola' })
    await expect(pageDono.getByText(/Exige confirmação/)).toBeVisible()
    await expect(pageDono.getByRole('button', { name: /Enviar link/ })).toHaveCount(0)

    // Equipe (Rodolfo): vê a seção Termos na ficha sem botão "Enviar link" e recebe acesso restrito em /termos/pendentes sem chamar a API.
    const pageEquipe = await ctxEquipe.newPage()
    const chamadasPendentesEquipe: string[] = []
    pageEquipe.on('request', (req) => {
      if (req.url().includes('/api/documentos/pendentes') || req.url().includes('/api/documentos/links-aceite')) {
        chamadasPendentesEquipe.push(req.url())
      }
    })
    await amb.entrar(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Consentimentos pendentes' })).toHaveCount(0)
    await pageEquipe.goto(`${amb.baseUrl}/clientes/${DEMO_IDS.filhoA2}`)
    await expect(pageEquipe.getByRole('heading', { name: 'Termos' })).toBeVisible()
    await expect(pageEquipe.getByRole('button', { name: 'Enviar link' })).toHaveCount(0)

    await pageEquipe.goto(`${amb.baseUrl}/termos/pendentes`)
    await expect(pageEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(chamadasPendentesEquipe).toEqual([])
  } finally {
    await ctxDono.close()
    await ctxEquipe.close()
    await ctxPublico.close()
    await amb.fechar()
  }
})
