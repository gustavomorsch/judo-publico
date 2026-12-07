import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { listarMeusEspacosComContextoNoBanco, listarMeusEspacosComPacoteNoBanco } from './contexto.ts'
import {
  criarTradutorDoEspaco,
  obterRotuloBloco,
  sanitizarTrocasDicionario,
  TERMOS_CHAVE,
} from './dicionario.ts'
import { espacos } from './esquema.ts'

async function criarAmbienteHttp() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-dicionario-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste',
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
      return new Response(JSON.stringify({ id: 'email_teste' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string): Promise<string> {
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
    expect(codigo).toBeTruthy()
    const verificacao = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificacao.status).toBe(200)
    const setCookies = verificacao.headers.getSetCookie?.() ?? []
    return setCookies.map((c) => c.split(';')[0]).join('; ')
  }

  return { banco, env, app, autenticar }
}

describe('dicionário do nicho (NUC.4): motor puro', () => {
  it('resolve termos do pacote artes-marciais com singular, plural, maiúscula e artigo', () => {
    const t = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })
    expect(t('cliente')).toBe('aluno')
    expect(t('cliente', { plural: true })).toBe('alunos')
    expect(t('cliente', { plural: true, maiuscula: true })).toBe('Alunos')
    expect(t('cliente', { artigo: true })).toBe('o aluno')
    expect(t('cliente', { plural: true, artigo: true })).toBe('os alunos')
    expect(t('grupo', { artigo: true, maiuscula: true })).toBe('A turma')
    expect(t('nivel', { plural: true, artigo: true })).toBe('as faixas')
    expect(t('presenca', { maiuscula: true })).toBe('Chamada')
    expect(t('pessoa_equipe', { plural: true, maiuscula: true })).toBe('Professores')
    expect(t('visitante')).toBe('visitante')
    expect(t('cobranca')).toBe('mensalidade')
    expect(t('cobranca', { plural: true, maiuscula: true })).toBe('Mensalidades')
    expect(TERMOS_CHAVE).toHaveLength(20)
  })

  it('aplica trocas do espaço mantendo o restante do pacote e traduz rótulos dos blocos', () => {
    const t = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: {
        cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
        nivel: { singular: 'graduação', plural: 'graduações', genero: 'f' },
      },
    })
    expect(t('cliente', { plural: true, maiuscula: true })).toBe('Estudantes')
    expect(t('nivel', { plural: true, artigo: true })).toBe('as graduações')
    expect(t('grupo', { plural: true })).toBe('turmas')

    expect(obterRotuloBloco('pessoas', t)).toBe('Estudantes')
    expect(obterRotuloBloco('presenca', t)).toBe('Chamada')
    expect(obterRotuloBloco('niveis', t)).toBe('Graduações')
    expect(obterRotuloBloco('equipe', t)).toBe('Professores')
    expect(obterRotuloBloco('nucleo', t)).toBe('Núcleo')
    expect(obterRotuloBloco('agenda', t)).toBe('Agenda')
    expect(obterRotuloBloco('dinheiro', t)).toBe('Dinheiro')
  })

  it('sanitiza dados legados ou malformados e cai no pacote padrão', () => {
    expect(
      sanitizarTrocasDicionario({
        desconhecida: { singular: 'x', plural: 'xs', genero: 'm' },
        cliente: { singular: ' aluno', plural: 'alunos', genero: 'm' },
        grupo: { singular: 'turma', plural: 'turmas', genero: 'x' },
        nivel: { singular: 'grau', plural: 'graus', genero: 'm' },
      }),
    ).toEqual({
      nivel: { singular: 'grau', plural: 'graus', genero: 'm' },
    })

    const tFallback = criarTradutorDoEspaco(null)
    expect(tFallback('cliente', { plural: true, maiuscula: true })).toBe('Alunos')
  })
})

