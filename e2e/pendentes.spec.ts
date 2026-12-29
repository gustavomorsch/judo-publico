import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { contatosRecebidos } from '../src/blocos/atendimento/index.ts'
import { pessoas } from '../src/blocos/pessoas/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-atd4-pendentes-'.padEnd(40, '0')
const AGORA_E2E = new Date('2026-11-20T12:00:00.000Z')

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
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_E2E })

  // Nome longo em Carla para exercitar quebra de linha em 375 px sem rolagem horizontal.
  await banco.db
    .update(pessoas)
    .set({ nome: 'Carla Aparecida Conceição Albuquerque Fernandes de Oliveira Souza' })
    .where(eq(pessoas.id, DEMO_IDS.carlaA))

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_atd4',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: () => AGORA_E2E,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistemaSemEspaco: (_env, fn) =>
      comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_atd4' }), { status: 200 })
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

async function semRolagemHorizontal(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
}

test('ATD.4: Hoje mostra "3 pendentes", abre /pendentes em 375 px sem rolagem horizontal, resolve item e equipe não tem acesso', async ({ browser }) => {
  test.setTimeout(120_000)
  const amb = await subirServidorE2e()
  try {
    // 1) Dono entra no Hoje, vê cartão "3 pendentes" e abre /pendentes pelo link.
    const ctxDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const dono = await ctxDono.newPage()
    await amb.entrarCom(dono, DEMO_EMAILS.donoA)

    await expect(dono.getByRole('heading', { name: 'Hoje' })).toBeVisible()
    await expect(dono.getByRole('heading', { name: '3 pendentes' })).toBeVisible()
    await semRolagemHorizontal(dono)

    await dono.getByRole('link', { name: 'Abrir pendentes' }).click()
    await expect(dono).toHaveURL(/\/pendentes$/)
    await expect(dono.getByRole('heading', { name: 'Pendentes' })).toBeVisible()

    // Mostra os 3 contatos do seed de idades diferentes (2 dias, 3 horas e 25 min), incluindo nome longo e desconhecido.
    await expect(dono.getByText('Carla Aparecida Conceição Albuquerque Fernandes de Oliveira Souza')).toBeVisible()
    await expect(dono.getByText('Responsável de Ana Souza e Bento Souza')).toBeVisible()
    await expect(dono.getByText('há 2 dias')).toBeVisible()
    await expect(dono.getByText('(21) 99999-0993')).toBeVisible()
    await expect(dono.getByText('há 3 horas')).toBeVisible()
    await expect(dono.getByText('(21) 99999-0991')).toBeVisible()
    await expect(dono.getByText('há 25 min')).toBeVisible()
    await semRolagemHorizontal(dono)

    // Link "Abrir conversa" aponta para wa.me em nova aba (target=_blank).
    const linkRecente = dono.getByRole('link', { name: 'Abrir conversa com (21) 99999-0991' })
    await expect(linkRecente).toHaveAttribute('href', 'https://wa.me/5521999990991')
    await expect(linkRecente).toHaveAttribute('target', '_blank')

    // Clica "Resolvido" no contato de 25 min: some da lista e contagem passa para 2 pendentes.
    await dono.getByRole('button', { name: 'Marcar (21) 99999-0991 como resolvido' }).click()
    await expect(dono.getByText('Contato marcado como resolvido.')).toBeVisible()
    await expect(dono.getByText('2 pendentes')).toBeVisible()
    await expect(dono.getByText('(21) 99999-0991')).toHaveCount(0)
    await semRolagemHorizontal(dono)

    // Volta para o Hoje: cartão atualizou para "2 pendentes".
    await dono.getByRole('link', { name: 'Hoje', exact: true }).click()
    await expect(dono.getByRole('heading', { name: '2 pendentes' })).toBeVisible()

    // Garante que existe um contato extra apenas para conferir banco direto: resolvido_por foi gravado.
    const [resolvido] = await amb.banco.db
      .select({
        resolvidoPor: contatosRecebidos.resolvidoPor,
        situacao: contatosRecebidos.situacao,
      })
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoDesconhecidoA))
    expect(resolvido).toEqual({ resolvidoPor: DEMO_IDS.donoA, situacao: 'pendente' })
    await ctxDono.close()

    // 2) Equipe não vê o cartão no Hoje, não vê link no menu e é barrada em /pendentes.
    const ctxEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const equipe = await ctxEquipe.newPage()
    await amb.entrarCom(equipe, DEMO_EMAILS.equipeA)
    await expect(equipe.getByRole('heading', { name: 'Hoje' })).toBeVisible()
    await expect(equipe.getByRole('heading', { name: /pendente/i })).toHaveCount(0)
    await expect(equipe.getByRole('link', { name: 'Pendentes' })).toHaveCount(0)

    await equipe.goto(`${amb.baseUrl}/pendentes`)
    await expect(equipe.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    await semRolagemHorizontal(equipe)
    await ctxEquipe.close()
  } finally {
    await amb.fechar()
  }
})
