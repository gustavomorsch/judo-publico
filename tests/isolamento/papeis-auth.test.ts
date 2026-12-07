import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { authUsers, espacos, gerarId, membros } from '../../src/blocos/nucleo'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import { comTransacaoNoBanco } from '../../src/servidor/transacao'
import { prepararBanco, type BancoTeste } from '../banco/preparar'
import { CENARIO_DEMO } from './motor'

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

describe('isolamento de papéis do login: app_auth e schema auth (FUN.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('app_auth não tem BYPASSRLS e não tem nenhuma permissão em nenhuma tabela do schema public', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const papel = await banco.db.execute<{ rolbypassrls: boolean; rolsuper: boolean; rolcanlogin: boolean }>(
      sql`select rolbypassrls, rolsuper, rolcanlogin from pg_catalog.pg_roles where rolname = 'app_auth'`,
    )
    expect(papel.rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcanlogin: false }])

    // Percorre todas as tabelas do schema public pelo catálogo e confere has_table_privilege.
    const privilegios = await banco.pglite.query<{
      tabela: string
      privilegio: string
      permitido: boolean
    }>(`
      select
        t.tablename as tabela,
        p.priv as privilegio,
        pg_catalog.has_table_privilege('app_auth', pg_catalog.format('%I.%I', t.schemaname, t.tablename), p.priv) as permitido
      from pg_catalog.pg_tables t
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(priv)
      where t.schemaname = 'public'
      order by t.tablename, p.priv
    `)

    expect(privilegios.rows.length).toBeGreaterThanOrEqual(14)
    const violacoes = privilegios.rows.filter((linha) => linha.permitido)
    expect(violacoes).toEqual([])

    // Prova direta de 42501 em public.espacos e public.membros (leitura e escrita).
    await esperarErroPg(
      () => comBancoAuthNoBanco(banco!.db, (tx) => tx.select().from(espacos)),
      '42501',
    )
    await esperarErroPg(
      () => comBancoAuthNoBanco(banco!.db, (tx) => tx.select().from(membros)),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.insert(espacos).values({ id: gerarId(), nome: 'Intruso Auth' }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.insert(membros).values({
            espacoId: DEMO_IDS.espacoA,
            usuarioId: gerarId(),
            nome: 'Intruso Auth',
            papel: 'dono',
          }),
        ),
      '42501',
    )
  })

  it('app_auth só acessa privado.usuario_e_membro(uuid), nunca tabelas de privado nem privado.e_membro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.execute(sql`create table privado.interno_teste (id uuid primary key)`)

    const semEspacoId = gerarId()
    await banco.db.insert(authUsers).values({
      id: semEspacoId,
      name: 'Sem Espaço',
      email: 'sem-vinculo@demo.example',
      emailVerified: true,
    })

    const checagens = await comBancoAuthNoBanco(banco.db, async (tx) => {
      const dono = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_membro(${DEMO_IDS.donoA}::uuid) as ok`,
      )
      const semEspaco = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_membro(${semEspacoId}::uuid) as ok`,
      )
      const nulo = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_membro(null::uuid) as ok`,
      )
      return {
        dono: dono.rows[0]?.ok,
        semEspaco: semEspaco.rows[0]?.ok,
        nulo: nulo.rows[0]?.ok,
      }
    })
    expect(checagens).toEqual({ dono: true, semEspaco: false, nulo: false })

    await esperarErroPg(
      () => comBancoAuthNoBanco(banco!.db, (tx) => tx.execute(sql`select * from privado.interno_teste`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.e_membro(${DEMO_IDS.espacoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.avisos_recebidos`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.espaco_existe(${DEMO_IDS.espacoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.limpar_corpos_avisos_antigos(now())`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.alertas_operacao`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.reservar_alertas_operacao_pendentes(now(), 5)`),
        ),
      '42501',
    )
  })

  it('app_usuario, app_sistema e app_publico recebem 42501 em todas as tabelas do schema auth (incluindo two_factor) e privado.usuario_e_operador_rahz é exclusivo de app_auth', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const tabelasAuth = [
      'user',
      'session',
      'account',
      'verification',
      'limites_login',
      'two_factor',
    ] as const
    for (const tabela of tabelasAuth) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
            tx.execute(sql`select * from auth.${sql.identifier(tabela)}`),
          ),
        '42501',
      )
    }

    // Confere no catálogo que somente app_auth possui privilégios em auth.two_factor.
    const privsTwoFactor = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
    }>(sql`
      select
        p.papel,
        pg_catalog.has_table_privilege(p.papel, 'auth.two_factor', 'SELECT') as sel,
        pg_catalog.has_table_privilege(p.papel, 'auth.two_factor', 'INSERT') as ins,
        pg_catalog.has_table_privilege(p.papel, 'auth.two_factor', 'UPDATE') as upd,
        pg_catalog.has_table_privilege(p.papel, 'auth.two_factor', 'DELETE') as del
      from (values ('app_auth'), ('app_usuario'), ('app_sistema'), ('app_publico')) as p(papel)
      order by p.papel
    `)
    expect(privsTwoFactor.rows).toEqual([
      { papel: 'app_auth', sel: true, ins: true, upd: true, del: true },
      { papel: 'app_publico', sel: false, ins: false, upd: false, del: false },
      { papel: 'app_sistema', sel: false, ins: false, upd: false, del: false },
      { papel: 'app_usuario', sel: false, ins: false, upd: false, del: false },
    ])

    // privado.usuario_e_operador_rahz(uuid): STABLE, SECURITY DEFINER, search_path="", EXECUTE só para app_auth.
    const metaFuncao = await banco.db.execute(sql`
      select
        p.prosecdef,
        p.provolatile,
        p.proconfig,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as publico
      from pg_catalog.pg_proc p
      where p.oid = 'privado.usuario_e_operador_rahz(uuid)'::regprocedure
    `)
    expect(metaFuncao.rows).toEqual([
      {
        prosecdef: true,
        provolatile: 's',
        proconfig: ['search_path=""'],
        auth: true,
        usuario: false,
        sistema: false,
        publico: false,
      },
    ])

    const checagemOperador = await comBancoAuthNoBanco(banco.db, async (tx) => {
      const op = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_operador_rahz(${DEMO_IDS.membroAmbos}::uuid) as ok`,
      )
      const dono = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_operador_rahz(${DEMO_IDS.donoA}::uuid) as ok`,
      )
      return { op: op.rows[0]?.ok, dono: dono.rows[0]?.ok }
    })
    expect(checagemOperador).toEqual({ op: true, dono: false })

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.usuario_e_membro(${DEMO_IDS.donoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.usuario_e_operador_rahz(${DEMO_IDS.membroAmbos}::uuid)`),
        ),
      '42501',
    )
  })
})
