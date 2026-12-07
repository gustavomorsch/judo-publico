import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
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
import { NOME_GRUPO_HOJE_LIMITE, NOME_LOCAL_HOJE_LIMITE } from '../tests/fixtures/agenda-hoje.pior-caso.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-pre6-'.padEnd(40, '0')
// Hoje (data real em America/Sao_Paulo, UTC-3) às 18:15: a aula das 17:00 terminou há 15 minutos.
// O dia não pode ser fixo: o gatilho de presencas (0052) confere o prazo de correção da equipe pela
// data real do banco, e uma data fixa passa a falhar dois dias depois.
const HOJE_SP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
const AGORA_FIXO = new Date(`${HOJE_SP}T21:15:00.000Z`)
// A aula de 3 dias atrás que o seed deixa sem chamada, no formato da tela (dd/mm/aaaa).
const DIA_TRES_DIAS_ATRAS = (() => {
  const [ano, mes, dia] = HOJE_SP.split('-').map(Number)
  const data = new Date(Date.UTC(ano!, mes! - 1, dia! - 3))
  return `${String(data.getUTCDate()).padStart(2, '0')}/${String(data.getUTCMonth() + 1).padStart(2, '0')}/${data.getUTCFullYear()}`
})()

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

async function subirServidorPre6E2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })
  // A turma do Rodolfo só tem aula das 17:00 às terças e quintas; nos outros dias o teste cria a de hoje.
  await banco.db.execute(sql`
    insert into public.compromissos (espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    select ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid,
      ${HOJE_SP}::date, '17:00'::time, 60, 'extra'
    where not exists (select 1 from public.compromissos c where c.espaco_id = ${DEMO_IDS.espacoA}::uuid
      and c.grupo_id = ${DEMO_IDS.grupoA}::uuid and c.dia = ${HOJE_SP}::date and c.hora_inicio = '17:00'::time)
  `)

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_pre6',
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
      return new Response(JSON.stringify({ id: 'e2e_pre6' }), { status: 200 })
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

