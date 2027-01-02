import { receitasDemo, receitasPiorCaso, receitasUm, receitasParaRevisao } from '../tests/fixtures/receitas.pior-caso.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { registrarMensagemRecebidaWhatsapp } from '../src/blocos/atendimento/index.ts'
import { gerarId, registrarEvento, tarefas } from '../src/blocos/nucleo/index.ts'
import {
  execucoes,
  receitas,
  criarExecutoresReceitas,
  definirReceitaNoBanco,
  despacharReceitasNoBanco,
  executarReceitaNoBanco,
} from '../src/blocos/automacoes/index.ts'
import { marcarMensagemEnviada, mensagens } from '../src/blocos/comunicacao/index.ts'
import { TIPO_EVENTO_AUSENCIA_REGISTRADA } from '../src/lib/presencas.ts'
import { CHAVE_RECEITA_CUIDADO } from '../src/receitas/cuidado.ts'
import { RECEITAS_PRODUCAO } from '../src/receitas/index.ts'
import { receitaTeste } from '../src/receitas/teste.ts'
import { executarRodadaAgendadorNoBanco } from '../src/servidor/agendador.ts'
import { CENARIO_DEMO } from '../tests/isolamento/motor.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import { executarResumoFalhasRotinasNoBanco } from '../src/servidor/resumo-falhas-rotinas.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'x'.repeat(40)
const AGORA_FIXO_E2E = new Date('2026-12-18T14:00:00.000Z') // 11:00 America/Sao_Paulo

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

