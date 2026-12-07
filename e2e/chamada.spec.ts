import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { compromissos } from '../src/blocos/agenda/index.ts'
import { acordos, assinaturas, cobrancaItens, cobrancas, pausas, recebimentos } from '../src/blocos/dinheiro/index.ts'
import { niveis, progressoes } from '../src/blocos/niveis/index.ts'
import { gerarId } from '../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../src/blocos/pessoas/index.ts'
import { presencas, presencasLigacoes } from '../src/blocos/presenca/index.ts'
import { formatarCabecalhoDia } from '../src/lib/agenda.ts'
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
const SEGREDO_E2E = 'segredo-e2e-com-mais-de-32-caracteres-pre2-chamada-123456'

const TIPOS_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

function formatarDiaSaoPaulo(data: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(data)
}

function deslocarDia(diaIso: string, dias: number): string {
  const [ano, mes, dia] = diaIso.split('-').map(Number)
  const dt = new Date(Date.UTC(ano!, mes! - 1, dia! + dias))
  return dt.toISOString().slice(0, 10)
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

async function subirServidorChamadaE2e() {
  const banco: BancoTeste = await prepararBanco()
  const agoraReal = new Date()
  const hoje = formatarDiaSaoPaulo(agoraReal)
  const amanha = deslocarDia(hoje, 1)
  const quatroDiasAtras = deslocarDia(hoje, -4)

  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: agoraReal })

  // Remove vínculos extras da seed no grupoA para controlar exatamente 25 alunos ativos + 1 aluno futuro.
  await banco.db.transaction(async (tx) => {
    await tx.delete(acordos).where(eq(acordos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(recebimentos).where(eq(recebimentos.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA))
    await tx.delete(cobrancas).where(eq(cobrancas.espacoId, DEMO_IDS.espacoA))
    await tx.delete(pausas).where(eq(pausas.espacoId, DEMO_IDS.espacoA))
    await tx.delete(assinaturas).where(eq(assinaturas.espacoId, DEMO_IDS.espacoA))
  })
  await banco.db.delete(vinculos).where(eq(vinculos.grupoId, DEMO_IDS.grupoA))
  await banco.db.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(presencas).where(eq(presencas.espacoId, DEMO_IDS.espacoA))
  await banco.db.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA))

  const listaNiveis = await banco.db
    .select({ id: niveis.id, nome: niveis.nome })
    .from(niveis)
    .where(eq(niveis.espacoId, DEMO_IDS.espacoA))
  const faixaBranca = listaNiveis.find((n) => n.nome === 'Branca')!
  const faixaAmarela = listaNiveis.find((n) => n.nome === 'Amarela')!

  const nomes25 = [
    'Ágata Oliveira',
    'Alice Mendes',
    'Arthur Lima',
    'Beatriz Rocha',
    'Bernardo Silva',
    'Caio Ferreira',
    'Camila Duarte',
    'Daniel Costa',
    'Davi Ribeiro',
    'Eduardo Gomes',
    'Enzo Cardoso',
    'Felipe Martins',
    'Gabriel Teixeira',
    'Helena Araújo',
    'Igor Pereira',
    'Isabela Almeida',
    'João Barbosa',
    'Júlia Nogueira',
    'Laura Vieira',
    'Leonardo Santos',
    'Lucas Moreira',
    'Manuela Freitas',
    'Matheus Correia',
    'Pedro Carvalho',
    'Sofia Monteiro',
  ]

  for (let i = 0; i < nomes25.length; i++) {
    const pessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaId,
      espacoId: DEMO_IDS.espacoA,
      nome: nomes25[i]!,
      telefone: `+552199700${String(i + 1).padStart(4, '0')}`,
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-10',
      fimEm: null,
    })
    await banco.db.insert(progressoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId,
      nivelId: i % 2 === 0 ? faixaAmarela.id : faixaBranca.id,
      concedidaEm: '2026-06-01',
      concedidaPor: DEMO_IDS.donoA,
      origem: 'exame',
    })
  }

  // CA4: 26o aluno que entra na turma DEPOIS da data da aula (amanhã) -> não aparece na aula de hoje.
  const pessoaDepoisId = gerarId()
  await banco.db.insert(pessoas).values({
    id: pessoaDepoisId,
    espacoId: DEMO_IDS.espacoA,
    nome: 'Zuleica Posterior',
    telefone: '+5521997009999',
  })
  await banco.db.insert(vinculos).values({
    id: gerarId(),
    espacoId: DEMO_IDS.espacoA,
    pessoaId: pessoaDepoisId,
    grupoId: DEMO_IDS.grupoA,
    localId: DEMO_IDS.localColegioX,
    inicioEm: amanha,
    fimEm: null,
  })

  // Aulas para testar na agenda da semana: hoje (prevista), hoje cancelada, amanhã (futura) e 4 dias atrás (fora da janela da equipe).
  const aulaHojeId = gerarId()
  const aulaCanceladaId = gerarId()
  const aulaFuturaId = gerarId()
  const aulaForaJanelaId = gerarId()

  await banco.db.insert(compromissos).values([
    {
      id: aulaHojeId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'extra',
    },
    {
      id: aulaCanceladaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '18:30',
      duracaoMin: 60,
      situacao: 'cancelada',
      motivoCancelamento: 'chuva',
      tipo: 'extra',
    },
    {
      id: aulaFuturaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: amanha,
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'extra',
    },
    {
      id: aulaForaJanelaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: quatroDiasAtras,
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'extra',
    },
  ])

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_teste_e2e_chamada',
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
      return new Response(JSON.stringify({ id: 'e2e_chamada' }), { status: 200 })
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

  async function contarPresencasDaAula(compromissoId: string): Promise<number> {
    const linhas = await banco.db
      .select({ id: presencas.id })
      .from(presencas)
      .where(eq(presencas.compromissoId, compromissoId))
    return linhas.length
  }

  async function fechar() {
    await new Promise<void>((resolver) => servidor.close(() => resolver()))
    await banco.fechar()
  }

  return {
    baseUrl,
    // Rótulos dos dias como a agenda mostra ("Sáb, 28/11"), calculados do dia real em que o teste roda.
    rotuloHoje: formatarCabecalhoDia(hoje),
    rotuloAmanha: formatarCabecalhoDia(amanha),
    aulaHojeId,
    aulaForaJanelaId,
    autenticarNaTela,
    contarPresencasDaAula,
    fechar,
  }
}

