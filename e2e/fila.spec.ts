import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { and, eq, ne, sql } from 'drizzle-orm'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { authSessions, demoMarcacoes } from '../src/blocos/nucleo/index.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-fun10-fila-54321'

const NOMES_CINCO = [
  'Lucas Oliveira',
  'Sofia Mendes',
  'Mateus Costa',
  'Helena Duarte',
  'Gabriel Rocha',
] as const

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

async function subirServidorFilaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefasBg: Promise<unknown>[] = []
  let bloquearPostFila = false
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
      return new Response(JSON.stringify({ id: 'e2e_fila' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefasBg.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const urlPath = req.url ?? '/'
    if (bloquearPostFila && req.method === 'POST' && urlPath.startsWith('/api/fila/')) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'SERVICO_INDISPONIVEL', message: 'Temporariamente indisponível.' } }))
      return
    }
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

  async function fazerLoginOperador(page: Page) {
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(DEMO_EMAILS.membroAmbos)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefasBg.splice(0))
    const ultimo = codigosEnviados.at(-1)
    await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
    await clicarEntrarEConcluirSegundoFatorNavegador({
      page,
      banco,
      segredoAuth: SEGREDO_E2E,
      email: DEMO_EMAILS.membroAmbos,
    })
  }

  async function autenticarOperadorNoEspacoA(page: Page) {
    await fazerLoginOperador(page)
    await expect(page).toHaveURL(/\/espacos$/)
    await page.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(page).toHaveURL(/\/hoje$/)
  }

  // O service worker usa clientsClaim e costuma assumir a página logo depois de ativar. Em máquina lenta (CI), às vezes
  // não assume sem recarregar: a espera tem limite próprio e, sem controle, recarrega (página aberta com ele ativo fica
  // controlada), em vez de consumir o tempo inteiro do teste.
  async function aguardarServiceWorker(page: Page) {
    const temServiceWorker = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false
      await navigator.serviceWorker.ready
      return true
    })
    if (!temServiceWorker) return
    const controlada = () =>
      page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { polling: 200, timeout: 5_000 })
    if (await controlada().then(() => true, () => false)) return
    await page.reload()
    await controlada()
  }

  async function contarMarcacoesNoBanco(espacoId: string) {
    const linhas = await banco.db
      .select()
      .from(demoMarcacoes)
      .where(and(eq(demoMarcacoes.espacoId, espacoId), ne(demoMarcacoes.itemCodigo, 'demo-seed')))
    return linhas
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return {
    banco,
    baseUrl,
    fazerLoginOperador,
    autenticarOperadorNoEspacoA,
    aguardarServiceWorker,
    contarMarcacoesNoBanco,
    definirBloquearPostFila: (valor: boolean) => {
      bloquearPostFila = valor
    },
    fechar,
  }
}

