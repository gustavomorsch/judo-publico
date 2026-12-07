import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { nomeParticipantePiorCaso } from '../tests/fixtures/preparo-dia.pior-caso'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../src/blocos/pessoas/index.ts'
import { AVISO_BAIXAR_DIA } from '../src/lib/preparo-dia.ts'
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
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-hoje-'.padEnd(40, '0')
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

async function subirServidorHojeE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })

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
      return new Response(JSON.stringify({ id: 'e2e_hoje' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [chave, valor] of Object.entries(req.headers)) {
        if (Array.isArray(valor)) {
          for (const item of valor) headers.append(chave, item)
        } else if (valor !== undefined) {
          headers.set(chave, valor)
        }
      }
      const requisicao = new Request(`http://127.0.0.1${url}`, {
        method: req.method,
        headers,
        body: corpo ? new Uint8Array(corpo) : undefined,
      })
      const resposta = await app.fetch(requisicao, env)
      const setCookies = resposta.headers.getSetCookie()
      const cabecalhos: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') cabecalhos[chave] = valor
      })
      if (setCookies.length > 0) cabecalhos['set-cookie'] = setCookies
      res.writeHead(resposta.status, cabecalhos)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(url, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', () => resolver()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir porta local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function entrarCom(page: Page, email: string) {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefas.splice(0))
    const ultimo = codigosEnviados.at(-1)
    expect(ultimo?.email).toBe(email)
    await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
    await clicarEntrarEConcluirSegundoFatorNavegador({
      page,
      banco,
      segredoAuth: SEGREDO_E2E,
      email,
    })
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return { banco, baseUrl, entrarCom, fechar }
}


async function lerBanco(page: Page, tabela: string) {
  return page.evaluate(async nome => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('rahz-escola-local'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error)
    })
    try {
      return await new Promise<unknown[]>((resolve, reject) => {
        const req = db.transaction(nome).objectStore(nome).getAll()
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error)
      })
    } finally { db.close() }
  }, tabela)
}

