import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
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
import { gerarId } from '../src/blocos/nucleo/index.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-pes8-matricula-12345'
// Este cenário testa mudanças para hoje na escola de demonstração, no fuso de São Paulo.
// O CI usa UTC por padrão; entre 21h e 24h em Brasília isso agendaria a mudança para amanhã.
test.use({ timezoneId: 'America/Sao_Paulo' })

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

function responderComGzip(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  corpo: Buffer,
): void {
  const aceitaGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip')
  if (aceitaGzip && corpo.byteLength > 256) {
    const comprimido = gzipSync(corpo)
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' })
    res.end(comprimido)
    return
  }
  res.writeHead(status, headers)
  res.end(corpo)
}

async function servirArquivoEstatico(
  req: IncomingMessage,
  caminhoUrl: string,
  res: ServerResponse,
): Promise<void> {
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
    responderComGzip(req, res, 200, { 'Content-Type': tipo }, conteudo)
  } catch {
    const html = await readFile(resolve(PASTA_WEB, 'index.html'))
    responderComGzip(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8' }, html)
  }
}

async function subirServidorMatriculaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  // Segunda turma no espaço A, para trocar de turma.
  await banco.db.execute(sql`
    insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
    values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localA}::uuid, 'Infantil Sede', array[1, 3]::smallint[], '18:00'::time, 60, '2026-01-01'::date)
  `)

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_ficha',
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
      return new Response(JSON.stringify({ id: 'e2e_ficha' }), { status: 200 })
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
      const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
      const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
      const cabecalhos: Record<string, string> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          cabecalhos[chave] = valor
        }
      })
      if (cookies.length > 0) {
        res.setHeader('set-cookie', cookies)
      }
      const bytes = Buffer.from(await resposta.arrayBuffer())
      responderComGzip(req, res, resposta.status, cabecalhos, bytes)
      return
    }
    await servirArquivoEstatico(req, urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Falha ao abrir servidor local de E2E.')
  }
  const baseUrl = `http://127.0.0.1:${endereco.port}`

  async function autenticarNaTela(page: Page, email: string) {
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await Promise.all(tarefas.splice(0))
    const ultimo = codigosEnviados.at(-1)
    expect(ultimo?.email).toBe(email)
    await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return { baseUrl, autenticarNaTela, fechar }
}

test('PES.8 (375px): dono troca o Gabriel de turma, encerra a matrícula do Davi e reabre, sem overflow horizontal', async ({ page }) => {
  const ambiente = await subirServidorMatriculaE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Trocar de turma, a partir de hoje.
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Matrícula' })).toBeVisible()
    await page.getByRole('button', { name: 'Trocar de turma: Infantil 6 a 9' }).click()
    const troca = page.getByRole('form', { name: 'Trocar de turma' })
    await troca.getByLabel('Turma').selectOption({ label: 'Infantil Sede (Sede Judô Exemplo)' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await troca.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByRole('status')).toHaveText('Mudou de turma.')
    await expect(page.getByRole('list', { name: 'Matrículas' }).getByText('Infantil Sede (Sede Judô Exemplo)')).toBeVisible()
    await expect(page.getByRole('list', { name: 'Linha do tempo' }).getByText(/^Mudou de turma: Infantil 6 a 9 \(Colégio X\) para Infantil Sede/)).toBeVisible()

    // Encerrar hoje e reabrir.
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA2}`)
    await page.getByRole('button', { name: 'Encerrar matrícula: Infantil 6 a 9' }).click()
    const encerrar = page.getByRole('form', { name: 'Encerrar matrícula' })
    await encerrar.getByLabel('Motivo da saída').selectOption({ label: 'Mudou de cidade' })
    await encerrar.getByRole('button', { name: 'Confirmar saída' }).click()
    await expect(page.getByRole('status')).toHaveText('Matrícula encerrada.')
    await expect(page.getByText(/^Inativo desde \d{2}\/\d{4}\.$/)).toBeVisible()
    await expect(page.getByText(/· Inativo, saiu em/)).toBeVisible()

    await page.getByRole('button', { name: 'Reabrir matrícula' }).click()
    const reabrir = page.getByRole('form', { name: 'Reabrir matrícula' })
    await expect(reabrir.getByLabel('Turma')).not.toHaveValue('')
    await reabrir.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByRole('status')).toHaveText('Matrícula reaberta.')
    await expect(page.getByRole('list', { name: 'Linha do tempo' }).getByText('Voltou para Infantil 6 a 9 (Colégio X)')).toBeVisible()

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('PES.8 (375px): Rodolfo (papel equipe) vê a matrícula na ficha sem os botões', async ({ page }) => {
  const ambiente = await subirServidorMatriculaE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Matrícula' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Trocar de turma|Encerrar|Reabrir/ })).toHaveCount(0)
  } finally {
    await ambiente.fechar()
  }
})
