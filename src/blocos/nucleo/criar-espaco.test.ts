import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import type { MapaGanchosCriacaoEspaco } from '../../ganchos/tipos.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/index.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import { criarApp } from '../../servidor/app.ts'
import {
  comBancoAuthNoBanco,
  prepararCodigoParaMembro,
  type TransacaoAuth,
} from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  authUsers,
  demoMarcacoes,
  espacos,
  eventos,
  membros,
  operadoresRahz,
} from './esquema.ts'
import { gerarId } from './id.ts'
import {
  criarEspacoComoOperador,
  listarEspacosOperadorNoBanco,
  TIPO_EVENTO_ESPACO_CRIADO,
  verificarOperadorRahzNoBanco,
} from './rahz.ts'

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

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: { ganchosCriacaoEspaco?: MapaGanchosCriacaoEspaco } = {},
) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    ganchosCriacaoEspaco: opcoes.ganchosCriacaoEspaco,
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
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_nuc5' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticarSemEspaco(email: string): Promise<string> {
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.88' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))

    const codigo = codigos.get(email.trim().toLowerCase())
    expect(codigo).toBeDefined()

    const resVerificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.88' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(resVerificar.status).toBe(200)
    return concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: resVerificar,
      ip: '198.51.100.88',
    })
  }

  return { app, env, codigos, pendentes, autenticarSemEspaco }
}

