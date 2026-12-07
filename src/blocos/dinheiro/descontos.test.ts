import { and, eq, sql } from 'drizzle-orm'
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
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  aplicarDesconto,
  atualizarDesconto,
  criarDesconto,
  listarDescontos,
  TIPOS_EVENTO_DESCONTO,
  type DescontoDto,
} from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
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

async function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-descontos-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_descontos',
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
      return new Response(JSON.stringify({ id: 'msg_descontos' }), { status: 200 })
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
    const cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
      origem: 'http://localhost',
    })
    return espacoId ? `${cookie}; espaco_ativo=${espacoId}` : cookie
  }

  return { app, env, autenticar }
}

describe('bloco dinheiro: descontos e bolsas (DIN.2)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA2: dinheiro.aplicarDesconto exportada pelo bloco calcula percentual e limita valor fixo em zero', () => {
    expect(aplicarDesconto(18_000, { tipo: 'percentual', valor: 1000 })).toBe(16_200)
    expect(aplicarDesconto(4_000, { tipo: 'valor_fixo', valor: 5_000 })).toBe(0)
  })

  it('CA3: dono cria "Bolsa 50%" com motivo "bolsa", ela aparece na lista e grava evento sem texto livre', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const criarResp = await app.request(
      'http://localhost/api/descontos',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieDonoA,
        },
        body: JSON.stringify({
          nome: 'Bolsa 50%',
          tipo: 'percentual',
          valor: 5000,
          motivo: 'bolsa',
        }),
      },
      env,
    )
    expect(criarResp.status).toBe(201)
    expect(criarResp.headers.get('cache-control')).toBe('no-store')
    const corpoCriado = (await criarResp.json()) as { desconto: DescontoDto }
    expect(corpoCriado.desconto).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      nome: 'Bolsa 50%',
      tipo: 'percentual',
      valor: 5000,
      motivo: 'bolsa',
      ativo: true,
    })

    const listarResp = await app.request(
      'http://localhost/api/descontos',
      {
        headers: { Cookie: cookieDonoA },
      },
      env,
    )
    expect(listarResp.status).toBe(200)
    const corpoLista = (await listarResp.json()) as { descontos: DescontoDto[] }
    expect(corpoLista.descontos.map((d) => ({ nome: d.nome, valor: d.valor, motivo: d.motivo }))).toEqual([
      { nome: 'Bolsa 50%', valor: 5000, motivo: 'bolsa' },
      { nome: 'Irmão 10%', valor: 1000, motivo: 'irmao' },
    ])

    const eventosCriados = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_DESCONTO.criado),
          eq(eventos.alvoId, corpoCriado.desconto.id),
        ),
      )
    expect(eventosCriados).toHaveLength(1)
    expect(eventosCriados[0]).toMatchObject({
      pessoaId: null,
      alvoTipo: 'desconto',
      alvoId: corpoCriado.desconto.id,
      dados: {
        tipo: 'percentual',
        valor: 5000,
        motivo: 'bolsa',
      },
    })
    expect(JSON.stringify(eventosCriados[0]?.dados)).not.toContain('Bolsa 50%')
  })

  it('CA4: com papel equipe, todas as rotas de descontos devolvem 403', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const getResp = await app.request(
      'http://localhost/api/descontos',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(getResp.status).toBe(403)

    const postResp = await app.request(
      'http://localhost/api/descontos',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({
          nome: 'Bolsa 50%',
          tipo: 'percentual',
          valor: 5000,
          motivo: 'bolsa',
        }),
      },
      env,
    )
    expect(postResp.status).toBe(403)

    const patchResp = await app.request(
      `http://localhost/api/descontos/${DEMO_IDS.descontoIrmaoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({ ativo: false }),
      },
      env,
    )
    expect(patchResp.status).toBe(403)
  })

  it('desativa e reativa apenas o campo ativo, recusa edição de outros campos e registra evento', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Tentar alterar nome/valor/motivo pelo PATCH deve ser recusado com 400 (esquema strict só com ativo).
    const tentativaEdicao = await app.request(
      `http://localhost/api/descontos/${DEMO_IDS.descontoIrmaoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({ ativo: false, valor: 2000 }),
      },
      env,
    )
    expect(tentativaEdicao.status).toBe(400)

    const desativarResp = await app.request(
      `http://localhost/api/descontos/${DEMO_IDS.descontoIrmaoA}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({ ativo: false }),
      },
      env,
    )
    expect(desativarResp.status).toBe(200)
    const desativado = (await desativarResp.json()) as { desconto: DescontoDto }
    expect(desativado.desconto.ativo).toBe(false)

    // Sem incluirInativos=true, o desconto desativado não aparece; com incluirInativos=true, aparece.
    const ativosResp = await app.request(
      'http://localhost/api/descontos',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(((await ativosResp.json()) as { descontos: DescontoDto[] }).descontos).toEqual([])

    const todosResp = await app.request(
      'http://localhost/api/descontos?incluirInativos=true',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    const todos = (await todosResp.json()) as { descontos: DescontoDto[] }
    expect(todos.descontos).toHaveLength(1)
    expect(todos.descontos[0]).toMatchObject({ id: DEMO_IDS.descontoIrmaoA, ativo: false })

    // Desconto de outro espaço devolve 404.
    const outroEspaco = await app.request(
      `http://localhost/api/descontos/${DEMO_IDS.descontoFilialB}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({ ativo: false }),
      },
      env,
    )
    expect(outroEspaco.status).toBe(404)

    const eventosAtualizacao = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_DESCONTO.atualizado),
          eq(eventos.alvoId, DEMO_IDS.descontoIrmaoA),
        ),
      )
    expect(eventosAtualizacao).toHaveLength(1)
    expect(eventosAtualizacao[0]?.dados).toEqual({
      camposAlterados: ['ativo'],
      ativo: false,
    })
  })

  it('valida limites de percentual, valor fixo, nome e motivo no serviço e nos CHECKs do banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const percentualAcima = await criarDesconto(executar, DONO_A, {
      nome: 'Acima de 100%',
      tipo: 'percentual',
      valor: 10_001,
      motivo: 'bolsa',
    })
    expect(percentualAcima).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const valorNegativo = await criarDesconto(executar, DONO_A, {
      nome: 'Negativo',
      tipo: 'valor_fixo',
      valor: -100,
      motivo: 'combinado',
    })
    expect(valorNegativo).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const motivoInvalido = await criarDesconto(executar, DONO_A, {
      nome: 'Motivo fora',
      tipo: 'percentual',
      valor: 1000,
      motivo: 'indicacao' as never,
    })
    expect(motivoInvalido).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    // CHECKs no banco impedem inserção direta inválida.
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.descontos (id, espaco_id, nome, tipo, valor, motivo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Acima', 'percentual', 10001, 'bolsa')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.descontos (id, espaco_id, nome, tipo, valor, motivo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Motivo ruim', 'percentual', 1000, 'indicacao')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.descontos (id, espaco_id, nome, tipo, valor, motivo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Espaco nas pontas ', 'valor_fixo', 5000, 'combinado')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.descontos (id, espaco_id, nome, tipo, valor, motivo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Tipo ruim', 'outro', 5000, 'combinado')
        `),
      '23514',
    )

    // Serviço preserva isolamento entre espaços e devolve lista de B separada de A.
    const listaB = await listarDescontos(executar, DONO_B)
    expect(listaB.ok).toBe(true)
    if (listaB.ok) {
      expect(listaB.dados.map((d) => d.id)).toEqual([DEMO_IDS.descontoFilialB])
    }

    const erroId = await atualizarDesconto(executar, DONO_A, 'nao-e-uuid', { ativo: false })
    expect(erroId).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('devolve 404 nas rotas de descontos quando o bloco dinheiro está desligado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.execute(sql`
      update public.espacos
      set blocos_ligados = array_remove(blocos_ligados, 'dinheiro')
      where id = ${DEMO_IDS.espacoA}::uuid
    `)

    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const resp = await app.request(
      'http://localhost/api/descontos',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(resp.status).toBe(404)
  })
})