test('PRE.3: professor e dono fazem todas as chamadas offline, reabrem o app e enviam sem duplicar, com 60 pessoas', async ({ browser }) => {
  test.setTimeout(120_000)
  const amb = await subirServidorHojeE2e()
  try {
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(AGORA_FIXO)
    for (let i = 0; i < 58; i++) {
      const id = gerarId()
      await amb.banco.db.insert(pessoas).values({ id, espacoId: DEMO_IDS.espacoA, nome: nomeParticipantePiorCaso(i) })
      await amb.banco.db.insert(vinculos).values({ id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: id, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localA, inicioEm: dia })
    }
    for (const email of [DEMO_EMAILS.equipeA, DEMO_EMAILS.donoA]) {
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'allow' })
      try {
        let page = await context.newPage()
        await page.clock.install({ time: AGORA_FIXO })
        await amb.entrarCom(page, email)
        await expect(page.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
        await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
        const dias = await lerBanco(page, 'dias') as Array<{ listas: Array<{ pessoas: Record<string, unknown>[]; compromisso: { id: string; situacao: string } }> }>
        expect(dias).toHaveLength(1)
        expect(dias[0]!.listas.some(l => l.pessoas.length === 60)).toBe(true)
        for (const lista of dias[0]!.listas) for (const pessoa of lista.pessoas) {
          expect(Object.keys(pessoa).sort()).toEqual(['nivel', 'nome', 'pessoaId', 'temAlerta'])
        }
        expect(JSON.stringify(dias)).not.toMatch(/telefone|nascimento|observacoes|saude|email/)
        const compromissos = dias[0]!.listas.filter(l => l.compromisso.situacao !== 'cancelada')
        await context.setOffline(true)
        await page.reload()
        await expect(page.getByText('As listas baixadas estão disponíveis neste aparelho.')).toBeVisible()
        for (const lista of compromissos) {
          await page.locator(`a[href="/compromissos/${lista.compromisso.id}/chamada"]`).click()
          if (lista.pessoas.length === 0) {
            await expect(page.getByText(/Nenhum aluno ativo/)).toBeVisible()
            await page.getByRole('link', { name: 'Voltar para Hoje', exact: true }).first().click()
            continue
          }
          await expect(page.getByRole('button', { name: 'Fechar chamada', exact: true })).toBeVisible()
          const linhas = page.getByRole('button', { name: /Toque para marcar como/ })
          await linhas.first().click()
          await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          if (lista === compromissos[0]) {
            await page.getByRole('button', { name: /Maria Aparecida dos Santos.*Toque para marcar como/ }).scrollIntoViewIfNeeded()
            expect((await page.getByText(nomeParticipantePiorCaso(0), { exact: true }).boundingBox())!.width).toBeGreaterThan(200)
            await page.screenshot({ path: test.info().outputPath(email === DEMO_EMAILS.equipeA ? 'professor-375-fonte200.png' : 'dono-375-fonte200.png') })
          }
          await page.getByRole('button', { name: 'Fechar chamada', exact: true }).click()
          await expect(page.getByText(/aguardando envio/i).first()).toBeVisible()
          await page.getByRole('link', { name: 'Voltar para Hoje', exact: true }).first().click()
        }
        const pendentes = await lerBanco(page, 'fila') as Array<{ id: string; criadoEm: number; dados: { compromissoId: string } }>
        expect(pendentes.length).toBeGreaterThan(email === DEMO_EMAILS.equipeA ? 50 : 0)
        await page.close()
        page = await context.newPage()
        await page.clock.install({ time: AGORA_FIXO })
        await page.goto(`${amb.baseUrl}/hoje`)
        await expect(page.getByText('As listas baixadas estão disponíveis neste aparelho.')).toBeVisible()
        expect((await lerBanco(page, 'fila')).length).toBe(pendentes.length)
        await page.locator(`a[href="/compromissos/${compromissos[0]!.compromisso.id}/chamada"]`).click()
        await expect(page.getByRole('button', { name: /Toque para marcar como/ }).first()).toHaveAccessibleName(/: Falta(?: justificada)?\./)
        await page.getByRole('button', { name: 'Fechar chamada', exact: true }).click()
        await expect(page.getByText('Nenhuma alteração para salvar.')).toBeVisible()
        expect((await lerBanco(page, 'fila')).length).toBe(pendentes.length)
        await page.getByRole('link', { name: 'Voltar para Hoje', exact: true }).first().click()
        await context.setOffline(false)
        await expect.poll(async () => (await lerBanco(page, 'fila')).length, { timeout: 20_000 }).toBe(0)
        await expect(page.getByText(/^Tudo enviado/)).toBeVisible()
        await expect.poll(async () => {
          const res = await amb.banco.db.execute<{ total: number }>(sql`select count(*)::integer as total from public.presencas where id::text in (select jsonb_array_elements_text(${JSON.stringify(pendentes.map(p => p.id))}::jsonb))`)
          return res.rows[0]!.total
        }).toBe(pendentes.length)
        // O reenvio dos mesmos IDs passa pelo mesmo endpoint e resulta em repetido.
        const repetidos = await page.evaluate(async itens => {
          const r = await fetch('/api/fila/presenca', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ espacoId: '019a0000-0000-7000-8000-000000000001', itens: itens.slice(0, 50).map(i => ({ id: i.id, criadoEm: new Date(i.criadoEm).toISOString(), dados: i.dados })) }) })
          return { status: r.status, corpo: await r.json() }
        }, pendentes)
        expect(repetidos.status).toBe(200)
        expect(repetidos.corpo.resultados.every((r: { situacao: string }) => r.situacao === 'repetido')).toBe(true)
        await page.goto(`${amb.baseUrl}/hoje`)
        await expect(page.getByText(/^Chamada feita/).first()).toBeVisible()
        const cacheApis = await page.evaluate(async () => {
          const urls: string[] = []
          for (const chave of await caches.keys()) for (const r of await (await caches.open(chave)).keys()) urls.push(new URL(r.url).pathname)
          return urls.filter(u => u.startsWith('/api/'))
        })
        expect(cacheApis).toEqual([])
      } finally { await context.close() }
    }
  } finally { await amb.fechar() }
})

