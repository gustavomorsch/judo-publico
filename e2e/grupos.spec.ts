import { sql } from 'drizzle-orm'
import { NOME_EQUIPE_LIMITE } from '../tests/fixtures/alocacoes.pior-caso'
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
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-grupos-'.padEnd(40, '0')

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

async function subirServidorGruposE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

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
      return new Response(JSON.stringify({ id: 'e2e_grupos' }), { status: 200 })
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
      const origem = `http://${req.headers.host ?? '127.0.0.1'}`
      const requisicao = new Request(`${origem}${url}`, {
        method: req.method,
        headers,
        body: corpo ? new Uint8Array(corpo) : undefined,
      })
      const resposta = await app.fetch(requisicao, env)
      const cookies = resposta.headers.getSetCookie?.() ?? []
      const cabecalhos: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') cabecalhos[chave] = valor
      })
      if (cookies.length > 0) cabecalhos['set-cookie'] = cookies
      res.writeHead(resposta.status, cabecalhos)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(url, res)
  })

  await new Promise<void>((resolver) => {
    servidor.listen(0, '127.0.0.1', () => resolver())
  })
  const endereco = servidor.address()
  const porta = typeof endereco === 'object' && endereco ? endereco.port : 0
  const baseUrl = `http://127.0.0.1:${porta}`

  async function entrarCom(page: Page, email: string) {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${baseUrl}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await expect
      .poll(() => codigosEnviados.findLast((item) => item.email === email)?.codigo)
      .toBeTruthy()
    const codigo = codigosEnviados.findLast((item) => item.email === email)!.codigo
    await page.getByLabel('Código de 6 dígitos').fill(codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
  }

  return {
    banco,
    baseUrl,
    entrarCom,
    async fechar() {
      await Promise.allSettled(tarefas)
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

test('AGD.2 (375px): cria e encerra turma em /demo/grupos, atualiza contagem em /locais e bloqueia equipe', async ({
  browser,
}) => {
  const amb = await subirServidorGruposE2e()
  const ctxDono = await browser.newContext()
  const ctxEquipe = await browser.newContext()
  try {
    const pageDono = await ctxDono.newPage()
    await amb.entrarCom(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // O seed tem duas turmas ativas em cada local, incluindo as da família do COM.10.
    await pageDono.getByRole('link', { name: 'Locais' }).click()
    await expect(pageDono.getByRole('heading', { name: 'Locais' })).toBeVisible()
    const cartaoColegioX = pageDono.getByRole('listitem').filter({ hasText: 'Colégio X' })
    const cartaoSede = pageDono.getByRole('listitem').filter({ hasText: 'Sede Judô Exemplo' })
    await expect(cartaoColegioX.getByRole('button', { name: 'Desativar (2 turmas ativas)', exact: true })).toBeVisible()
    await expect(cartaoSede.getByRole('button', { name: 'Desativar (2 turmas ativas)', exact: true })).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Abre /demo/grupos pelo menu, vê a turma inicial e cria uma segunda turma no Colégio X.
    await pageDono.getByRole('link', { name: 'Hoje', exact: true }).click()
    await pageDono.getByRole('link', { name: 'Turmas (demonstração)', exact: true }).click()
    await expect(pageDono.getByRole('heading', { name: 'Turmas (demonstração)' })).toBeVisible()
    await expect(pageDono.getByText('Infantil 6 a 9')).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await pageDono.getByLabel('Local').selectOption({ label: 'Colégio X' })
    await pageDono.getByLabel('Nome').fill('Juvenil 10 a 14')
    await pageDono.getByRole('button', { name: 'Criar turma' }).click()
    await expect(pageDono.getByText('Juvenil 10 a 14')).toBeVisible()

    // Volta em /locais e confirma plural: "Desativar (3 turmas ativas)".
    await pageDono.getByRole('link', { name: 'Hoje', exact: true }).click()
    await pageDono.getByRole('link', { name: 'Locais' }).click()
    await expect(
      pageDono
        .getByRole('listitem')
        .filter({ hasText: 'Colégio X' })
        .getByRole('button', { name: 'Desativar (3 turmas ativas)', exact: true }),
    ).toBeVisible()

    // Volta em /demo/grupos, encerra "Juvenil 10 a 14", verifica que sai da lista ativa e volta a 2 em /locais.
    await pageDono.getByRole('link', { name: 'Hoje', exact: true }).click()
    await pageDono.getByRole('link', { name: 'Turmas (demonstração)', exact: true }).click()
    await pageDono.getByRole('button', { name: 'Encerrar Juvenil 10 a 14' }).click()
    await expect(pageDono.getByRole('status')).toContainText('Turma encerrada.')
    await expect(pageDono.getByText('Juvenil 10 a 14')).toHaveCount(0)

    await pageDono.getByLabel('Mostrar encerradas').check()
    await expect(pageDono.getByText('Juvenil 10 a 14')).toBeVisible()
    await expect(pageDono.getByText('Encerrada', { exact: true })).toBeVisible()

    await pageDono.getByRole('link', { name: 'Hoje', exact: true }).click()
    await pageDono.getByRole('link', { name: 'Locais' }).click()
    await expect(
      pageDono
        .getByRole('listitem')
        .filter({ hasText: 'Colégio X' })
        .getByRole('button', { name: 'Desativar (2 turmas ativas)', exact: true }),
    ).toBeVisible()

    // Equipe não vê o link no menu e recebe 403 em POST /api/grupos.
    const pageEquipe = await ctxEquipe.newPage()
    await amb.entrarCom(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageEquipe.getByRole('link', { name: 'Turmas (demonstração)' })).toHaveCount(0)
    const respostaEquipe = await pageEquipe.request.post(`${amb.baseUrl}/api/grupos`, {
      data: {
        localId: DEMO_IDS.localColegioX,
        nome: 'Tentativa Equipe',
        diasSemana: [2],
        horaInicio: '17:00',
        duracaoMin: 60,
      },
    })
    expect(respostaEquipe.status()).toBe(403)
  } finally {
    await ctxDono.close()
    await ctxEquipe.close()
    await amb.fechar()
  }
})


test('EQP.2: define titular, mostra na equipe e resiste a nomes longos em 320, 375, 768 e 1280 px com fonte 200%', async ({ browser }) => {
 const amb=await subirServidorGruposE2e(), contexto=await browser.newContext()
 try {
  const page=await contexto.newPage()
  await amb.entrarCom(page,DEMO_EMAILS.donoA)
  await expect(page.getByRole('heading',{name:'Hoje',exact:true})).toBeVisible()
  const resposta=await page.request.get(`${amb.baseUrl}/api/equipe/alocacoes`)
  expect(resposta.status()).toBe(200)
  const dados=await resposta.json() as {hoje:string;alocacoes:{id:string}[]}
  expect((await page.request.patch(`${amb.baseUrl}/api/equipe/alocacoes/${dados.alocacoes[0]!.id}`,{data:{fimEm:dados.hoje}})).status()).toBe(200)
  await page.goto(`${amb.baseUrl}/grupos`)
  await page.getByRole('listitem').filter({has:page.getByRole('heading',{name:'Infantil 6 a 9',exact:true})}).getByRole('button',{name:'Definir equipe'}).click()
  await page.getByLabel('Pessoa da equipe').selectOption({label:'Rodolfo'})
  await page.getByLabel('Início',{exact:true}).fill(dados.hoje)
  await page.getByRole('button',{name:'Salvar alocação'}).click()
  await expect(page.getByText('Titular: Rodolfo',{exact:true})).toBeVisible()
  await page.goto(`${amb.baseUrl}/equipe`)
  await expect(page.getByText('Infantil 6 a 9: Titular',{exact:true})).toBeVisible()
  await amb.banco.db.execute(sql`update public.pessoas set nome=${NOME_EQUIPE_LIMITE} where id=${DEMO_IDS.pessoaEquipeA}::uuid`)
  await page.goto(`${amb.baseUrl}/grupos`)
  await expect(page.getByText(`Titular: ${NOME_EQUIPE_LIMITE}`,{exact:true})).toBeVisible()
  for(const width of [320,375,768,1280]) {
   await page.setViewportSize({width,height:900})
   await page.evaluate(()=>{document.documentElement.style.fontSize='200%'})
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
   await expect(page.getByRole('listitem').filter({has:page.getByRole('heading',{name:'Infantil 6 a 9',exact:true})}).getByRole('button',{name:'Definir equipe'})).toBeVisible()
   await page.screenshot({path:`test-results/eqp2-pior-caso-${width}.png`,fullPage:true})
  }
 } finally {await contexto.close();await amb.fechar()}
})
