import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { gerarId } from '../nucleo/index.ts'
import { organizacoes } from './esquema.ts'
import { MENSAGEM_CONTATO_OBRIGATORIO } from './regras.ts'
import {
  atualizarOrganizacao,
  criarContatoOrganizacao,
  criarOrganizacao,
  listarOrganizacoes,
  obterOrganizacao,
} from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigoEsperado: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

async function executarArquivoSql(pglite: PGlite, caminho: string) {
  const conteudo = readFileSync(caminho, 'utf8')
  for (const comando of conteudo.split('--> statement-breakpoint')) {
    const limpo = comando.trim()
    if (limpo) {
      await pglite.exec(limpo)
    }
  }
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-organizacoes-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_orgs',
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
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_orgs' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    const cookieSessao = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })
    return espacoId ? `${cookieSessao}; espaco_ativo=${espacoId}` : cookieSessao
  }

  return { app, env, autenticar }
}

describe('WhatsApp de contatos (PES.9)', () => {
  it('gera link https://wa.me/<dígitos> a partir do telefone E.164 e devolve null sem telefone', () => {
    expect(gerarLinkWhatsApp('+5521999990001')).toBe('https://wa.me/5521999990001')
    expect(gerarLinkWhatsApp('+14155552671')).toBe('https://wa.me/14155552671')
    expect(gerarLinkWhatsApp(null)).toBeNull()
    expect(gerarLinkWhatsApp(undefined)).toBeNull()
    expect(gerarLinkWhatsApp('   ')).toBeNull()
  })
})

describe('migration 0032..0034 de organizacoes com valores antigos (PES.9)', () => {
  it('converte colegio -> parceira e outros valores antigos -> outra antes do CHECK de domínio', async () => {
    const pastaDrizzle = resolve(process.cwd(), 'drizzle')
    const arquivos = readdirSync(pastaDrizzle)
      .filter((nome) => /^\d{4}_.*\.sql$/.test(nome))
      .sort()
    const ate0031 = arquivos.filter((nome) => nome <= '0031_')
    const novas = arquivos.filter((nome) => nome >= '0032_' && nome <= '0034_z')
    expect(novas).toEqual([
      '0032_converter_tipo_organizacoes.sql',
      '0033_organizacoes_tipo_e_observacao.sql',
      '0034_rls_organizacoes.sql',
    ])

    const pglite = new PGlite()
    try {
      for (const arquivo of ate0031) {
        await executarArquivoSql(pglite, resolve(pastaDrizzle, arquivo))
      }

      const espacoId = gerarId()
      const idColegio = gerarId()
      const idAntigo = gerarId()
      const idCliente = gerarId()

      await pglite.query(`insert into public.espacos (id, nome) values ($1, 'Escola Migração')`, [espacoId])
      await pglite.query(
        `insert into public.organizacoes (id, espaco_id, nome, tipo) values
          ($1, $4, 'Antigo Colegio', 'colegio'),
          ($2, $4, 'Antigo Livre', 'academia_antiga'),
          ($3, $4, 'Ja Cliente', 'cliente')`,
        [idColegio, idAntigo, idCliente, espacoId],
      )

      for (const arquivo of novas) {
        await executarArquivoSql(pglite, resolve(pastaDrizzle, arquivo))
      }

      const resultado = await pglite.query<{ id: string; tipo: string; observacao: string | null }>(
        `select id, tipo, observacao from public.organizacoes where espaco_id = $1`,
        [espacoId],
      )
      const porId = new Map(resultado.rows.map((r) => [r.id, r]))
      expect(porId.get(idColegio)).toEqual({ id: idColegio, tipo: 'parceira', observacao: null })
      expect(porId.get(idAntigo)).toEqual({ id: idAntigo, tipo: 'outra', observacao: null })
      expect(porId.get(idCliente)).toEqual({ id: idCliente, tipo: 'cliente', observacao: null })

      // Após a migration, valores fora do domínio falham com 23514.
      await esperarErroPg(
        () =>
          pglite.query(
            `insert into public.organizacoes (id, espaco_id, nome, tipo) values ($1, $2, 'Tipo Proibido', 'colegio')`,
            [gerarId(), espacoId],
          ),
        '23514',
      )
    } finally {
      await pglite.close()
    }
  })
})