test('NUC.3: desliga e religa presença sem perder a marcação persistida nem consultar a tela desligada', async ({ page }, testInfo) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.getByRole('link', { name: 'Chamada', exact: true }).click()
    await expect(page.getByText('Demonstração técnica de presença')).toBeVisible()
    await page.getByRole('button', { name: /Lucas Oliveira.*Marcar/ }).click()
    await expect(page.getByRole('button', { name: /Lucas Oliveira.*Salvo no banco/ })).toBeVisible()
    const antes = await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)
    expect(antes).toHaveLength(1)
    await page.getByRole('link', { name: 'Hoje', exact: true }).click()
    await page.getByRole('link', { name: 'Blocos do espaço' }).click()
    await page.getByRole('button', { name: 'Desligar Chamada', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Ligar Chamada', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Hoje', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Chamada', exact: true })).toHaveCount(0)
    expect((await page.request.get(`${amb.baseUrl}/api/fila/demo-marcacao`)).status()).toBe(404)
    expect((await page.request.post(`${amb.baseUrl}/api/fila/demo-marcacao`, { data: {} })).status()).toBe(404)
    const consultas: string[] = []
    const observar = (r: import('@playwright/test').Request) => { if (r.url().includes('/api/fila/')) consultas.push(r.url()) }
    page.on('request', observar)
    await page.goto(`${amb.baseUrl}/demo/presenca`)
    await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    expect(consultas).toEqual([])
    page.off('request', observar)
    await page.getByRole('link', { name: 'Hoje', exact: true }).click()
    await page.getByRole('link', { name: 'Blocos do espaço' }).click()
    await page.getByRole('button', { name: 'Ligar Chamada', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Desligar Chamada', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Hoje', exact: true }).click()
    await page.getByRole('link', { name: 'Chamada', exact: true }).click()
    await expect(page.getByRole('button', { name: /Lucas Oliveira.*Salvo no banco/ })).toBeVisible()
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).toEqual(antes)
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 812 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
    await page.setViewportSize({ width: 375, height: 812 })
    await page.screenshot({ path: testInfo.outputPath('chamada-religada.png'), fullPage: true })
  } finally { await amb.fechar() }
})

test('NUC.3: controle suporta o nome longo do espaço e fonte em 200% sem rolagem horizontal', async ({ page }, testInfo) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await amb.banco.db.execute(sql`update public.espacos set nome = 'Associação de Artes Marciais Maria Aparecida dos Santos Albuquerque de Oliveira' where id = ${DEMO_IDS.espacoA}::uuid`)
    await page.goto(`${amb.baseUrl}/nucleo/blocos`)
    await expect(page.getByRole('heading', { name: 'Blocos do espaço' })).toBeVisible()
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 812 })
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
      const layout = await page.evaluate(() => ({ largura: document.documentElement.scrollWidth, excedentes: [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => ({ tag: e.tagName, classe: e.className, texto: e.innerText.slice(0, 80) })) }))
      expect(layout.largura, JSON.stringify(layout.excedentes)).toBeLessThanOrEqual(width)
      await expect(page.getByRole('button', { name: 'Desligar Chamada', exact: true })).toBeVisible()
    }
    await page.setViewportSize({ width: 375, height: 812 })
    await page.screenshot({ path: testInfo.outputPath('blocos-pior-caso.png'), fullPage: true })
  } finally { await amb.fechar() }
})

test('CA1, CA2 e CA3 (celular 375 x 812): abre /demo/fila sem rede, marca 5, envia ao religar e reenvio duplicado mantém 5', async ({ page, context }, testInfo) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.getByRole('link', { name: 'Demonstração da fila' }).click()
    await expect(page).toHaveURL(/\/demo\/fila$/)
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await amb.aguardarServiceWorker(page)

    // CA1: corta a rede, recarrega /demo/fila (abre sem rede pela casca + contexto_local) e faz 5 marcações.
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await expect(page.getByText(/Sem sinal\. As marcações ficam guardadas/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    for (const nome of NOMES_CINCO) {
      await page.getByRole('button', { name: new RegExp(nome) }).click()
    }
    await expect(page.getByText('5 itens esperando envio')).toBeVisible()

    await testInfo.attach('demo-fila-offline-5-itens', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })

    // CA2: religa a rede e confere que as 5 marcações chegam ao banco em até 10s e mostra "Tudo enviado".
    await context.setOffline(false)
    await expect(page.getByText(/^Tudo enviado/)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(/Salvas no banco:\s*5/)).toBeVisible({ timeout: 10_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    const gravadas = await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)
    expect(gravadas).toHaveLength(5)

    // CA3: enviar o mesmo lote com os mesmos UUIDs v7 uma segunda vez devolve repetido e mantém 5 no banco.
    const respDuplicada = await page.request.post(`${amb.baseUrl}/api/fila/demo-marcacao`, {
      data: {
        espacoId: DEMO_IDS.espacoA,
        itens: gravadas.map((m) => ({
          id: m.id,
          criadoEm: m.criadoEm.toISOString(),
          dados: {
            itemCodigo: m.itemCodigo,
            marcado: m.marcado,
            marcadoEm: m.marcadoEm.toISOString(),
          },
        })),
      },
    })
    expect(respDuplicada.status()).toBe(200)
    const corpoDup = (await respDuplicada.json()) as { resultados: Array<{ situacao: string }> }
    expect(corpoDup.resultados.every((r) => r.situacao === 'repetido')).toBe(true)
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).toHaveLength(5)
  } finally {
    await context.setOffline(false)
    await amb.fechar()
  }
})

