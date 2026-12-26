import { sql } from 'drizzle-orm'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
import { semearEspacosDemo } from '../scripts/seed-demo.ts'
import {
  CONTAGENS_VOLUME,
  DEMO_VOLUME_EMAILS,
  DEMO_VOLUME_IDS,
  semearVolumePessoas,
} from '../scripts/seed/volume-pessoas.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-pes5-lista-alunos-12345'
const AGORA_E2E = new Date('2026-11-28T15:00:00.000Z')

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

async function subirServidorClientesE2e(alocarEquipe = false) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  await semearVolumePessoas(banco.db, { ambiente: 'teste' })
  // O banco de teste não tem autovacuum: sem estatísticas, o filtro por turma escolhe um plano dezenas de vezes mais lento.
  await banco.db.execute(sql`analyze`)
  if (alocarEquipe) {
    // EQP.2: a equipe de volume precisa de contrato e alocações explícitas para ler os grupos da fixture.
    await banco.db.execute(sql`insert into public.pessoas(id,espaco_id,nome) values ('019b0000-0000-7000-8000-000000900001',${DEMO_VOLUME_IDS.espaco}::uuid,'Rodolfo Volume')`)
    await banco.db.execute(sql`insert into public.contratos_equipe(id,espaco_id,pessoa_id,usuario_id,funcao,forma,inicio_em) values ('019b0000-0000-7000-8000-000000900002',${DEMO_VOLUME_IDS.espaco}::uuid,'019b0000-0000-7000-8000-000000900001',${DEMO_VOLUME_IDS.equipe}::uuid,'principal','clt','2026-01-01')`)
    for (const [indice, grupoId] of [DEMO_VOLUME_IDS.grupoInfantil6a9,DEMO_VOLUME_IDS.grupoInfantil4a5,DEMO_VOLUME_IDS.grupoJuvenil,DEMO_VOLUME_IDS.grupoAdulto].entries()) {
      await banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values (${'019b0000-0000-7000-8000-00000090000'+(indice+3)}::uuid,${DEMO_VOLUME_IDS.espaco}::uuid,'019b0000-0000-7000-8000-000000900001',${grupoId}::uuid,'auxiliar','2026-01-01')`)
    }

  }

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_clientes',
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
      return new Response(JSON.stringify({ id: 'e2e_clientes' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
    agora: () => AGORA_E2E,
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

test('PES.5 (375px + Slow 4G): 500 alunos em <= 2s, busca por nome/responsável, filtros na URL + reload, vazio + limpar e fonte 200%', async ({
  page,
}) => {
  const ambiente = await subirServidorClientesE2e()
  const cdp = await page.context().newCDPSession(page)
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_VOLUME_EMAILS.dono)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // CA4: ativa perfil "Slow 4G" do DevTools/Playwright (1,6 Mbps down, 750 Kbps up, 150 ms RTT)
    // e mede a renderização dos 50 primeiros alunos de 500 em até 2 segundos.
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    })

    const inicioSlow4g = Date.now()
    await page.getByRole('link', { name: 'Alunos', exact: true }).click()
    const lista = page.getByRole('list', { name: 'Lista de alunos' })
    await expect(page.getByText(`${CONTAGENS_VOLUME.total} alunos (mostrando 1 a 50)`)).toBeVisible()
    await expect(lista.getByRole('listitem')).toHaveCount(50)
    const duracaoSlow4gMs = Date.now() - inicioSlow4g
    expect(duracaoSlow4gMs).toBeLessThanOrEqual(2000)

    // Remove throttling para validar os demais critérios sem atraso artificial.
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA1: buscar "joao" mostra "João Pedro" e a criança "Helena Costa" (responsável "João Carlos").
    const campoBusca = page.getByLabel('Buscar por nome ou responsável')
    await campoBusca.fill('joao')
    await expect(page.getByText(`${CONTAGENS_VOLUME.buscaJoao} alunos`)).toBeVisible()
    await expect(lista.getByText('João Pedro')).toBeVisible()
    await expect(lista.getByText('Helena Costa')).toBeVisible()
    await expect(lista.getByText(/Responsável: João Carlos/)).toBeVisible()

    // Ajuste 1: buscar "souza" acha "Maria Souza" (começo da segunda palavra).
    await campoBusca.fill('souza')
    await expect(page.getByText('1 aluno')).toBeVisible()
    await expect(lista.getByText('Maria Souza')).toBeVisible()

    // CA2: filtrar por turma "Infantil 6 a 9" e situação "Ativos" mostra só matrículas abertas na turma + contagem.
    await page.getByRole('button', { name: 'Limpar busca' }).click()
    await expect(page.getByText(`${CONTAGENS_VOLUME.total} alunos (mostrando 1 a 50)`)).toBeVisible()

    await page.getByLabel('Turma', { exact: true }).selectOption(DEMO_VOLUME_IDS.grupoInfantil6a9)
    await page.getByLabel('Situação', { exact: true }).selectOption('ativos')
    await expect(page.getByText(`${CONTAGENS_VOLUME.ativosInfantil6a9} alunos (mostrando 1 a 50)`)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`grupo=${DEMO_VOLUME_IDS.grupoInfantil6a9}`))
    await expect(page).toHaveURL(/situacao=ativos/)

    // CA3: recarregar a página mantém exatamente o mesmo resultado pelos parâmetros da URL.
    await page.reload()
    await expect(page.getByText(`${CONTAGENS_VOLUME.ativosInfantil6a9} alunos (mostrando 1 a 50)`)).toBeVisible()
    await expect(page.getByLabel('Turma', { exact: true })).toHaveValue(DEMO_VOLUME_IDS.grupoInfantil6a9)
    await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('ativos')
    await expect(lista.getByRole('listitem')).toHaveCount(50)

    // CA5: sem resultados, mostra mensagem exata e botão "Limpar filtros" voltando para "todos".
    await page.getByLabel('Buscar por nome ou responsável').fill('zzzznaoexiste')
    await expect(page.getByText('Nenhum aluno encontrado com esses filtros')).toBeVisible()
    await page.getByRole('button', { name: 'Limpar filtros' }).last().click()
    await expect(page.getByText(`${CONTAGENS_VOLUME.total} alunos (mostrando 1 a 50)`)).toBeVisible()
    await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('todos')

    // Fonte 200% no celular (375px): zero overflow horizontal.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await cdp.detach().catch(() => undefined)
    await ambiente.fechar()
  }
})

test('PES.5 (375px): equipe acessa /clientes e enxerga a lista sem overflow horizontal', async ({ page }) => {
  const ambiente = await subirServidorClientesE2e(true)
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_VOLUME_EMAILS.equipe)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'Alunos', exact: true }).click()
    await expect(page).toHaveURL(/\/clientes$/)
    await expect(page.getByRole('heading', { name: 'Alunos' })).toBeVisible()
    // EQP.2: 375 matrículas vigentes e 1 contato familiar permitido. Os demais cadastros ficam fora do escopo.
    await expect(page.getByText(`${CONTAGENS_VOLUME.ativos + 1} alunos (mostrando 1 a 50)`)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await ambiente.fechar()
  }
})

test('PES.10 (375px): dono salva "Faixas amarelas", abre a lista depois de recarregar e apaga sem perder alunos', async ({
  page,
}) => {
  const ambiente = await subirServidorClientesE2e()
  const semRolagem = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_VOLUME_EMAILS.dono)
    await page.getByRole('link', { name: 'Alunos', exact: true }).click()
    await expect(page.getByText(/Nenhuma lista salva ainda/)).toBeVisible()

    await page.getByLabel('Faixa', { exact: true }).selectOption({ label: 'Amarela' })
    await page.getByLabel('Situação', { exact: true }).selectOption('ativos')
    await expect(page).toHaveURL(/nivel=.*situacao=ativos|situacao=ativos.*nivel=/)
    const contagem = page.getByRole('status').filter({ hasText: /^\d+ alunos?/ })
    await expect(contagem).not.toContainText('500')
    const totalFiltrado = await contagem.textContent()

    await page.getByRole('button', { name: 'Salvar como lista' }).click()
    await page.getByLabel('Nome da lista').fill('Faixas amarelas')
    await page.getByRole('button', { name: 'Salvar', exact: true }).click()
    await expect(page.getByText('Lista "Faixas amarelas" salva.')).toBeVisible()
    await semRolagem()

    await page.getByRole('button', { name: 'Limpar filtros' }).first().click()
    await expect(contagem).toContainText('500')
    await page.reload()
    await page.getByLabel('Listas salvas', { exact: true }).selectOption({ label: 'Faixas amarelas' })
    await expect(contagem).toHaveText(totalFiltrado!)

    await page.getByRole('button', { name: 'Apagar lista' }).click()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    await semRolagem()
    await page.getByRole('button', { name: 'Apagar', exact: true }).click()
    await expect(page.getByText('Lista "Faixas amarelas" apagada.')).toBeVisible()
    await page.getByRole('button', { name: 'Limpar filtros' }).first().click()
    await expect(contagem).toContainText('500')
  } finally {
    await ambiente.fechar()
  }
})
