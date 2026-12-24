import { NOME_GRUPO_HOJE_LIMITE, NOME_LOCAL_HOJE_LIMITE } from '../tests/fixtures/agenda-hoje.pior-caso'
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
import { tornarTitular } from '../tests/fixtures/retencao.ts'
import { CONTATO_ALERTA_LIMITE, criarPiorCasoAlertas, NOME_ALERTA_LIMITE } from '../tests/fixtures/retencao.pior-caso.ts'
import { clicarEntrarEConcluirSegundoFatorNavegador } from '../tests/banco/segundo-fator-teste.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'e2e-hoje-'.padEnd(40, '0')
const AGORA_FIXO = new Date('2026-11-28T15:00:00.000Z') // sábado, 28 de novembro (12:00 em America/Sao_Paulo)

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

async function subirServidorHojeE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })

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
      return new Response(JSON.stringify({ id: 'e2e_hoje' }), { status: 200 })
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

test('NUC.6 (375px + fonte 200%): Hoje vazio, encaixes em ordem, falha isolada, bloco desligado, papel mínimo e sem rede', async ({
  browser,
}) => {
  const amb = await subirServidorHojeE2e()
  const ctxDono = await browser.newContext()
  const ctxEquipe = await browser.newContext()
  const ctxRahz = await browser.newContext()
  try {
    // CA1: /hoje real mostra data por extenso, espaço e cartão de implantação para o dono (3 de 4 no espaço demo).
    const pageDono = await ctxDono.newPage()
    await amb.entrarCom(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono).toHaveURL(/\/hoje$/)
    await expect(pageDono.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageDono.getByText('sábado, 28 de novembro')).toBeVisible()
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 5 de 7' })).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA2: /demo/hoje?cenario=horarios exibe o cartão de 09:00 antes do de 17:00.
    await pageDono.goto(`${amb.baseUrl}/demo/hoje?cenario=horarios`)
    const listaHorarios = pageDono.getByRole('list', { name: 'Cartões de hoje' })
    const itensHorarios = listaHorarios.getByRole('listitem')
    await expect(itensHorarios).toHaveCount(2)
    await expect(itensHorarios.nth(0)).toContainText('09:00')
    await expect(itensHorarios.nth(0)).toContainText('Aula da manhã')
    await expect(itensHorarios.nth(1)).toContainText('17:00')
    await expect(itensHorarios.nth(1)).toContainText('Aula da tarde')

    // CA3 e CA5 (dono): /demo/hoje mostra 2 falhas isoladas + cartões sadios + cartão exclusivo do dono.
    await pageDono.goto(`${amb.baseUrl}/demo/hoje`)
    const listaDono = pageDono.getByRole('list', { name: 'Cartões de hoje' })
    await expect(listaDono.getByRole('listitem')).toHaveCount(6)
    await expect(listaDono.getByRole('alert')).toHaveCount(2)
    await expect(listaDono.getByText('Não foi possível carregar esta parte')).toHaveCount(2)
    await expect(listaDono.getByText('Aula da manhã')).toBeVisible()
    await expect(listaDono.getByText('Chamada do dia')).toBeVisible()
    await expect(listaDono.getByText('Aula da tarde')).toBeVisible()
    await expect(listaDono.getByText('Resumo de gestão')).toBeVisible()
    const conteudoMain = await pageDono.textContent('main')
    expect(conteudoMain).not.toContain('tabela_inexistente_prova_hoje')
    expect(conteudoMain).not.toContain('Falha controlada')
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Fonte a 200% em 375 px sem overflow horizontal.
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // CA5 (equipe): vê o cartão de instalar o app no /hoje real até registrar a instalação (quando passa a ver "Nada marcado para hoje") e não vê "Resumo de gestão" no /demo/hoje.
    const pageEquipe = await ctxEquipe.newPage()
    await amb.entrarCom(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await expect(pageEquipe.getByRole('heading', { name: 'Instalar o app no celular' })).toBeVisible()
    await expect(pageEquipe.getByRole('heading', { name: /Implantação:/ })).toHaveCount(0)
    expect(
      await pageEquipe.evaluate(async () => {
        const res = await fetch('/api/nucleo/app-instalado', {
          method: 'POST',
          credentials: 'same-origin',
        })
        return res.status
      }),
    ).toBe(200)
    // EQP.2: sem alocações vigentes, preserva a prova do Hoje vazio após instalar.
    await amb.banco.db.execute(sql`update public.alocacoes set fim_em=(now() at time zone 'America/Sao_Paulo')::date where espaco_id=${DEMO_IDS.espacoA}::uuid`)
    await pageEquipe.reload()
    await expect(pageEquipe.getByText('Nada marcado para hoje')).toBeVisible()
    await pageEquipe.goto(`${amb.baseUrl}/demo/hoje`)
    const listaEquipe = pageEquipe.getByRole('list', { name: 'Cartões de hoje' })
    await expect(listaEquipe.getByText('Aula da manhã')).toBeVisible()
    await expect(listaEquipe.getByText('Resumo de gestão')).toHaveCount(0)

    // CA4: rahz desliga o bloco presença e o cartão do bloco some de /demo/hoje mantendo os demais.
    const pageRahz = await ctxRahz.newPage()
    await amb.entrarCom(pageRahz, DEMO_EMAILS.membroAmbos)
    await expect(pageRahz).toHaveURL(/\/espacos$/)
    await pageRahz.getByRole('button', { name: /Judô Exemplo/ }).click()
    await expect(pageRahz.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    await pageRahz.getByRole('link', { name: 'Blocos do espaço' }).click()
    await pageRahz.getByRole('button', { name: 'Desligar Chamada', exact: true }).click()
    await expect(pageRahz.getByRole('button', { name: 'Ligar Chamada', exact: true })).toBeVisible()

    await pageRahz.goto(`${amb.baseUrl}/demo/hoje`)
    const listaSemPresenca = pageRahz.getByRole('list', { name: 'Cartões de hoje' })
    await expect(listaSemPresenca.getByText('Aula da manhã')).toBeVisible()
    await expect(listaSemPresenca.getByText('Chamada do dia')).toHaveCount(0)

    // Sem rede: recarregando /hoje com API sem conexão, mostra "Sem conexão no momento" e "Tentar de novo", nunca "Nada marcado para hoje".
    // Como o bloco presenca foi desligado acima, o checklist volta para 3 de 4.
    await pageDono.goto(`${amb.baseUrl}/hoje`)
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 4 de 6' })).toBeVisible()
    await pageDono.route('**/api/**', (rota) => rota.abort('internetdisconnected'))
    await pageDono.reload()
    await expect(pageDono.getByText('Sem conexão no momento')).toBeVisible()
    await expect(pageDono.getByRole('button', { name: 'Tentar de novo' })).toBeVisible()
    await expect(pageDono.getByText('Nada marcado para hoje')).toHaveCount(0)
    await expect(pageDono.getByRole('navigation', { name: 'Funções do espaço' })).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // Ao voltar a rede e clicar em "Tentar de novo", recupera o estado normal de /hoje.
    await pageDono.unroute('**/api/**')
    await pageDono.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 4 de 6' })).toBeVisible()
  } finally {
    await ctxDono.close()
    await ctxEquipe.close()
    await ctxRahz.close()
    await amb.fechar()
  }
})

test('AGD.6: dono e Rodolfo veem o dia em 375px e abrem a chamada com um toque', async ({ browser }) => {
  const amb = await subirServidorHojeE2e()
  const contextos = []
  try {
    // O mesmo relógio da API, sem depender do dia em que o teste roda.
    const nomeLongo = NOME_GRUPO_HOJE_LIMITE
    const localLongo = NOME_LOCAL_HOJE_LIMITE
    await amb.banco.db.execute(sql`update public.grupos set nome=${nomeLongo} where id=${DEMO_IDS.grupoA}::uuid`)
    await amb.banco.db.execute(sql`update public.locais set nome=${localLongo} where id=${DEMO_IDS.localColegioX}::uuid`)
    for (const email of [DEMO_EMAILS.donoA, DEMO_EMAILS.equipeA]) {
      const ctx = await browser.newContext()
      contextos.push(ctx)
      const page = await ctx.newPage()
      await amb.entrarCom(page, email)
      const lista = page.getByRole('list', { name: 'Cartões de hoje' })
      const registros = lista.locator(':scope > li').filter({ has: page.getByRole('heading', { name: nomeLongo }) })
      await expect(registros).toHaveCount(2)
      await expect(registros.nth(0)).toContainText('09:00')
      await expect(registros.nth(1)).toContainText('18:30')
      await expect(registros.nth(0)).toContainText(localLongo)
      await expect(registros.nth(0)).toContainText('2 alunos')
      // Às 12:00 no espaço, a aula das 09:00 já terminou (Chamada pendente) e a das 18:30 ainda vai acontecer (Chamada a fazer).
      await expect(registros.nth(0)).toContainText('Chamada pendente')
      await expect(registros.nth(1)).toContainText('Chamada a fazer')
      await expect(page.getByRole('heading', { name: 'Iniciação, demonstração do dia', exact: true })).toHaveCount(email === DEMO_EMAILS.donoA ? 1 : 0)
      for (const largura of [320, 375, 768, 1280]) {
        await page.setViewportSize({ width: largura, height: 812 })
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
      }
      await page.screenshot({ path: `test-results/agd6-${email === DEMO_EMAILS.donoA ? 'dono' : 'equipe'}-pior-caso.png`, fullPage: true })
      await page.setViewportSize({ width: 375, height: 812 })
      await page.evaluate(() => { document.documentElement.style.fontSize = '' })
      const destino = await registros.nth(0).getByRole('link', { name: 'Fazer chamada' }).getAttribute('href')
      await registros.nth(0).getByRole('link', { name: 'Fazer chamada' }).click()
      await expect(page).toHaveURL(`${amb.baseUrl}${destino}`)
      await expect(page.getByRole('button', { name: 'Fechar chamada', exact: true })).toBeVisible()
    }
  } finally {
    for (const ctx of contextos) await ctx.close()
    await amb.fechar()
  }
})

test('RET.2: dono e titular veem o sinal de afastamento em 375px, com WhatsApp, e só o dono vê o atraso de pagamento', async ({ browser }) => {
  const amb = await subirServidorHojeE2e()
  const contextos = []
  try {
    await tornarTitular(amb.banco)
    // Atraso da própria Ana, sem depender do que o seed deixou vencido.
    await amb.banco.db.execute(sql`update public.riscos_financeiros set pontos = 2, sinais = '[{"tipo":"atraso_pagamento","pontos":2,"dias":15}]'::jsonb where pessoa_id = ${DEMO_IDS.anaA}::uuid`)
    const paginas = new Map<string, Page>()
    for (const email of [DEMO_EMAILS.donoA, DEMO_EMAILS.equipeA]) {
      const ctx = await browser.newContext()
      contextos.push(ctx)
      const page = await ctx.newPage()
      paginas.set(email, page)
      await amb.entrarCom(page, email)
      const cartao = page.getByRole('list', { name: 'Cartões de hoje' }).locator(':scope > li').filter({ has: page.getByRole('heading', { name: /^Sinais de afastamento/ }) })
      await expect(cartao).toContainText('Ana Souza')
      await expect(cartao).toContainText('Faltou as 4 últimas aulas. Não veio nos últimos 14 dias.')
      await expect(cartao).toContainText('Ligar para a Carla')
      await expect(cartao).not.toContainText('Bento')
      if (email === DEMO_EMAILS.donoA) await expect(cartao).toContainText('Pagamento atrasado há mais de 15 dias')
      else await expect(page.getByRole('main')).not.toContainText(/pagamento/i)
      const botao = cartao.getByRole('link', { name: 'WhatsApp de Carla' })
      await expect(botao).toHaveAttribute('href', 'https://wa.me/5521999990020')
      expect((await botao.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
      await page.screenshot({ path: `test-results/ret2-${email === DEMO_EMAILS.donoA ? 'dono' : 'titular'}.png`, fullPage: true })
    }

    // Pior caso: 1.234 alertas, nome de 200 caracteres e contato sem espaço para quebrar, com fonte a 200%.
    await criarPiorCasoAlertas(amb.banco)
    const page = paginas.get(DEMO_EMAILS.donoA)!
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Sinais de afastamento (1.234)' })).toBeVisible()
    await expect(page.getByText('Mostrando os 10 com mais sinais')).toBeVisible()
    await expect(page.getByText(NOME_ALERTA_LIMITE.trim())).toBeVisible()
    await expect(page.getByRole('link', { name: `WhatsApp de ${CONTATO_ALERTA_LIMITE}` })).toBeVisible()
    for (const largura of [320, 375]) {
      await page.setViewportSize({ width: largura, height: 812 })
      await page.screenshot({ path: `test-results/ret2-pior-caso-${largura}.png`, fullPage: true })
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura)
      await page.evaluate(() => { document.documentElement.style.fontSize = '' })
    }
  } finally {
    for (const ctx of contextos) await ctx.close()
    await amb.fechar()
  }
})