test('PRE.6 (375px + pior caso): Rodolfo faz chamada pendente das 17h às 18h15 e dono resolve Aulas sem chamada de 3 dias atrás', async ({
  browser,
}) => {
  const amb = await subirServidorPre6E2e()
  const ctxEquipe = await browser.newContext()
  const ctxDono = await browser.newContext()
  try {
    // 1. Professor Rodolfo (equipe) abre o Hoje às 18h15:
    // vê a aula das 17:00 como "Chamada pendente" com botão "Fazer chamada",
    // vê a das 18:30 como "Chamada a fazer", e não vê o cartão "Aulas sem chamada" do dono.
    const pageEquipe = await ctxEquipe.newPage()
    await amb.entrarCom(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe).toHaveURL(/\/hoje$/)
    await expect(pageEquipe.getByRole('heading', { name: 'Aulas sem chamada' })).toHaveCount(0)

    const listaEquipe = pageEquipe.getByRole('list', { name: 'Cartões de hoje' })
    const cartao17 = listaEquipe.locator(':scope > li').filter({ has: pageEquipe.getByText('17:00', { exact: true }) })
    await expect(cartao17).toHaveCount(1)
    await expect(cartao17).toContainText('Chamada pendente')

    const cartao1830 = listaEquipe.locator(':scope > li').filter({ has: pageEquipe.getByText('18:30', { exact: true }) })
    await expect(cartao1830).toHaveCount(1)
    await expect(cartao1830).toContainText('Chamada a fazer')
    expect(await pageEquipe.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // 2. Rodolfo faz a chamada das 17:00 pelo cartão -> volta ao Hoje e a aula das 17:00 passa para "Chamada feita".
    await cartao17.getByRole('link', { name: 'Fazer chamada' }).click()
    await expect(pageEquipe.getByRole('button', { name: 'Fechar chamada', exact: true })).toBeVisible()
    await pageEquipe.getByRole('button', { name: 'Fechar chamada', exact: true }).click()
    await expect(pageEquipe.getByText('Chamada feita.')).toBeVisible()

    await pageEquipe.getByRole('link', { name: 'Hoje', exact: true }).click()
    await expect(pageEquipe).toHaveURL(/\/hoje$/)
    const cartao17Apos = pageEquipe
      .getByRole('list', { name: 'Cartões de hoje' })
      .locator(':scope > li')
      .filter({ has: pageEquipe.getByText('17:00', { exact: true }) })
    await expect(cartao17Apos).toContainText('Chamada feita')
    await expect(cartao17Apos).not.toContainText('Chamada pendente')

    // Equipe tentando acessar /presencas/sem-registro diretamente vê acesso restrito.
    await pageEquipe.goto(`${amb.baseUrl}/presencas/sem-registro`)
    await expect(pageEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()

    // 3. Dono vê o cartão "Aulas sem chamada" com contagem 1 (aula de 3 dias atrás),
    // abre /presencas/sem-registro (inclusive em pior caso e 200% zoom sem overflow) e resolve a chamada atrasada.
    await amb.banco.db.execute(
      sql`update public.grupos set nome = ${NOME_GRUPO_HOJE_LIMITE} where id = ${DEMO_IDS.grupoA}::uuid`,
    )
    await amb.banco.db.execute(
      sql`update public.locais set nome = ${NOME_LOCAL_HOJE_LIMITE} where id = ${DEMO_IDS.localColegioX}::uuid`,
    )

    const pageDono = await ctxDono.newPage()
    await amb.entrarCom(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono).toHaveURL(/\/hoje$/)

    const cartaoSemChamada = pageDono
      .getByRole('list', { name: 'Cartões de hoje' })
      .locator(':scope > li')
      .filter({ has: pageDono.getByRole('heading', { name: 'Aulas sem chamada' }) })
    await expect(cartaoSemChamada).toHaveCount(1)
    await expect(cartaoSemChamada).toContainText('1')
    await expect(cartaoSemChamada).toContainText('aula após o prazo de correção')

    await cartaoSemChamada.getByRole('link', { name: 'Ver aulas' }).click()
    await expect(pageDono).toHaveURL(/\/presencas\/sem-registro$/)
    await expect(pageDono.getByRole('heading', { name: 'Aulas sem chamada' })).toBeVisible()
    await expect(pageDono.getByText(`${DIA_TRES_DIAS_ATRAS} 17:00`)).toBeVisible()
    await expect(pageDono.getByText(NOME_GRUPO_HOJE_LIMITE)).toBeVisible()
    await expect(pageDono.getByText(NOME_LOCAL_HOJE_LIMITE)).toBeVisible()

    // Sem overflow horizontal em 320, 375, 768 e 1280 px com fonte a 200%.
    for (const largura of [320, 375, 768, 1280]) {
      await pageDono.setViewportSize({ width: largura, height: 812 })
      await pageDono.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
    }
    await pageDono.setViewportSize({ width: 375, height: 812 })
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // Dono faz a chamada atrasada (permitido após o prazo da equipe) e a lista fica vazia.
    await pageDono.getByRole('link', { name: 'Fazer chamada' }).click()
    await expect(pageDono.getByRole('button', { name: 'Fechar chamada', exact: true })).toBeVisible()
    await pageDono.getByRole('button', { name: 'Fechar chamada', exact: true }).click()
    await expect(pageDono.getByText('Chamada feita.')).toBeVisible()

    await pageDono.goto(`${amb.baseUrl}/presencas/sem-registro`)
    await expect(pageDono.getByText('Nenhuma aula sem chamada')).toBeVisible()

    await pageDono.getByRole('link', { name: 'Voltar para Hoje' }).first().click()
    await expect(pageDono).toHaveURL(/\/hoje$/)
    await expect(pageDono.getByRole('heading', { name: 'Aulas sem chamada' })).toHaveCount(0)
  } finally {
    await ctxEquipe.close()
    await ctxDono.close()
    await amb.fechar()
  }
})
