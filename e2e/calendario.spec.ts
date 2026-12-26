import { and, eq } from 'drizzle-orm'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { compromissos } from '../src/blocos/agenda/index.ts'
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

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-agd8-calendario'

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

async function subirServidorCalendarioE2e(agora?: Date) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora })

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
    ...(agora ? { agora: () => agora } : {}),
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
      return new Response(JSON.stringify({ id: 'e2e_calendario' }), { status: 200 })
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
    banco,
    baseUrl,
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
  ambiente: Awaited<ReturnType<typeof subirServidorCalendarioE2e>>,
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

// Os feriados carregados vão de 2026 a 2028: a tela abre no ano real e o teste navega até 2026.
async function irParaAno(page: Page, ano: number) {
  const nav = page.getByRole('navigation', { name: 'Ano do calendário' })
  await expect(nav).toBeVisible()
  const atual = Number(await nav.locator('[aria-current]').innerText())
  for (let i = atual; i !== ano; i += Math.sign(ano - atual)) {
    const proximo = i + Math.sign(ano - atual)
    await page.getByRole('button', { name: `Ver ${proximo}` }).click()
    await expect(nav.locator('[aria-current]')).toHaveText(String(proximo))
  }
}

test('dono vê os feriados do Rio, marca aula em 20/11, cadastra férias do Colégio X e equipe não tem acesso', async ({
  page,
  browser,
}) => {
  const ambiente = await subirServidorCalendarioE2e()
  try {
    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)
    await page.getByRole('link', { name: 'Configurações > Calendário' }).click()
    await expect(page).toHaveURL(/\/configuracoes\/calendario$/)
    await expect(page.getByRole('heading', { name: 'Calendário', exact: true })).toBeVisible()
    // Exemplo do seed: férias de julho do ano corrente.
    await expect(page.getByText('Férias do Colégio X')).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // CA1: nacionais, estaduais e municipais.
    await irParaAno(page, 2026)
    const feriados = page.getByRole('list', { name: 'Feriados do ano' })
    await expect(feriados.getByText('Natal')).toBeVisible()
    await expect(feriados.getByText('Corpus Christi')).toBeVisible()
    await expect(feriados.getByText('Dia de São Sebastião')).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // CA3: 20/11 sai da lista e continua fora depois de recarregar.
    await page.getByRole('button', { name: 'Temos aula neste feriado: 20/11/2026' }).click()
    await expect(page.getByRole('button', { name: 'Voltar a ser feriado: 20/11/2026' })).toBeVisible()
    await page.reload()
    await irParaAno(page, 2026)
    await expect(feriados.getByText('Natal')).toBeVisible()
    await expect(feriados.getByText(/Consciência Negra/)).toHaveCount(0)

    // CA2: período do Colégio X aparece no calendário dele e não no da sede. O nome longo testa a largura.
    const descricao = 'RecessoProlongadoDeOutonoDoColégioXComNomeSemEspacosParaTestarALarguraDaTela'
    await page.getByRole('button', { name: 'Novo período' }).click()
    await page.getByLabel('Descrição').fill(descricao)
    await page.getByLabel('Vale para').selectOption({ label: 'Colégio X' })
    await page.getByLabel('Início').fill('2026-05-10')
    await page.getByLabel('Fim').fill('2026-05-01')
    await page.getByRole('button', { name: 'Salvar período' }).click()
    await expect(page.getByText('A data final não pode ser antes da inicial.')).toBeVisible()
    await conferirSemRolagemHorizontal(page)
    await page.getByLabel('Fim').fill('2026-05-20')
    await page.getByRole('button', { name: 'Salvar período' }).click()
    await expect(page.getByText('10/05/2026 a 20/05/2026')).toBeVisible()
    await conferirSemRolagemHorizontal(page)
    await page.getByLabel('Ver calendário de').selectOption({ label: 'Colégio X' })
    await expect(page.getByText(descricao, { exact: true })).toBeVisible()
    await page.getByLabel('Ver calendário de').selectOption({ label: 'Sede Judô Exemplo' })
    await expect(page.getByText(descricao, { exact: true })).toHaveCount(0)

    const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const paginaEquipe = await contextoEquipe.newPage()
    try {
      await entrarComo(paginaEquipe, ambiente, DEMO_EMAILS.equipeA)
      await expect(paginaEquipe.getByRole('link', { name: 'Configurações > Calendário' })).toHaveCount(0)
      await paginaEquipe.goto(`${ambiente.baseUrl}/configuracoes/calendario`)
      await expect(paginaEquipe.getByRole('heading', { name: 'Você não tem acesso a esta tela' })).toBeVisible()
    } finally {
      await contextoEquipe.close()
    }
  } finally {
    await ambiente.fechar()
  }
})