describe('RLS, grants, CHECKs, serviço e API de organizações (PES.9)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('RLS e grants no banco: equipe só lê, não cria/edita; dono de A não altera B; ninguém deleta; rahz cria e edita', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Equipe consegue ler organizações do próprio espaço (necessário para GET /api/locais).
    const lidasEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select({ id: organizacoes.id, nome: organizacoes.nome }).from(organizacoes),
    )
    expect(lidasEquipe.some((o) => o.id === DEMO_IDS.organizacaoColegioX)).toBe(true)

    // Equipe não pode criar organização direto no banco (42501).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, (tx) =>
          tx.insert(organizacoes).values({
            espacoId: DEMO_IDS.espacoA,
            nome: 'Intruso Equipe',
            tipo: 'parceira',
          }),
        ),
      '42501',
    )

    // Equipe não altera nenhuma organização direto no banco (0 linhas afetadas pela policy USING).
    const atualizadasEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx
        .update(organizacoes)
        .set({ nome: 'Alterado Equipe' })
        .where(eq(organizacoes.id, DEMO_IDS.organizacaoColegioX))
        .returning({ id: organizacoes.id }),
    )
    expect(atualizadasEquipe).toEqual([])

    // Dono de A não altera organização de B mesmo sabendo o ID (0 linhas afetadas).
    const atualizadasCruzado = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx
        .update(organizacoes)
        .set({ nome: 'Alterado Cruzado' })
        .where(eq(organizacoes.id, DEMO_IDS.organizacaoB))
        .returning({ id: organizacoes.id }),
    )
    expect(atualizadasCruzado).toEqual([])

    // DELETE continua proibido com 42501 para dono, equipe e rahz (CA3).
    for (const contexto of [DONO_A, EQUIPE_A, RAHZ_A]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.delete(organizacoes).where(eq(organizacoes.id, DEMO_IDS.organizacaoColegioX)),
          ),
        '42501',
      )
    }

    // Rahz cria e edita organização no espaço ativo.
    const [criadaRahz] = await comTransacaoNoBanco(banco.db, RAHZ_A, (tx) =>
      tx
        .insert(organizacoes)
        .values({ espacoId: DEMO_IDS.espacoA, nome: 'Clube Rahz', tipo: 'cliente' })
        .returning({ id: organizacoes.id }),
    )
    expect(criadaRahz?.id).toBeDefined()

    const [editadaRahz] = await comTransacaoNoBanco(banco.db, RAHZ_A, (tx) =>
      tx
        .update(organizacoes)
        .set({ observacao: 'Observação do operador' })
        .where(eq(organizacoes.id, criadaRahz!.id))
        .returning({ observacao: organizacoes.observacao }),
    )
    expect(editadaRahz?.observacao).toBe('Observação do operador')

    // CHECKs no banco (23514): tipo inválido, observacao > 1000, com espaços nas pontas ou vazia.
    for (const valoresInvalidos of [
      { espacoId: DEMO_IDS.espacoA, nome: 'Tipo Inválido', tipo: 'desconhecido' },
      { espacoId: DEMO_IDS.espacoA, nome: 'Obs Grande', tipo: 'outra', observacao: 'x'.repeat(1001) },
      { espacoId: DEMO_IDS.espacoA, nome: 'Obs Espacos', tipo: 'outra', observacao: ' texto ' },
      { espacoId: DEMO_IDS.espacoA, nome: 'Obs Vazia', tipo: 'outra', observacao: '' },
    ]) {
      await esperarErroPg(() => banco!.db.insert(organizacoes).values(valoresInvalidos), '23514')
    }

    // Dono B nunca viu alteração em sua organização.
    const orgB = await obterOrganizacao(criarExecutor(banco), DONO_B, DEMO_IDS.organizacaoB)
    expect(orgB.ok).toBe(true)
    if (orgB.ok) expect(orgB.dados.nome).toBe('Colégio Filial B')
  })

  it('serviço e eventos: cria/edita organização, registra eventos sem pessoa nem texto livre e valida contatos pela PES.1', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const criada = await criarOrganizacao(executar, DONO_A, {
      nome: 'Colégio Novo',
      tipo: 'parceira',
      observacao: '  Texto sensível de observação  ',
    })
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    expect(criada.dados.observacao).toBe('Texto sensível de observação')

    const editada = await atualizarOrganizacao(executar, DONO_A, criada.dados.id, {
      tipo: 'cliente',
      observacao: '   ',
    })
    expect(editada.ok).toBe(true)
    if (!editada.ok) return
    expect(editada.dados.tipo).toBe('cliente')
    expect(editada.dados.observacao).toBeNull()

    // Eventos organizacao.criada e organizacao.atualizada têm pessoa_id = null, alvo_tipo = 'organizacao'
    // e nunca guardam observacao ou texto livre em dados.
    const evs = await banco.db.execute<{
      tipo: string
      pessoa_id: string | null
      alvo_tipo: string
      alvo_id: string
      dados: unknown
    }>(
      sql`select tipo, pessoa_id, alvo_tipo, alvo_id, dados from public.eventos where alvo_id = ${criada.dados.id}::uuid order by ocorrido_em, id`,
    )
    expect(evs.rows).toEqual([
      {
        tipo: 'organizacao.criada',
        pessoa_id: null,
        alvo_tipo: 'organizacao',
        alvo_id: criada.dados.id,
        dados: { camposAlterados: ['nome', 'tipo', 'observacao'] },
      },
      {
        tipo: 'organizacao.atualizada',
        pessoa_id: null,
        alvo_tipo: 'organizacao',
        alvo_id: criada.dados.id,
        dados: { camposAlterados: ['tipo', 'observacao'] },
      },
    ])
    expect(JSON.stringify(evs.rows)).not.toContain('Texto sensível')
    expect(JSON.stringify(evs.rows)).not.toContain('Colégio Novo')

    // CA1: adiciona dois contatos com telefone, recusa contato sem telefone/e-mail pela regra PES.1.
    const semContato = await criarContatoOrganizacao(executar, DONO_A, criada.dados.id, {
      nome: 'Sem Telefone',
    })
    expect(semContato).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CONTATO_OBRIGATORIO,
      details: { contato: [MENSAGEM_CONTATO_OBRIGATORIO] },
    })

    const contato1 = await criarContatoOrganizacao(executar, DONO_A, criada.dados.id, {
      nome: 'Ana Diretora',
      telefone: '(21) 98888-1111',
    })
    const contato2 = await criarContatoOrganizacao(executar, DONO_A, criada.dados.id, {
      nome: 'Bruno Coordenador',
      telefone: '(21) 98888-2222',
      email: 'bruno@colegio.example',
    })
    expect(contato1.ok).toBe(true)
    expect(contato2.ok).toBe(true)

    const detalhe = await obterOrganizacao(executar, DONO_A, criada.dados.id)
    expect(detalhe.ok).toBe(true)
    if (detalhe.ok) {
      expect(detalhe.dados.contatos.map((c) => `${c.nome} ${c.telefone}`)).toEqual([
        'Ana Diretora +5521988881111',
        'Bruno Coordenador +5521988882222',
      ])
    }

    const lista = await listarOrganizacoes(executar, DONO_A)
    expect(lista.find((o) => o.id === criada.dados.id)?.totalContatos).toBe(2)

    // Organização de outro espaço devolve 404 ao tentar adicionar contato.
    const contatoAlheio = await criarContatoOrganizacao(executar, DONO_A, DEMO_IDS.organizacaoB, {
      nome: 'Intruso',
      telefone: '(21) 98888-3333',
    })
    expect(contatoAlheio.ok).toBe(false)
    if (!contatoAlheio.ok) expect(contatoAlheio.status).toBe(404)
  })

  it('API HTTP /api/organizacoes*: bloqueia equipe com 403 em todas as rotas (incluindo contatos), respeita bloco pessoas desligado (404) e não expõe DELETE', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)

    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)

    // CA4: equipe recebe 403 em todas as rotas de organizações, inclusive POST /:id/contatos.
    expect((await app.request('http://localhost/api/organizacoes', { headers: { Cookie: cookieEquipe } }, env)).status).toBe(403)
    expect(
      (
        await app.request(
          'http://localhost/api/organizacoes',
          {
            method: 'POST',
            headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome: 'Teste', tipo: 'parceira' }),
          },
          env,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          `http://localhost/api/organizacoes/${DEMO_IDS.organizacaoColegioX}`,
          { headers: { Cookie: cookieEquipe } },
          env,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          `http://localhost/api/organizacoes/${DEMO_IDS.organizacaoColegioX}`,
          {
            method: 'PATCH',
            headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
            body: JSON.stringify({ observacao: 'Proibido' }),
          },
          env,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          `http://localhost/api/organizacoes/${DEMO_IDS.organizacaoColegioX}/contatos`,
          {
            method: 'POST',
            headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome: 'Proibido', telefone: '(21) 98888-4444' }),
          },
          env,
        )
      ).status,
    ).toBe(403)

    // CA3: DELETE não existe (autorização fecha rota desconhecida com 403/404).
    const deleteResp = await app.request(
      `http://localhost/api/organizacoes/${DEMO_IDS.organizacaoColegioX}`,
      { method: 'DELETE', headers: { Cookie: cookieDono } },
      env,
    )
    expect([403, 404, 405]).toContain(deleteResp.status)

    // Dono cria contato em Colégio X via POST /api/organizacoes/:id/contatos.
    const postContato = await app.request(
      `http://localhost/api/organizacoes/${DEMO_IDS.organizacaoColegioX}/contatos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Helena Secretaria', telefone: '(21) 97777-1111' }),
      },
      env,
    )
    expect(postContato.status).toBe(201)

    // Bloco pessoas desligado devolve 404 em /api/organizacoes.
    const desligarPessoas = await app.request(
      'http://localhost/api/nucleo/blocos/pessoas',
      {
        method: 'PATCH',
        headers: { Cookie: cookieRahz, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ligado: false }),
      },
      env,
    )
    expect(desligarPessoas.status).toBe(200)
    expect(
      (await app.request('http://localhost/api/organizacoes', { headers: { Cookie: cookieDono } }, env)).status,
    ).toBe(404)
  })
})