describe('dicionário do nicho (NUC.4): banco, CHECK IMMUTABLE e RLS', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('privado.dicionario_espaco_valido é IMMUTABLE e o CHECK aceita {} e recusa todos os formatos inválidos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const proc = await banco.pglite.query<{ provolatile: string }>(
      `select p.provolatile from pg_catalog.pg_proc p
       join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'privado' and p.proname = 'dicionario_espaco_valido'`,
    )
    expect(proc.rows).toEqual([{ provolatile: 'i' }])

    // Aceita '{}' padrão e troca válida.
    await banco.db
      .update(espacos)
      .set({ dicionario: {} })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    await banco.db
      .update(espacos)
      .set({ dicionario: { cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' } } })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const invalidos: Array<[string, string]> = [
      ['chave desconhecida', JSON.stringify({ desconhecido: { singular: 'a', plural: 'as', genero: 'f' } })],
      ['singular vazio', JSON.stringify({ cliente: { singular: '', plural: 'estudantes', genero: 'm' } })],
      ['valor com 41 caracteres', JSON.stringify({ cliente: { singular: 'a'.repeat(41), plural: 'estudantes', genero: 'm' } })],
      ['espaço sobrando nas pontas', JSON.stringify({ cliente: { singular: ' estudante', plural: 'estudantes', genero: 'm' } })],
      ['espaço no fim do plural', JSON.stringify({ cliente: { singular: 'estudante', plural: 'estudantes ', genero: 'm' } })],
      ['gênero x', JSON.stringify({ cliente: { singular: 'estudante', plural: 'estudantes', genero: 'x' } })],
      ['array em vez de objeto', JSON.stringify([])],
    ]

    for (const [motivo, payload] of invalidos) {
      let erroCapturado: unknown
      try {
        await banco.pglite.query(
          `update public.espacos set dicionario = $1::jsonb where id = $2::uuid`,
          [payload, DEMO_IDS.espacoA],
        )
      } catch (erro) {
        erroCapturado = erro
      }
      expect(extrairCodigoErroBanco(erroCapturado), motivo).toBe('23514')
    }
  })

  it('privado.alterar_dicionario autoriza dono e rahz, bloqueia equipe e outro espaço, e mantém UPDATE direto fechado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Dono de A edita cliente e depois restaura.
    const editado = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      (tx) =>
        tx.execute<{ dicionario: Record<string, unknown> }>(
          sql`select privado.alterar_dicionario('cliente', 'estudante', 'estudantes', 'm') as dicionario`,
        ),
    )
    expect(editado.rows[0]?.dicionario).toEqual({
      cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
    })

    // meus_espacos_com_contexto traz o dicionário atualizado, e meus_espacos_com_pacote segue intacta.
    const comContexto = await comTransacaoUsuarioNoBanco(
      banco.db,
      DEMO_IDS.donoA,
      listarMeusEspacosComContextoNoBanco,
    )
    expect(comContexto[0]?.dicionario).toEqual({
      cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
    })
    const comPacote = await comTransacaoUsuarioNoBanco(
      banco.db,
      DEMO_IDS.donoA,
      listarMeusEspacosComPacoteNoBanco,
    )
    expect(comPacote[0]?.pacoteId).toBe('artes-marciais')

    // Equipe não altera mesmo forjando app.papel = 'dono' no contexto da transação.
    let erroEquipe: unknown
    try {
      await comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
        (tx) =>
          tx.execute(
            sql`select privado.alterar_dicionario('cliente', 'hack', 'hacks', 'm')`,
          ),
      )
    } catch (erro) {
      erroEquipe = erro
    }
    expect(extrairCodigoErroBanco(erroEquipe)).toBe('42501')

    // Dono de A não altera espaço B mesmo passando espacoId = B.
    let erroOutroEspaco: unknown
    try {
      await comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoB, papel: 'dono' },
        (tx) =>
          tx.execute(
            sql`select privado.alterar_dicionario('cliente', 'invasor', 'invasores', 'm')`,
          ),
      )
    } catch (erro) {
      erroOutroEspaco = erro
    }
    expect(extrairCodigoErroBanco(erroOutroEspaco)).toBe('42501')

    // Rahz restaura o termo no espaço A.
    const restaurado = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      (tx) =>
        tx.execute<{ dicionario: Record<string, unknown> }>(
          sql`select privado.alterar_dicionario('cliente', null, null, null) as dicionario`,
        ),
    )
    expect(restaurado.rows[0]?.dicionario).toEqual({})

    // app_usuario continua sem UPDATE direto em public.espacos.
    let erroUpdateDireto: unknown
    try {
      await comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
        (tx) =>
          tx.execute(
            sql`update public.espacos set dicionario = '{}'::jsonb where id = ${DEMO_IDS.espacoA}::uuid`,
          ),
      )
    } catch (erro) {
      erroUpdateDireto = erro
    }
    expect(extrairCodigoErroBanco(erroUpdateDireto)).toBe('42501')

    // app_auth não tem EXECUTE em privado.alterar_dicionario nem privado.meus_espacos_com_contexto.
    let erroAuthAlterar: unknown
    try {
      await comBancoAuthNoBanco(banco.db, (tx) =>
        tx.execute(sql`select privado.alterar_dicionario('cliente', null, null, null)`),
      )
    } catch (erro) {
      erroAuthAlterar = erro
    }
    expect(extrairCodigoErroBanco(erroAuthAlterar)).toBe('42501')

    let erroAuthContexto: unknown
    try {
      await comBancoAuthNoBanco(banco.db, (tx) =>
        tx.execute(sql`select * from privado.meus_espacos_com_contexto()`),
      )
    } catch (erro) {
      erroAuthContexto = erro
    }
    expect(extrairCodigoErroBanco(erroAuthContexto)).toBe('42501')
  })
})