test('CA4 (celular 375 x 812): fechar a página sem rede e reabrir com rede envia os 5 itens da fila', async ({ page, context }) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.goto(`${amb.baseUrl}/demo/fila`)
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await amb.aguardarServiceWorker(page)

    await context.setOffline(true)
    for (const nome of NOMES_CINCO) {
      await page.getByRole('button', { name: new RegExp(nome) }).click()
    }
    await expect(page.getByText('5 itens esperando envio')).toBeVisible()

    // Fecha a página sem rede.
    await page.close()

    // Religa a rede e abre nova página no mesmo contexto.
    await context.setOffline(false)
    const novaPagina = await context.newPage()
    await novaPagina.goto(`${amb.baseUrl}/demo/fila`)
    await expect(novaPagina.getByText(/^Tudo enviado/)).toBeVisible({ timeout: 10_000 })
    await expect(novaPagina.getByText(/Salvas no banco:\s*5/)).toBeVisible({ timeout: 10_000 })
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).toHaveLength(5)
    await novaPagina.close()
  } finally {
    await context.setOffline(false)
    await amb.fechar()
  }
})

test('CA5 (celular 375 x 812): tocar em Sair com 5 itens mostra o aviso exato, permite cancelar e apagar ao confirmar', async ({ page, context }) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.goto(`${amb.baseUrl}/demo/fila`)
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await amb.aguardarServiceWorker(page)

    // Mantém os 5 itens retidos na fila sem rede, depois bloqueia só POST /api/fila para poder testar Sair online.
    await context.setOffline(true)
    for (const nome of NOMES_CINCO) {
      await page.getByRole('button', { name: new RegExp(nome) }).click()
    }
    await expect(page.getByText('5 itens esperando envio')).toBeVisible()

    // Toca em Sair: mostra mensagem exata do critério 5.
    await page.getByRole('button', { name: 'Sair' }).click()
    await expect(page.getByText('Há 5 itens sem envio. Se sair agora, eles serão apagados.')).toBeVisible()

    // Cancelar preserva a fila intacta.
    await page.getByRole('button', { name: 'Cancelar' }).click()
    await expect(page.getByText('5 itens esperando envio')).toBeVisible()

    // Confirma "Sair e apagar" com o servidor de saída disponível (fila bloqueada em 503 para continuar com os 5 itens).
    amb.definirBloquearPostFila(true)
    await context.setOffline(false)
    await page.getByRole('button', { name: 'Sair' }).click()
    await expect(page.getByText('Há 5 itens sem envio. Se sair agora, eles serão apagados.')).toBeVisible()
    await page.getByRole('button', { name: 'Sair e apagar' }).click()

    await expect(page).toHaveURL(/\/entrar$/)
    expect(await amb.banco.db.select().from(authSessions)).toHaveLength(0)

    const estadoLocal = await page.evaluate(async () => {
      const bancos = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : []
      const nomesCaches = await caches.keys()
      return {
        bancos: bancos.map((b) => b.name).filter(Boolean),
        caches: nomesCaches,
      }
    })
    expect(estadoLocal).toEqual({ bancos: [], caches: [] })
  } finally {
    await context.setOffline(false)
    await amb.fechar()
  }
})

