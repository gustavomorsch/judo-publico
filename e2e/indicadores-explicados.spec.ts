import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import {
  acordos,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  recebimentos,
  registrarRecebimento,
} from '../src/blocos/dinheiro/index.ts'
import { metas } from '../src/blocos/gestao/index.ts'
import { espacos } from '../src/blocos/nucleo/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-ges5-indicadores-explicados'
const AGORA_E2E = new Date('2026-11-15T15:00:00.000Z')
const DONO_A: ContextoSessao = {
  usuarioId: DEMO_IDS.donoA,
  espacoId: DEMO_IDS.espacoA,
  papel: 'dono',
}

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

async function subirServidorCartoesE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_E2E })

  // Prepara um histórico limpo de cobranças no espaço A para provar no navegador real:
  // Em atraso hoje = R$ 640,00; meta = R$ 300,00; outubro = R$ 820,00.
  await banco.db.transaction(async (tx) => {
    await tx.delete(acordos).where(eq(acordos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
  })

  const executar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

  // Cobrança vencida em outubro (R$ 180,00) paga em novembro -> entra em outubro (parte dos R$ 820,00), zerada hoje.
  const cOutPagaNov = await criarCobranca(
    executar,
    DONO_A,
    {
      pagadorId: DEMO_IDS.maeA,
      vencimento: '2026-10-10',
      itens: [{ descricao: 'Mensalidade outubro', valorCentavos: 18_000 }],
    },
    { agora: new Date('2026-10-01T15:00:00.000Z') },
  )
  if (!cOutPagaNov.ok) throw new Error('Falha ao criar cobrança de outubro paga em novembro')
  const recNov = await registrarRecebimento(
    executar,
    DONO_A,
    cOutPagaNov.dados.id,
    { valorCentavos: 18_000, forma: 'pix', recebidoEm: '2026-11-03T15:00:00.000Z' },
    { agora: new Date('2026-11-03T15:00:00.000Z') },
  )
  if (!recNov.ok) throw new Error('Falha ao registrar recebimento em novembro')

  // Cobrança vencida em outubro ainda em atraso (R$ 640,00) -> entra em outubro (640 + 180 = 820) e em novembro (640).
  const cOutAberta = await criarCobranca(
    executar,
    DONO_A,
    {
      pagadorId: DEMO_IDS.carlaA,
      vencimento: '2026-10-12',
      itens: [{ descricao: 'Mensalidades vencidas', valorCentavos: 64_000 }],
    },
    { agora: new Date('2026-10-02T15:00:00.000Z') },
  )
  if (!cOutAberta.ok) throw new Error('Falha ao criar cobrança em atraso')

  await banco.db
    .update(metas)
    .set({ valorAlvo: 30_000 })
    .where(and(eq(metas.espacoId, DEMO_IDS.espacoA), eq(metas.indicadorId, 'dinheiro.em_atraso')))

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
    agora: () => AGORA_E2E,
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
      return new Response(JSON.stringify({ id: 'e2e_ges5' }), { status: 200 })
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

  return {
    baseUrl: `http://127.0.0.1:${endereco.port}`,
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
  ambiente: Awaited<ReturnType<typeof subirServidorCartoesE2e>>,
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

test('GES.5 em 375 px: abre cartão explicado com quatro partes, grava toque, navega para atrasos, troca dicionário e bloqueia equipe', async ({
  browser,
}) => {
  const ambiente = await subirServidorCartoesE2e()
  const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    const paginaDono = await contextoDono.newPage()
    await entrarComo(paginaDono, ambiente, DEMO_EMAILS.donoA)

    // 1) Painel financeiro: abre "Em atraso (total)" com quatro partes e linha exata do CA2.
    await paginaDono.goto(`${ambiente.baseUrl}/painel/financeiro`)
    const secaoFin = paginaDono.getByRole('region', { name: 'Entenda seus números' })
    await expect(secaoFin).toBeVisible()

    const botaoAtraso = secaoFin.getByRole('button', { name: /Em atraso \(total\)/i })
    await expect(botaoAtraso).toContainText('R$ 640,00')
    const caixaBotao = await botaoAtraso.boundingBox()
    expect(caixaBotao?.height ?? 0).toBeGreaterThanOrEqual(44)

    await botaoAtraso.click()
    const cartao = paginaDono.getByRole('article', { name: 'Em atraso (total)' })
    await expect(cartao).toBeVisible()
    await expect(cartao.locator('h4')).toHaveText([
      'O que é',
      'Como está',
      'O que mexe nele',
      'Próxima ação',
    ])
    await expect(
      cartao.getByText('R$ 640,00 · meta R$ 300,00 · outubro R$ 820,00', { exact: true }),
    ).toBeVisible()
    await expect(cartao).toContainText('Melhorou até hoje')
    await conferirSemRolagemHorizontal(paginaDono)

    // Conta toques antes da ação pela rota demo.
    const antes = await paginaDono.evaluate(async () => {
      const r = await fetch('/api/demo/painel/toques', { credentials: 'same-origin' })
      return (await r.json()) as { toques: Array<{ id: string; indicadorId: string; tocadoEm: string }> }
    })

    // CA3 e CA4: botão da próxima ação leva para /cobrancas/atrasos e registra toque no banco.
    await cartao.getByRole('button', { name: 'Ver atrasos e acordos' }).click()
    await expect(paginaDono).toHaveURL(/\/cobrancas\/atrasos$/)
    await expect(paginaDono.getByRole('heading', { name: 'Atrasos e acordos' })).toBeVisible()

    const depois = await paginaDono.evaluate(async () => {
      const r = await fetch('/api/demo/painel/toques', { credentials: 'same-origin' })
      return (await r.json()) as { toques: Array<{ id: string; indicadorId: string; tocadoEm: string }> }
    })
    expect(depois.toques.length).toBe(antes.toques.length + 1)
    expect(depois.toques[0]?.indicadorId).toBe('dinheiro.em_atraso')
    expect(depois.toques[0]?.tocadoEm).toBeTruthy()

    // 2) Ao trocar para mês anterior no painel financeiro, a seção some.
    await paginaDono.goto(`${ambiente.baseUrl}/painel/financeiro`)
    await expect(paginaDono.getByRole('region', { name: 'Entenda seus números' })).toBeVisible()
    await paginaDono.getByRole('button', { name: 'Mês anterior', exact: true }).click()
    await expect(paginaDono.getByRole('region', { name: 'Entenda seus números' })).toHaveCount(0)

    // 3) CA5: troca "aluno" por "estudante" e confere no painel de clientes em 375 px sem rolagem horizontal.
    await ambiente.banco.db
      .update(espacos)
      .set({
        dicionario: {
          cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
        },
      })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    await paginaDono.goto(`${ambiente.baseUrl}/painel/clientes`)
    const secaoClientes = paginaDono.getByRole('region', { name: 'Entenda seus números' })
    await expect(secaoClientes).toBeVisible()
    await secaoClientes.getByRole('button', { name: /Frequência média/i }).click()

    const cartaoFreq = paginaDono.getByRole('article', { name: 'Frequência média' })
    await expect(cartaoFreq).toBeVisible()
    await expect(cartaoFreq).toContainText('estudantes')
    await expect(cartaoFreq).not.toContainText(/\balunos?\b/i)
    await conferirSemRolagemHorizontal(paginaDono)

    // 4) Equipe recebe 403 nas rotas da API.
    const paginaEquipe = await contextoEquipe.newPage()
    await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)
    const statusEquipe = await paginaEquipe.evaluate(async () => {
      const rGet = await fetch('/api/painel/cartoes?painel=financeiro', { credentials: 'same-origin' })
      const rPost = await fetch('/api/painel/cartoes/toques', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ indicadorId: 'dinheiro.em_atraso' }),
      })
      return { get: rGet.status, post: rPost.status }
    })
    expect(statusEquipe).toEqual({ get: 403, post: 403 })
  } finally {
    await contextoDono.close()
    await contextoEquipe.close()
    await ambiente.fechar()
  }
})