describe('dicionário do nicho (NUC.4): API HTTP PATCH /api/nucleo/dicionario/:chave', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA2 e CA3: dono salva e restaura termo persistido em /api/espacos/ativo, equipe recebe 403 e entradas inválidas recebem 400', async () => {
    const ctx = await criarAmbienteHttp()
    banco = ctx.banco

    // Sem sessão -> 401
    const semSessao = await ctx.app.request(
      'http://localhost/api/nucleo/dicionario/cliente',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ singular: 'estudante', plural: 'estudantes', genero: 'm' }),
      },
      ctx.env,
    )
    expect(semSessao.status).toBe(401)

    // Equipe -> 403 (CA3)
    const cookieEquipe = `${await ctx.autenticar(DEMO_EMAILS.equipeA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const respostaEquipe = await ctx.app.request(
      'http://localhost/api/nucleo/dicionario/cliente',
      {
        method: 'PATCH',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ singular: 'estudante', plural: 'estudantes', genero: 'm' }),
      },
      ctx.env,
    )
    expect(respostaEquipe.status).toBe(403)

    // Dono -> 200 e persiste no GET /api/espacos/ativo
    const cookieDono = `${await ctx.autenticar(DEMO_EMAILS.donoA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const respostaDono = await ctx.app.request(
      'http://localhost/api/nucleo/dicionario/cliente',
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ singular: 'estudante', plural: 'estudantes', genero: 'm' }),
      },
      ctx.env,
    )
    expect(respostaDono.status).toBe(200)
    expect(await respostaDono.json()).toEqual({
      dicionario: {
        cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
      },
    })

    const ativo = await ctx.app.request(
      'http://localhost/api/espacos/ativo',
      { headers: { Cookie: cookieDono } },
      ctx.env,
    )
    expect(ativo.status).toBe(200)
    expect(await ativo.json()).toMatchObject({
      espaco: {
        id: DEMO_IDS.espacoA,
        dicionario: {
          cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
        },
      },
    })

    // Espaço B continua com dicionário intacto ({}).
    const cookieDonoB = `${await ctx.autenticar(DEMO_EMAILS.donoB)}; espaco_ativo=${DEMO_IDS.espacoB}`
    const ativoB = await ctx.app.request(
      'http://localhost/api/espacos/ativo',
      { headers: { Cookie: cookieDonoB } },
      ctx.env,
    )
    expect(await ativoB.json()).toMatchObject({
      espaco: { id: DEMO_IDS.espacoB, dicionario: {} },
    })

    // Entradas inválidas -> 400
    for (const [caminho, body] of [
      ['/api/nucleo/dicionario/invalida', { singular: 'x', plural: 'xs', genero: 'm' }],
      ['/api/nucleo/dicionario/cliente', { singular: '', plural: 'estudantes', genero: 'm' }],
      ['/api/nucleo/dicionario/cliente', { singular: 'a'.repeat(41), plural: 'estudantes', genero: 'm' }],
      ['/api/nucleo/dicionario/cliente', { singular: ' estudante', plural: 'estudantes', genero: 'm' }],
      ['/api/nucleo/dicionario/cliente', { singular: 'estudante', plural: 'estudantes', genero: 'x' }],
    ] as const) {
      const invalido = await ctx.app.request(
        `http://localhost${caminho}`,
        {
          method: 'PATCH',
          headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        ctx.env,
      )
      expect(invalido.status, `${caminho} ${JSON.stringify(body)}`).toBe(400)
    }

    // Restaura para o padrão do pacote -> {}
    const restaurar = await ctx.app.request(
      'http://localhost/api/nucleo/dicionario/cliente',
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurar: true }),
      },
      ctx.env,
    )
    expect(restaurar.status).toBe(200)
    expect(await restaurar.json()).toEqual({ dicionario: {} })
  })
})
