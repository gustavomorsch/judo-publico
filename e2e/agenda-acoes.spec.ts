import { sql } from 'drizzle-orm'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { executarRodadaAgendadorNoBanco } from '../src/servidor/agendador.ts'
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
const SEGREDO_E2E = 'e2e-agd5-acoes-'.padEnd(40, '0')
// Segunda-feira 2026-11-30 09:00 em America/Sao_Paulo: semana de 30/11 a 06/12 com Ter (01/12) e Qui (03/12).
const RELOGIO_E2E = new Date('2026-11-30T12:00:00.000Z')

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

async function subirServidorAgendaAcoesE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: RELOGIO_E2E })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefasPendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_agd5',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: () => RELOGIO_E2E,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarAgendador: (_env, opcoes) => executarRodadaAgendadorNoBanco(banco.db, opcoes),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_demo_agenda' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefasPendentes.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const caminho = req.url ?? '/'
    if (caminho.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [chave, valor] of Object.entries(req.headers)) {
        if (Array.isArray(valor)) {
          for (const item of valor) headers.append(chave, item)
        } else if (valor !== undefined) {
          headers.set(chave, valor)
        }
      }
      const urlCompleta = `http://127.0.0.1:${porta}${caminho}`
      const resposta = await app.fetch(
        new Request(urlCompleta, {
          method: req.method,
          headers,
          body: corpo ? new Uint8Array(corpo) : undefined,
        }),
        env,
      )
      const setCookies = resposta.headers.getSetCookie()
      const cabecalhosSaida: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() === 'set-cookie') return
        cabecalhosSaida[chave] = valor
      })
      if (setCookies.length > 0) {
        cabecalhosSaida['set-cookie'] = setCookies
      }
      res.writeHead(resposta.status, cabecalhosSaida)
      const buf = Buffer.from(await resposta.arrayBuffer())
      res.end(buf)
      return
    }
    await servirArquivoEstatico(caminho, res)
  })

  await new Promise<void>((resolveOk) => servidor.listen(0, '127.0.0.1', resolveOk))
  const endereco = servidor.address()
  const porta = typeof endereco === 'object' && endereco ? endereco.port : 0

  return {
    banco,
    baseUrl: `http://127.0.0.1:${porta}`,
    codigosEnviados,
    aguardarEmails: async () => {
      await Promise.all(tarefasPendentes.splice(0))
    },
    fechar: async () => {
      await new Promise<void>((resolveOk) => servidor.close(() => resolveOk()))
      await banco.fechar()
    },
  }
}

async function entrarComoRahz(
  page: Page,
  servidor: Awaited<ReturnType<typeof subirServidorAgendaAcoesE2e>>,
) {
  await page.goto(`${servidor.baseUrl}/entrar`)
  await page.getByLabel('E-mail').fill(DEMO_EMAILS.membroAmbos)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  await servidor.aguardarEmails()

  const ultimo = [...servidor.codigosEnviados]
    .reverse()
    .find((item) => item.email === DEMO_EMAILS.membroAmbos)
  expect(ultimo?.codigo).toBeDefined()

  await page.getByLabel('Código de 6 dígitos').fill(ultimo!.codigo)
  await clicarEntrarEConcluirSegundoFatorNavegador({
    page,
    banco: servidor.banco,
    segredoAuth: SEGREDO_E2E,
    email: DEMO_EMAILS.membroAmbos,
  })
  await page.waitForURL(/\/espacos$/)
  await page.getByRole('button', { name: /Judô Exemplo/i }).click()
  await page.waitForURL(/\/hoje$/)
}

test('AGD.5 (375px): cancela a aula de terça por chuva, remarca a de quinta para sábado e cria aula extra hoje', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const servidor = await subirServidorAgendaAcoesE2e()
  try {
    await entrarComoRahz(page, servidor)
    await page.getByRole('link', { name: 'Agenda (demonstração)' }).click()
    await page.waitForURL(/\/demo\/agenda$/)
    await expect(page.getByText('Semana de 30/11 a 06/12')).toBeVisible()

    // Cancelar a aula de terça (01/12) com o motivo Chuva.
    const terca = page.getByRole('region', { name: 'Ter, 01/12' })
    await terca.getByRole('button', { name: 'Cancelar aula de 17:00' }).click()
    await terca.getByLabel('Motivo').selectOption({ label: 'Chuva' })
    await terca.getByRole('button', { name: 'Confirmar cancelamento' }).click()
    await expect(terca.getByText('Cancelada: chuva')).toBeVisible()
    await expect(terca.getByRole('button', { name: 'Cancelar aula de 17:00' })).toHaveCount(0)

    // Remarcar a de quinta (03/12) para sábado (05/12).
    const quinta = page.getByRole('region', { name: 'Qui, 03/12' })
    await quinta.getByRole('button', { name: 'Remarcar aula de 17:00' }).click()
    await quinta.getByLabel('Novo dia').fill('2026-12-05')
    await quinta.getByRole('button', { name: 'Confirmar remarcação' }).click()
    await expect(quinta.getByText('Remarcada para 05/12')).toBeVisible()
    const sabado = page.getByRole('region', { name: 'Sáb, 05/12' })
    await expect(sabado.getByText('Aula extra', { exact: true })).toBeVisible()
    await expect(sabado.getByText('17:00')).toBeVisible()

    // Aula extra da turma hoje (30/11) às 18:00.
    await page.getByRole('button', { name: 'Aula extra', exact: true }).click()
    const formulario = page.getByRole('form', { name: 'Aula extra' })
    await formulario.getByLabel('Dia').fill('2026-11-30')
    await formulario.getByLabel('Horário').fill('18:00')
    await formulario.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByRole('status')).toHaveText('Aula extra criada.')
    const segunda = page.getByRole('region', { name: 'Seg, 30/11' })
    await expect(segunda.getByText('18:00')).toBeVisible()
    await expect(segunda.getByRole('listitem').filter({ has: page.getByText('18:00', { exact: true }) }).getByText('Infantil 6 a 9')).toBeVisible()

    // O evento de cancelamento foi gravado com o código do motivo.
    const eventos = await servidor.banco.db.execute<{ dados: Record<string, unknown> }>(
      sql`select dados from public.eventos where tipo = 'agenda.compromisso_cancelado' order by ocorrido_em`,
    )
    expect(eventos.rows.map((linha) => linha.dados.motivo)).toEqual(['chuva', 'remarcada'])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await servidor.fechar()
  }
})