async function subirServidorAutomacoesE2e(falhasAutomacoes = false) {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO_E2E, falhasAutomacoes })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const emailsResumo: Array<{ subject: string; text: string }> = []
  const pendencias: Promise<unknown>[] = []

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: ['re', 'e2e', 'aut1', 'sintetico'].join('_'),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    EMAIL_ALERTAS_OPERACAO: 'alertas-e2e@demo.example',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const fetchEmail = async (_url: string, init?: RequestInit) => {
    const corpo = JSON.parse(String(init?.body ?? '{}')) as {
      to?: string[]
      subject?: string
      text?: string
    }
    const match = corpo.text?.match(/\b(\d{6})\b/)
    if (corpo.subject === 'Seu código de acesso' && corpo.to?.[0] && match?.[1]) {
      codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
    } else {
      emailsResumo.push({ subject: corpo.subject ?? '', text: corpo.text ?? '' })
    }
    return new Response(JSON.stringify({ id: 'email_e2e_aut1' }), { status: 200 })
  }

  const app = criarApp({
    agora: () => AGORA_FIXO_E2E,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarResumoFalhasRotinas: (e, opts) =>
      executarResumoFalhasRotinasNoBanco(banco.db, {
        env: e,
        agora: opts.agora,
        simulacao: opts.simulacao,
        fetchEmail,
      }),
    fetchEmail,
    agendarSegundoPlano: (promessa) => {
      pendencias.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const urlPath = req.url ?? '/'
    if (urlPath.startsWith('/api/')) {
      const corpo = await lerCorpo(req)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(', '))
      }
      headers.set('CF-Connecting-IP', '198.51.100.88')
      const resposta = await app.fetch(
        new Request(`http://127.0.0.1${urlPath}`, {
          method: req.method,
          headers,
          body: corpo ? new Uint8Array(corpo) : undefined,
        }),
        env,
      )
      const setCookies =
        typeof resposta.headers.getSetCookie === 'function'
          ? resposta.headers.getSetCookie()
          : []
      const cabecalhosSaida: Record<string, string | string[]> = {}
      resposta.headers.forEach((valor, chave) => {
        if (chave.toLowerCase() !== 'set-cookie') {
          cabecalhosSaida[chave] = valor
        }
      })
      if (setCookies.length > 0) {
        cabecalhosSaida['set-cookie'] = setCookies
      }
      res.writeHead(resposta.status, cabecalhosSaida)
      const bytes = Buffer.from(await resposta.arrayBuffer())
      res.end(bytes)
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', () => resolver()))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') {
    throw new Error('Porta do servidor E2E indisponível.')
  }

  return {
    banco,
    emailsResumo,
    urlBase: `http://127.0.0.1:${endereco.port}`,
    aguardarCodigo: async (email: string) => {
      await Promise.all(pendencias.splice(0))
      const item = [...codigosEnviados].reverse().find((c) => c.email === email.toLowerCase())
      if (!item) throw new Error(`Código não encontrado para ${email}`)
      return item.codigo
    },
    fechar: async () => {
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

async function entrarComCodigo(
  page: Page,
  urlBase: string,
  email: string,
  aguardarCodigo: (email: string) => Promise<string>,
  banco: BancoTeste,
) {
  await page.goto(`${urlBase}/entrar`)
  await page.getByLabel('E-mail').fill(email)
  await page.getByRole('button', { name: 'Enviar código' }).click()
  await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
  const codigo = await aguardarCodigo(email)
  await page.getByLabel('Código de 6 dígitos').fill(codigo)
  await clicarEntrarEConcluirSegundoFatorNavegador({
    page,
    banco,
    segredoAuth: SEGREDO_E2E,
    email,
  })
}

test('AUT.6: Hoje abre as falhas e reprocessa só a tarefa segura em 375 px', async ({ browser }) => {
  const srv = await subirServidorAutomacoesE2e(true)
  const contexto = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const page = await contexto.newPage()
    await entrarComCodigo(page, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await page.goto(`${srv.urlBase}/hoje`)
    await expect(page.getByText('2 automações falharam', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Ver falhas', exact: true }).click()
    await expect(page).toHaveURL(/registro\?falhas=abertas/)
    const botao = page.getByRole('button', { name: 'Reprocessar', exact: true })
    await expect(botao).toHaveCount(1)
    await expect(page.getByText(/A mensagem pode ter chegado/)).toBeVisible()
    expect((await botao.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await botao.click()
    await expect(page.getByRole('status').filter({ hasText: 'voltou para a fila' })).toBeVisible()
    await expect(botao).toHaveCount(0)
    await page.goto(`${srv.urlBase}/hoje`)
    await expect(page.getByText('1 automação falhou', { exact: true })).toBeVisible()
  } finally {
    await contexto.close()
    await srv.fechar()
  }
})

test('AUT.5: registro real, filtros, páginas e estados em 320 e 375 px', async ({ browser }) => {
  const srv = await subirServidorAutomacoesE2e()
  const contexto = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const page = await contexto.newPage()
    await entrarComCodigo(page, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await page.goto(`${srv.urlBase}/configuracoes/automacoes`)
    await page.getByRole('link', { name: 'Ver registro de automações' }).click()
    await expect(page.getByRole('heading', { name: 'Registro de automações', exact: true })).toBeVisible()
    await expect(page.getByText('Mensagem enviada, conforme confirmação do dono', { exact: true })).toBeVisible()
    await page.getByLabel('De', { exact: true }).fill('2026-11-20')
    await page.getByLabel('Até', { exact: true }).fill('2026-12-21')
    await page.getByRole('button', { name: 'Filtrar registro' }).click()
    const lista = page.getByRole('list', { name: 'Execuções das automações' })
    await expect(lista.getByRole('listitem')).toHaveCount(9)
    for (const resultado of ['Agendada', 'Aguardando aprovação', 'Ignorada. As condições da receita não foram atendidas']) {
      const linha = lista.getByRole('listitem').filter({ has: page.getByText(resultado, { exact: true }) })
      await expect(linha).toHaveCount(1)
      await expect(linha.getByText('Destinatário não informado', { exact: true })).toBeVisible()
      await expect(linha.getByText('Dados removidos', { exact: true })).toHaveCount(0)
    }
    const removida = lista.getByRole('listitem').filter({ has: page.getByText('Realizada', { exact: true }) })
    await expect(removida).toHaveCount(1)
    await expect(removida.getByText('Dados removidos', { exact: true })).toBeVisible()
    await expect(removida.getByText('Destinatário não informado', { exact: true })).toHaveCount(0)
    await expect(lista.getByText('Mensagem preparada', { exact: true })).toBeVisible()
    await expect(lista.getByText('Bloqueada. Motivo não disponível', { exact: true })).toBeVisible()
    expect(await lista.textContent()).not.toContain('respondida')
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
    }
    await page.getByLabel('Receita', { exact: true }).selectOption('retencao.cuidado')
    await page.getByRole('button', { name: 'Filtrar registro' }).click()
    await expect(page.getByText('Nenhuma execução neste período')).toBeVisible()
    await expect(page.getByText(/Confira nas automações se há receitas disponíveis e ligadas/)).toBeVisible()

    const data = new Date('2026-12-20T13:00:00Z')
    await srv.banco.db.insert(execucoes).values(Array.from({ length: 22 }, (_, i) => ({
      espacoId: DEMO_IDS.espacoA, receitaId: DEMO_IDS.receitaTesteA, gatilhoTipo: 'horario',
      gatilhoId: DEMO_IDS.eventoA, chaveIdempotencia: `teste-registro-${i}`, situacao: 'executada' as const,
      resultado: {}, executarEm: data, criadoEm: data, concluidaEm: data,
    })))
    await page.getByLabel('Receita', { exact: true }).selectOption('teste.evento_prepara_mensagem')
    await page.getByRole('button', { name: 'Filtrar registro' }).click()
    await expect(lista.getByRole('listitem')).toHaveCount(20)
    await page.getByRole('button', { name: 'Próxima' }).click()
    await expect(page.getByText('Página 2', { exact: true })).toBeVisible()
    await expect(lista.getByRole('listitem')).toHaveCount(11)
    await expect(page.getByRole('button', { name: 'Próxima' })).toBeDisabled()

    await page.route('**/api/automacoes/registro?*', (rota) => rota.fulfill({ status: 500, json: {} }))
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('Não foi possível carregar o registro de automações.')
    expect(await page.getByText('Nenhuma execução neste período').count()).toBe(0)
    await page.unroute('**/api/automacoes/registro?*')
    let liberar: () => void = () => undefined
    const espera = new Promise<void>((resolve) => { liberar = resolve })
    await page.route('**/api/automacoes/registro?*', async (rota) => { await espera; await rota.continue() })
    try {
      await page.getByRole('button', { name: 'Tentar de novo' }).click()
      await expect(page.getByLabel('Carregando registro')).toBeVisible()
    } finally { liberar() }
    await expect(lista).toBeVisible()
    await page.unroute('**/api/automacoes/registro?*')

    // Texto sem espaços, sem trocar a API nem criar rota de demonstração.
    const consulta = await page.request.get(`${srv.urlBase}/api/automacoes/registro?inicio=2026-12-14&fim=2026-12-21`)
    const corpo = await consulta.json()
    const longo = 'teste-registro-'.padEnd(40, '0')
    corpo.execucoes = [{ ...corpo.execucoes[0], receita: longo, destinatario: longo, situacaoDestinatario: 'informado' }]
    corpo.receitas = [{ chave: 'retencao.cuidado', nome: longo }]
    await page.route('**/api/automacoes/registro?*', (rota) => rota.fulfill({ json: corpo }))
    await page.reload()
    await expect(lista.getByRole('listitem')).toHaveCount(1)
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
    }
  } finally {
    await contexto.close()
    await srv.fechar()
  }
})

test('AUT.1: operador vê /rahz/rotinas, dispara resumo e usa Tentar de novo; dono vê Configurações > Automações; equipe e não operador são bloqueados em 375 px', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const srv = await subirServidorAutomacoesE2e()
  const ctxOp = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const ctxDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const ctxEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    // 1. Operador da Rahz em /rahz/rotinas (CA1, CA2, CA3)
    const pageOp = await ctxOp.newPage()
    await entrarComCodigo(pageOp, srv.urlBase, DEMO_EMAILS.membroAmbos, srv.aguardarCodigo, srv.banco)
    await pageOp.goto(`${srv.urlBase}/rahz/rotinas`)
    await expect(pageOp.getByRole('heading', { name: 'Rotinas da Rahz' })).toBeVisible()
    await expect(pageOp.getByRole('heading', { name: 'Judô Exemplo' })).toBeVisible()
    await expect(pageOp.getByRole('heading', { name: 'Judô Filial Demo' })).toBeVisible()
    await expect(pageOp.getByText('1 falha em aberto na semana')).toBeVisible()
    await expect(pageOp.getByText('Erro: CONEXAO_BANCO_ERRO')).toBeVisible()

    // Sem rolagem horizontal em 375 px.
    const overflowRahz = await pageOp.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflowRahz).toBe(false)

    // Dispara resumo diário à mão antes de reenfileirar e confere o e-mail enviado.
    await pageOp.getByRole('button', { name: 'Enviar resumo diário' }).click()
    await expect(pageOp.getByText('Resumo diário enviado (1 tarefa desistiu).')).toBeVisible()
    await expect
      .poll(() => srv.emailsResumo.length, { timeout: 5_000 })
      .toBe(1)
    expect(srv.emailsResumo[0]?.text).toContain('Judô Exemplo')
    expect(srv.emailsResumo[0]?.text).toContain('Gerar contas a pagar')
    expect(srv.emailsResumo[0]?.text).toContain('CONEXAO_BANCO_ERRO')

    // Toca em "Tentar de novo" e confirma transição no banco com expect.poll.
    await pageOp.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(pageOp.getByText('Tarefa reenfileirada como pendente.')).toBeVisible()
    await expect
      .poll(
        async () => {
          const [linha] = await srv.banco.db
            .select({ situacao: tarefas.situacao, tentativas: tarefas.tentativas })
            .from(tarefas)
            .where(eq(tarefas.id, DEMO_IDS.tarefaDesistiuA))
          return linha
        },
        { timeout: 5_000 },
      )
      .toEqual({ situacao: 'pendente', tentativas: 0 })

    // 2. Dono em Configurações > Automações (CA4) e bloqueado em /rahz/rotinas.
    const pageDono = await ctxDono.newPage()
    await entrarComCodigo(pageDono, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await pageDono.goto(`${srv.urlBase}/configuracoes/automacoes`)
    await expect(pageDono.getByRole('heading', { name: 'Automações' })).toBeVisible()
    await expect(pageDono.getByText('Gerar mensalidades: rodou hoje às 06:00')).toBeVisible()

    // AUT.3 + RET.1: catálogo real, retencao.cuidado disponível e as outras sete indisponíveis.
    await expect(pageDono.getByRole('list', { name: 'Lista de receitas do pacote' }).getByRole('listitem')).toHaveCount(8)
    await expect(pageDono.getByText('Disponível em breve', { exact: true })).toHaveCount(7)
    const cuidado = pageDono.getByRole('form', { name: 'Ajustes de Cuidado depois de faltas' })
    await expect(cuidado.getByLabel('Faltas seguidas')).toHaveValue('3')
    await cuidado.getByLabel('Faltas seguidas').fill('4')
    await cuidado.getByRole('button', { name: 'Salvar ajustes de Cuidado depois de faltas' }).click()
    await expect(cuidado.getByRole('status')).toHaveText('Ajustes salvos.')
    await pageDono.reload()
    await expect(pageDono.getByLabel('Faltas seguidas')).toHaveValue('4')
    await expect(pageDono.getByRole('checkbox', { name: 'Ligar Cuidado depois de faltas' })).toBeEnabled()
    await expect(pageDono.getByRole('checkbox', { name: 'Ligar Aniversário' })).toBeDisabled()
    const ativacaoIndisponivel = await pageDono.request.patch(`${srv.urlBase}/api/automacoes/receitas/comunicacao.aniversario`, {
      data: { ligada: true, modo: 'aprovacao', parametros: { hora: 9 } },
    })
    expect(ativacaoIndisponivel.status()).toBe(409)

    // A mesma tela recebe vazio, um item e o pior dicionário permitido, sem rota especial de produção.
    for (const receitas of [[], receitasUm, receitasPiorCaso, receitasParaRevisao, receitasDemo]) {
      await pageDono.route('**/api/automacoes/receitas', (rota) => rota.fulfill({ json: { receitas } }))
      await pageDono.reload()
      if (receitas.length === 0) await expect(pageDono.getByText('Este pacote ainda não tem receitas. Consulte as rotinas abaixo.')).toBeVisible()
      else await expect(pageDono.getByRole('list', { name: 'Lista de receitas do pacote' }).getByRole('listitem')).toHaveCount(receitas.length)
      if (receitas === receitasParaRevisao) {
        await expect(pageDono.getByLabel('Faltas seguidas')).toHaveValue('3')
        await expect(pageDono.getByLabel('Faltas seguidas')).toHaveAttribute('aria-invalid', 'true')
        await expect(pageDono.getByText(/Revise os parâmetros desta receita/)).toHaveCount(1)
        await expect(pageDono.getByRole('form')).toHaveCount(8)
      }
      for (const largura of [320, 375, 768, 1280]) {
        await pageDono.setViewportSize({ width: largura, height: 812 })
        expect(await pageDono.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
      }
      if (receitas === receitasPiorCaso) {
        await pageDono.setViewportSize({ width: 375, height: 812 })
        await pageDono.evaluate(() => { document.documentElement.style.fontSize = '200%' })
        expect(await pageDono.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
        await pageDono.evaluate(() => { document.documentElement.style.fontSize = '' })
      }
      await pageDono.unroute('**/api/automacoes/receitas')
    }
    await pageDono.setViewportSize({ width: 375, height: 812 })
    await pageDono.reload()
    await expect(pageDono.getByLabel('Faltas seguidas')).toHaveValue('4')

    const overflowDono = await pageDono.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflowDono).toBe(false)

    await pageDono.goto(`${srv.urlBase}/rahz/rotinas`)
    await expect(pageDono.getByText('Você não tem acesso a esta tela')).toBeVisible()

    // 3. Equipe bloqueada em Configurações > Automações.
    const pageEquipe = await ctxEquipe.newPage()
    await entrarComCodigo(pageEquipe, srv.urlBase, DEMO_EMAILS.equipeA, srv.aguardarCodigo, srv.banco)
    await pageEquipe.goto(`${srv.urlBase}/configuracoes/automacoes`)
    await expect(pageEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()
  } finally {
    await ctxOp.close()
    await ctxDono.close()
    await ctxEquipe.close()
    await srv.fechar()
  }
})


test('AUT.4: Hoje, aprovação real pela fila, descarte, confirmação na página e quatro estados em 375 px', async ({ browser }) => {
  const srv = await subirServidorAutomacoesE2e()
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const dono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(srv.banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))
    const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoSistemaNoBanco(srv.banco.db, DEMO_IDS.espacoA, (tx) => fn(tx as unknown as TransacaoNodePg))
    // Somente a definição de teste, o catálogo das oito receitas continua indisponível.
    const receita = await dono((tx) => definirReceitaNoBanco(tx, CENARIO_DEMO.donoA, { chave: receitaTeste.chave, ligada: true, modo: 'aprovacao' }))
    for (let i = 0; i < 5; i++) {
      const evento = await dono((tx) => registrarEvento(tx, CENARIO_DEMO.donoA, { tipo: 'automacoes.evento_teste', alvoTipo: 'pessoa', alvoId: DEMO_IDS.maeA, dados: {} }))
      const [execucao] = await sistema((tx) => tx.insert(execucoes).values({ espacoId: DEMO_IDS.espacoA, receitaId: receita.id,
        gatilhoTipo: evento.tipo, gatilhoId: evento.id, chaveIdempotencia: `evento:${evento.id}`, executarEm: new Date(), criadoEm: new Date() }).returning())
      await sistema((tx) => executarReceitaNoBanco(tx, DEMO_IDS.espacoA, execucao!.id, [receitaTeste], new Date()))
    }
    const page = await ctx.newPage()
    await entrarComCodigo(page, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)
    await page.goto(`${srv.urlBase}/hoje`)
    await expect(page.getByText('5 mensagens para aprovar', { exact: true })).toBeVisible()
    await page.goto(`${srv.urlBase}/aprovar`)
    await expect(page.getByRole('heading', { name: 'Aprovar', exact: true })).toBeVisible()
    await expect(page.getByText('A preparação não é imediata. A fila roda às 6h e de hora em hora, das 7h às 22h, no horário de Brasília.')).toBeVisible()
    const lista = page.getByRole('list', { name: 'Prévias de Teste de preparação de mensagem' })
    await expect(lista.getByRole('listitem')).toHaveCount(5)
    await lista.getByRole('button', { name: 'Descartar' }).first().click()
    await expect(page.getByRole('status')).toContainText('Decisões registradas: 1')
    await expect(lista.getByRole('listitem')).toHaveCount(4)
    await page.getByRole('button', { name: 'Aprovar todas' }).click()
    await expect(page.getByText(/Decisões registradas: 4/)).toBeVisible()
    const resultadoPendente = page.getByText(/Aguardando: 4\./)
    await expect(resultadoPendente).toBeVisible()
    const textoResultado = await resultadoPendente.boundingBox()
    const botaoConsulta = await page.getByRole('button', { name: 'Consultar resultado de novo' }).boundingBox()
    expect(textoResultado).not.toBeNull()
    expect(botaoConsulta).not.toBeNull()
    expect(botaoConsulta!.y - (textoResultado!.y + textoResultado!.height)).toBeGreaterThanOrEqual(8)
    await executarRodadaAgendadorNoBanco(srv.banco.db, { agora: new Date(), gatilho: 'hora', rotinas: [], executores: criarExecutoresReceitas([receitaTeste]) })
    await expect(page.getByText(/Mensagens preparadas: 4. Falhas: 0./)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Consultar resultado de novo' })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
    await expect(page.getByText(/Nenhuma mensagem para aprovar/)).toBeVisible()
    await page.goto(`${srv.urlBase}/configuracoes/automacoes`)
    const formulario = page.getByRole('form', { name: 'Ajustes de Lembrete antes do vencimento', exact: true })
    await formulario.getByRole('combobox').selectOption('automatico')
    await expect(formulario.getByText(/Esta receita envolve dinheiro ou envio em massa/)).toBeVisible()
    await formulario.getByRole('button', { name: 'Salvar ajustes de Lembrete antes do vencimento' }).click()
    await expect(formulario.getByRole('alert')).toHaveText('Confirme a mudança para automático antes de salvar.')
    expect((await srv.banco.db.select().from(receitas).where(eq(receitas.chave, 'dinheiro.lembrete_antes')))).toHaveLength(0)
    await formulario.getByRole('checkbox', { name: 'Confirmo a mudança para automático' }).check()
    await formulario.getByRole('button', { name: 'Salvar ajustes de Lembrete antes do vencimento' }).click()
    await expect(formulario.getByRole('status')).toHaveText('Ajustes salvos.')
    expect((await srv.banco.db.select().from(receitas).where(eq(receitas.chave, 'dinheiro.lembrete_antes')))[0]).toMatchObject({ ligada: false, modo: 'automatico' })

    await page.route('**/api/automacoes/aprovacoes', (rota) => rota.fulfill({ status: 500, json: {} }))
    await page.goto(`${srv.urlBase}/aprovar`)
    await expect(page.getByRole('alert')).toContainText('Não foi possível consultar')
    await expect(page.getByText(/Nenhuma mensagem/)).toHaveCount(0)
    await page.unroute('**/api/automacoes/aprovacoes')
    let liberar: () => void = () => undefined
    const espera = new Promise<void>((resolve) => { liberar = resolve })
    await page.route('**/api/automacoes/aprovacoes', async (rota) => { await espera; await rota.continue() })
    try {
      await page.getByRole('button', { name: 'Tentar de novo' }).click()
      await expect(page.getByLabel('Carregando aprovações')).toBeVisible()
    } finally { liberar() }
    await expect(page.getByText(/Nenhuma mensagem/)).toBeVisible()
    await page.unroute('**/api/automacoes/aprovacoes')
    // Pior texto sem espaços e mais de uma receita, mantendo o mesmo contrato da API.
    const longo = 'teste-aprovacao'.padEnd(200, 'x')
    await page.route('**/api/automacoes/aprovacoes', (rota) => rota.fulfill({ json: { haMais: true, grupos: [
      { chave: 'prova.cuidado', nome: longo, execucoes: [{ id: DEMO_IDS.execucaoTesteA, previa: { destinatario: longo, texto: longo.repeat(5) }, revisao: 'a'.repeat(64), expiraEm: new Date().toISOString() }] },
      { chave: 'prova.aniversario', nome: 'Aniversário de teste', execucoes: [{ id: DEMO_IDS.execucaoTesteB, previa: null, revisao: null, expiraEm: new Date().toISOString() }] },
    ] } }))
    await page.reload()
    await expect(page.getByRole('region', { name: longo })).toBeVisible()
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  } finally {
    await ctx.close()
    await srv.fechar()
  }
})

test('RET.1: ligar Cuidado depois de faltas, aprovar prévia em 375 px, preparar mensagem e ver resposta em Pendentes', async ({ browser }) => {
  const srv = await subirServidorAutomacoesE2e()
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    const dono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(srv.banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))
    const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoSistemaNoBanco(srv.banco.db, DEMO_IDS.espacoA, (tx) => fn(tx as unknown as TransacaoNodePg))

    const page = await ctx.newPage()
    await entrarComCodigo(page, srv.urlBase, DEMO_EMAILS.donoA, srv.aguardarCodigo, srv.banco)

    // 1. Liga a receita "Cuidado depois de faltas" em Configurações > Automações com 2 faltas.
    await page.goto(`${srv.urlBase}/configuracoes/automacoes`)
    const formCuidado = page.getByRole('form', { name: 'Ajustes de Cuidado depois de faltas' })
    await formCuidado.getByRole('checkbox', { name: 'Ligar Cuidado depois de faltas' }).check()
    await formCuidado.getByLabel('Faltas seguidas').fill('2')
    await formCuidado.getByRole('button', { name: 'Salvar ajustes de Cuidado depois de faltas' }).click()
    await expect(formCuidado.getByRole('status')).toHaveText('Ajustes salvos.')

    // 2. Evento real de ausência de Ana (que já tem 4 faltas seguidas no seed) gera execução e vai para Aprovar.
    const agoraReal = new Date()
    await dono((tx) =>
      registrarEvento(tx, CENARIO_DEMO.donoA, {
        tipo: TIPO_EVENTO_AUSENCIA_REGISTRADA,
        pessoaId: DEMO_IDS.anaA,
        alvoTipo: 'presenca',
        alvoId: gerarId(),
        dados: { compromissoId: DEMO_IDS.aulaPassadaA, situacao: 'falta' },
      }),
    )
    await sistema(async (tx) => {
      await despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, agoraReal)
      const agendadas = await tx
        .select({ id: execucoes.id })
        .from(execucoes)
        .innerJoin(receitas, eq(receitas.id, execucoes.receitaId))
        .where(and(eq(receitas.chave, CHAVE_RECEITA_CUIDADO), eq(execucoes.situacao, 'agendada')))
      for (const item of agendadas) {
        await executarReceitaNoBanco(tx, DEMO_IDS.espacoA, item.id, RECEITAS_PRODUCAO, agoraReal)
      }
    })

    // 3. Em /aprovar (375 px), dono vê a prévia de Carla/Ana e aprova.
    await page.goto(`${srv.urlBase}/aprovar`)
    await expect(page.getByRole('heading', { name: 'Cuidado depois de faltas' })).toBeVisible()
    await expect(page.getByText('Carla Souza')).toBeVisible()
    await expect(page.getByText('Oi, Carla! Senti falta de Ana nas últimas aulas. Está tudo bem?')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)

    await page.getByRole('button', { name: 'Aprovar', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('Decisões registradas: 1')

    // 4. Fila executa e prepara a mensagem em "Mensagens a enviar".
    await executarRodadaAgendadorNoBanco(srv.banco.db, {
      agora: new Date(),
      gatilho: 'hora',
      rotinas: [],
      executores: criarExecutoresReceitas(RECEITAS_PRODUCAO),
    })
    await expect(page.getByText(/Mensagens preparadas: 1. Falhas: 0./)).toBeVisible()

    // 5. Dono marca a mensagem como enviada e mãe responde em até 72h -> aparece em /pendentes como "Resposta ao cuidado: Carla (Ana)".
    const [msgCuidado] = await srv.banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.modeloChave, 'cuidado')))
    expect(msgCuidado).toBeDefined()
    const enviadaEm = new Date(AGORA_FIXO_E2E.getTime() - 2 * 60 * 60 * 1000)
    await marcarMensagemEnviada((_c, fn) => dono(fn), CENARIO_DEMO.donoA, msgCuidado!.id, {}, { agora: () => enviadaEm })
    const respostaEm = new Date(AGORA_FIXO_E2E.getTime() - 30 * 60 * 1000)
    await sistema((tx) =>
      registrarMensagemRecebidaWhatsapp({
        tx,
        espacoId: DEMO_IDS.espacoA,
        telefone: '+5521999990020',
        enviadaEm: respostaEm,
        recebidaEm: respostaEm,
      }),
    )

    await page.goto(`${srv.urlBase}/pendentes`)
    await expect(page.getByRole('heading', { name: 'Resposta ao cuidado: Carla (Ana)' })).toBeVisible()
    await expect(page.getByText('Resposta ao cuidado', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  } finally {
    await ctx.close()
    await srv.fechar()
  }
})
