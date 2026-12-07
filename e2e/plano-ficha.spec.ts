import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { assinaturas } from '../src/blocos/dinheiro/index.ts'
import { formatarDataIsoBr, obterDiaIsoNoFuso } from '../src/lib/dinheiro.ts'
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

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-din5-plano-na-ficha-12345'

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

async function subirServidorPlanoFichaE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_din5',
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
      return new Response(JSON.stringify({ id: 'e2e_din5' }), { status: 200 })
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
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          res.setHeader(chave, valor)
        }
      })
      if (cookies.length > 0) {
        res.setHeader('set-cookie', cookies)
      }
      res.writeHead(resposta.status)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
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

  return { banco, baseUrl, autenticarNaTela, fechar }
}

test('DIN.5 (375px): dono escolhe plano na ficha (CA1), troca para Anual Sede com histórico (CA2), vê contador em Planos e escolhe plano no cadastro rápido (CA3)', async ({
  page,
}) => {
  const ambiente = await subirServidorPlanoFichaE2e()
  try {
    const hojeIso = obterDiaIsoNoFuso(new Date(), 'America/Sao_Paulo')
    const hojeBr = formatarDataIsoBr(hojeIso)

    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.donoA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Abre a ficha de Bento Souza (filho de Carla Souza, sem plano inicial).
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.bentoA}`)
    await expect(page.getByRole('heading', { name: 'Bento Souza' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plano e pagamento' })).toBeVisible()
    await expect(page.getByText('Nenhum plano definido ainda.')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA1: escolhe "Mensal Sede" + "Irmão 10%" (desconto de irmão) + dia 10 -> R$ 162,00, paga Carla Souza.
    await page.getByRole('button', { name: 'Escolher plano' }).click()
    await page.getByLabel('Plano', { exact: true }).selectOption(DEMO_IDS.ofertaMensalSedeA)
    await page.getByLabel('Desconto (opcional)').selectOption(DEMO_IDS.descontoIrmaoA)
    await expect(page.getByText('Valor combinado: R$ 162,00')).toBeVisible()
    await page.getByRole('button', { name: 'Salvar plano' }).click()

    await expect(
      page.getByText('Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10'),
    ).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await expect
      .poll(
        async () => {
          const linhas = await ambiente.banco.db
            .select()
            .from(assinaturas)
            .where(and(eq(assinaturas.espacoId, DEMO_IDS.espacoA), eq(assinaturas.vinculoId, DEMO_IDS.vinculoA4)))
          return linhas.length
        },
        { timeout: 5_000 },
      )
      .toBe(1)

    // CA2: troca para "Anual Sede" -> encerra Mensal Sede e abre Anual Sede, exibindo as duas no histórico.
    await page.getByRole('button', { name: 'Trocar plano' }).click()
    await page.getByLabel('Plano', { exact: true }).selectOption(DEMO_IDS.ofertaAnualSedeA)
    await page.getByLabel('Desconto (opcional)').selectOption('')
    await expect(page.getByText('Valor combinado: R$ 1.800,00')).toBeVisible()
    await expect(page.getByText(/Periodicidade diferente: começa um novo ciclo hoje/i)).toBeVisible()
    await page.getByRole('button', { name: 'Confirmar troca' }).click()

    await expect(page.getByText('Plano trocado para Anual Sede.')).toBeVisible()
    await expect(page.getByText('Anual Sede · R$ 1.800,00 · paga Carla Souza · vence dia 10')).toBeVisible()

    const historico = page.getByRole('list', { name: 'Histórico de planos' })
    await expect(historico.getByText('Anual Sede · R$ 1.800,00')).toBeVisible()
    await expect(historico.getByText(`Desde ${hojeBr}`)).toBeVisible()
    await expect(historico.getByText('Mensal Sede · R$ 162,00')).toBeVisible()
    await expect(historico.getByText(`${hojeBr} a ${hojeBr}`)).toBeVisible()

    await expect
      .poll(
        async () => {
          const linhas = await ambiente.banco.db
            .select()
            .from(assinaturas)
            .where(and(eq(assinaturas.espacoId, DEMO_IDS.espacoA), eq(assinaturas.vinculoId, DEMO_IDS.vinculoA4)))
          return linhas.length
        },
        { timeout: 5_000 },
      )
      .toBe(2)

    // Verifica contador de assinaturas ativas na tela Planos (/ofertas).
    await page.goto(`${ambiente.baseUrl}/ofertas`)
    await expect(page.getByRole('heading', { name: 'Planos', exact: true })).toBeVisible()
    await expect(page.getByText('3 alunos')).toBeVisible()
    await expect(page.getByText('1 aluno')).toBeVisible()

    // CA3: dono cadastra novo aluno e escolhe o plano no último passo.
    await page.goto(`${ambiente.baseUrl}/clientes/novo`)
    await expect(page.getByRole('heading', { name: 'Novo aluno' })).toBeVisible()
    await page.getByLabel('Nome', { exact: true }).fill('Helena Nova')
    await page.getByLabel('Data de nascimento').fill('2019-06-15')
    await page.getByLabel('Turma', { exact: true }).selectOption(DEMO_IDS.grupoA)
    await page.getByLabel('Telefone').fill('(21) 99999-0020')
    await expect(page.getByRole('button', { name: 'Ligar a Carla Souza' })).toBeVisible()
    await page.getByRole('button', { name: 'Ligar a Carla Souza' }).click()
    await page.getByRole('button', { name: 'Salvar' }).click()

    await expect(page.getByText('Helena Nova cadastrado em Infantil 6 a 9.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plano (opcional)' })).toBeVisible()
    await page.getByLabel('Plano', { exact: true }).selectOption(DEMO_IDS.ofertaMensalSedeA)
    await page.getByLabel('Desconto (opcional)').selectOption(DEMO_IDS.descontoIrmaoA)
    await expect(page.getByText('Valor combinado: R$ 162,00')).toBeVisible()
    await page.getByRole('button', { name: 'Salvar plano' }).click()

    await expect(page.getByText('Plano: Mensal Sede · R$ 162,00')).toBeVisible()
    await page.getByRole('link', { name: 'Abrir ficha' }).click()
    await expect(page.getByRole('heading', { name: 'Helena Nova' })).toBeVisible()
    await expect(
      page.getByText('Mensal Sede · R$ 162,00 (desconto de irmão) · paga Carla Souza · vence dia 10'),
    ).toBeVisible()

    // Fonte 200% no celular (375px): zero rolagem horizontal na ficha com seção Plano e pagamento.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('DIN.5 (375px): professor Rodolfo (equipe) não vê Plano e pagamento na ficha (CA4), não vê passo Plano no cadastro (CA3) e recebe 403 nas APIs de assinaturas', async ({
  page,
}) => {
  const ambiente = await subirServidorPlanoFichaE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // CA4: ficha aberta pela equipe (Gabriel, que é da turma do Rodolfo) não mostra Plano e pagamento.
    await page.goto(`${ambiente.baseUrl}/clientes/${DEMO_IDS.filhoA1}`)
    await expect(page.getByRole('heading', { name: 'Gabriel Exemplo' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plano e pagamento' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Escolher plano|Trocar plano/i })).toHaveCount(0)

    // Equipe recebe 403 em todas as rotas reais de assinaturas.
    const statusApi = await page.evaluate(
      async ({ pessoaId, vinculoId, ofertaId, assinaturaId, ofertaAnualId }) => {
        const getResp = await fetch(`/api/assinaturas?pessoaId=${encodeURIComponent(pessoaId)}`, {
          credentials: 'same-origin',
        })
        const postResp = await fetch('/api/assinaturas', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vinculoId, ofertaId, diaVencimento: 10 }),
        })
        const trocarResp = await fetch(`/api/assinaturas/${encodeURIComponent(assinaturaId)}/trocar`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ofertaId: ofertaAnualId }),
        })
        return {
          get: getResp.status,
          post: postResp.status,
          trocar: trocarResp.status,
        }
      },
      {
        pessoaId: DEMO_IDS.filhoA1,
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        assinaturaId: DEMO_IDS.assinaturaA1,
        ofertaAnualId: DEMO_IDS.ofertaAnualSedeA,
      },
    )
    expect(statusApi).toEqual({ get: 403, post: 403, trocar: 403 })

    // CA3 (equipe): cadastra novo aluno e não vê passo Plano.
    await page.goto(`${ambiente.baseUrl}/clientes/novo`)
    await page.getByLabel('Nome', { exact: true }).fill('Lucas Professor')
    await page.getByLabel('Data de nascimento').fill('2019-06-15')
    await page.getByLabel('Turma', { exact: true }).selectOption(DEMO_IDS.grupoA)
    await page.getByLabel('Telefone').fill('(21) 99999-0010')
    await page.getByRole('button', { name: 'Ligar a Clara Exemplo' }).click()
    await page.getByRole('button', { name: 'Salvar' }).click()

    await expect(page.getByText('Lucas Professor cadastrado em Infantil 6 a 9.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plano (opcional)' })).toHaveCount(0)
    await expect(page.getByLabel('Plano', { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})
