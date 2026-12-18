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
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din14-contas-pagar'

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

async function subirServidorContasPagarE2e(agoraFixo: Date) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraFixo })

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
    agora: () => agoraFixo,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) =>
        fn(tx as unknown as TransacaoNodePg),
      ),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) =>
        fn(tx as unknown as TransacaoNodePg),
      ),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_contas_pagar' }), { status: 200 })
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
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() === 'set-cookie') return
        cabecalhos[chave] = valor
      })
      const cookies = (
        resposta.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie?.()
      if (cookies && cookies.length > 0) {
        cabecalhos['set-cookie'] = cookies
      }
      const bytes = Buffer.from(await resposta.arrayBuffer())
      res.writeHead(resposta.status, cabecalhos)
      res.end(bytes)
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolveOk) => servidor.listen(0, '127.0.0.1', () => resolveOk()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Porta do servidor E2E indisponível.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  return {
    baseUrl,
    banco,
    codigosEnviados,
    tarefas,
    async fechar() {
      await new Promise<void>((resolveOk, reject) =>
        servidor.close((erro) => (erro ? reject(erro) : resolveOk())),
      )
      await banco.fechar()
    },
  }
}

async function entrarComo(
  page: Page,
  ambiente: Awaited<ReturnType<typeof subirServidorContasPagarE2e>>,
  email: string,
) {
  await page.goto(`${ambiente.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await Promise.all(ambiente.tarefas.splice(0))
  const codigo = ambiente.codigosEnviados.filter((c) => c.email === email).at(-1)?.codigo
  expect(codigo).toMatch(/^\d{6}$/)

  await page.getByLabel('Código de 6 dígitos').fill(codigo!)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/hoje$/)
}

async function conferirSemRolagemHorizontal(page: Page) {
  const excesso = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(excesso).toBeLessThanOrEqual(1)
}

test('CA1 e CA2: dono vê vencidas no topo, cria conta Federação com organização e quita validando 409 em 375 px', async ({
  page,
}) => {
  const ambiente = await subirServidorContasPagarE2e(new Date('2026-06-15T15:00:00.000Z'))
  try {
    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)

    const nav = page.getByRole('navigation', { name: 'Funções do espaço' })
    await nav.getByRole('link', { name: 'Contas a pagar', exact: true }).click()
    await expect(page).toHaveURL(/\/contas$/)
    await expect(page.getByRole('heading', { name: 'Contas a pagar', exact: true })).toBeVisible()

    // Aluguel da sede (05/06) aparece em destaque na seção de vencidas no topo.
    const regiaoVencidas = page.getByRole('region', { name: 'Contas vencidas', exact: true })
    await expect(regiaoVencidas).toContainText('Aluguel da sede')
    await expect(regiaoVencidas).toContainText('Vencida há 10 dias')
    await expect(regiaoVencidas).toContainText('1.500,00')

    // Criar a conta "Federação" escolhendo a organização "Federação de Judô do RJ".
    await page.getByRole('button', { name: 'Nova conta', exact: true }).click()
    await page.getByLabel('Descrição', { exact: true }).fill('Federação')
    await page.getByLabel('Buscar organização', { exact: true }).fill('Federação')
    await page.getByLabel('Selecionar organização', { exact: true }).selectOption({ label: 'Federação de Judô do RJ' })
    await page.getByLabel('Categoria', { exact: true }).selectOption({ label: 'Federação' })
    await page.getByLabel('Valor (R$)', { exact: true }).fill('250,00')
    await page.getByLabel('Vencimento', { exact: true }).fill('2026-06-25')
    await page.getByRole('button', { name: 'Salvar conta', exact: true }).click()

    await expect(page.getByText('Conta salva.')).toBeVisible()

    // Confere no banco com poll que a conta foi gravada com a organização escolhida.
    await expect
      .poll(
        async () => {
          const res = await ambiente.banco.pglite.query<{
            descricao: string | null
            favorecido_organizacao_id: string | null
            valor_centavos: number
          }>(
            `select descricao, favorecido_organizacao_id, valor_centavos
             from public.contas_pagar
             where espaco_id = $1 and descricao = 'Federação'`,
            [DEMO_IDS.espacoA],
          )
          return res.rows[0] ?? null
        },
        { timeout: 10_000 },
      )
      .toEqual({
        descricao: 'Federação',
        favorecido_organizacao_id: DEMO_IDS.organizacaoFederacaoA,
        valor_centavos: 25000,
      })

    const regiaoProximas = page.getByRole('region', {
      name: 'A vencer nos próximos 30 dias',
      exact: true,
    })
    await expect(regiaoProximas).toContainText('Federação')
    await expect(regiaoProximas).toContainText('Federação de Judô do RJ')

    // Pagamento parcial devolve 409 e exibe erro claro sem marcar como paga.
    await page.getByRole('button', { name: 'Marcar como paga: Federação', exact: true }).click()
    await page.getByLabel('Valor pago (R$)', { exact: true }).fill('100,00')
    await page.getByRole('button', { name: 'Confirmar pagamento', exact: true }).click()
    await expect(page.getByText('Informe o valor integral da conta.')).toBeVisible()

    // Quitação integral conclui e aparece na aba Pagas.
    await page.getByLabel('Valor pago (R$)', { exact: true }).fill('250,00')
    await page.getByRole('button', { name: 'Confirmar pagamento', exact: true }).click()
    await expect(page.getByText('Pagamento registrado.')).toBeVisible()

    await page.getByRole('button', { name: 'Pagas', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Lista de contas', exact: true })).toContainText(
      'Federação',
    )
    await conferirSemRolagemHorizontal(page)
  } finally {
    await ambiente.fechar()
  }
})

test('CA3 e CA4: na véspera do vencimento o Hoje do dono mostra o cartão do aluguel, e a equipe não vê o cartão nem o menu', async ({
  browser,
}) => {
  // Relógio simulado em 04/06/2026: véspera do Aluguel da sede (05/06/2026).
  const ambiente = await subirServidorContasPagarE2e(new Date('2026-06-04T15:00:00.000Z'))
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const paginaDono = await contextoDono.newPage()
    await entrarComo(paginaDono, ambiente, DEMO_EMAILS.donoA)

    await expect(
      paginaDono.getByRole('heading', { name: 'Conta a pagar amanhã: Aluguel da sede', exact: true }),
    ).toBeVisible()
    await conferirSemRolagemHorizontal(paginaDono)

    await paginaDono.getByRole('link', { name: 'Ver contas a pagar', exact: true }).click()
    await expect(paginaDono).toHaveURL(/\/contas$/)
    await expect(paginaDono.getByText('Vence amanhã')).toBeVisible()

    // Equipe não vê o cartão no Hoje, não vê o menu "Contas a pagar" e recebe 403 na API.
    const paginaEquipe = await contextoEquipe.newPage()
    await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)

    await expect(paginaEquipe.getByText('Conta a pagar amanhã: Aluguel da sede')).toHaveCount(0)
    const navEquipe = paginaEquipe.getByRole('navigation', { name: 'Funções do espaço' })
    await expect(navEquipe.getByRole('link', { name: 'Contas a pagar' })).toHaveCount(0)

    const statusApi = await paginaEquipe.evaluate(async () => {
      const r = await fetch('/api/contas-pagar?escopo=proximos_30_dias', {
        credentials: 'same-origin',
      })
      return r.status
    })
    expect(statusApi).toBe(403)
  } finally {
    await contextoDono.close()
    await contextoEquipe.close()
    await ambiente.fechar()
  }
})
