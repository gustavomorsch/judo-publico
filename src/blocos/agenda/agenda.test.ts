import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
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
import { locais } from './esquema.ts'
import { atualizarLocal, criarLocal, listarLocais, listarOrganizacoesParaLocais } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }

const SEGREDO_TESTE = 'segredo-teste-agenda-locais-com-mais-de-32-caracteres-12345'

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

function extrairCookies(resposta: Response): string {
  const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
  return lista.map((item) => item.split(';', 1)[0]!).filter(Boolean).join('; ')
}

function mesclarCookies(atual: string, novo: string): string {
  const mapa = new Map<string, string>()
  for (const bloco of [atual, novo]) {
    for (const parte of bloco.split(';')) {
      const limpo = parte.trim()
      if (!limpo) continue
      const idx = limpo.indexOf('=')
      if (idx > 0) mapa.set(limpo.slice(0, idx), limpo.slice(idx + 1))
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_agenda',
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
        codigos.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'msg_agenda' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.20' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.findLast((item) => item.email === email)?.codigo
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.20' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })

    if (espacoId) {
      const selecionar = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(selecionar.status).toBe(200)
      cookie = mesclarCookies(cookie, extrairCookies(selecionar))
    }

    return cookie
  }

  return { app, env, autenticar }
}

describe('bloco agenda: locais de aula (AGD.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA2: dono cria local ligado ao Colégio X, edita, desativa sem apagar e reativa sem gerar eventos NUC.1', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const eventosAntes = (await banco.db.execute(sql`select * from public.eventos order by id`)).rows

    const criado = await criarLocal(executar, DONO_A, {
      nome: '  Colégio X, unidade Tijuca  ',
      tipo: 'colegio_parceiro',
      endereco: 'Rua Conde de Bonfim, 500',
      organizacaoId: DEMO_IDS.organizacaoColegioX,
    })
    expect(criado.ok).toBe(true)
    if (!criado.ok) return

    expect(criado.dados.espacoId).toBe(DEMO_IDS.espacoA)
    expect(criado.dados.nome).toBe('Colégio X, unidade Tijuca')
    expect(criado.dados.tipo).toBe('colegio_parceiro')
    expect(criado.dados.organizacaoId).toBe(DEMO_IDS.organizacaoColegioX)
    expect(criado.dados.organizacaoNome).toBe('Colégio X')
    expect(criado.dados.ativo).toBe(true)

    const ativosAntes = await listarLocais(executar, DONO_A)
    expect(ativosAntes.map((l) => l.nome)).toContain('Colégio X, unidade Tijuca')

    const desativado = await atualizarLocal(executar, DONO_A, criado.dados.id, { ativo: false })
    expect(desativado.ok).toBe(true)
    if (!desativado.ok) return
    expect(desativado.dados.ativo).toBe(false)

    const ativosDepoisDesativar = await listarLocais(executar, DONO_A)
    expect(ativosDepoisDesativar.map((l) => l.id)).not.toContain(criado.dados.id)

    const todosComInativos = await listarLocais(executar, DONO_A, { incluirInativos: true })
    expect(todosComInativos.find((l) => l.id === criado.dados.id)?.ativo).toBe(false)

    const reativado = await atualizarLocal(executar, DONO_A, criado.dados.id, {
      ativo: true,
      endereco: 'Rua Conde de Bonfim, 510',
    })
    expect(reativado.ok).toBe(true)
    if (!reativado.ok) return
    expect(reativado.dados.ativo).toBe(true)
    expect(reativado.dados.endereco).toBe('Rua Conde de Bonfim, 510')

    const ativosDepoisReativar = await listarLocais(executar, DONO_A)
    expect(ativosDepoisReativar.map((l) => l.id)).toContain(criado.dados.id)

    // Sem eventos NUC.1 para locais nesta fase.
    expect((await banco.db.execute(sql`select * from public.eventos order by id`)).rows).toEqual(eventosAntes)
  })

  it('CA3: banco recusa com 23503 local ligado a organização de outro espaço no INSERT e no UPDATE', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.locais (id, espaco_id, nome, tipo, organizacao_id)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Vínculo Cruzado', 'colegio_parceiro', ${DEMO_IDS.organizacaoB}::uuid)
        `),
      '23503',
    )

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          update public.locais
          set organizacao_id = ${DEMO_IDS.organizacaoB}::uuid
          where id = ${DEMO_IDS.localA}::uuid
        `),
      '23503',
    )

    const viaServicoCriar = await criarLocal(executar, DONO_A, {
      nome: 'Local Cruzado',
      tipo: 'colegio_parceiro',
      organizacaoId: DEMO_IDS.organizacaoB,
    })
    expect(viaServicoCriar).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Organização não encontrada neste espaço.',
    })

    const viaServicoEditar = await atualizarLocal(executar, DONO_A, DEMO_IDS.localA, {
      organizacaoId: DEMO_IDS.organizacaoB,
    })
    expect(viaServicoEditar).toEqual({
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Organização não encontrada neste espaço.',
    })
  })

  it('CHECKs e gatilhos no banco rejeitam tipo inválido, nome vazio, troca de espaço e DELETE', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.locais (id, espaco_id, nome, tipo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Local Inválido', 'academia')
        `),
      '23514',
    )

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.locais (id, espaco_id, nome, tipo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, '   ', 'sede')
        `),
      '23514',
    )

    await esperarErroPg(
      () =>
        banco!.db
          .update(locais)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(locais.id, DEMO_IDS.localA)),
      '42501',
    )

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.delete(locais).where(eq(locais.id, DEMO_IDS.localA)),
        ),
      '42501',
    )
  })

  it('RLS por papel: equipe não cria nem altera local (mesmo forjando app.papel), dono de A não altera local de B e rahz cria e edita', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const localAAntes = (await banco.db.select().from(locais).where(eq(locais.id, DEMO_IDS.localA)))[0]!
    const localBAntes = (await banco.db.select().from(locais).where(eq(locais.id, DEMO_IDS.localB)))[0]!

    // Equipe lê locais do espaço ativo.
    const listaEquipe = await listarLocais(executar, EQUIPE_A)
    expect(listaEquipe.map((l) => l.id)).toContain(DEMO_IDS.localA)

    // Equipe não consegue INSERT mesmo forjando SET LOCAL app.papel = 'dono'.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, async (tx) => {
          await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
          await tx.insert(locais).values({
            espacoId: DEMO_IDS.espacoA,
            nome: 'Tentativa Equipe',
            tipo: 'outro',
          })
        }),
      '42501',
    )

    // Equipe não altera nenhum local mesmo forjando SET LOCAL app.papel = 'dono'.
    const alteradosPorEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, async (tx) => {
      await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
      return tx
        .update(locais)
        .set({ nome: 'Alterado por equipe', ativo: false })
        .where(eq(locais.id, DEMO_IDS.localA))
        .returning({ id: locais.id })
    })
    expect(alteradosPorEquipe).toEqual([])
    expect((await banco.db.select().from(locais).where(eq(locais.id, DEMO_IDS.localA)))[0]!.nome).toBe(localAAntes.nome)

    // Dono de A não altera o local de B mesmo sabendo o id exato de B.
    const alteradosPorDonoAEmB = await comTransacaoNoBanco(banco.db, DONO_A, async (tx) =>
      tx
        .update(locais)
        .set({ nome: 'Invasão em B', ativo: false })
        .where(eq(locais.id, DEMO_IDS.localB))
        .returning({ id: locais.id }),
    )
    expect(alteradosPorDonoAEmB).toEqual([])
    expect((await banco.db.select().from(locais).where(eq(locais.id, DEMO_IDS.localB)))[0]!.nome).toBe(localBAntes.nome)

    // Rahz cria e edita locais no espaço ativo.
    const criadoRahz = await criarLocal(executar, RAHZ_A, {
      nome: 'Unidade Rahz',
      tipo: 'outro',
      endereco: 'Av. Teste, 10',
    })
    expect(criadoRahz.ok).toBe(true)
    if (!criadoRahz.ok) return

    const editadoRahz = await atualizarLocal(executar, RAHZ_A, criadoRahz.dados.id, {
      nome: 'Unidade Rahz Atualizada',
      ativo: false,
    })
    expect(editadoRahz.ok).toBe(true)
    if (!editadoRahz.ok) return
    expect(editadoRahz.dados.nome).toBe('Unidade Rahz Atualizada')
    expect(editadoRahz.dados.ativo).toBe(false)

    // listarOrganizacoesParaLocais devolve só id e nome do espaço ativo.
    const orgsA = await listarOrganizacoesParaLocais(executar, DONO_A)
    expect(orgsA.map((o) => o.nome)).toContain('Colégio X')
    expect(orgsA.map((o) => o.nome)).not.toContain('Colégio Filial B')
    for (const org of orgsA) {
      expect(Object.keys(org).sort()).toEqual(['id', 'nome'])
    }
  })

  it('rotas HTTP respeitam papelMinimo (equipe lê lista, 403 em /organizacoes e escrita; dono/rahz operam) e bloco agenda desligado (404)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
    const { app, env, autenticar } = await prepararAppHttp(banco)

    const cookieDono = await autenticar(DEMO_EMAILS.donoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA)
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)

    // Equipe vê GET /api/locais, mas recebe 403 em /organizacoes, POST e PATCH.
    const listEquipe = await app.request('http://localhost/api/locais', { headers: { Cookie: cookieEquipe } }, env)
    expect(listEquipe.status).toBe(200)
    const corpoListaEquipe = (await listEquipe.json()) as { locais: Array<{ id: string; nome: string }> }
    expect(corpoListaEquipe.locais.map((l) => l.nome)).toContain('Sede Judô Exemplo')

    const orgsEquipe = await app.request('http://localhost/api/locais/organizacoes', { headers: { Cookie: cookieEquipe } }, env)
    expect(orgsEquipe.status).toBe(403)

    const postEquipe = await app.request(
      'http://localhost/api/locais',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({ nome: 'Bloqueado', tipo: 'sede' }),
      },
      env,
    )
    expect(postEquipe.status).toBe(403)

    const patchEquipe = await app.request(
      `http://localhost/api/locais/${DEMO_IDS.localA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({ ativo: false }),
      },
      env,
    )
    expect(patchEquipe.status).toBe(403)

    // Dono lista organizações (só id e nome) e cria/edita/desativa/reativa local.
    const orgsDono = await app.request('http://localhost/api/locais/organizacoes', { headers: { Cookie: cookieDono } }, env)
    expect(orgsDono.status).toBe(200)
    const corpoOrgs = (await orgsDono.json()) as { organizacoes: Array<Record<string, unknown>> }
    expect(corpoOrgs.organizacoes.some((o) => o.nome === 'Colégio X')).toBe(true)
    for (const org of corpoOrgs.organizacoes) {
      expect(Object.keys(org).sort()).toEqual(['id', 'nome'])
    }

    const postDono = await app.request(
      'http://localhost/api/locais',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Colégio X, unidade Tijuca',
          tipo: 'colegio_parceiro',
          organizacaoId: DEMO_IDS.organizacaoColegioX,
        }),
      },
      env,
    )
    expect(postDono.status).toBe(201)
    const criado = (await postDono.json()) as { local: { id: string; organizacaoNome: string } }
    expect(criado.local.organizacaoNome).toBe('Colégio X')

    // Rahz consegue editar o local criado.
    const patchRahz = await app.request(
      `http://localhost/api/locais/${criado.local.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieRahz },
        body: JSON.stringify({ ativo: false }),
      },
      env,
    )
    expect(patchRahz.status).toBe(200)

    // PES.9: filtro GET /api/locais?organizacaoId=...&incluirInativos=true traz ativos e inativos da organização.
    const filtradosAtivos = await app.request(
      `http://localhost/api/locais?organizacaoId=${DEMO_IDS.organizacaoColegioX}`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(filtradosAtivos.status).toBe(200)
    const corpoAtivos = (await filtradosAtivos.json()) as { locais: Array<{ id: string; ativo: boolean }> }
    expect(corpoAtivos.locais.map((l) => l.id)).toEqual([DEMO_IDS.localColegioX])

    const filtradosTodos = await app.request(
      `http://localhost/api/locais?organizacaoId=${DEMO_IDS.organizacaoColegioX}&incluirInativos=true`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(filtradosTodos.status).toBe(200)
    const corpoTodos = (await filtradosTodos.json()) as { locais: Array<{ id: string; ativo: boolean }> }
    expect(corpoTodos.locais.map((l) => l.id).sort()).toEqual([DEMO_IDS.localColegioX, criado.local.id].sort())
    expect(corpoTodos.locais.find((l) => l.id === criado.local.id)?.ativo).toBe(false)

    // Desligar o bloco agenda faz todas as rotas /api/locais* devolverem 404.
    const desligar = await app.request(
      'http://localhost/api/nucleo/blocos/agenda',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieRahz },
        body: JSON.stringify({ ligado: false }),
      },
      env,
    )
    expect(desligar.status).toBe(200)

    const getDesligado = await app.request('http://localhost/api/locais', { headers: { Cookie: cookieDono } }, env)
    expect(getDesligado.status).toBe(404)

    const orgsDesligado = await app.request('http://localhost/api/locais/organizacoes', { headers: { Cookie: cookieDono } }, env)
    expect(orgsDesligado.status).toBe(404)

    const postDesligado = await app.request(
      'http://localhost/api/locais',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ nome: 'Fora', tipo: 'sede' }),
      },
      env,
    )
    expect(postDesligado.status).toBe(404)

    const patchDesligado = await app.request(
      `http://localhost/api/locais/${DEMO_IDS.localA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ nome: 'Fora' }),
      },
      env,
    )
    expect(patchDesligado.status).toBe(404)
  })
})

describe('calendário por HTTP (AGD.8)', () => {
  it('dono usa todas as rotas, equipe recebe 403 em cada uma e entrada inválida recebe 400', async () => {
    const banco = await prepararBanco()
    try {
      await semearEspacosDemo(banco.db)
      await banco.db.execute(sql`delete from public.feriados_ignorados`)
      await banco.db.execute(sql`delete from public.excecoes_local`)
      const { app, env, autenticar } = await prepararAppHttp(banco)
      const dono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
      const equipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
      const pedir = (cookie: string, metodo: string, caminho: string, corpo?: unknown) =>
        app.request(`http://localhost/api/calendario${caminho}`, {
          method: metodo,
          headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
          ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
        }, env)
      const ferias = {
        localId: DEMO_IDS.localColegioX, inicio: '2026-07-01', fim: '2026-07-31', tipo: 'sem_aula', descricao: 'Férias do Colégio X',
      }

      const criada = await pedir(dono, 'POST', '/excecoes', ferias)
      expect(criada.status).toBe(201)
      const { excecao } = (await criada.json()) as { excecao: { id: string } }
      const rotas: [string, string, unknown?][] = [
        ['GET', '?ano=2026'],
        ['PUT', '/localizacao', { uf: 'RJ', municipioIbge: '3304557' }],
        ['PUT', '/feriados-ignorados/2026-11-20'],
        ['DELETE', '/feriados-ignorados/2026-11-20'],
        ['POST', '/excecoes', { ...ferias, inicio: '2026-08-01', fim: '2026-08-02' }],
        ['DELETE', `/excecoes/${excecao.id}`],
      ]
      for (const [metodo, caminho, corpo] of rotas) {
        expect((await pedir(equipe, metodo, caminho, corpo)).status, `${metodo} ${caminho}`).toBe(403)
        expect((await pedir('', metodo, caminho, corpo)).status, `${metodo} ${caminho}`).toBe(401)
      }
      const leitura = await pedir(dono, 'GET', '?ano=2026')
      expect(await leitura.json()).toMatchObject({ calendario: { ano: 2026, excecoes: [ferias] } })
      for (const [metodo, caminho, corpo] of rotas) {
        expect((await pedir(dono, metodo, caminho, corpo)).status, `${metodo} ${caminho}`).toBe(metodo === 'POST' ? 201 : 200)
      }

      const invertido = await pedir(dono, 'POST', '/excecoes', { ...ferias, fim: '2026-06-30' })
      expect(invertido.status).toBe(400)
      expect(await invertido.json()).toMatchObject({ error: { details: { fim: ['A data final não pode ser antes da inicial.'] } } })
      expect((await pedir(dono, 'GET', '?ano=abc')).status).toBe(400)
      expect((await pedir(dono, 'PUT', '/feriados-ignorados/2026-02-30')).status).toBe(400)
      expect((await pedir(dono, 'DELETE', '/excecoes/nao-e-uuid')).status).toBe(400)
      expect((await pedir(dono, 'PUT', '/localizacao', { uf: 'SP', municipioIbge: '3304557' })).status).toBe(400)
      expect((await pedir(dono, 'PUT', '/feriados-ignorados/2026-03-10')).status).toBe(404)
    } finally {
      await banco.fechar()
    }
  })
})
