import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { DEMO_EMAILS, semearEspacosDemo } from '../scripts/seed-demo.ts'
import { criarEspacoComoOperador, eventos, membros } from '../src/blocos/nucleo/index.ts'
import { criarCompromissoExtra, criarGrupo, criarLocal } from '../src/blocos/agenda/index.ts'
import { cadastrarPessoaEquipe } from '../src/blocos/equipe/index.ts'
import { abrirVinculo, criar as criarPessoa } from '../src/blocos/pessoas/index.ts'
import { presencas } from '../src/blocos/presenca/index.ts'
import { GANCHOS_CRIACAO_ESPACO } from '../src/ganchos/index.ts'
import { TIPO_EVENTO_IMPLANTACAO_CONCLUIDA } from '../src/lib/implantacao.ts'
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
import { prepararBanco, type BancoTeste } from '../tests/banco/preparar.ts'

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

async function subirServidorImplantacaoE2e() {
  const banco: BancoTeste = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })

  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_E2E,
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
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
      return new Response(JSON.stringify({ id: 'email_e2e_nuc7' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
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
      headers.set('CF-Connecting-IP', '198.51.100.77')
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
      if (setCookies.length > 0) cabecalhosSaida['set-cookie'] = setCookies
      res.writeHead(resposta.status, cabecalhosSaida)
      res.end(Buffer.from(await resposta.arrayBuffer()))
      return
    }
    await servirArquivoEstatico(urlPath, res)
  })

  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver))
  const endereco = servidor.address()
  if (!endereco || typeof endereco === 'string') throw new Error('Endereço inválido.')
  const urlBase = `http://127.0.0.1:${endereco.port}`

  async function entrarComCodigo(page: Page, email: string) {
    const antes = codigosEnviados.length
    await page.goto(`${urlBase}/entrar`)
    await page.getByLabel('E-mail').fill(email)
    await page.getByRole('button', { name: 'Enviar código' }).click()
    await expect(page.getByText(MENSAGEM_ENVIO_CODIGO)).toBeVisible()
    await expect.poll(async () => {
      await Promise.all(tarefas.splice(0))
      return codigosEnviados.length
    }).toBeGreaterThan(antes)
    const ultimo = codigosEnviados.at(-1)!
    await page.getByLabel('Código de 6 dígitos').fill(ultimo.codigo)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page.getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible()
  }

  return {
    banco,
    urlBase,
    entrarComCodigo,
    async fechar() {
      await Promise.all(tarefas.splice(0))
      await new Promise<void>((resolver) => servidor.close(() => resolver()))
      await banco.fechar()
    },
  }
}

