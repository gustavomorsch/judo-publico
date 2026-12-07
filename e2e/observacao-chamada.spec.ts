import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { compromissos } from '../src/blocos/agenda/index.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { formatarDiaIsoBr } from '../src/lib/observacoes.ts'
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
const SEGREDO_E2E = 'e2e-pre5-observacao-'.padEnd(40, '0')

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

async function subirServidorE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_pre5',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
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
      return new Response(JSON.stringify({ id: 'e2e_pre5' }), { status: 200 })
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

async function lerStoresIndexedDb(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('rahz-escola-local')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      const lerTodos = (nome: string) =>
        new Promise<unknown[]>((resolve, reject) => {
          const req = db.transaction(nome).objectStore(nome).getAll()
          req.onsuccess = () => resolve(req.result as unknown[])
          req.onerror = () => reject(req.error)
        })
      return {
        fila: await lerTodos('fila'),
        dias: await lerTodos('dias'),
      }
    } finally {
      db.close()
    }
  })
}

test('PRE.5: professor anota observação comum e de saúde sem sinal, texto sai do IndexedDB após envio e ficha mostra ligação com a aula e sigilo de saúde', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const amb = await subirServidorE2e()
  try {
    const diaRes = await amb.banco.db.execute<{ dia: string }>(sql`
      select to_char((pg_catalog.now() at time zone e.fuso)::date, 'YYYY-MM-DD') as dia
      from public.espacos e
      where e.id = ${DEMO_IDS.espacoA}::uuid
    `)
    const hoje = diaRes.rows[0]!.dia
    const diaBr = formatarDiaIsoBr(hoje)
    const aulaHojeId = gerarId()

    await amb.banco.db.insert(compromissos).values({
      id: aulaHojeId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '17:30',
      duracaoMin: 60,
      tipo: 'extra',
    })

    const textoComum = 'Excelente postura no rolamento durante a atividade.'
    const textoSaude = 'Relatou leve dor no punho direito e descansou.'

    // 1. Equipe (auxiliar) prepara o dia, entra em modo avião e registra nota comum e nota de saúde para Gabriel Exemplo.
    const contextoEquipe = await browser.newContext({
      viewport: { width: 375, height: 812 },
      serviceWorkers: 'allow',
    })
    try {
      const paginaEquipe = await contextoEquipe.newPage()
      await amb.entrarCom(paginaEquipe, DEMO_EMAILS.equipeA)
      await expect(paginaEquipe.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
      await paginaEquipe.waitForFunction(() => Boolean(navigator.serviceWorker.controller))

      // Preparo do dia em IndexedDB não contém texto de observação nem marcação de saúde.
      const antesOffline = await lerStoresIndexedDb(paginaEquipe)
      expect(JSON.stringify(antesOffline.dias)).not.toMatch(/observac|saude/)

      await contextoEquipe.setOffline(true)
      await paginaEquipe.locator(`a[href="/compromissos/${aulaHojeId}/chamada"]`).click()

      const botaoGabriel = paginaEquipe.getByRole('button', { name: /Gabriel Exemplo: Presente\./ })
      await expect(botaoGabriel).toBeVisible()

      // Tocar no ícone de nota abre o formulário sem alterar a presença.
      await paginaEquipe.getByRole('button', { name: 'Anotar observação sobre Gabriel Exemplo' }).click()
      await expect(botaoGabriel).toBeVisible()

      const campoTexto = paginaEquipe.getByLabel('Observação sobre Gabriel Exemplo', { exact: true })
      await expect(campoTexto).toBeVisible()

      // Sem rolagem horizontal em 375 px com o formulário aberto.
      expect(await paginaEquipe.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

      // Salva observação comum offline.
      await campoTexto.fill(textoComum)
      await paginaEquipe.getByRole('button', { name: 'Salvar observação' }).click()
      await expect(paginaEquipe.getByText(/guardada na fila/)).toBeVisible()
      await expect(paginaEquipe.getByText('1 nota na fila')).toBeVisible()

      // Salva observação de saúde offline.
      await paginaEquipe
        .getByRole('button', { name: /Anotar observação sobre Gabriel Exemplo/ })
        .click()
      await paginaEquipe.getByLabel('Observação sobre Gabriel Exemplo', { exact: true }).fill(textoSaude)
      await paginaEquipe.getByRole('checkbox', { name: 'É sobre saúde' }).check()
      await paginaEquipe.getByRole('button', { name: 'Salvar observação' }).click()
      await expect(paginaEquipe.getByText('2 notas na fila')).toBeVisible()

      // Enquanto offline, os 2 itens estão na fila local do IndexedDB.
      const duranteOffline = await lerStoresIndexedDb(paginaEquipe)
      expect(duranteOffline.fila).toHaveLength(2)

      // Volta online e espera a fila enviar para o banco sem duplicar.
      await contextoEquipe.setOffline(false)
      await expect
        .poll(
          async () => {
            const res = await amb.banco.db.execute<{ total: number }>(sql`
              select count(*)::int as total
              from public.observacoes
              where espaco_id = ${DEMO_IDS.espacoA}::uuid
                and pessoa_id = ${DEMO_IDS.filhoA1}::uuid
                and compromisso_id = ${aulaHojeId}::uuid
            `)
            return res.rows[0]?.total ?? 0
          },
          { timeout: 15_000 },
        )
        .toBe(2)

      // CA4: depois do envio, o texto das observações some completamente do IndexedDB.
      await expect
        .poll(
          async () => {
            const depois = await lerStoresIndexedDb(paginaEquipe)
            return depois.fila.length
          },
          { timeout: 10_000 },
        )
        .toBe(0)

      const depoisEnvio = await lerStoresIndexedDb(paginaEquipe)
      const dumpIndexedDb = JSON.stringify(depoisEnvio)
      expect(dumpIndexedDb).not.toContain(textoComum)
      expect(dumpIndexedDb).not.toContain(textoSaude)

      // CA1 + CA3: auxiliar abre a ficha -> vê nota comum ligada à aula, NÃO vê texto da nota de saúde (só contagem).
      await paginaEquipe.goto(`${amb.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
      await expect(paginaEquipe.getByText(textoComum)).toBeVisible()
      await expect(paginaEquipe.getByText(`Na aula de ${diaBr} 17:30`)).toBeVisible()
      await expect(paginaEquipe.getByText('1 observação de saúde (acesso restrito)')).toBeVisible()
      await expect(paginaEquipe.getByText(textoSaude)).toHaveCount(0)
    } finally {
      await contextoEquipe.close()
    }

    // 2. Dono abre a ficha de Gabriel Exemplo -> vê ambas as notas ligadas à aula e grava auditoria de saúde.
    const contextoDono = await browser.newContext({
      viewport: { width: 375, height: 812 },
    })
    try {
      const paginaDono = await contextoDono.newPage()
      await amb.entrarCom(paginaDono, DEMO_EMAILS.donoA)
      await paginaDono.goto(`${amb.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)

      await expect(paginaDono.getByText(textoComum)).toBeVisible()
      await expect(paginaDono.getByText(textoSaude)).toBeVisible()
      await expect(paginaDono.getByText(`Na aula de ${diaBr} 17:30`)).toHaveCount(2)
      expect(await paginaDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

      const auditoria = await amb.banco.db.execute<{ total: number }>(sql`
        select count(*)::int as total
        from public.leituras_saude l
        join public.observacoes o
          on o.espaco_id = l.espaco_id
         and o.id = l.observacao_id
        where l.espaco_id = ${DEMO_IDS.espacoA}::uuid
          and l.leitor_id = ${DEMO_IDS.donoA}::uuid
          and o.compromisso_id = ${aulaHojeId}::uuid
      `)
      expect(auditoria.rows[0]?.total).toBe(1)
    } finally {
      await contextoDono.close()
    }
  } finally {
    await amb.fechar()
  }
})