test('PRE.3: sem listas avisa, na virada do dia apaga listas e preserva a fila', async ({ browser }) => {
  const amb = await subirServidorHojeE2e()
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'allow' })
  try {
    const page = await ctx.newPage()
    await page.clock.install({ time: AGORA_FIXO })
    await amb.entrarCom(page, DEMO_EMAILS.equipeA)
    await expect(page.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    const dias = await lerBanco(page, 'dias') as Array<{ listas: Array<{ compromisso: { id: string } }> }>
    await ctx.setOffline(true)
    await page.goto(`${amb.baseUrl}/compromissos/${dias[0]!.listas[0]!.compromisso.id}/chamada`)
    await page.getByRole('button', { name: 'Fechar chamada', exact: true }).click()
    await expect(page.getByText(/guardadas? na fila, aguardando envio/)).toBeVisible()
    await expect.poll(async () => (await lerBanco(page, 'fila')).length).toBeGreaterThan(0)
    const antes = await lerBanco(page, 'fila')
    await page.getByRole('link', { name: 'Voltar para Hoje', exact: true }).first().click()
    await expect(page.getByText('As listas baixadas estão disponíveis neste aparelho.')).toBeVisible()
    await page.clock.fastForward(24 * 60 * 60 * 1000)
    // O salto dispara cada timer no máximo uma vez; se a leitura do dia ainda estiver em curso, o app só
    // confere de novo no próximo ciclo de 30 s. Avança o relógio em ciclos, como o aparelho faria.
    await expect(async () => {
      await page.clock.fastForward(30_000)
      await expect(page.getByText(AVISO_BAIXAR_DIA)).toBeVisible({ timeout: 1_000 })
    }).toPass({ timeout: 15_000 })
    expect(await lerBanco(page, 'dias')).toEqual([])
    expect(await lerBanco(page, 'fila')).toEqual(antes)
    await page.goto(`${amb.baseUrl}/compromissos/${dias[0]!.listas[0]!.compromisso.id}/chamada`)
    await expect(page.getByText(AVISO_BAIXAR_DIA)).toBeVisible()
  } finally { await ctx.close(); await amb.fechar() }
})

test('PRE.3: atualização real IndexedDB v1 para v2 preserva os itens da fila', async ({ page }) => {
  await page.goto('/api/saude')
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => { const r = indexedDB.deleteDatabase('rahz-escola-local'); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error) })
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('rahz-escola-local', 10)
      r.onupgradeneeded = () => {
        const fila = r.result.createObjectStore('fila', { keyPath: 'id' })
        fila.createIndex('[espacoId+usuarioId+situacao]', ['espacoId','usuarioId','situacao'])
        fila.createIndex('[usuarioId+situacao]', ['usuarioId','situacao'])
        for (const k of ['situacao','criadoEm','proximaTentativaEm']) fila.createIndex(k,k)
        r.result.createObjectStore('meta', { keyPath: 'chave' })
      }
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
    })
    const tx = db.transaction('fila','readwrite')
    tx.objectStore('fila').put({ id:'prova-migracao', usuarioId:'outro', espacoId:'e', situacao:'pendente', dados:{ situacao:'falta' }, criadoEm:1, tentativas:0, proximaTentativaEm:0 })
    await new Promise<void>(resolve => { tx.oncomplete = () => resolve() }); db.close()
  })
  await page.goto('/entrar')
  await expect(page.getByRole('button', { name: 'Enviar código' })).toBeVisible()
  await expect.poll(async () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('rahz-escola-local'); r.onsuccess=()=>resolve(r.result) })
    const versao = db.version; db.close(); return versao
  })).toBe(20)
  expect(await lerBanco(page,'fila')).toEqual([expect.objectContaining({ id:'prova-migracao', dados:{ situacao:'falta' } })])
})