test('AGD.9 (375px): o recesso do Colégio X cancela as aulas dele, poupa a que tem chamada, e apagar o recesso as traz de volta', async ({ page }) => {
  // Quarta-feira 25/11/2026, 08:00 em São Paulo. O grupo do Colégio X tem aula às terças e quintas, 17:00.
  // O seed traz a aula de ontem (24/11) com chamada feita e uma extra hoje às 09:00, também no Colégio X.
  const agora = new Date('2026-11-25T11:00:00.000Z')
  const ambiente = await subirServidorCalendarioE2e(agora)
  try {
    const { db } = ambiente.banco
    const previstas = async () => (await db.select({ id: compromissos.id }).from(compromissos).where(and(
      eq(compromissos.espacoId, DEMO_IDS.espacoA), eq(compromissos.situacao, 'prevista'),
    ))).map((linha) => linha.id).sort()
    const antes = await previstas()

    await entrarComo(page, ambiente, DEMO_EMAILS.donoA)
    await page.getByRole('link', { name: 'Configurações > Calendário' }).click()
    await page.getByRole('button', { name: 'Novo período' }).click()
    await page.getByLabel('Descrição').fill('Recesso de primavera')
    await page.getByLabel('Vale para').selectOption({ label: 'Colégio X' })
    await page.getByLabel('Início').fill('2026-11-23')
    await page.getByLabel('Fim').fill('2026-12-04')
    await page.getByRole('button', { name: 'Salvar período' }).click()
    await expect(page.getByText(/^Período "Recesso de primavera" cadastrado\. 4 aulas canceladas\.$/)).toBeVisible()
    await expect(page.getByText('1 aula com chamada ficou fora do recesso')).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    // Agenda: a de ontem continua feita; a de amanhã e as da semana que vem estão canceladas.
    await page.goto(`${ambiente.baseUrl}/demo/agenda`)
    const dia = (nome: string) => page.getByRole('region', { name: nome })
    const canceladaPorRecesso = 'Recesso: Recesso de primavera'
    await expect(dia('Qui, 26/11').getByText(canceladaPorRecesso).first()).toBeVisible()
    await expect(dia('Ter, 24/11').getByText(canceladaPorRecesso)).toHaveCount(0)
    await conferirSemRolagemHorizontal(page)
    await page.getByRole('button', { name: 'Próxima semana' }).click()
    await expect(dia('Ter, 01/12').getByText(canceladaPorRecesso).first()).toBeVisible()
    await expect(dia('Qui, 03/12').getByText(canceladaPorRecesso).first()).toBeVisible()
    await conferirSemRolagemHorizontal(page)

    await page.goto(`${ambiente.baseUrl}/configuracoes/calendario`)
    await page.getByRole('button', { name: 'Apagar Recesso de primavera' }).click()
    await page.getByRole('button', { name: 'Confirmar e apagar Recesso de primavera' }).click()
    await expect(page.getByText(/^Período apagado\. 4 aulas voltaram para a agenda\.$/)).toBeVisible()

    await page.goto(`${ambiente.baseUrl}/demo/agenda`)
    await expect(dia('Qui, 26/11').getByRole('button', { name: 'Cancelar aula de 17:00' })).toBeVisible()
    await expect(page.getByText(canceladaPorRecesso)).toHaveCount(0)
    // As mesmas aulas voltaram, sem duplicar. A geração pode acrescentar as que faltavam na janela.
    expect(await previstas()).toEqual(expect.arrayContaining(antes))
  } finally {
    await ambiente.fechar()
  }
})
