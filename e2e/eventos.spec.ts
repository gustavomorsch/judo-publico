import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import { comTransacaoNoBanco, comTransacaoUsuarioNoBanco, type TransacaoNodePg } from '../src/servidor/transacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import { prepararBanco } from '../tests/banco/preparar.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { EVENTO_PIOR_CASO, LISTA_EVENTOS, OPCOES_EVENTO, PRESENCA_PIOR_CASO } from '../tests/fixtures/eventos.pior-caso.ts'

const AGORA = new Date('2026-12-01T15:00:00Z')

async function prepararAmbiente() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA })
  const codigos = new Map<string, string>(), pendentes: Promise<unknown>[] = []
  const env: Bindings = { AMBIENTE: 'teste', BETTER_AUTH_SECRET: 'x'.repeat(40), RESEND_API_KEY: 're_teste', EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>', LIMITE_SAUDE: { limit: async () => ({ success: true }) } }
  const app = criarApp({
    agora: () => AGORA,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, id, fn) => comTransacaoUsuarioNoBanco(banco.db, id, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body)) as { to: string[]; text: string }
      const codigo = corpo.text.match(/\b\d{6}\b/)?.[0]
      if (codigo) codigos.set(corpo.to[0]!, codigo)
      return Response.json({ id: 'email-sintetico' })
    },
    agendarSegundoPlano: (p) => { pendentes.push(p) },
  })
  const raiz = resolve('dist/web')
  const servidor = createServer(async (req, res) => {
    try {
      const origem = `http://${req.headers.host}`
      if (req.url?.startsWith('/api/')) {
        const headers = new Headers()
        for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(', ') : v)
        const partes: Buffer[] = []
        for await (const parte of req) partes.push(Buffer.from(parte))
        const body = Buffer.concat(partes)
        const resposta = await app.fetch(new Request(`${origem}${req.url}`, { method: req.method, headers, body: body.length ? body : undefined }), env)
        resposta.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v) })
        if (resposta.headers.getSetCookie().length) res.setHeader('set-cookie', resposta.headers.getSetCookie())
        res.writeHead(resposta.status); res.end(Buffer.from(await resposta.arrayBuffer())); return
      }
      const caminho = resolve(raiz, `.${new URL(req.url ?? '/', origem).pathname}`)
      if (!caminho.startsWith(`${raiz}${sep}`)) { res.writeHead(403).end(); return }
      const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' }
      let corpo: Buffer
      try { corpo = await readFile(caminho); res.setHeader('Content-Type', mime[extname(caminho)] ?? 'application/octet-stream') }
      catch { corpo = await readFile(resolve(raiz, 'index.html')); res.setHeader('Content-Type', 'text/html') }
      res.end(corpo)
    } catch { res.writeHead(500).end('Falha no ambiente de teste.') }
  })
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Servidor de teste indisponível')
  const base = `http://127.0.0.1:${endereco.port}`
  return {
    base, banco,
    async autenticar(page: Page, email: string) {
      const pedir = await page.request.post(`${base}/api/auth/pedir-codigo`, { data: { email } })
      expect(pedir.status()).toBe(200)
      await Promise.all(pendentes.splice(0))
      const verificar = await page.request.post(`${base}/api/auth/verificar-codigo`, { data: { email, codigo: codigos.get(email) } })
      expect(verificar.status()).toBe(200)
      const selecionar = await page.request.post(`${base}/api/espacos/ativo`, { data: { espacoId: DEMO_IDS.espacoA } })
      expect(selecionar.status()).toBe(200)
    },
    async fechar() { await new Promise<void>((r) => servidor.close(() => r())); await banco.fechar() },
  }
}

