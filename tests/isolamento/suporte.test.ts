import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

async function conferirRecusa(operacao: Promise<unknown>, codigo: string): Promise<void> {
  let erro: unknown
  try {
    await operacao
  } catch (capturado) {
    erro = capturado
  }
  expect(extrairCodigoErroBanco(erro)).toBe(codigo)
}

describe('isolamento e privilégios do acesso de suporte (NUC.9)', () => {
  let banco: BancoTeste

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 30_000)

  afterAll(async () => {
    await banco?.fechar()
  })

  it('operador em suporte no espaço A lê e grava no A, vê 0 linhas do B, e perde tudo após vencer mesmo com âncora somente_suporte', async () => {
    const acessoId = gerarId()
    const eventoAberturaId = gerarId()

    // Abre suporte no espaço A via função controlada.
    await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.operadorSuporte, (tx) =>
      tx.execute(sql`
        select * from privado.abrir_acesso_suporte(
          ${acessoId}::uuid,
          ${DEMO_IDS.espacoA}::uuid,
          'Conferir dados de isolamento',
          ${eventoAberturaId}::uuid
        )
      `),
    )

    // Enquanto vigente no espaço A: lê locais, pessoas e acessos_suporte do A.
    const leituraA = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      async (tx) => {
        const locais = await tx.execute(sql`select id from public.locais`)
        const pessoas = await tx.execute(sql`select id from public.pessoas`)
        const acessos = await tx.execute(sql`select id from public.acessos_suporte`)
        return {
          locais: locais.rows.length,
          pessoas: pessoas.rows.length,
          acessos: acessos.rows.length,
        }
      },
    )
    expect(leituraA.locais).toBeGreaterThan(0)
    expect(leituraA.pessoas).toBeGreaterThan(0)
    expect(leituraA.acessos).toBeGreaterThanOrEqual(2)

    // Consegue gravar no espaço A (incluindo evento com ator_id = operadorSuporte).
    const localId = gerarId()
    const eventoLocalId = gerarId()
    await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      async (tx) => {
        await tx.execute(sql`
          insert into public.locais (espaco_id, id, nome, tipo)
          values (${DEMO_IDS.espacoA}::uuid, ${localId}::uuid, 'Tatame Isolamento Suporte', 'sede')
        `)
        await tx.execute(sql`
          insert into public.eventos (espaco_id, id, tipo, ator_id, alvo_tipo, alvo_id, dados)
          values (
            ${DEMO_IDS.espacoA}::uuid,
            ${eventoLocalId}::uuid,
            'agenda.local_criado',
            ${DEMO_IDS.operadorSuporte}::uuid,
            'local',
            ${localId}::uuid,
            '{}'::jsonb
          )
        `)
      },
    )

    // No espaço B (sem suporte vigente, mesmo com âncora somente_suporte): lê 0 linhas e não grava.
    const leituraB = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoB, papel: 'rahz' },
      async (tx) => {
        const locais = await tx.execute(sql`select id from public.locais`)
        const pessoas = await tx.execute(sql`select id from public.pessoas`)
        const acessos = await tx.execute(sql`select id from public.acessos_suporte`)
        return {
          locais: locais.rows.length,
          pessoas: pessoas.rows.length,
          acessos: acessos.rows.length,
        }
      },
    )
    expect(leituraB).toEqual({ locais: 0, pessoas: 0, acessos: 0 })

    // Vence o acesso do espaço A mantendo a âncora somente_suporte = true.
    await banco.db.execute(sql`
      update public.acessos_suporte
      set inicio_em = pg_catalog.now() - interval '3 hours',
          fim_em = pg_catalog.now() - interval '1 hour'
      where id = ${acessoId}::uuid
    `)

    const leituraAAposVencer = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      async (tx) => {
        const locais = await tx.execute(sql`select id from public.locais`)
        const pessoas = await tx.execute(sql`select id from public.pessoas`)
        const acessos = await tx.execute(sql`select id from public.acessos_suporte`)
        return {
          locais: locais.rows.length,
          pessoas: pessoas.rows.length,
          acessos: acessos.rows.length,
        }
      },
    )
    expect(leituraAAposVencer).toEqual({ locais: 0, pessoas: 0, acessos: 0 })

    // Escrita comum, alterar_bloco e alterar_dicionario são recusados com 42501.
    await conferirRecusa(
      comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
        (tx) =>
          tx.execute(sql`
            insert into public.locais (espaco_id, id, nome, tipo)
            values (${DEMO_IDS.espacoA}::uuid, ${gerarId()}::uuid, 'Bloqueado', 'sede')
          `),
      ),
      '42501',
    )

    await conferirRecusa(
      comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
        (tx) => tx.execute(sql`select privado.alterar_bloco('presenca', false)`),
      ),
      '42501',
    )

    await conferirRecusa(
      comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
        (tx) =>
          tx.execute(
            sql`select privado.alterar_dicionario('cliente', 'praticante', 'praticantes', 'm')`,
          ),
      ),
      '42501',
    )
  })

  it('acessos_suporte é imutável por app_usuario e invisível para equipe', async () => {
    const leituraEquipe = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' },
      (tx) => tx.execute(sql`select id from public.acessos_suporte`),
    )
    expect(leituraEquipe.rows).toEqual([])

    const leituraDono = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      (tx) => tx.execute(sql`select id from public.acessos_suporte`),
    )
    expect(leituraDono.rows.length).toBeGreaterThan(0)

    // INSERT, UPDATE e DELETE diretos em public.acessos_suporte falham com 42501 até para dono e rahz.
    for (const [usuarioId, papel] of [
      [DEMO_IDS.donoA, 'dono'],
      [DEMO_IDS.membroAmbos, 'rahz'],
    ] as const) {
      await conferirRecusa(
        comTransacaoNoBanco(
          banco.db,
          { usuarioId, espacoId: DEMO_IDS.espacoA, papel },
          (tx) =>
            tx.execute(sql`
              insert into public.acessos_suporte (espaco_id, id, operador_id, motivo, inicio_em, fim_em)
              values (
                ${DEMO_IDS.espacoA}::uuid,
                ${gerarId()}::uuid,
                ${DEMO_IDS.operadorSuporte}::uuid,
                'Inserção direta proibida',
                pg_catalog.now(),
                pg_catalog.now() + interval '2 hours'
              )
            `),
        ),
        '42501',
      )

      await conferirRecusa(
        comTransacaoNoBanco(
          banco.db,
          { usuarioId, espacoId: DEMO_IDS.espacoA, papel },
          (tx) =>
            tx.execute(sql`
              update public.acessos_suporte
              set motivo = 'Alteração proibida'
              where id = ${DEMO_IDS.acessoSuporteA}::uuid
            `),
        ),
        '42501',
      )

      await conferirRecusa(
        comTransacaoNoBanco(
          banco.db,
          { usuarioId, espacoId: DEMO_IDS.espacoA, papel },
          (tx) =>
            tx.execute(sql`
              delete from public.acessos_suporte
              where id = ${DEMO_IDS.acessoSuporteA}::uuid
            `),
        ),
        '42501',
      )
    }
  })

  it('papel_atual (STABLE SECURITY DEFINER) e abrir_acesso_suporte têm search_path vazio e EXECUTE só para app_usuario', async () => {
    const papelAtual = await banco.db.execute(sql`
      select
        p.prosecdef,
        p.provolatile,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        exists (
          select 1 from pg_catalog.aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as publico
      from pg_catalog.pg_proc p
      where p.oid = 'privado.papel_atual()'::regprocedure
    `)
    expect(papelAtual.rows).toEqual([
      {
        prosecdef: true,
        provolatile: 's',
        proconfig: ['search_path=""'],
        usuario: true,
        auth: false,
        sistema: false,
        publico: false,
      },
    ])

    const abrirSuporte = await banco.db.execute(sql`
      select
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        exists (
          select 1 from pg_catalog.aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as publico
      from pg_catalog.pg_proc p
      where p.oid = 'privado.abrir_acesso_suporte(uuid,uuid,text,uuid)'::regprocedure
    `)
    expect(abrirSuporte.rows).toEqual([
      {
        prosecdef: true,
        proconfig: ['search_path=""'],
        usuario: true,
        auth: false,
        sistema: false,
        publico: false,
      },
    ])

    const privilegiosTabela = await banco.db.execute(sql`
      select
        pg_catalog.has_table_privilege('app_usuario', 'public.acessos_suporte', 'SELECT') as select_ok,
        pg_catalog.has_table_privilege('app_usuario', 'public.acessos_suporte', 'INSERT') as insert_ok,
        pg_catalog.has_table_privilege('app_usuario', 'public.acessos_suporte', 'UPDATE') as update_ok,
        pg_catalog.has_table_privilege('app_usuario', 'public.acessos_suporte', 'DELETE') as delete_ok
    `)
    expect(privilegiosTabela.rows).toEqual([
      { select_ok: true, insert_ok: false, update_ok: false, delete_ok: false },
    ])
  })
})
