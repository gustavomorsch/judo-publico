import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { compromissos } from '../src/blocos/agenda/index.ts'
import { CABECALHO_ASSINATURA_META, conexoes } from '../src/blocos/integracoes/index.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { processarTarefaAgoraNoBanco } from '../src/servidor/agendador.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import { assinarCorpoHmacSha256 } from '../src/servidor/hmac.ts'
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
const SEGREDO_E2E = 'e2e-vnd1-interessados-'.padEnd(40, '0')
const SEGREDO_WHATSAPP_E2E = ['segredo', 'e2e', 'atd2', 'whatsapp'].join('-')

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
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_vnd1',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
    WHATSAPP_APP_SEGREDO: SEGREDO_WHATSAPP_E2E,
  }

  const app = criarApp({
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
    processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'e2e_vnd1' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  const servidor = createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api/') || url.startsWith('/webhooks/')) {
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

  return { banco, baseUrl, entrarCom, aguardarTarefas: () => Promise.all(tarefas.splice(0)), fechar }
}

async function semRolagemHorizontal(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
}

test('VND.1: do interessado à matrícula, com a presença marcada sem sinal', async ({ browser }) => {
  test.setTimeout(120_000)
  const amb = await subirServidorE2e()
  const consultar = async <T extends Record<string, unknown>>(consulta: ReturnType<typeof sql>) =>
    (await amb.banco.db.execute<T>(consulta)).rows
  try {
    const [{ hoje, ontem }] = (await consultar<{ hoje: string; ontem: string }>(sql`
      select to_char(d.dia, 'YYYY-MM-DD') as hoje, to_char(d.dia - 1, 'YYYY-MM-DD') as ontem
      from (select (pg_catalog.now() at time zone e.fuso)::date as dia from public.espacos e where e.id = ${DEMO_IDS.espacoA}::uuid) d
    `)) as [{ hoje: string; ontem: string }]
    const aulaId = gerarId()
    await amb.banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '17:35',
      duracaoMin: 60,
      tipo: 'extra',
    })

    const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const dono = await contextoDono.newPage()
    await amb.entrarCom(dono, DEMO_EMAILS.donoA)
    await expect(dono.getByRole('heading', { name: 'Hoje' })).toBeVisible()

    // 1. O dono cadastra a Marina com a experimental do Lucas na aula de hoje.
    await dono.goto(`${amb.baseUrl}/interessados`)
    await dono.getByRole('button', { name: 'Novo interessado' }).click()
    await dono.getByLabel('Nome do responsável').fill('Marina Aparecida dos Santos Albuquerque de Oliveira Montenegro')
    await dono.getByLabel('Telefone').fill('(21) 98888-4455')
    await dono.getByLabel('Relação (opcional)').selectOption('mae')
    await dono.getByLabel('Nome da criança').fill('Lucas Experimental')
    await dono.getByLabel('Idade (anos)').fill('7')
    await dono.getByLabel('Origem').fill('Indicação')
    await dono.getByLabel('Turma').selectOption({ label: 'Infantil 6 a 9' })
    await dono.getByLabel('Dia', { exact: true }).selectOption(aulaId)
    await semRolagemHorizontal(dono)
    await dono.getByRole('button', { name: 'Salvar' }).click()
    await expect(dono.getByText(/Lucas Experimental: experimental marcada para/)).toBeVisible()
    await semRolagemHorizontal(dono)

    // 2. A equipe prepara o dia, fica sem sinal, vê o Lucas como experimental e marca que veio.
    const contextoEquipe = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'allow' })
    try {
      const equipe = await contextoEquipe.newPage()
      await amb.entrarCom(equipe, DEMO_EMAILS.equipeA)
      await expect(equipe.getByText('Listas do dia disponíveis sem internet.')).toBeVisible()
      await equipe.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
      await contextoEquipe.setOffline(true)
      await equipe.locator(`a[href="/compromissos/${aulaId}/chamada"]`).click()
      const linha = equipe.getByRole('button', { name: /^Lucas Experimental, Experimental/ })
      await expect(linha).toHaveAttribute('aria-pressed', 'false')
      await linha.click()
      await expect(linha).toHaveAttribute('aria-pressed', 'true')
      await expect(equipe.getByText(/Marina|98888/)).toHaveCount(0)
      await semRolagemHorizontal(equipe)
      await equipe.getByRole('button', { name: 'Fechar chamada' }).click()
      await expect(equipe.getByText(/guardadas na fila, aguardando envio/)).toBeVisible()
      await contextoEquipe.setOffline(false)
      await expect
        .poll(() => consultar(sql`
          select o.etapa, count(p.id)::int as marcacoes
          from public.oportunidades o
          left join public.presencas p on p.espaco_id = o.espaco_id and p.oportunidade_id = o.id
          where o.crianca_nome = 'Lucas Experimental' group by o.id, o.etapa
        `), { timeout: 15_000 })
        .toEqual([{ etapa: 'compareceu', marcacoes: 1 }])

      // A tela de interessados não é da equipe.
      expect((await equipe.request.get(`${amb.baseUrl}/api/interessados`)).status()).toBe(403)
    } finally {
      await contextoEquipe.close()
    }

    // 3. No dia seguinte (a aula vai para ontem), o Hoje do dono lembra de perguntar.
    await amb.banco.db.execute(sql`update public.compromissos set dia = ${ontem}::date where id = ${aulaId}::uuid`)
    await amb.banco.db.execute(sql`
      update public.oportunidades set proxima_acao_em = ${hoje}::date where crianca_nome = 'Lucas Experimental'
    `)
    await dono.goto(`${amb.baseUrl}/`)
    await expect(dono.getByText('Perguntar à Marina como foi a aula do Lucas')).toBeVisible()
    await semRolagemHorizontal(dono)

    // 4. "Matricular" abre o cadastro preenchido e, ao gravar, o interessado vira matriculado.
    await dono.goto(`${amb.baseUrl}/interessados`)
    await expect(dono.getByText('Compareceu')).toBeVisible()
    await dono
      .getByRole('listitem')
      .filter({ hasText: 'Lucas Experimental' })
      .getByRole('link', { name: 'Matricular' })
      .click()
    await expect(dono.getByLabel('Nome', { exact: true })).toHaveValue('Lucas Experimental')
    await expect(dono.getByLabel('Nome do responsável')).toHaveValue(/^Marina Aparecida/)
    expect(dono.url()).not.toMatch(/Lucas|Marina|98888/)
    await dono.getByLabel('Data de nascimento').fill(`${Number(hoje.slice(0, 4)) - 8}-01-01`)
    await semRolagemHorizontal(dono)
    await dono.getByRole('button', { name: 'Salvar' }).click()
    await expect(dono.getByRole('link', { name: 'Ver interessados' })).toBeVisible()
    expect(await consultar(sql`
      select o.etapa, p.nome, pa.situacao
      from public.oportunidades o
      join public.pessoas p on p.espaco_id = o.espaco_id and p.id = o.pessoa_id
      join public.presenca_atual pa on pa.espaco_id = o.espaco_id and pa.pessoa_id = p.id
      where o.crianca_nome = 'Lucas Experimental'
    `)).toEqual([{ etapa: 'matriculado', nome: 'Lucas Experimental', situacao: 'experimental' }])
    await contextoDono.close()
  } finally {
    await amb.fechar()
  }
})