test('itens marcados no espaço A não são enviados quando o espaço B está ativo e saem ao voltar para o espaço A', async ({ page, context }) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.goto(`${amb.baseUrl}/demo/fila`)
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await amb.aguardarServiceWorker(page)

    // Marca 3 itens no espaço A sem rede e fecha a página.
    await context.setOffline(true)
    for (const nome of NOMES_CINCO.slice(0, 3)) {
      await page.getByRole('button', { name: new RegExp(nome) }).click()
    }
    await expect(page.getByText('3 itens esperando envio')).toBeVisible()
    await page.close()

    // Religa a rede e abre direto /espacos (sem espaço ativo ainda) para trocar para o espaço B.
    await context.setOffline(false)
    const pagB = await context.newPage()
    await pagB.goto(`${amb.baseUrl}/espacos`)
    await pagB.getByRole('button', { name: /Judô Filial Demo/ }).click()
    await expect(pagB).toHaveURL(/\/hoje$/)

    // Com B ativo, itens de A não vão para B e indicador avisa sobre outro espaço.
    await expect(pagB.getByText('Há 3 itens de outro espaço esperando envio. Troque de espaço para enviar.')).toBeVisible()
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoB)).toHaveLength(0)
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).toHaveLength(0)

    // Volta para o espaço A: os 3 itens de A são enviados automaticamente para o espaço A.
    await pagB.getByRole('link', { name: 'Trocar espaço' }).click()
    await pagB.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(pagB).toHaveURL(/\/hoje$/)
    // "Tudo enviado" aparece antes de a fila ler o IndexedDB (o resumo começa zerado): espera o banco, com limite.
    await expect(pagB.getByText(/^Tudo enviado/)).toBeVisible({ timeout: 10_000 })
    await expect.poll(async () => (await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).length, { timeout: 10_000 }).toBe(3)
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoB)).toHaveLength(0)
    await pagB.close()
  } finally {
    await context.setOffline(false)
    await amb.fechar()
  }
})

test('sessão vencida no servidor (401) manda para /entrar sem apagar a fila e os 3 itens chegam ao entrar de novo', async ({ page, context }) => {
  const amb = await subirServidorFilaE2e()
  try {
    await amb.autenticarOperadorNoEspacoA(page)
    await page.goto(`${amb.baseUrl}/demo/fila`)
    await expect(page.getByRole('heading', { name: 'Demonstração da fila' })).toBeVisible()
    await amb.aguardarServiceWorker(page)

    // Marca 3 itens sem rede.
    await context.setOffline(true)
    for (const nome of NOMES_CINCO.slice(0, 3)) {
      await page.getByRole('button', { name: new RegExp(nome) }).click()
    }
    await expect(page.getByText('3 itens esperando envio')).toBeVisible()

    // Sessão vence no servidor (apaga auth.session no PGlite).
    await amb.banco.db.delete(authSessions)

    // Ao religar a rede, revalidação recebe 401 e manda para /entrar, mantendo a fila no IndexedDB.
    await context.setOffline(false)
    await expect(page).toHaveURL(/\/entrar$/, { timeout: 10_000 })
    expect(await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).toHaveLength(0)

    // Entra de novo com o mesmo usuário: o cookie espaco_ativo já aponta para A, cai em /hoje e os 3 itens chegam ao banco.
    await amb.fazerLoginOperador(page)
    await expect(page).toHaveURL(/\/hoje$/)
    // "Tudo enviado" aparece antes de a fila ler o IndexedDB (o resumo começa zerado): espera o banco, com limite.
    await expect(page.getByText(/^Tudo enviado/)).toBeVisible({ timeout: 10_000 })
    await expect.poll(async () => (await amb.contarMarcacoesNoBanco(DEMO_IDS.espacoA)).length, { timeout: 10_000 }).toBe(3)
  } finally {
    await context.setOffline(false)
    await amb.fechar()
  }
})