test('NUC.7 (375px + fonte 200%): espaço novo 0 de 4, motivos, avanço automático, conclusão única e equipe bloqueada', async ({
  browser,
}) => {
  const srv = await subirServidorImplantacaoE2e()
  const ctxDono = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const ctxEquipe = await browser.newContext({ viewport: { width: 375, height: 812 } })
  try {
    // Cria espaço novo via serviço oficial (NUC.5).
    const criacao = await criarEspacoComoOperador(
      (usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(srv.banco.db, usuarioId, (tx) =>
          fn(tx as unknown as TransacaoNodePg),
        ),
      '019a0000-0000-7000-8000-000000000031',
      {
        nome: 'Judô Checklist',
        pacoteId: 'artes-marciais',
        fuso: 'America/Sao_Paulo',
        donoEmail: 'dono-checklist@demo.example',
        donoNome: 'Dono Checklist',
      },
      { ganchos: GANCHOS_CRIACAO_ESPACO },
    )
    if (!criacao.ok) throw new Error(criacao.message)
    const espacoId = criacao.dados.espaco.id
    const [membroDono] = await srv.banco.db
      .select({ usuarioId: membros.usuarioId })
      .from(membros)
      .where(sql`${membros.espacoId} = ${espacoId}::uuid and ${membros.papel} = 'dono'`)
      .limit(1)
    if (!membroDono) throw new Error('Dono não encontrado.')
    const donoUsuarioId = membroDono.usuarioId
    const contextoNovo: ContextoSessao = { espacoId, usuarioId: donoUsuarioId, papel: 'dono' }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(srv.banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // CA1: dono entra em espaço novo e vê "Implantação: 0 de 7" com link para /implantacao.
    const pageDono = await ctxDono.newPage()
    await srv.entrarComCodigo(pageDono, 'dono-checklist@demo.example')
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 0 de 7' })).toBeVisible()
    await pageDono.getByRole('link', { name: 'Ver passos da implantação' }).click()
    await expect(pageDono).toHaveURL(/\/implantacao$/)

    // CA2: lista exibe os 7 passos com seus motivos, sem overflow em 375px e com fonte em 200%.
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 0 de 7' })).toBeVisible()
    await expect(pageDono.getByText('Cadastrar professores')).toBeVisible()
    await expect(pageDono.getByText('Enviar consentimentos')).toBeVisible()
    await expect(pageDono.getByText('Fazer a primeira chamada')).toBeVisible()
    await expect(
      pageDono.getByText('Sem turmas cadastradas, não dá para fazer a chamada'),
    ).toBeVisible()
    const itemInstalar = pageDono
      .getByRole('list', { name: 'Passos da implantação' })
      .getByRole('listitem')
      .filter({ hasText: 'Instalar o app no celular' })
    await expect(itemInstalar.getByRole('link', { name: 'Configurar agora' })).toHaveAttribute(
      'href',
      '/instalar',
    )
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    expect(await pageDono.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await pageDono.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })

    // CA3: cadastra local e primeira turma; "Cadastrar turmas" muda para Concluído automaticamente.
    const local = await criarLocal(executar, contextoNovo, { nome: 'Dojo Principal', tipo: 'sede' })
    if (!local.ok) throw new Error(local.message)
    const grupo = await criarGrupo(
      executar,
      contextoNovo,
      {
        nome: 'Infantil 6 a 9',
        localId: local.dados.id,
        diasSemana: [2, 4],
        horaInicio: '17:00',
        duracaoMin: 60,
        inicioEm: '2026-11-01',
      },
      { agora: AGORA_FIXO },
    )
    if (!grupo.ok) throw new Error(grupo.message)

    await pageDono.reload()
    await expect(pageDono.getByRole('heading', { name: 'Implantação: 2 de 7' })).toBeVisible()
    const itemTurmas = pageDono
      .getByRole('list', { name: 'Passos da implantação' })
      .getByRole('listitem')
      .filter({ hasText: 'Cadastrar turmas' })
    await expect(itemTurmas.getByText('Concluído')).toBeVisible()

    // Completa aluno com responsável (telefone) e vínculo ativo hoje.
    const responsavel = await criarPessoa(executar, contextoNovo, {
      nome: 'Carlos Pai',
      telefone: '+5511988887777',
    })
    if (!responsavel.ok) throw new Error(responsavel.message)
    const aluno = await criarPessoa(executar, contextoNovo, {
      nome: 'Pedro Filho',
      dataNascimento: '2018-04-12',
      responsaveis: [
        { pessoaId: responsavel.dados.id, tipo: 'pai', financeiro: true, contatoPrincipal: true },
      ],
    })
    if (!aluno.ok) throw new Error(aluno.message)
    const vinculo = await abrirVinculo(
      executar,
      contextoNovo,
      aluno.dados.id,
      { grupoId: grupo.dados.id, inicioEm: '2026-11-28' },
      { agora: () => AGORA_FIXO },
    )
    if (!vinculo.ok) throw new Error(vinculo.message)

    // Completa o passo de equipe (EQP.1): dono se cadastra como professor mantendo papel dono.
    const contratoDono = await cadastrarPessoaEquipe(
      executar,
      contextoNovo,
      {
        nome: 'Dono Checklist',
        email: 'dono-checklist@demo.example',
        funcao: 'principal',
        forma: 'autonomo',
        inicioEm: '2026-11-28',
      },
      { agora: () => AGORA_FIXO },
    )
    if (!contratoDono.ok) throw new Error(contratoDono.message)

    // Completa o passo 6 (PRE.2): cria uma aula de hoje e registra a primeira presença.
    const aulaHoje = await criarCompromissoExtra(
      executar,
      contextoNovo,
      { grupoId: grupo.dados.id, dia: '2026-11-28', horaInicio: '17:00' },
      { agora: AGORA_FIXO },
    )
    if (!aulaHoje.ok) throw new Error(aulaHoje.message)
    await srv.banco.db.insert(presencas).values({
      id: uuidv7(),
      espacoId,
      compromissoId: aulaHoje.dados.id,
      pessoaId: aluno.dados.id,
      nomeVisitante: null,
      situacao: 'presente',
      marcadoEm: AGORA_FIXO,
    })

    // Completa o passo 7 (DOC.3): responsável aceita o consentimento do aluno ativo.
    await srv.banco.db.execute(sql`
      insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
      select ${uuidv7()}::uuid, ${espacoId}::uuid, tv.id, ${responsavel.dados.id}::uuid, ${aluno.dados.id}::uuid, 'link'
      from public.termo_versoes tv
      inner join public.termos t on t.espaco_id = tv.espaco_id and t.id = tv.termo_id
      where tv.espaco_id = ${espacoId}::uuid and t.obrigatorio
      order by tv.versao desc
      limit 1
    `)

    // CA4: simula abertura em display-mode: standalone -> app-instalado + conclusão gravada 1 vez + cartão some do Hoje.
    await ctxDono.addInitScript(() => {
      const original = window.matchMedia.bind(window)
      window.matchMedia = (consulta: string) => {
        if (consulta === '(display-mode: standalone)') {
          return {
            matches: true,
            media: consulta,
            onchange: null,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            addListener: () => undefined,
            removeListener: () => undefined,
            dispatchEvent: () => false,
          } as MediaQueryList
        }
        return original(consulta)
      }
    })
    const pageStandalone = await ctxDono.newPage()
    await pageStandalone.goto(`${srv.urlBase}/hoje`)

    // Com a implantação concluída, o cartão desaparece e o compromisso permanece no Hoje.
    await expect(pageStandalone.getByRole('heading', { name: 'Infantil 6 a 9', exact: true })).toBeVisible()
    await expect(pageStandalone.getByText('Chamada feita', { exact: false })).toBeVisible()
    await expect(pageStandalone.getByRole('heading', { name: /Implantação:/ })).toHaveCount(0)

    // O evento nucleo.implantacao_concluida é gravado automaticamente 1 única vez.
    await expect
      .poll(async () => {
        const linhas = await srv.banco.db
          .select()
          .from(eventos)
          .where(
            sql`${eventos.espacoId} = ${espacoId}::uuid and ${eventos.tipo} = ${TIPO_EVENTO_IMPLANTACAO_CONCLUIDA}`,
          )
        return linhas.length
      })
      .toBe(1)

    await pageStandalone.goto(`${srv.urlBase}/implantacao`)
    await expect(pageStandalone.getByRole('heading', { name: 'Implantação concluída' })).toBeVisible()

    // Equipe: vê o cartão de instalar o app no /hoje (nunca o checklist) e acesso restrito em /implantacao sem consultar API.
    const pageEquipe = await ctxEquipe.newPage()
    const chamadasImplantacaoEquipe: string[] = []
    pageEquipe.on('request', (req) => {
      if (req.url().includes('/api/nucleo/implantacao')) {
        chamadasImplantacaoEquipe.push(req.url())
      }
    })
    await srv.entrarComCodigo(pageEquipe, DEMO_EMAILS.equipeA)
    await expect(pageEquipe.getByRole('heading', { name: 'Instalar o app no celular' })).toBeVisible()
    await expect(pageEquipe.getByRole('heading', { name: /Implantação:/ })).toHaveCount(0)
    await pageEquipe.goto(`${srv.urlBase}/implantacao`)
    await expect(pageEquipe.getByText('Você não tem acesso a esta tela')).toBeVisible()
    expect(chamadasImplantacaoEquipe).toEqual([])
  } finally {
    await ctxDono.close()
    await ctxEquipe.close()
    await srv.fechar()
  }
})