test('ATD.2: contato desconhecido no WhatsApp entra no funil com nome a confirmar e Responder, sem duplicar', async ({ browser }) => {
  test.setTimeout(120_000)
  const amb = await subirServidorE2e()
  const numeroExternoId = '100000000000777'
  try {
    await amb.banco.db.insert(conexoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      tipo: 'whatsapp',
      provedor: 'meta',
      credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
      contaExternaId: '200000000000777',
      numeroExternoId,
      numeroExibicao: '+55 21 90000-0777',
    })

    const enviarWhatsapp = async (id: string, from: string, nomePerfil: string) => {
      const agoraUnix = String(Math.floor(Date.now() / 1000))
      const corpo = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            id: '200000000000777',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { display_phone_number: '5521900000777', phone_number_id: numeroExternoId },
                  contacts: [{ wa_id: from, profile: { name: nomePerfil } }],
                  messages: [{ id, from, timestamp: agoraUnix, type: 'text', text: { body: 'Quero saber das aulas' } }],
                },
              },
            ],
          },
        ],
      })
      const assinatura = await assinarCorpoHmacSha256(SEGREDO_WHATSAPP_E2E, new TextEncoder().encode(corpo))
      const resp = await fetch(`${amb.baseUrl}/webhooks/whatsapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.99',
          [CABECALHO_ASSINATURA_META]: assinatura,
        },
        body: corpo,
      })
      expect(resp.status).toBe(200)
      await amb.aguardarTarefas()
    }

    const nomeLongoPerfil = 'Fernanda Aparecida Albuquerque de Oliveira Montenegro Costa'
    await enviarWhatsapp('wamid.e2e.atd2.1', '5521988887766', nomeLongoPerfil)
    // Segundo contato do mesmo número (sem nono dígito): não duplica.
    await enviarWhatsapp('wamid.e2e.atd2.2', '552188887766', 'Outro Nome')

    const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
    try {
      const dono = await contextoDono.newPage()
      await amb.entrarCom(dono, DEMO_EMAILS.donoA)
      await dono.goto(`${amb.baseUrl}/interessados`)

      const cartao = dono.getByRole('listitem').filter({ hasText: nomeLongoPerfil })
      await expect(cartao).toHaveCount(1)
      await expect(cartao.getByText('a confirmar')).toBeVisible()
      await expect(cartao.getByText('Origem: WhatsApp')).toBeVisible()
      await expect(cartao.getByText('Próxima ação: Responder')).toBeVisible()
      await semRolagemHorizontal(dono)

      // Confirmar nome remove a marca "a confirmar"
      await cartao.getByRole('button', { name: 'Confirmar nome' }).click()
      await expect(dono.getByText('Nome confirmado.')).toBeVisible()
      await expect(cartao.getByText('a confirmar')).toHaveCount(0)

      // Marcar como respondido muda a próxima ação para Marcar experimental
      await cartao.getByRole('button', { name: 'Já respondi' }).click()
      await expect(dono.getByText('Resposta anotada como feita.')).toBeVisible()
      await expect(cartao.getByText('Próxima ação: Marcar experimental')).toBeVisible()
      await semRolagemHorizontal(dono)
    } finally {
      await contextoDono.close()
    }
  } finally {
    await amb.fechar()
  }
})

test('ATD.8: "Não é interessado" tira da lista com Desfazer, bloqueia nova mensagem e permite voltar ou apagar no terceiro filtro', async ({ browser }) => {
  test.setTimeout(120_000)
  const amb = await subirServidorE2e()
  const numeroExternoId = '100000000000888'
  try {
    await amb.banco.db.insert(conexoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      tipo: 'whatsapp',
      provedor: 'meta',
      credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
      contaExternaId: '200000000000888',
      numeroExternoId,
      numeroExibicao: '+55 21 90000-0888',
    })

    const enviarWhatsapp = async (id: string, from: string, nomePerfil: string) => {
      const agoraUnix = String(Math.floor(Date.now() / 1000))
      const corpo = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            id: '200000000000888',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { display_phone_number: '5521900000888', phone_number_id: numeroExternoId },
                  contacts: [{ wa_id: from, profile: { name: nomePerfil } }],
                  messages: [{ id, from, timestamp: agoraUnix, type: 'text', text: { body: 'Oi, vendo tatame' } }],
                },
              },
            ],
          },
        ],
      })
      const assinatura = await assinarCorpoHmacSha256(SEGREDO_WHATSAPP_E2E, new TextEncoder().encode(corpo))
      const resp = await fetch(`${amb.baseUrl}/webhooks/whatsapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
          [CABECALHO_ASSINATURA_META]: assinatura,
        },
        body: corpo,
      })
      expect(resp.status).toBe(200)
      await amb.aguardarTarefas()
    }

    await enviarWhatsapp('wamid.e2e.atd8.1', '5521988886655', 'Fornecedor Tatame')

    const contextoDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
    try {
      const dono = await contextoDono.newPage()
      await amb.entrarCom(dono, DEMO_EMAILS.donoA)
      await dono.goto(`${amb.baseUrl}/interessados`)

      const cartao = dono.getByRole('listitem').filter({ hasText: 'Fornecedor Tatame' })
      await expect(cartao).toHaveCount(1)
      await semRolagemHorizontal(dono)

      // Marca como "Não é interessado" e testa "Desfazer".
      await cartao.getByRole('button', { name: 'Não é interessado' }).click()
      await expect(dono.getByRole('status')).toContainText('Contato tirado da lista de interessados.')
      await expect(dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })).toHaveCount(0)
      await semRolagemHorizontal(dono)

      await dono.getByRole('button', { name: 'Desfazer' }).click()
      await expect(
        dono.getByText('Contato voltou para a lista. Nome, relação e idade anteriores não são restaurados.'),
      ).toBeVisible()
      const cartaoVoltou = dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })
      await expect(cartaoVoltou).toHaveCount(1)

      // Marca novamente como "Não é interessado".
      await cartaoVoltou.getByRole('button', { name: 'Não é interessado' }).click()
      await expect(dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })).toHaveCount(0)

      // Nova mensagem sem o nono dígito não recria o interessado.
      await enviarWhatsapp('wamid.e2e.atd8.2', '552188886655', 'Fornecedor Insistente')
      await dono.reload()
      await expect(dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })).toHaveCount(0)

      // Abre o terceiro filtro "Não são interessados", confere os dados e o aviso de "Apagar dados".
      await dono.getByRole('button', { name: /Não são interessados \(1\)/ }).click()
      const cartaoDescartado = dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })
      await expect(cartaoDescartado).toHaveCount(1)
      await expect(cartaoDescartado.getByText('Origem: WhatsApp')).toBeVisible()
      await expect(cartaoDescartado.getByText(/Marcado em:/)).toBeVisible()
      await semRolagemHorizontal(dono)

      await cartaoDescartado.getByRole('button', { name: 'Apagar dados' }).click()
      await expect(
        cartaoDescartado.getByText(/Se este número escrever de novo no WhatsApp, ele poderá voltar para a lista de interessados/),
      ).toBeVisible()
      await cartaoDescartado.getByRole('button', { name: 'Cancelar' }).click()

      // Volta para a lista pelo cartão do terceiro filtro.
      await cartaoDescartado.getByRole('button', { name: 'Voltar para a lista' }).click()
      await expect(
        dono.getByText('Contato voltou para a lista. Nome, relação e idade anteriores não são restaurados.'),
      ).toBeVisible()
      await dono.getByRole('button', { name: /Em andamento/ }).click()
      await expect(dono.getByRole('listitem').filter({ hasText: '(21) 98888-6655' })).toHaveCount(1)
      await semRolagemHorizontal(dono)
    } finally {
      await contextoDono.close()
    }
  } finally {
    await amb.fechar()
  }
})