test('PRE.2 (375px): professor faz chamada de 25 alunos com 2 faltas e 1 justificada, reabre só o que mudou, vê Chamada feita e recusa fora do prazo', async ({
  page,
}) => {
  const ambiente = await subirServidorChamadaE2e()
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await ambiente.autenticarNaTela(page, DEMO_EMAILS.equipeA)
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Abre a agenda da semana: botão "Fazer chamada" aparece na aula de hoje e na anterior, nunca na cancelada nem na futura.
    await page.getByRole('link', { name: 'Agenda (demonstração)' }).click()
    await expect(page.getByRole('heading', { name: 'Agenda da semana (demonstração)' })).toBeVisible()
    const blocoHoje = page.getByRole('region', { name: ambiente.rotuloHoje })
    const linkHoje = blocoHoje.getByRole('link', { name: /Fazer chamada de Infantil 6 a 9 às 17:00/ })
    await expect(linkHoje).toHaveCount(1)
    await expect(linkHoje).toHaveAttribute('href', `/compromissos/${ambiente.aulaHojeId}/chamada`)
    await expect(blocoHoje.getByRole('link', { name: /18:30/ })).toHaveCount(0)
    const blocoAmanha = page.getByRole('region', { name: ambiente.rotuloAmanha })
    await expect(blocoAmanha.getByRole('link', { name: /Fazer chamada/ })).toHaveCount(0)

    // Abre a chamada da aula de hoje.
    await linkHoje.click()
    await expect(page).toHaveURL(new RegExp(`/compromissos/${ambiente.aulaHojeId}/chamada$`))
    await expect(page.getByRole('heading', { name: 'Chamada' })).toBeVisible()

    // CA1 + CA4: 25 alunos ativos em ordem alfabética com faixa, todos presentes; 26o aluno (futuro) fora.
    await expect(page.getByText('25 presentes · 0 faltas')).toBeVisible()
    const lista = page.getByRole('list', { name: 'Lista de chamada' })
    const botoesLinhas = lista.getByRole('button', { name: /Toque para marcar como/ })
    await expect(botoesLinhas).toHaveCount(25)
    await expect(botoesLinhas.first()).toContainText('Ágata Oliveira')
    await expect(botoesLinhas.first()).toContainText('Amarela')
    await expect(botoesLinhas.last()).toContainText('Sofia Monteiro')
    await expect(page.getByText('Zuleica Posterior')).toHaveCount(0)

    // CA5: cada linha tem >= 48 px de altura e zero rolagem horizontal em 375 px.
    for (let i = 0; i < 25; i++) {
      const caixa = await botoesLinhas.nth(i).boundingBox()
      expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(48)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA2: marca 2 faltas (1 toque cada) e 1 falta justificada (2 toques); testa 3o toque voltando para Presente.
    const linhaAgata = page.getByRole('button', { name: /^Ágata Oliveira:/ })
    const linhaAlice = page.getByRole('button', { name: /^Alice Mendes:/ })
    const linhaArthur = page.getByRole('button', { name: /^Arthur Lima:/ })

    await linhaAgata.click()
    await linhaAlice.click()
    await expect(page.getByText('23 presentes · 2 faltas')).toBeVisible()

    await linhaArthur.click()
    await linhaArthur.click()
    await expect(page.getByText('22 presentes · 2 faltas · 1 justificada')).toBeVisible()

    // 3o toque volta para Presente e reaplica para fechar com 2 faltas e 1 justificada.
    await linhaArthur.click()
    await expect(page.getByText('23 presentes · 2 faltas')).toBeVisible()
    await linhaArthur.click()
    await linhaArthur.click()
    await expect(page.getByText('22 presentes · 2 faltas · 1 justificada')).toBeVisible()

    // CA3: "Fechar chamada" grava os 25 pela fila e volta para agenda mostrando "Chamada feita".
    await page.getByRole('button', { name: 'Fechar chamada' }).click()
    await expect(page.getByText('Chamada feita.')).toBeVisible()
    expect(await ambiente.contarPresencasDaAula(ambiente.aulaHojeId)).toBe(25)

    await page.getByRole('link', { name: 'Ver agenda' }).click()
    await expect(page.getByText('Chamada feita')).toBeVisible()

    // Reabertura: corrige 1 aluno (Ágata de Falta -> Falta justificada -> Presente) e grava apenas 1 nova marcação.
    await page
      .getByRole('region', { name: ambiente.rotuloHoje })
      .getByRole('link', { name: /Fazer chamada de Infantil 6 a 9 às 17:00/ })
      .click()
    await expect(page.getByText('22 presentes · 2 faltas · 1 justificada')).toBeVisible()
    await page.getByRole('button', { name: /^Ágata Oliveira:/ }).click()
    await page.getByRole('button', { name: /^Ágata Oliveira:/ }).click()
    await expect(page.getByText('23 presentes · 1 falta · 1 justificada')).toBeVisible()
    await page.getByRole('button', { name: 'Fechar chamada' }).click()
    await expect(page.getByText('Chamada feita.')).toBeVisible()
    expect(await ambiente.contarPresencasDaAula(ambiente.aulaHojeId)).toBe(26)

    // Fonte em 200% continua sem rolagem horizontal em 375 px.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // Fora da janela da equipe (4 dias atrás): servidor recusa com "Prazo de correção encerrado" e a tela mostra.
    await page.goto(`${ambiente.baseUrl}/compromissos/${ambiente.aulaForaJanelaId}/chamada`)
    await expect(page.getByText('25 presentes · 0 faltas')).toBeVisible()
    await page.getByRole('button', { name: 'Fechar chamada' }).click()
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Prazo de correção encerrado',
    )
    expect(await ambiente.contarPresencasDaAula(ambiente.aulaForaJanelaId)).toBe(0)
  } finally {
    await ambiente.fechar()
  }
})
