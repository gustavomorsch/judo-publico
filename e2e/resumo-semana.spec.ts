import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarCobranca, registrarRecebimento } from '../src/blocos/dinheiro/index.ts'
import { ROTINAS_GESTAO } from '../src/blocos/gestao/index.ts'
import { executarRodadaAgendadorNoBanco } from '../src/servidor/agendador.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-ges6-resumo-semana'
// Segunda, 16/11/2026, 7h em São Paulo.
const AGORA_E2E = new Date('2026-11-16T10:00:00.000Z')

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

async function subirServidorResumoE2e(agoraFixo: Date) {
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
      return new Response(JSON.stringify({ id: 'e2e_resumo_semana' }), { status: 200 })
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

async function preencherLogin(page: Page, ambiente: Awaited<ReturnType<typeof subirServidorResumoE2e>>, email: string) {
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await Promise.all(ambiente.tarefas.splice(0))
  const codigo = ambiente.codigosEnviados.filter((c) => c.email === email).at(-1)?.codigo
  expect(codigo).toMatch(/^\d{6}$/)
  await page.getByLabel('Código de 6 dígitos').fill(codigo!)
  await page.getByRole('button', { name: 'Entrar' }).click()
}

async function conferirSemRolagemHorizontal(page: Page) {
  const excesso = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(excesso).toBeLessThanOrEqual(1)
}

const VALOR_LIMITE = 99_999_999

// Pior caso: nome do espaço e do termo sem espaço para quebrar e valores no limite.
async function prepararPiorCaso(banco: BancoTeste) {
  const longo = 'Extraordinariamente'.repeat(7)
  const { espacoA, pessoaA1, maeA, metaAbaixoA, donoA } = DEMO_IDS
  await banco.pglite.query(
    `update public.espacos set nome = $2, criado_em = '2026-01-01T12:00:00Z',
       dicionario = jsonb_build_object('cliente', jsonb_build_object('singular', $3::text, 'plural', $3::text, 'genero', 'm'))
     where id = $1`,
    [espacoA, longo.slice(0, 100), longo.slice(0, 40)],
  )
  await banco.pglite.query(
    `update public.metas set criado_em = '2026-11-01T12:00:00Z', valor_alvo = case when id = $2 then 999999999 else valor_alvo end
     where espaco_id = $1`,
    [espacoA, metaAbaixoA],
  )
  const dono = { usuarioId: donoA, espacoId: espacoA, papel: 'dono' as const }
  const executar: Parameters<typeof criarCobranca>[0] = (contexto, fn) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  const cobranca = await criarCobranca(
    executar,
    dono,
    { pagadorId: maeA, vencimento: '2026-11-10', itens: [{ descricao: 'Teste', valorCentavos: VALOR_LIMITE }] },
    { agora: AGORA_E2E },
  )
  if (!cobranca.ok) throw new Error(cobranca.message)
  const recebimento = await registrarRecebimento(
    executar,
    dono,
    cobranca.dados.id,
    { valorCentavos: VALOR_LIMITE, forma: 'pix', recebidoEm: '2026-11-11T15:00:00.000Z' },
    { agora: AGORA_E2E },
  )
  if (!recebimento.ok) throw new Error(recebimento.message)
  await banco.pglite.query(`update public.mensagens set origem_bloco = 'demo' where espaco_id = $1`, [espacoA])
  await banco.pglite.query(
    `insert into public.mensagens (id, espaco_id, pessoa_id, telefone, modelo_chave, texto_final, origem_bloco, chave_idempotencia, situacao, enviada_em)
     select gen_random_uuid(), $1, $2, '+5521999990020', 'lembrete_antes', 'Teste.', 'dinheiro', gen_random_uuid()::text, 'enviada', '2026-11-11T15:00:00Z'
     from generate_series(1, 1234)`,
    [espacoA, pessoaA1],
  )
}

test('GES.6 em 375 px: o link do e-mail da segunda abre o resumo depois do login; equipe recebe 403', async ({ browser }) => {
  const ambiente = await subirServidorResumoE2e(AGORA_E2E)
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    await prepararPiorCaso(ambiente.banco)
    const avisos: Array<{ to: string[]; text: string }> = []
    await executarRodadaAgendadorNoBanco(ambiente.banco.db, {
      gatilho: 'hora',
      agora: AGORA_E2E,
      rotinas: ROTINAS_GESTAO,
      env: {
        AMBIENTE: 'teste',
        APP_URL: ambiente.baseUrl,
        RESEND_API_KEY: 're_teste_e2e',
        EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      },
      fetchEmail: async (_url, init) => {
        avisos.push(JSON.parse(String(init?.body)) as (typeof avisos)[number])
        return new Response(JSON.stringify({ id: 'e2e_resumo_semana' }), { status: 200 })
      },
    })
    const aviso = avisos.find((a) => a.to[0] === DEMO_EMAILS.donoA)
    const link = aviso!.text.match(/http:\S+/)![0]
    expect(link).toBe(`${ambiente.baseUrl}/resumo/semana/2026-S46?espaco=${DEMO_IDS.espacoA}`)

    // Sem login: passa pelo código e chega ao resumo, não ao Hoje.
    const pagina = await contextoDono.newPage()
    await pagina.goto(link)
    await expect(pagina).toHaveURL(/\/entrar$/)
    await preencherLogin(pagina, ambiente, DEMO_EMAILS.donoA)
    await expect(pagina).toHaveURL(/\/resumo\/semana\/2026-S46/)
    await expect(pagina.getByRole('heading', { name: 'Resumo da semana', level: 1 })).toBeVisible()
    await expect(pagina.getByText('09/11/2026 a 15/11/2026')).toBeVisible()
    // O recebimento do pior caso mais os R$ 230,00 do seed na mesma semana.
    await expect(pagina.getByText('R$ 1.000.229,99')).toBeVisible()
    await expect(pagina.getByText('1.234 lembretes de pagamento')).toBeVisible()
    await expect(pagina.getByText(/meta 999\.999\.999/)).toBeVisible()
    for (const width of [375, 320]) {
      await pagina.setViewportSize({ width, height: 812 })
      await conferirSemRolagemHorizontal(pagina)
    }
    await pagina.setViewportSize({ width: 375, height: 812 })
    if (process.env.CAPTURA_GES6) await pagina.screenshot({ path: process.env.CAPTURA_GES6, fullPage: true })

    await pagina.getByRole('link', { name: 'Semana anterior' }).click()
    await expect(pagina).toHaveURL(/\/resumo\/semana\/2026-S45$/)
    await expect(pagina.getByText('02/11/2026 a 08/11/2026')).toBeVisible()
    // Pelo menu, abre a última semana completa.
    await pagina
      .getByRole('navigation', { name: 'Funções do espaço' })
      .getByRole('link', { name: 'Resumo da semana', exact: true })
      .click()
    await expect(pagina).toHaveURL(/\/resumo\/semana$/)
    await expect(pagina.getByText('09/11/2026 a 15/11/2026')).toBeVisible()
    await pagina.goto(`${ambiente.baseUrl}/resumo/semana/2026-S50`)
    await expect(pagina.getByRole('alert')).toContainText('Essa semana ainda não começou.')

    const paginaEquipe = await contextoEquipe.newPage()
    await paginaEquipe.goto(`${ambiente.baseUrl}/entrar`)
    await preencherLogin(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)
    await expect(paginaEquipe).toHaveURL(/\/hoje$/)
    await expect(paginaEquipe.getByRole('link', { name: 'Resumo da semana', exact: true })).toHaveCount(0)
    await paginaEquipe.goto(link)
    await expect(paginaEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()
    const status = await paginaEquipe.evaluate(
      async () => (await fetch('/api/resumo/semana/2026-S46', { credentials: 'same-origin' })).status,
    )
    expect(status).toBe(403)
  } finally {
    await contextoDono.close()
    await contextoEquipe.close()
    await ambiente.fechar()
  }
})
