import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
} from '../../src/servidor/transacao'
import { prepararBanco, type BancoTeste } from '../banco/preparar'
import { CENARIO_DEMO, verificarIsolamento } from './motor'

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

describe('isolamento e privilégios mínimos de app_publico (NUC.10)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA4: app_publico não tem BYPASSRLS, login, herança ou tabelas próprias e só tem os grants do aceite pelo link (DOC.2)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const papel = await banco.db.execute<{
      rolbypassrls: boolean
      rolsuper: boolean
      rolcanlogin: boolean
      rolinherit: boolean
    }>(
      sql`select rolbypassrls, rolsuper, rolcanlogin, rolinherit from pg_catalog.pg_roles where rolname = 'app_publico'`,
    )
    expect(papel.rows).toEqual([
      { rolbypassrls: false, rolsuper: false, rolcanlogin: false, rolinherit: false },
    ])

    // COM.10 acrescenta somente duas funções, sem abrir tabelas.
    const funcoes = await banco.db.execute<{ nome: string }>(sql`
      select p.proname as nome from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE')
      order by p.proname
    `)
    expect(funcoes.rows.map((f) => f.nome)).toEqual([
      'contexto_avaliacao_apelido', 'contexto_avaliacao_link', 'contexto_pesquisa_saida_link',
      'criancas_do_link', 'e_dependente_do_link', 'e_pedido_avaliacao_do_link',
      'e_vinculo_pesquisa_do_link', 'espaco_do_link',
      'pagina_responsavel', 'preferencia_pagina_responsavel',
      'registrar_avaliacao_geral', 'registrar_clique_google_avaliacao', 'resolver_link',
    ])

    const tabelasProprias = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid = c.relowner where r.rolname = 'app_publico'`,
    )
    expect(tabelasProprias.rows[0]?.total).toBe(0)

    const permissoes = await banco.db.execute<{
      esquema: string
      tabela: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
    }>(
      sql`
        select
          n.nspname as esquema,
          c.relname as tabela,
          pg_catalog.has_table_privilege('app_publico', c.oid, 'SELECT') as sel,
          pg_catalog.has_table_privilege('app_publico', c.oid, 'INSERT') as ins,
          pg_catalog.has_table_privilege('app_publico', c.oid, 'UPDATE') as upd,
          pg_catalog.has_table_privilege('app_publico', c.oid, 'DELETE') as del
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'auth', 'privado')
          and c.relkind in ('r', 'p')
        order by n.nspname, c.relname
      `,
    )
    expect(permissoes.rows.length).toBeGreaterThan(0)
    // DOC.2, RET.3 e REP.1: lê termos e versões e lê/insere aceites, respostas_saida e avaliacoes (sempre sob RLS); nada mais, e nunca UPDATE ou DELETE.
    const permitidas: Record<string, { sel: boolean; ins: boolean }> = {
      'public.termos': { sel: true, ins: false },
      'public.termo_versoes': { sel: true, ins: false },
      'public.aceites': { sel: true, ins: true },
      'public.respostas_saida': { sel: true, ins: true },
      'public.avaliacoes': { sel: true, ins: true },
    }
    for (const linha of permissoes.rows) {
      const esperado = permitidas[`${linha.esquema}.${linha.tabela}`] ?? { sel: false, ins: false }
      expect(linha).toMatchObject({ ...esperado, upd: false, del: false })
    }
  })

  it('CA4: com link do espaço A em app_publico, leitura direta em tabelas do espaço B (e de A) é recusada com 42501', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    for (const tabela of ['espacos', 'membros', 'organizacoes', 'pessoas', 'locais', 'eventos', 'tarefas', 'links_acesso']) {
      await esperarErroPg(
        () =>
          comTransacaoPublicaNoBanco(banco!.db, CENARIO_DEMO.publicoA, (tx) =>
            tx.execute(sql`select * from public.${sql.identifier(tabela)}`),
          ),
        '42501',
      )
    }

    // Não consegue UPDATE direto em links_acesso sob app_publico.
    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(banco!.db, CENARIO_DEMO.publicoA, (tx) =>
          tx.execute(sql`update public.links_acesso set ultimo_uso_em = now() where id = ${DEMO_IDS.linkA}::uuid`),
        ),
      '42501',
    )

    // Apenas app_publico executa privado.resolver_link(text).
    const resolvido = await comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) =>
      tx.execute<{ espaco_id: string; pessoa_id: string; finalidade: string; alvo_id: string | null }>(
        sql`select espaco_id, pessoa_id, finalidade, alvo_id from privado.resolver_link(${'a'.repeat(64)})`,
      ),
    )
    expect(resolvido.rows).toEqual([
      {
        espaco_id: DEMO_IDS.espacoA,
        pessoa_id: DEMO_IDS.pessoaA1,
        finalidade: 'teste',
        alvo_id: null,
      },
    ])

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.resolver_link(${'a'.repeat(64)})`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.resolver_link(${'a'.repeat(64)})`),
        ),
      '42501',
    )
  })

  it('CA4: motor de isolamento detecta vazamento se uma tabela futura conceder leitura sem RLS por espaço para app_publico', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Simula uma futura tabela acessível por app_publico com política vazando espaço B.
    await banco.db.execute(sql`grant select on table public.pessoas to app_publico`)
    await banco.db.execute(sql`
      create policy pessoas_publico_vazamento_teste on public.pessoas
      for select to app_publico
      using (true)
    `)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)
    expect(resultado.tabelasPublicoTestadas).toEqual(['aceites', 'avaliacoes', 'pessoas', 'respostas_saida', 'termo_versoes', 'termos'])
    expect(resultado.aprovado).toBe(false)
    expect(resultado.violacoes.some((v) => v.includes('app_publico com link do espaço A'))).toBe(true)
  })
})
