import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { abrirVinculo, criar as criarPessoa, encerrarVinculo } from '../src/blocos/pessoas/index.ts'
import { MENSAGEM_ENVIO_CODIGO } from '../src/lib/validacao-auth.ts'
import { criarApp } from '../src/servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../src/servidor/autenticacao.ts'
import type { Bindings } from '../src/servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../src/servidor/transacao.ts'
import { prepararBanco } from '../tests/banco/preparar.ts'

const PASTA_WEB = resolve(process.cwd(), 'dist/web')
const SEGREDO_E2E = 'x'.repeat(40)
const AGORA_FIXO = new Date('2026-11-28T15:00:00.000Z')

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
  for await (const pedaco of req) {
    partes.push(Buffer.isBuffer(pedaco) ? pedaco : Buffer.from(pedaco))
  }
  return partes.length ? Buffer.concat(partes) : undefined
}

async function servirArquivoEstatico(urlPath: string, res: ServerResponse): Promise<void> {
  const limpo = urlPath.split('?')[0] || '/'
  const relativo = limpo === '/' ? 'index.html' : limpo.replace(/^\/+/, '')
  const candidato = resolve(PASTA_WEB, relativo)
  const dentroDaPasta = candidato.startsWith(PASTA_WEB)

  if (dentroDaPasta) {
    try {
      const conteudo = await readFile(candidato)
      res.writeHead(200, { 'Content-Type': TIPOS_MIME[extname(candidato)] ?? 'application/octet-stream' })
      res.end(conteudo)
      return
    } catch {
      // SPA fallback
    }
  }

  const index = await readFile(resolve(PASTA_WEB, 'index.html'))
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(index)
}

async function subirServidorEquipeE2e() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_FIXO })

  const contextoDonoA: ContextoSessao = {
    espacoId: DEMO_IDS.espacoA,
    usuarioId: DEMO_IDS.donoA,
    papel: 'dono',
  }
  const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

  // Cria ex-aluno já cadastrado (com histórico de vínculo encerrado) para provar CA2.
  const exAluno = await criarPessoa(executar, contextoDonoA, {
    nome: 'Thiago Ex-Aluno',
    telefone: '+5521977770001',
  })
  if (!exAluno.ok) throw new Error(exAluno.message)
  const vinculoAntigo = await abrirVinculo(
    executar,
    contextoDonoA,
    exAluno.dados.id,
    { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-02-10' },
    { agora: () => AGORA_FIXO },
  )
  if (!vinculoAntigo.ok) throw new Error(vinculoAntigo.message)
  const encerrado = await encerrarVinculo(
    executar,
    contextoDonoA,
    exAluno.dados.id,
    vinculoAntigo.dados.vinculo.id,
    { fimEm: '2026-06-20', motivoSaida: 'horario' },
    { agora: () => new Date('2026-06-20T15:00:00.000Z') },
  )
  if (!encerrado.ok) throw new Error(encerrado.message)

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Array<Promise<unknown>> = []

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
    agora: () => AGORA_FIXO,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const email = corpo.to?.[0] ?? ''
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1] ?? ''
      if (email && codigo) codigosEnviados.push({ email, codigo })
      return new Response(JSON.stringify({ id: 'email-e2e' }), { status: 200 })
    },
  })

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
  }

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

  return { baseUrl, autenticarNaTela, fechar }
}

