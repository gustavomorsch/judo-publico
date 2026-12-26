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
import { criarGrupo, criarPessoas } from '../tests/fixtures/painel-clientes.ts'
import { criarPiorCasoAlertas, NOME_ALERTA_LIMITE, TOTAL_ALERTAS_LIMITE } from '../tests/fixtures/retencao.pior-caso.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-ges3-painel-clientes'
const AGORA_E2E = new Date('2026-11-15T15:00:00.000Z')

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

async function subirServidorPainelClientesE2e(agoraFixo: Date) {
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
      return new Response(JSON.stringify({ id: 'e2e_painel_clientes' }), { status: 200 })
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
  ambiente: Awaited<ReturnType<typeof subirServidorPainelClientesE2e>>,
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

test('GES.3 em 375 px: dono abre o painel, as listas e a tabela no pior caso; equipe não vê o menu e recebe 403', async ({
  browser,
}) => {
  const ambiente = await subirServidorPainelClientesE2e(AGORA_E2E)
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const { banco } = ambiente
    // Nome de grupo no limite do cadastro e sem espaço para quebrar.
    const nomeGrupo = 'Extraordinariamente'.repeat(7).slice(0, 120)
    const grupo = await criarGrupo(banco, { nome: nomeGrupo, capacidade: 500 })
    await criarPessoas(banco, [
      { nome: 'Lia Nova', vinculos: [{ grupo, de: '2026-11-03' }] },
      { nome: 'Rui Saiu', vinculos: [{ grupo, de: '2026-03-01', ate: '2026-11-10', motivo: 'mudou_de_cidade' }] },
    ])
    await criarPiorCasoAlertas(banco)
    // Ana em dois grupos: aparece nas duas linhas e uma vez no total.
    await banco.pglite.query(
      `insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em)
       values (gen_random_uuid(), $1, $2, $3, $4, '2026-03-01')`,
      [DEMO_IDS.espacoA, DEMO_IDS.anaA, grupo.id, grupo.localId],
    )

    const pagina = await contextoDono.newPage()
    await entrarComo(pagina, ambiente, DEMO_EMAILS.donoA)
    // O número do cartão do Hoje é o mesmo do painel.
    const total = TOTAL_ALERTAS_LIMITE.toLocaleString('pt-BR')
    await expect(pagina.getByText(new RegExp(`${TOTAL_ALERTAS_LIMITE}|${total}`)).first()).toBeVisible()

    await pagina
      .getByRole('navigation', { name: 'Funções do espaço' })
      .getByRole('link', { name: 'Painel de alunos', exact: true })
      .click()
    await expect(pagina).toHaveURL(/\/painel\/clientes$/)
    await expect(pagina.getByRole('heading', { name: 'Painel de alunos', exact: true })).toBeVisible()
    await expect(pagina.getByRole('button', { name: 'Entradas: 1', exact: true })).toBeVisible()
    await expect(pagina.getByRole('heading', { name: 'Metas', exact: true })).toBeVisible()
    await expect(pagina.getByText(/meta 22/)).toBeVisible()
    await conferirSemRolagemHorizontal(pagina)

    await pagina.getByRole('button', { name: `Em risco: ${total}`, exact: true }).click()
    await expect(pagina.getByRole('heading', { name: `Em risco hoje (${total})`, exact: true })).toBeFocused()
    await expect(pagina.getByRole('link', { name: NOME_ALERTA_LIMITE.trim() })).toBeVisible()
    await expect(pagina.getByText('Frequência caiu de 100% para 0%').first()).toBeVisible()
    await conferirSemRolagemHorizontal(pagina)

    await pagina.getByRole('button', { name: 'Mudou de cidade: 1', exact: true }).click()
    await expect(pagina.getByRole('link', { name: 'Rui Saiu', exact: true })).toBeVisible()

    // A tabela cabe na tela com o nome mais longo, também a 320 px.
    await expect(pagina.getByRole('link', { name: `Ocupação de ${nomeGrupo}: 2 de 500 (0%)` })).toBeVisible()
    await pagina.getByRole('button', { name: `Em risco em ${nomeGrupo}: 1`, exact: true }).click()
    await expect(pagina.getByRole('link', { name: NOME_ALERTA_LIMITE.trim() })).toBeVisible()
    for (const width of [375, 320]) {
      await pagina.setViewportSize({ width, height: 812 })
      await conferirSemRolagemHorizontal(pagina)
      const estouro = await pagina
        .locator('table')
        .evaluateAll((tabelas) => tabelas.filter((t) => t.scrollWidth > t.parentElement!.clientWidth + 1).length)
      expect(estouro).toBe(0)
    }
    await pagina.setViewportSize({ width: 375, height: 812 })
    if (process.env.CAPTURA_GES3) await pagina.screenshot({ path: process.env.CAPTURA_GES3, fullPage: true })

    // Ativos abre a lista de alunos já filtrada.
    await pagina.getByRole('link', { name: /^Ativos: / }).click()
    await expect(pagina).toHaveURL(/\/clientes\?.*situacao=ativos/)
    await expect(pagina.getByText('Lia Nova', { exact: true })).toBeVisible()

    const paginaEquipe = await contextoEquipe.newPage()
    await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)
    await expect(paginaEquipe.getByRole('link', { name: 'Painel de alunos', exact: true })).toHaveCount(0)
    await paginaEquipe.goto(`${ambiente.baseUrl}/painel/clientes`)
    await expect(paginaEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()
    const status = await paginaEquipe.evaluate(
      async () => (await fetch('/api/painel/clientes', { credentials: 'same-origin' })).status,
    )
    expect(status).toBe(403)
  } finally {
    await contextoDono.close()
    await contextoEquipe.close()
    await ambiente.fechar()
  }
})