async function conferirLarguras(page: Page, larguras = [320, 375, 768, 1280]) {
  for (const largura of larguras) {
    await page.setViewportSize({ width: largura, height: 812 })
    for (const fonte of ['16px', '32px']) {
      await page.evaluate((valor) => { document.documentElement.style.fontSize = valor }, fonte)
      const alem = await page.evaluate((limite) => [...document.querySelectorAll('body *')]
        .filter((e) => e.getBoundingClientRect().right > limite + 0.5).map((e) => `${e.tagName} ${e.textContent?.slice(0, 40)}`), largura)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${largura}px com fonte ${fonte}: ${alem.join(' | ')}`).toBeLessThanOrEqual(largura)
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  await page.setViewportSize({ width: 375, height: 812 })
}

// Ana e Bento marcados na lista do dono, como a tela Montar exame grava.
async function confirmarLista(banco: Awaited<ReturnType<typeof prepararBanco>>, dataAvaliacao: string, incluido: boolean) {
  const listaId = gerarId()
  await banco.db.execute(sql`insert into public.listas_elegibilidade (id, espaco_id, data_avaliacao, confirmada_por) values (${listaId}::uuid, ${DEMO_IDS.espacoA}::uuid, ${dataAvaliacao}::date, ${DEMO_IDS.donoA}::uuid)`)
  for (const pessoaId of [DEMO_IDS.anaA, DEMO_IDS.bentoA]) {
    await banco.db.execute(sql`
      insert into public.listas_elegibilidade_itens (id, espaco_id, lista_id, pessoa_id, nivel_id, proximo_nivel_id, sugerido, incluido)
      select ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${listaId}::uuid, ${pessoaId}::uuid, min(id::text)::uuid, max(id::text)::uuid, true, ${incluido}
      from public.niveis where espaco_id = ${DEMO_IDS.espacoA}::uuid`)
  }
}

test('EVT.2: dono cria o exame pela lista, inscreve, isenta, confirma e decide a devolução', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    await confirmarLista(ambiente.banco, '2026-12-18', true)
    await confirmarLista(ambiente.banco, '2026-12-19', false)
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await page.goto(`${ambiente.base}/eventos`)
    await page.getByRole('button', { name: 'Criar evento' }).click()
    await page.getByLabel('Quem convidar').selectOption('lista_avaliacao')
    await page.getByLabel('Lista confirmada').selectOption('2026-12-19')
    await expect(page.getByText(/A lista de 19\/12\/2026 está vazia/)).toBeVisible()
    await page.getByLabel('Lista confirmada').selectOption('2026-12-18')
    await page.getByLabel('Nome').fill('Exame sintético')
    await page.getByLabel('Data').fill('2026-12-18')
    await page.getByLabel('Taxa').selectOption(DEMO_IDS.ofertaAvulsaA)
    await page.getByRole('button', { name: 'Criar evento' }).click()
    await expect(page.getByText(/Exame sintético: criado com 2 convidados/)).toBeVisible()
    await page.getByRole('link', { name: 'Exame sintético' }).click()
    await expect(page.getByText(/^2 convidados · 0 inscritos · 0 confirmados · R\$ 0,00 recebidos$/)).toBeVisible()

    const inscritos = page.getByRole('region', { name: 'Inscritos' })
    await page.getByRole('button', { name: 'Inscrever Ana Souza' }).click()
    await expect(inscritos.getByText('Para confirmar, falta o pagamento da taxa.')).toBeVisible()
    await page.getByRole('button', { name: 'Inscrever Bento Souza' }).click()
    await expect(inscritos.getByText('Para confirmar, falta o pagamento da taxa.')).toHaveCount(2)

    const cobrancaDe = async (pessoaId: string) =>
      (await ambiente.banco.db.execute<{ id: string; total: number }>(sql`
        select c.id::text as id, c.valor_total_centavos as total from public.cobrancas c
        join public.cobranca_itens ci on ci.cobranca_id = c.id
        join public.inscricoes i on i.id = ci.referencia_id
        join public.eventos_espaco e on e.id = i.evento_id
        where i.pessoa_id = ${pessoaId}::uuid and e.nome = 'Exame sintético'`)).rows[0]!
    const ana = inscritos.getByRole('listitem').filter({ hasText: 'Ana Souza' })
    await ana.getByRole('button', { name: 'Isentar da taxa' }).click()
    await ana.getByRole('button', { name: 'Isentar', exact: true }).click()
    await expect(page.getByText('Taxa isentada: Ana Souza.')).toBeVisible()
    const paga = await cobrancaDe(DEMO_IDS.bentoA)
    expect((await page.request.post(`${ambiente.base}/api/cobrancas/${paga.id}/recebimentos`, { data: { valorCentavos: paga.total, forma: 'dinheiro' } })).status()).toBe(201)

    await page.reload()
    await page.getByRole('button', { name: 'Confirmar Ana Souza' }).click()
    await expect(page.getByText('Inscrição confirmada: Ana Souza.')).toBeVisible()
    await expect(page.getByText(/^2 convidados · 2 inscritos · 2 confirmados · R\$ [\d.,]+ recebidos$/)).toBeVisible()

    const bento = page.getByRole('region', { name: 'Confirmados' }).getByRole('listitem').filter({ hasText: 'Bento Souza' })
    await bento.getByRole('button', { name: 'Cancelar inscrição' }).click()
    await bento.getByRole('group').getByRole('button', { name: 'Cancelar inscrição' }).click()
    const devolucao = page.getByRole('region', { name: 'Taxa paga: decidir devolução' })
    await expect(devolucao).toContainText('Bento Souza')
    await page.goto(`${ambiente.base}/hoje`)
    await page.getByRole('link', { name: 'Ver eventos' }).click()
    await expect(page.getByText('1 taxa paga: decidir devolução')).toBeVisible()
    await page.getByRole('link', { name: 'Exame sintético' }).click()
    await devolucao.getByRole('button', { name: 'Devolvi' }).click()
    await devolucao.getByRole('button', { name: 'Sim, devolvi' }).click()
    await expect(devolucao).toHaveCount(0)
    await expect(page.getByText(/^1 convidado · 1 inscrito · 1 confirmado · R\$ 0,00 recebidos$/)).toBeVisible()
  } finally { await ambiente.fechar() }
})

test('EVT.2: a equipe não recebe valor nem quem é de fora das turmas dela', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    expect((await page.request.get(`${ambiente.base}/api/eventos`)).status()).toBe(401)
    await ambiente.autenticar(page, DEMO_EMAILS.equipeA)
    expect((await page.request.get(`${ambiente.base}/api/eventos/opcoes`)).status()).toBe(403)
    expect((await page.request.post(`${ambiente.base}/api/eventos/${DEMO_IDS.eventoEspacoA}/convidar`)).status()).toBe(403)
    for (const caminho of ['/api/eventos', `/api/eventos/${DEMO_IDS.eventoEspacoA}`]) {
      const resposta = await page.request.get(`${ambiente.base}${caminho}`)
      expect(resposta.status()).toBe(200)
      const corpo = await resposta.text()
      expect(corpo).not.toMatch(/centavos|pagamento|devolu|taxa/i)
      expect(corpo).not.toContain(DEMO_IDS.bentoA)
    }
    await page.goto(`${ambiente.base}/eventos/${DEMO_IDS.eventoEspacoA}`)
    await expect(page.getByText(/Você vê só quem é das turmas em que é titular/)).toBeVisible()
    await expect(page.getByText(/R\$/)).toHaveCount(0)
  } finally { await ambiente.fechar() }
})

test('EVT.2: pior caso sem rolagem horizontal na lista, no formulário e no painel', async ({ page }) => {
  const ambiente = await prepararAmbiente()
  try {
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    await page.route('**/api/eventos', (rota) => rota.fulfill({ json: LISTA_EVENTOS }))
    await page.route('**/api/eventos/opcoes', (rota) => rota.fulfill({ json: OPCOES_EVENTO }))
    await page.route(`**/api/eventos/${EVENTO_PIOR_CASO.id}`, (rota) => rota.fulfill({ json: EVENTO_PIOR_CASO }))
    await page.goto(`${ambiente.base}/eventos`)
    await page.getByRole('button', { name: 'Criar evento' }).click()
    await page.getByLabel('Quem convidar').selectOption('lista_avaliacao')
    await page.getByLabel('Lista confirmada').selectOption('2026-12-20')
    await conferirLarguras(page)
    await page.screenshot({ path: 'test-results/pior-caso/eventos.png', fullPage: true })
    await page.getByRole('link', { name: EVENTO_PIOR_CASO.nome }).click()
    await page.getByRole('button', { name: 'Devolvi' }).click()
    await page.getByRole('region', { name: 'Confirmados' }).getByRole('button', { name: 'Cancelar inscrição' }).click()
    await conferirLarguras(page)
    await page.screenshot({ path: 'test-results/pior-caso/evento.png', fullPage: true })
    await page.route(`**/api/eventos/${EVENTO_PIOR_CASO.id}/presenca`, (rota) => rota.fulfill({ json: PRESENCA_PIOR_CASO }))
    await page.goto(`${ambiente.base}/eventos/${EVENTO_PIOR_CASO.id}/presenca`)
    await page.getByRole('group', { name: 'Davi Exemplo' }).getByRole('button', { name: 'Não aprovado' }).click()
    await conferirLarguras(page)
    await page.screenshot({ path: 'test-results/pior-caso/evento-presenca.png', fullPage: true })
  } finally { await ambiente.fechar() }
})

test('EVT.4: no dia do exame, sem sinal, o dono marca o resultado, reabre o app e tudo chega quando a rede volta', async ({ browser }) => {
  test.setTimeout(120_000)
  const ambiente = await prepararAmbiente()
  const contexto = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'allow' })
  try {
    let page = await contexto.newPage()
    await page.clock.install({ time: AGORA })
    await ambiente.autenticar(page, DEMO_EMAILS.donoA)
    const api = async <T,>(caminho: string, data: object) => {
      const resposta = await page.request.post(`${ambiente.base}/api/eventos${caminho}`, { data })
      expect(resposta.ok(), await resposta.text()).toBe(true)
      return (await resposta.json()) as T
    }
    const evento = await api<{ id: string }>('', { tipo: 'exame_faixa', nome: 'Exame de hoje', localId: DEMO_IDS.localA, data: '2026-12-01', hora: '16:00' })
    const inscricoes: string[] = []
    for (const pessoaId of [DEMO_IDS.anaA, DEMO_IDS.bentoA]) {
      const { id } = await api<{ id: string }>(`/${evento.id}/inscricoes`, { pessoaId })
      await api(`/inscricoes/${id}/confirmar`, {})
      inscricoes.push(id)
    }
    const situacoes = async () =>
      (await ambiente.banco.db.execute<{ situacao: string; resultado: string | null }>(sql`
        select situacao, resultado from public.inscricoes where evento_id = ${evento.id}::uuid order by id`)).rows
    const progressoesDoExame = async () =>
      (await ambiente.banco.db.execute<{ pessoa: string; origem: string; dia: string }>(sql`
        select pessoa_id::text as pessoa, origem, concedida_em::text as dia from public.progressoes
        where espaco_id = ${DEMO_IDS.espacoA}::uuid and concedida_em = '2026-12-01'`)).rows

    await page.goto(`${ambiente.base}/hoje`)
    await expect(page.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
    await expect(page.getByText('0 de 2 marcados')).toBeVisible()
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))

    await contexto.setOffline(true)
    await page.reload()
    await expect(page.getByText('As listas baixadas estão disponíveis neste aparelho.')).toBeVisible()
    await page.locator(`a[href="/eventos/${evento.id}/presenca"]`).click()
    await page.getByRole('group', { name: 'Ana Souza' }).getByRole('button', { name: 'Aprovado', exact: true }).click()
    await page.getByRole('group', { name: 'Bento Souza' }).getByRole('button', { name: 'Não veio' }).click()
    await page.getByRole('button', { name: 'Salvar', exact: true }).click()
    await expect(page.getByText(/^2 marcações guardadas na fila, aguardando envio/)).toBeVisible()
    expect(await situacoes()).toEqual([{ situacao: 'confirmado', resultado: null }, { situacao: 'confirmado', resultado: null }])

    // Fecha e reabre o app, ainda sem rede: a marcação continua lá.
    await page.close()
    page = await contexto.newPage()
    await page.clock.install({ time: AGORA })
    await page.goto(`${ambiente.base}/eventos/${evento.id}/presenca`)
    await expect(page.getByText('2 de 2 marcados')).toBeVisible()
    await expect(page.getByRole('group', { name: 'Ana Souza' }).getByRole('button', { name: 'Aprovado', exact: true })).toHaveAttribute('aria-pressed', 'true')

    await contexto.setOffline(false)
    await expect.poll(situacoes, { timeout: 20_000 }).toEqual([{ situacao: 'compareceu', resultado: 'aprovado' }, { situacao: 'ausente', resultado: null }])
    expect(await progressoesDoExame()).toEqual([{ pessoa: DEMO_IDS.anaA, origem: 'exame', dia: '2026-12-01' }])
    await expect(page.getByRole('group', { name: 'Ana Souza' }).getByText(/^Na ficha: faixa /)).toBeVisible({ timeout: 20_000 })

    const historico = await page.request.get(`${ambiente.base}/api/pessoas/${DEMO_IDS.anaA}/ficha`)
    expect(await historico.text()).toContain('Resultado aprovado em Exame de hoje')
    await page.getByRole('link', { name: 'Voltar para o evento' }).click()
    await expect(page.getByText('Compareceu · Aprovado')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Marcar presença' })).toBeVisible()
  } finally { await contexto.close(); await ambiente.fechar() }
})