test('EQP.1 (375px + fonte 200%): dono cadastra professor, professor entra como equipe sem ver Equipe (403), ex-aluno ganha contrato e encerrar revoga sessão', async ({
  browser,
}) => {
  const amb = await subirServidorEquipeE2e()
  const ctxDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const ctxProf = await browser.newContext({ viewport: { width: 375, height: 812 } })

  try {
    const pageDono = await ctxDono.newPage()
    await amb.autenticarNaTela(pageDono, DEMO_EMAILS.donoA)
    await expect(pageDono.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()

    // Dono abre /equipe pelo menu "Equipe".
    const navDono = pageDono.getByRole('navigation', { name: 'Funções do espaço' })
    await navDono.getByRole('link', { name: 'Equipe' }).click()
    await expect(pageDono).toHaveURL(/\/equipe$/)
    await expect(pageDono.getByRole('heading', { name: 'Equipe', exact: true })).toBeVisible()
    await expect(pageDono.getByText('Rodolfo')).toBeVisible()
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // CA1: dono cadastra novo professor "Rodolfo Novo" com e-mail.
    await pageDono.getByRole('button', { name: 'Cadastrar professor' }).click()
    await pageDono.getByLabel('Nome').fill('Rodolfo Novo')
    await pageDono.getByLabel('E-mail de acesso').fill('rodolfo.novo@demo.example')
    await pageDono.getByLabel('Telefone (opcional)').fill('(21) 98888-4321')
    await pageDono.getByLabel('Função').selectOption('principal')
    await pageDono.getByLabel('Forma').selectOption('mei')
    await pageDono.getByRole('button', { name: 'Salvar professor' }).click()

    await expect(pageDono.getByText('Rodolfo Novo cadastrado na equipe.')).toBeVisible()
    const listaEquipe = pageDono.getByRole('list', { name: 'Lista de equipe' })
    await expect(listaEquipe.getByText('Rodolfo Novo')).toBeVisible()
    await expect(listaEquipe.getByText('Professor · MEI')).toBeVisible()

    // CA1 + CA4: "Rodolfo Novo" entra pelo código no e-mail, vê o Hoje como equipe, não vê "Equipe" no menu e recebe 403 em /api/equipe.
    const pageProf = await ctxProf.newPage()
    await amb.autenticarNaTela(pageProf, 'rodolfo.novo@demo.example')
    await expect(pageProf).toHaveURL(/\/hoje$/)
    await expect(pageProf.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
    const navProf = pageProf.getByRole('navigation', { name: 'Funções do espaço' })
    await expect(navProf.getByRole('link', { name: 'Equipe' })).toHaveCount(0)

    const statusApiEquipe = await pageProf.evaluate(async () => {
      const res = await fetch('/api/equipe', { credentials: 'same-origin' })
      return res.status
    })
    expect(statusApiEquipe).toBe(403)

    await pageProf.goto(`${amb.baseUrl}/equipe`)
    await expect(pageProf.getByText(/Acesso restrito|não tem acesso/i)).toBeVisible()

    // CA2: dono busca ex-aluno já cadastrado ("thiago"), seleciona a ficha e cadastra contrato de professor.
    await pageDono.getByRole('button', { name: 'Cadastrar professor' }).click()
    await pageDono.getByLabel('Buscar pessoa já cadastrada').fill('thiago')
    await pageDono.getByRole('button', { name: /Thiago Ex-Aluno/ }).click()
    await expect(pageDono.getByText('Ficha reaproveitada: Thiago Ex-Aluno')).toBeVisible()
    await pageDono.getByLabel('E-mail de acesso').fill('thiago.prof@demo.example')
    await pageDono.getByLabel('Função').selectOption('instrutor')
    await pageDono.getByLabel('Forma').selectOption('clt')
    await pageDono.getByRole('button', { name: 'Salvar professor' }).click()

    await expect(pageDono.getByText('Thiago Ex-Aluno cadastrado na equipe.')).toBeVisible()
    await expect(listaEquipe.getByText('Thiago Ex-Aluno')).toBeVisible()

    // Confirma que a ficha de aluno continua existindo em /clientes.
    await navDono.getByRole('link', { name: 'Alunos', exact: true }).click()
    await pageDono.getByLabel('Buscar por nome ou responsável').fill('thiago')
    await expect(pageDono.getByText('Thiago Ex-Aluno')).toBeVisible()

    // Volta para /equipe e confere responsividade em 375 px com fonte 200%.
    await navDono.getByRole('link', { name: 'Equipe' }).click()
    await expect(listaEquipe.getByText('Rodolfo Novo')).toBeVisible()
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = '32px'
    })
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // CA3: dono encerra o contrato do "Rodolfo Novo"; pedido seguinte da sessão aberta dele é recusado.
    const cartaoRodolfoNovo = listaEquipe.getByRole('listitem').filter({ hasText: 'Rodolfo Novo' })
    await cartaoRodolfoNovo.getByRole('button', { name: 'Encerrar contrato' }).click()
    await cartaoRodolfoNovo.getByRole('button', { name: 'Confirmar encerramento' }).click()
    await expect(
      pageDono.getByText('Contrato de Rodolfo Novo encerrado e acesso revogado neste espaço.'),
    ).toBeVisible()

    const statusAposEncerrar = await pageProf.evaluate(async () => {
      const res = await fetch('/api/hoje', { credentials: 'same-origin' })
      return res.status
    })
    expect(statusAposEncerrar).toBe(401)
  } finally {
    await ctxDono.close()
    await ctxProf.close()
    await amb.fechar()
  }
})