describe('criar espaço a partir do pacote (NUC.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('bootstrap de login: operador sem vínculo em membros recebe código; e-mail que não é membro nem operador não recebe código', async () => {
    banco = await prepararBanco()

    const operadorSemEscolaId = gerarId()
    const estranhoId = gerarId()
    await banco.db.insert(authUsers).values([
      {
        id: operadorSemEscolaId,
        name: 'Operador Bootstrap',
        email: 'operador-novo@demo.example',
        emailVerified: true,
      },
      {
        id: estranhoId,
        name: 'Sem Vínculo',
        email: 'estranho@demo.example',
        emailVerified: true,
      },
    ])
    await banco.db.insert(operadoresRahz).values({ usuarioId: operadorSemEscolaId })

    const segredo = 'x'.repeat(40)
    const codigoOperador = await comBancoAuthNoBanco(banco.db, (tx) =>
      prepararCodigoParaMembro(tx as unknown as TransacaoAuth, {
        segredo,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: new Headers(),
        email: 'operador-novo@demo.example',
      }),
    )
    expect(codigoOperador?.email).toBe('operador-novo@demo.example')
    expect(codigoOperador?.codigo).toMatch(/^\d{6}$/)

    // E-mail que existe em auth.user mas não é membro nem operador continua sem receber código.
    const codigoEstranho = await comBancoAuthNoBanco(banco.db, (tx) =>
      prepararCodigoParaMembro(tx as unknown as TransacaoAuth, {
        segredo,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: new Headers(),
        email: 'estranho@demo.example',
      }),
    )
    expect(codigoEstranho).toBeNull()

    // E-mail totalmente inexistente também não recebe código.
    const codigoInexistente = await comBancoAuthNoBanco(banco.db, (tx) =>
      prepararCodigoParaMembro(tx as unknown as TransacaoAuth, {
        segredo,
        baseURL: 'http://localhost',
        cookieSeguro: false,
        headers: new Headers(),
        email: 'ninguem@demo.example',
      }),
    )
    expect(codigoInexistente).toBeNull()
  })

  it('cria usuário do dono (padrão "Dono" ou nome opcional), reaproveita e-mail existente sem sobrescrever nome, e grava 1 linha rahz quando dono é o próprio operador', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executarComoUsuario = <T>(usuarioId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg))

    // 1. Dono novo sem nome informado -> grava "Dono" em auth.user e em membros; telefone opcional omitido; cor padrão #1D4ED8.
    const res1 = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Escola Nova 1',
      pacoteId: 'artes-marciais',
      donoEmail: '  NOVO-DONO@DEMO.EXAMPLE  ',
    })
    expect(res1.ok).toBe(true)
    if (!res1.ok) return
    expect(res1.dados.donoCriado).toBe(true)
    expect(res1.dados.espaco.fuso).toBe('America/Sao_Paulo')

    const [espaco1] = await banco.db
      .select()
      .from(espacos)
      .where(eq(espacos.id, res1.dados.espaco.id))
    expect(espaco1?.marca).toEqual({ corPrincipal: '#1D4ED8' })
    expect(espaco1?.dicionario).toEqual({})

    const [usuarioDono1] = await banco.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'novo-dono@demo.example'))
    expect(usuarioDono1?.name).toBe('Dono')
    expect(usuarioDono1?.emailVerified).toBe(true)

    const membros1 = await banco.db
      .select()
      .from(membros)
      .where(eq(membros.espacoId, res1.dados.espaco.id))
    expect(membros1.map((m) => ({ usuarioId: m.usuarioId, papel: m.papel, nome: m.nome })).sort((a, b) =>
      a.papel.localeCompare(b.papel),
    )).toEqual([
      { usuarioId: usuarioDono1!.id, papel: 'dono', nome: 'Dono' },
      { usuarioId: DEMO_IDS.membroAmbos, papel: 'rahz', nome: 'Operador Rahz' },
    ])

    // Evento nucleo.espaco_criado gravado no espaço novo só com IDs e pacote (zero e-mail/telefone/nome).
    const eventos1 = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.espacoId, res1.dados.espaco.id))
    expect(eventos1).toHaveLength(1)
    expect(eventos1[0]?.tipo).toBe(TIPO_EVENTO_ESPACO_CRIADO)
    expect(eventos1[0]?.alvoTipo).toBe('espaco')
    expect(eventos1[0]?.alvoId).toBe(res1.dados.espaco.id)
    expect(eventos1[0]?.dados).toMatchObject({
      pacoteId: 'artes-marciais',
      pacoteVersao: '1.0.0',
      donoUsuarioId: usuarioDono1!.id,
      donoCriado: true,
    })
    expect(JSON.stringify(eventos1[0]?.dados)).not.toContain('novo-dono@demo.example')

    // 2. Dono novo com nome informado + cor e telefone E.164.
    const res2 = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Escola Nova 2',
      pacoteId: 'artes-marciais',
      corPrincipal: '#0f766e',
      telefone: '(21) 98888-7777',
      donoEmail: 'sensei@demo.example',
      donoNome: '  Sensei Carlos  ',
      fuso: 'America/Manaus',
    })
    expect(res2.ok).toBe(true)
    if (!res2.ok) return
    const [espaco2] = await banco.db
      .select()
      .from(espacos)
      .where(eq(espacos.id, res2.dados.espaco.id))
    expect(espaco2?.marca).toEqual({ corPrincipal: '#0F766E', telefone: '+5521988887777' })
    expect(espaco2?.fuso).toBe('America/Manaus')
    const [usuarioDono2] = await banco.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'sensei@demo.example'))
    expect(usuarioDono2?.name).toBe('Sensei Carlos')

    // 3. E-mail já existente (donoA) -> reaproveita usuário sem alterar nome nem e-mail.
    const res3 = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Filial Mestre Exemplo',
      pacoteId: 'artes-marciais',
      donoEmail: DEMO_EMAILS.donoA,
      donoNome: 'Nome Ignorado',
    })
    expect(res3.ok).toBe(true)
    if (!res3.ok) return
    expect(res3.dados.donoCriado).toBe(false)
    const [usuarioExistente] = await banco.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.id, DEMO_IDS.donoA))
    expect(usuarioExistente?.name).toBe('Mestre Exemplo')

    // 4. E-mail do dono igual ao do operador -> Opção A: uma única linha em membros com papel 'rahz'.
    const resProprio = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Escola do Próprio Operador',
      pacoteId: 'artes-marciais',
      donoEmail: DEMO_EMAILS.membroAmbos,
    })
    expect(resProprio.ok).toBe(true)
    if (!resProprio.ok) return
    expect(resProprio.dados.donoCriado).toBe(false)
    const membrosProprio = await banco.db
      .select()
      .from(membros)
      .where(eq(membros.espacoId, resProprio.dados.espaco.id))
    expect(membrosProprio).toHaveLength(1)
    expect(membrosProprio[0]?.usuarioId).toBe(DEMO_IDS.membroAmbos)
    expect(membrosProprio[0]?.papel).toBe('rahz')

    // Validações: fuso inválido contra pg_timezone_names, cor inválida, telefone inválido, pacote inexistente.
    const fusoInvalido = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Fuso Ruim',
      pacoteId: 'artes-marciais',
      donoEmail: 'a@demo.example',
      fuso: 'Mars/Olympus_Mons',
    })
    expect(fusoInvalido.ok).toBe(false)
    if (!fusoInvalido.ok) expect(fusoInvalido.status).toBe(400)

    const corInvalida = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Cor Ruim',
      pacoteId: 'artes-marciais',
      corPrincipal: 'azul',
      donoEmail: 'a@demo.example',
    })
    expect(corInvalida.ok).toBe(false)
    if (!corInvalida.ok) expect(corInvalida.status).toBe(400)

    const telefoneInvalido = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Tel Ruim',
      pacoteId: 'artes-marciais',
      telefone: '123',
      donoEmail: 'a@demo.example',
    })
    expect(telefoneInvalido.ok).toBe(false)
    if (!telefoneInvalido.ok) expect(telefoneInvalido.status).toBe(400)

    const pacoteInvalido = await criarEspacoComoOperador(executarComoUsuario, DEMO_IDS.membroAmbos, {
      nome: 'Pacote Ruim',
      pacoteId: 'inexistente',
      donoEmail: 'a@demo.example',
    })
    expect(pacoteInvalido.ok).toBe(false)
    if (!pacoteInvalido.ok) expect(pacoteInvalido.status).toBe(400)
  })

  it('CA3 e CA5: bloco de exemplo conta 1 execução do aoCriarEspaco (0 se fora do pacote) sob RLS no espaço novo; falha em gancho desfaz tudo inclusive auth.user', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executarComoUsuario = <T>(usuarioId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg))

    // CA3: bloco de exemplo ligado no pacote executa exatamente 1 vez, com app.espaco_id trocado sob RLS.
    let execucoesPresenca = 0
    let execucoesDocumentos = 0
    const pacoteParcial: Pacote = {
      ...PACOTE_ARTES_MARCIAIS,
      id: 'pacote-parcial',
      blocos: ['nucleo', 'presenca'],
    }
    const resGancho = await criarEspacoComoOperador(
      executarComoUsuario,
      DEMO_IDS.membroAmbos,
      {
        nome: 'Espaço com Gancho',
        pacoteId: 'pacote-parcial',
        donoEmail: 'dono-gancho@demo.example',
      },
      {
        resolverPacote: (id) => (id === 'pacote-parcial' ? pacoteParcial : undefined),
        ganchos: {
          presenca: async (tx, pacote) => {
            execucoesPresenca += 1
            expect(pacote.id).toBe('pacote-parcial')
            const atual = await tx.execute<{ espaco_id: string }>(
              sql`select current_setting('app.espaco_id', true) as espaco_id`,
            )
            const espacoIdNovo = atual.rows[0]!.espaco_id
            // Prova gravação sob RLS como app_usuario no espaço recém-criado.
            await tx.insert(demoMarcacoes).values({
              espacoId: espacoIdNovo,
              itemCodigo: 'gancho-inicial',
              marcado: true,
              marcadoEm: new Date('2026-11-27T12:00:00.000Z'),
            })
          },
          documentos: async () => {
            execucoesDocumentos += 1
          },
        },
      },
    )
    expect(resGancho.ok).toBe(true)
    expect(execucoesPresenca).toBe(1)
    expect(execucoesDocumentos).toBe(0)
    if (!resGancho.ok) return
    const marcacoesCriadas = await banco.db
      .select()
      .from(demoMarcacoes)
      .where(eq(demoMarcacoes.espacoId, resGancho.dados.espaco.id))
    expect(marcacoesCriadas).toHaveLength(1)
    expect(marcacoesCriadas[0]?.itemCodigo).toBe('gancho-inicial')

    // CA5: se um aoCriarEspaco falha, o banco não grava nenhum pedaço do espaço (nem o usuário novo do dono).
    const espacosAntes = (await banco.db.select().from(espacos)).length
    const membrosAntes = (await banco.db.select().from(membros)).length
    const eventosAntes = (await banco.db.select().from(eventos)).length
    const usuariosAntes = (await banco.db.select().from(authUsers)).length
    const marcacoesAntes = (await banco.db.select().from(demoMarcacoes)).length

    await expect(
      criarEspacoComoOperador(
        executarComoUsuario,
        DEMO_IDS.membroAmbos,
        {
          nome: 'Espaço Rollback',
          pacoteId: 'artes-marciais',
          donoEmail: 'dono-rollback@demo.example',
        },
        {
          ganchos: {
            presenca: async (tx) => {
              const atual = await tx.execute<{ espaco_id: string }>(
                sql`select current_setting('app.espaco_id', true) as espaco_id`,
              )
              await tx.insert(demoMarcacoes).values({
                espacoId: atual.rows[0]!.espaco_id,
                itemCodigo: 'deve-desfazer',
                marcado: true,
                marcadoEm: new Date('2026-11-27T12:00:00.000Z'),
              })
            },
            agenda: async () => {
              throw new Error('Falha simulada no gancho de agenda')
            },
          },
        },
      ),
    ).rejects.toThrow('Falha simulada no gancho de agenda')

    expect((await banco.db.select().from(espacos)).length).toBe(espacosAntes)
    expect((await banco.db.select().from(membros)).length).toBe(membrosAntes)
    expect((await banco.db.select().from(eventos)).length).toBe(eventosAntes)
    expect((await banco.db.select().from(authUsers)).length).toBe(usuariosAntes)
    expect((await banco.db.select().from(demoMarcacoes)).length).toBe(marcacoesAntes)
    const usuarioDesfeito = await banco.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'dono-rollback@demo.example'))
    expect(usuarioDesfeito).toEqual([])
  })

  it('CA1, CA2 e CA4 via HTTP e banco: não operador (incluindo papel rahz de espaço) recebe 403/42501; operador cria "Judô Teste", lista mostra e dono entra vendo o Hoje', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Cria usuário com papel 'rahz' no espaço A, mas FORA de privado.operadores_rahz.
    const rahzSoEspacoId = gerarId()
    await banco.db.insert(authUsers).values({
      id: rahzSoEspacoId,
      name: 'Suporte Local',
      email: 'rahz-local@demo.example',
      emailVerified: true,
    })
    await banco.db.insert(membros).values({
      espacoId: DEMO_IDS.espacoA,
      usuarioId: rahzSoEspacoId,
      nome: 'Suporte Local',
      papel: 'rahz',
    })

    // Banco: e_operador_rahz() devolve true só para operador global; listar/criar dão 42501 para não operador.
    expect(
      await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.membroAmbos, verificarOperadorRahzNoBanco),
    ).toBe(true)
    expect(
      await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.donoA, verificarOperadorRahzNoBanco),
    ).toBe(false)
    expect(
      await comTransacaoUsuarioNoBanco(banco.db, rahzSoEspacoId, verificarOperadorRahzNoBanco),
    ).toBe(false)

    await esperarErroPg(
      () => comTransacaoUsuarioNoBanco(banco!.db, rahzSoEspacoId, listarEspacosOperadorNoBanco),
      '42501',
    )

    const { app, env, autenticarSemEspaco } = await prepararAppHttp(banco)

    // CA4: dono, equipe e papel rahz local (sem entrada em privado.operadores_rahz) recebem 403 em /api/rahz/*.
    for (const email of [DEMO_EMAILS.donoA, DEMO_EMAILS.equipeA, 'rahz-local@demo.example']) {
      const cookie = await autenticarSemEspaco(email)
      for (const [metodo, caminho] of [
        ['GET', '/api/rahz/acesso'],
        ['GET', '/api/rahz/espacos'],
        ['POST', '/api/rahz/espacos'],
      ] as const) {
        const res = await app.fetch(
          new Request(`http://localhost${caminho}`, {
            method: metodo,
            headers: {
              Cookie: cookie,
              ...(metodo === 'POST' ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(metodo === 'POST'
              ? {
                  body: JSON.stringify({
                    nome: 'Tentativa Negada',
                    pacoteId: 'artes-marciais',
                    donoEmail: 'negado@demo.example',
                  }),
                }
              : {}),
          }),
          env,
        )
        expect(res.status).toBe(403)
      }
    }

    // CA1: operador entra SEM selecionar espaço ativo, cria "Judô Teste" e vê na lista /api/rahz/espacos.
    const cookieOperador = await autenticarSemEspaco(DEMO_EMAILS.membroAmbos)
    const resAcesso = await app.fetch(
      new Request('http://localhost/api/rahz/acesso', { headers: { Cookie: cookieOperador } }),
      env,
    )
    expect(resAcesso.status).toBe(200)
    expect(await resAcesso.json()).toEqual({ operador: true })

    const resCriar = await app.fetch(
      new Request('http://localhost/api/rahz/espacos', {
        method: 'POST',
        headers: { Cookie: cookieOperador, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Judô Teste',
          pacoteId: 'artes-marciais',
          corPrincipal: '#0F766E',
          telefone: '(21) 97777-6666',
          donoEmail: 'dono-judo-teste@demo.example',
          fuso: 'America/Sao_Paulo',
        }),
      }),
      env,
    )
    expect(resCriar.status).toBe(201)
    const corpoCriado = (await resCriar.json()) as { espaco: { id: string; nome: string }; donoCriado: boolean }
    expect(corpoCriado.espaco.nome).toBe('Judô Teste')
    expect(corpoCriado.donoCriado).toBe(true)

    const resLista = await app.fetch(
      new Request('http://localhost/api/rahz/espacos', { headers: { Cookie: cookieOperador } }),
      env,
    )
    expect(resLista.status).toBe(200)
    const corpoLista = (await resLista.json()) as {
      espacos: Array<Record<string, unknown>>
    }
    const itemNovo = corpoLista.espacos.find((e) => e.id === corpoCriado.espaco.id)
    expect(itemNovo).toMatchObject({
      id: corpoCriado.espaco.id,
      nome: 'Judô Teste',
      pacoteId: 'artes-marciais',
      fuso: 'America/Sao_Paulo',
    })
    // Lista global não expõe dados de pessoas, telefone ou e-mail.
    expect(Object.keys(itemNovo!).sort()).toEqual([
      'criadoEm',
      'fuso',
      'id',
      'nome',
      'pacoteId',
      'pacoteVersao',
    ])

    // CA2: dono convidado pede código, entra e abre GET /api/hoje no espaço novo.
    const cookieDonoNovo = await autenticarSemEspaco('dono-judo-teste@demo.example')
    const resHoje = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoNovo } }),
      env,
    )
    expect(resHoje.status).toBe(200)
    expect(await resHoje.json()).toMatchObject({
      espacoNome: 'Judô Teste',
      fuso: 'America/Sao_Paulo',
      cartoes: [
        {
          id: 'nucleo.implantacao',
          titulo: 'Implantação: 0 de 7',
          acao: { destino: '/implantacao' },
        },
        {
          id: 'nucleo.instalar_app',
          titulo: 'Instalar o app no celular',
          acao: { destino: '/instalar' },
        },
      ],
    })
  })
})
