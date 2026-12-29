import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { compromissos, grupos } from '../../src/blocos/agenda'
import { mensagens, modelosMensagem } from '../../src/blocos/comunicacao'
import { assinaturas, cobrancaItens, cobrancas, ofertas, pausas, recebimentos, regrasPeriodo } from '../../src/blocos/dinheiro'
import {
  alertasOperacao,
  authUsers,
  avisosRecebidos,
  espacos,
  gerarId,
  membros,
  tarefas,
  TIPO_TAREFA_BATIMENTO,
} from '../../src/blocos/nucleo'
import { conexoes } from '../../src/blocos/integracoes'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
} from '../../src/servidor/transacao'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao'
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

describe('isolamento e privilégios mínimos de app_sistema (FUN.8)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('garante que app_sistema não tem BYPASSRLS, login ou posse de tabelas, e não tem nenhuma permissão em auth ou em outras tabelas de public', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const papel = await banco.db.execute<{ rolbypassrls: boolean; rolsuper: boolean; rolcanlogin: boolean }>(
      sql`select rolbypassrls, rolsuper, rolcanlogin from pg_catalog.pg_roles where rolname = 'app_sistema'`,
    )
    expect(papel.rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcanlogin: false }])

    const tabelasDonoSistema = await banco.db.execute<{ tablename: string }>(
      sql`select tablename from pg_catalog.pg_tables where tableowner = 'app_sistema'`,
    )
    expect(tabelasDonoSistema.rows).toEqual([])

    const permissoesAuth = await banco.db.execute<{
      tabela: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
    }>(
      sql`
        select
          c.relname as tabela,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'SELECT') as sel,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'INSERT') as ins,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'UPDATE') as upd,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'DELETE') as del
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'auth' and c.relkind in ('r', 'p')
      `,
    )
    expect(permissoesAuth.rows.length).toBeGreaterThan(0)
    for (const linha of permissoesAuth.rows) {
      expect(linha).toMatchObject({ sel: false, ins: false, upd: false, del: false })
    }

    const permissoesOutrasPublic = await banco.db.execute<{
      tabela: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
    }>(
      sql`
        select
          c.relname as tabela,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'SELECT') as sel,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'INSERT') as ins,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'UPDATE') as upd,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'DELETE') as del
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind in ('r', 'p')
          and c.relname not in ('conexoes', 'contas_pagar', 'contatos_recebidos', 'categorias', 'tarefas', 'eventos', 'espacos', 'grupos', 'compromissos', 'assinaturas', 'ofertas', 'cobrancas', 'cobranca_itens', 'recebimentos', 'regras_periodo', 'pausas', 'janelas_whatsapp', 'mensagens', 'modelos_mensagem', 'preferencias_envio', 'riscos', 'riscos_financeiros', 'receitas', 'execucoes', 'excecoes_local', 'feriados', 'feriados_ignorados')
      `,
    )
    expect(permissoesOutrasPublic.rows.map((r) => r.tabela).sort()).toEqual([
      'aceites',
      'acessos_suporte',
      'acordos',
      'alocacoes',
      'avaliacoes',
      'contratos_equipe',
      'criterios_nivel',
      'demo_marcacoes',
      'descontos',
      'eventos_espaco',
      'importacoes',
      'inscricoes',
      'lancamentos',
      'leituras_saude',
      'links_acesso',
      'listas_elegibilidade',
      'listas_elegibilidade_itens',
      'locais',
      'membros',
      'metas',
      'niveis',
      'observacoes',
      'oportunidades',
      'organizacoes',
      'pagamentos',
      'pedidos_avaliacao',
      'pedidos_titular',
      'pessoas',
      'precos_oferta',
      'presencas',
      'presencas_ligacoes',
      'progressoes',
      'relacoes',
      'respostas_saida',
      'segmentos',
      'termo_versoes',
      'termos',
      'toques_acao',
      'vinculos',
    ])
    for (const linha of permissoesOutrasPublic.rows) {
      expect(linha).toMatchObject({ sel: false, ins: false, upd: false, del: false })
    }

    // Privilégios mínimos de app_sistema em espacos, grupos, compromissos (AGD.4),
    // assinaturas (DIN.4), ofertas, cobrancas e cobranca_itens (DIN.7).
    const permissoesAgendaSistema = await banco.db.execute<{
      tabela: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(
      sql`
        select
          c.relname as tabela,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'SELECT') as sel,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'INSERT') as ins,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'UPDATE') as upd,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'DELETE') as del,
          pg_catalog.has_table_privilege('app_sistema', c.oid, 'TRUNCATE') as trunc
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('conexoes', 'contas_pagar', 'contatos_recebidos', 'assinaturas', 'categorias', 'cobranca_itens', 'cobrancas', 'compromissos', 'espacos', 'grupos', 'janelas_whatsapp', 'mensagens', 'modelos_mensagem', 'ofertas', 'pausas', 'preferencias_envio', 'recebimentos', 'regras_periodo', 'riscos', 'riscos_financeiros', 'receitas', 'execucoes', 'excecoes_local', 'feriados', 'feriados_ignorados')
        order by c.relname
      `,
    )
    expect(permissoesAgendaSistema.rows).toEqual([
      { tabela: 'assinaturas', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'categorias', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'cobranca_itens', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'cobrancas', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'compromissos', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'conexoes', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'contas_pagar', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'contatos_recebidos', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'espacos', sel: true, ins: false, upd: false, del: false, trunc: false },
      // Calendário (AGD.9): só leitura, para a rotina não criar compromisso em dia fechado.
      { tabela: 'excecoes_local', sel: true, ins: false, upd: false, del: false, trunc: false },
      // UPDATE só de algumas colunas em execucoes e receitas (AUT.2): conferido em receitas.test.ts.
      { tabela: 'execucoes', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'feriados', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'feriados_ignorados', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'grupos', sel: true, ins: false, upd: false, del: false, trunc: false },
      // Janela de 24 horas do WhatsApp (COM.4): vencida, sai da tabela.
      { tabela: 'janelas_whatsapp', sel: true, ins: true, upd: true, del: true, trunc: false },
      // UPDATE só do andamento das mensagens da API (COM.4): conferido abaixo.
      { tabela: 'mensagens', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'modelos_mensagem', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'ofertas', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'pausas', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'preferencias_envio', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'recebimentos', sel: true, ins: true, upd: false, del: false, trunc: false },
      { tabela: 'receitas', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'regras_periodo', sel: true, ins: false, upd: false, del: false, trunc: false },
      { tabela: 'riscos', sel: true, ins: true, upd: true, del: false, trunc: false },
      { tabela: 'riscos_financeiros', sel: true, ins: true, upd: true, del: false, trunc: false },
    ])

    // RLS de app_sistema em espacos e grupos: enxerga só o espaço ativo, e zero linhas sem espaço ativo.
    const espacosA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: espacos.id }).from(espacos),
    )
    expect(espacosA).toEqual([{ id: DEMO_IDS.espacoA }])
    const espacosSemContexto = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: espacos.id }).from(espacos),
    )
    expect(espacosSemContexto).toEqual([])

    const gruposA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: grupos.id, espacoId: grupos.espacoId }).from(grupos),
    )
    expect(gruposA.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: DEMO_IDS.grupoA, espacoId: DEMO_IDS.espacoA },
      { id: DEMO_IDS.grupoHojeSemEquipe, espacoId: DEMO_IDS.espacoA },
      { id: DEMO_IDS.grupoPaginaResponsavelTarde, espacoId: DEMO_IDS.espacoA },
      { id: DEMO_IDS.grupoPaginaResponsavelManha, espacoId: DEMO_IDS.espacoA },
    ])
    const gruposSemContexto = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: grupos.id }).from(grupos),
    )
    expect(gruposSemContexto).toEqual([])

    // app_sistema não pode apagar nem truncar compromissos nem assinaturas.
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(compromissos).where(eq(compromissos.espacoId, DEMO_IDS.espacoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table public.compromissos`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(assinaturas).where(eq(assinaturas.espacoId, DEMO_IDS.espacoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table public.assinaturas`),
        ),
      '42501',
    )
    const assinaturasSemContexto = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: assinaturas.id }).from(assinaturas),
    )
    expect(assinaturasSemContexto).toEqual([])

    // INT.3: app_sistema tem SELECT e INSERT em recebimentos (sob RLS por espaço), sem UPDATE/DELETE/TRUNCATE.
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(recebimentos).set({ valorCentavos: 1 }).where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA)),
        ),
      '42501',
    )
    const recebimentosSistemaA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: recebimentos.id, espacoId: recebimentos.espacoId }).from(recebimentos),
    )
    expect(recebimentosSistemaA.every((r) => r.espacoId === DEMO_IDS.espacoA)).toBe(true)
    expect(recebimentosSistemaA.length).toBeGreaterThan(0)
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(cobrancaItens).set({ descricao: 'Indevido' }).where(eq(cobrancaItens.id, DEMO_IDS.cobrancaItemPagaA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(ofertas).set({ nome: 'Indevido' }).where(eq(ofertas.id, DEMO_IDS.ofertaMensalSedeA)),
        ),
      '42501',
    )
    for (const tabela of ['ofertas', 'cobrancas', 'cobranca_itens', 'recebimentos', 'regras_periodo', 'pausas', 'conexoes', 'riscos', 'riscos_financeiros'] as const) {
      await esperarErroPg(
        () =>
          comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
            tx.execute(sql`delete from public.${sql.identifier(tabela)}`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
            tx.execute(sql`truncate table public.${sql.identifier(tabela)}`),
          ),
        '42501',
      )
      const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
        tx.execute(sql`select id from public.${sql.identifier(tabela)}`),
      )
      expect(semEspaco.rows, tabela).toEqual([])
    }
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(regrasPeriodo).set({ ativa: false }).where(eq(regrasPeriodo.id, DEMO_IDS.regraFeriasJulhoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(pausas).set({ ativa: false }).where(eq(pausas.id, DEMO_IDS.pausaA1)),
        ),
      '42501',
    )
    const cobrancasSistemaA = await comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: cobrancas.id, espacoId: cobrancas.espacoId }).from(cobrancas),
    )
    expect(cobrancasSistemaA.every((c) => c.espacoId === DEMO_IDS.espacoA)).toBe(true)
    expect(cobrancasSistemaA.length).toBeGreaterThan(0)
  })

  it('recusa com 42501 acesso de app_sistema a tabelas privadas, funções de usuário/auth e DELETE/TRUNCATE/DISABLE RLS em tarefas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.execute(sql`create table privado.interno_sistema (id uuid primary key)`)

    const tarefasAntes = await banco.db.select().from(tarefas)

    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.interno_sistema`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.e_membro(${DEMO_IDS.espacoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.meus_espacos()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.usuario_e_membro(${DEMO_IDS.donoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(tarefas).where(eq(tarefas.id, DEMO_IDS.tarefaA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table public.tarefas`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`alter table public.tarefas disable row level security`),
        ),
      '42501',
    )

    expect(await banco.db.select().from(tarefas)).toEqual(tarefasAntes)
  })

  it('recusa com 42501 escrita de app_usuario em tarefas, uso das funções do agendador por app_usuario e troca de espaco_id pelo gatilho', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const tarefasAntes = await banco.db.select().from(tarefas)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(tarefas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            tipo: TIPO_TAREFA_BATIMENTO,
            chaveIdempotencia: 'intruso',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.update(tarefas).set({ situacao: 'desistiu' }).where(eq(tarefas.id, DEMO_IDS.tarefaA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.listar_espacos_agendador()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.listar_espacos_agendador_com_blocos()`),
        ),
      '42501',
    )

    const configFuncao = await banco.db.execute<{ proconfig: string[] | null }>(sql`
      select p.proconfig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'listar_espacos_agendador_com_blocos'
    `)
    expect(configFuncao.rows[0]?.proconfig).toContain('search_path=""')
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.reservar_tarefas_pendentes(now(), 10)`),
        ),
      '42501',
    )

    // Gatilho impedir_troca_de_espaco bloqueia mesmo como dono da tabela.
    await esperarErroPg(
      () =>
        banco!.db
          .update(tarefas)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(tarefas.id, DEMO_IDS.tarefaA)),
      '42501',
    )

    expect(await banco.db.select().from(tarefas)).toEqual(tarefasAntes)
  })

  it('isola privado.avisos_recebidos por RLS para app_sistema e nega qualquer acesso a app_usuario (FUN.9)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Catálogo: app_usuario não tem privilégios em privado.avisos_recebidos; app_sistema só tem SELECT/INSERT/UPDATE.
    const privs = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(
      sql`
        select
          p.papel,
          pg_catalog.has_table_privilege(p.papel, 'privado.avisos_recebidos', 'SELECT') as sel,
          pg_catalog.has_table_privilege(p.papel, 'privado.avisos_recebidos', 'INSERT') as ins,
          pg_catalog.has_table_privilege(p.papel, 'privado.avisos_recebidos', 'UPDATE') as upd,
          pg_catalog.has_table_privilege(p.papel, 'privado.avisos_recebidos', 'DELETE') as del,
          pg_catalog.has_table_privilege(p.papel, 'privado.avisos_recebidos', 'TRUNCATE') as trunc
        from (values ('app_sistema'), ('app_usuario'), ('app_auth')) as p(papel)
        order by p.papel
      `,
    )
    expect(privs.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: true, ins: true, upd: true, del: false, trunc: false },
      { papel: 'app_usuario', sel: false, ins: false, upd: false, del: false, trunc: false },
    ])

    // Com app_sistema no espaço A: SELECT devolve apenas o aviso do espaço A, nunca o do espaço B.
    const avisosVisiveisA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: avisosRecebidos.id, espacoId: avisosRecebidos.espacoId }).from(avisosRecebidos),
    )
    expect(avisosVisiveisA).toEqual([{ id: DEMO_IDS.avisoA, espacoId: DEMO_IDS.espacoA }])

    // Sem espaço ativo na sessão, app_sistema não enxerga nenhuma linha de avisos_recebidos.
    const avisosSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: avisosRecebidos.id }).from(avisosRecebidos),
    )
    expect(avisosSemEspaco).toEqual([])

    // Com app_sistema no espaço A: INSERT com espaco_id do espaço B falha com 42501 (RLS WITH CHECK).
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(avisosRecebidos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            origem: 'teste',
            idExterno: 'cruzado-b-como-a',
            corpo: { tipo: 'teste' },
          }),
        ),
      '42501',
    )

    // UPDATE de app_sistema no espaço A sobre aviso de B não altera nada.
    const atualizados = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx
        .update(avisosRecebidos)
        .set({ corpo: null })
        .where(eq(avisosRecebidos.id, DEMO_IDS.avisoB))
        .returning({ id: avisosRecebidos.id }),
    )
    expect(atualizados).toEqual([])

    // DELETE e TRUNCATE em privado.avisos_recebidos dão 42501 para app_sistema.
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(avisosRecebidos).where(eq(avisosRecebidos.id, DEMO_IDS.avisoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table privado.avisos_recebidos`),
        ),
      '42501',
    )

    // Troca de espaco_id bloqueada pelo gatilho mesmo como dono.
    await esperarErroPg(
      () =>
        banco!.db
          .update(avisosRecebidos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(avisosRecebidos.id, DEMO_IDS.avisoA)),
      '42501',
    )

    // app_usuario recebe 42501 em avisos_recebidos e nas funções privado.espaco_existe / limpar_corpos_avisos_antigos.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.select().from(avisosRecebidos),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.espaco_existe(${DEMO_IDS.espacoA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.limpar_corpos_avisos_antigos(now())`),
        ),
      '42501',
    )
  })

  it('COM.3: só app_sistema acha o espaço pelo número, e ninguém lê nem grava direto em avisos_ignorados', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const numeroA = '100000000000001'
    const numeroB = '100000000000002'
    const conexao = (espacoId: string, numeroExternoId: string) => ({
      id: gerarId(),
      espacoId,
      tipo: 'whatsapp' as const,
      provedor: 'meta',
      credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
      contaExternaId: '200000000000001',
      numeroExternoId,
      numeroExibicao: '+55 11 90000-0001',
    })
    const conexaoA = conexao(DEMO_IDS.espacoA, numeroA)
    const conexaoB = conexao(DEMO_IDS.espacoB, numeroB)
    await banco.db.insert(conexoes).values([conexaoA, conexaoB])

    // Dois espaços com o mesmo número ativo: o índice recusa. Inativo não conta.
    await esperarErroPg(
      () => banco!.db.update(conexoes).set({ numeroExternoId: numeroA }).where(eq(conexoes.id, conexaoB.id)),
      '23505',
    )

    const privs = await banco.db.execute(sql`
      select p.papel,
        pg_catalog.has_table_privilege(p.papel, 'privado.avisos_ignorados', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') as tabela,
        pg_catalog.has_function_privilege(p.papel, 'privado.espacos_dos_numeros_whatsapp(text[])', 'EXECUTE') as busca,
        pg_catalog.has_function_privilege(p.papel, 'privado.registrar_avisos_ignorados(text, jsonb, timestamptz)', 'EXECUTE') as registro,
        pg_catalog.has_column_privilege(p.papel, 'public.conexoes', 'teste_resumo', 'SELECT') as resumo,
        pg_catalog.has_column_privilege(p.papel, 'public.conexoes', 'teste_situacao', 'UPDATE') as teste,
        pg_catalog.has_column_privilege(p.papel, 'public.conexoes', 'numero_externo_id', 'UPDATE') as numero
      from (values ('app_auth'), ('app_publico'), ('app_sistema'), ('app_usuario')) as p(papel)
      order by p.papel
    `)
    const nada = { tabela: false, busca: false, registro: false, resumo: false, teste: false, numero: false }
    expect(privs.rows).toEqual([
      { papel: 'app_auth', ...nada },
      { papel: 'app_publico', ...nada },
      { papel: 'app_sistema', ...nada, busca: true, registro: true, resumo: true, teste: true },
      { papel: 'app_usuario', ...nada, teste: true, numero: true },
    ])

    // A função só responde pelos números perguntados e só devolve o par número e espaço.
    const achados = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.espacos_dos_numeros_whatsapp(array[${numeroA}, '100000000000009'])`),
    )
    expect(achados.rows).toEqual([{ numero_externo_id: numeroA, espaco_id: DEMO_IDS.espacoA }])
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.membroAmbosAtivoA]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.espacos_dos_numeros_whatsapp(array[${numeroB}])`),
          ),
        '42501',
      )
    }

    // No espaço A, app_sistema atualiza o teste de A, não alcança B e não troca número nem situação.
    const marcarTeste = (id: string) =>
      comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
        tx
          .update(conexoes)
          .set({ testeEm: new Date(), testeSituacao: 'aceita' })
          .where(eq(conexoes.id, id))
          .returning({ id: conexoes.id }),
      )
    expect(await marcarTeste(conexaoA.id)).toEqual([{ id: conexaoA.id }])
    expect(await marcarTeste(conexaoB.id)).toEqual([])
    for (const mudanca of [{ numeroExternoId: numeroB }, { situacao: 'inativa' as const }]) {
      await esperarErroPg(
        () =>
          comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
            tx.update(conexoes).set(mudanca).where(eq(conexoes.id, conexaoA.id)),
          ),
        '42501',
      )
    }
  })

  it('restringe privado.alertas_operacao e reserva apenas a app_sistema (sem DELETE/TRUNCATE) e nega acesso a app_usuario e app_auth (FUN.11)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const privs = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(
      sql`
        select
          p.papel,
          pg_catalog.has_table_privilege(p.papel, 'privado.alertas_operacao', 'SELECT') as sel,
          pg_catalog.has_table_privilege(p.papel, 'privado.alertas_operacao', 'INSERT') as ins,
          pg_catalog.has_table_privilege(p.papel, 'privado.alertas_operacao', 'UPDATE') as upd,
          pg_catalog.has_table_privilege(p.papel, 'privado.alertas_operacao', 'DELETE') as del,
          pg_catalog.has_table_privilege(p.papel, 'privado.alertas_operacao', 'TRUNCATE') as trunc
        from (values ('app_sistema'), ('app_usuario'), ('app_auth')) as p(papel)
        order by p.papel
      `,
    )
    expect(privs.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: true, ins: true, upd: true, del: false, trunc: false },
      { papel: 'app_usuario', sel: false, ins: false, upd: false, del: false, trunc: false },
    ])

    const alertaId = gerarId()
    await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.insert(alertasOperacao).values({
        id: alertaId,
        contaId: 'conta-teste-permissoes',
        medida: 'cloudflare_workers_requisicoes_dia',
        diaUtc: '2026-11-22',
        chaveIdempotencia: 'operacao:cloudflare_workers_requisicoes_dia:conta-teste-permissoes:2026-11-22',
        percentual: 71,
        valorMedido: 71000,
        limiteReferencia: 100000,
      }),
    )

    // app_sistema não pode DELETE nem TRUNCATE em alertas_operacao.
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.delete(alertasOperacao).where(eq(alertasOperacao.id, alertaId)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`truncate table privado.alertas_operacao`),
        ),
      '42501',
    )

    // app_usuario recebe 42501 em privado.alertas_operacao e na função de reserva.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.select().from(alertasOperacao),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.reservar_alertas_operacao_pendentes(now(), 5)`),
        ),
      '42501',
    )
  })

  it('mantém privado.operadores_rahz fechado a todos os papéis do app e restringe as funções da NUC.5 a app_usuario (NUC.5)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const privsTabela = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(sql`
      select
        p.papel,
        pg_catalog.has_table_privilege(p.papel, 'privado.operadores_rahz', 'SELECT') as sel,
        pg_catalog.has_table_privilege(p.papel, 'privado.operadores_rahz', 'INSERT') as ins,
        pg_catalog.has_table_privilege(p.papel, 'privado.operadores_rahz', 'UPDATE') as upd,
        pg_catalog.has_table_privilege(p.papel, 'privado.operadores_rahz', 'DELETE') as del,
        pg_catalog.has_table_privilege(p.papel, 'privado.operadores_rahz', 'TRUNCATE') as trunc
      from (values ('app_usuario'), ('app_auth'), ('app_sistema'), ('app_publico')) as p(papel)
      order by p.papel
    `)
    expect(privsTabela.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_publico', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_usuario', sel: false, ins: false, upd: false, del: false, trunc: false },
    ])

    // Nenhum papel do app consegue ler privado.operadores_rahz diretamente (42501).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
          tx.execute(sql`select * from privado.operadores_rahz`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.operadores_rahz`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.operadores_rahz`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.operadores_rahz`),
        ),
      '42501',
    )

    // Funções novas com SECURITY DEFINER + search_path="", EXECUTE apenas para app_usuario.
    const metaFuncoes = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in ('e_operador_rahz', 'listar_espacos_operador', 'criar_espaco')
      order by p.proname
    `)
    expect(metaFuncoes.rows).toHaveLength(3)
    for (const fn of metaFuncoes.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_usuario).toBe(true)
      expect(fn.exec_auth).toBe(false)
      expect(fn.exec_sistema).toBe(false)
      expect(fn.exec_publico).toBe(false)
    }

    // app_sistema, app_publico e app_auth recebem 42501 ao tentar executar as funções novas.
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.e_operador_rahz()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.e_operador_rahz()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.listar_espacos_operador()`),
        ),
      '42501',
    )
  })

  it('restringe privado.locais_dos_vinculos(uuid[]) a app_sistema com search_path vazio e isolamento por app.espaco_id (DIN.11)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const meta = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname = 'locais_dos_vinculos'
    `)
    expect(meta.rows).toHaveLength(1)
    expect(meta.rows[0]).toMatchObject({
      nome: 'locais_dos_vinculos',
      secdef: true,
      exec_usuario: false,
      exec_auth: false,
      exec_sistema: true,
      exec_publico: false,
    })
    expect(meta.rows[0]?.proconfig).toContain('search_path=""')

    // app_sistema no espaço A recebe apenas vínculos de A, mesmo pedindo vínculo de B junto.
    const resultadoA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ vinculo_id: string; local_id: string }>(sql`
        select vinculo_id::text as vinculo_id, local_id::text as local_id
        from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid, ${DEMO_IDS.vinculoB1}::uuid])
      `),
    )
    expect(resultadoA.rows).toEqual([
      { vinculo_id: DEMO_IDS.vinculoA1, local_id: DEMO_IDS.localColegioX },
    ])

    // Sem app.espaco_id na sessão, devolve zero linhas.
    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute<{ vinculo_id: string; local_id: string }>(sql`
        select vinculo_id::text as vinculo_id, local_id::text as local_id
        from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid])
      `),
    )
    expect(semEspaco.rows).toEqual([])

    // app_usuario (dono ou equipe), app_auth e app_publico recebem 42501.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid])`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.execute(sql`select * from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid])`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid])`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.locais_dos_vinculos(array[${DEMO_IDS.vinculoA1}::uuid])`),
        ),
      '42501',
    )
  })

  it('restringe app_sistema em mensagens (SELECT/INSERT), modelos_mensagem (SELECT) e funções estreitas de pessoas/vínculos por app.espaco_id (DIN.15)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // RLS de app_sistema em public.mensagens: enxerga somente o espaço ativo, zero linhas sem espaço,
    // insere apenas no espaço ativo (42501 cruzado) e recebe 42501 em UPDATE/DELETE/TRUNCATE.
    const mensagensA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: mensagens.id, espacoId: mensagens.espacoId }).from(mensagens),
    )
    expect(mensagensA.length).toBeGreaterThan(0)
    expect(mensagensA.every((m) => m.espacoId === DEMO_IDS.espacoA)).toBe(true)

    const mensagensSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: mensagens.id }).from(mensagens),
    )
    expect(mensagensSemEspaco).toEqual([])

    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(mensagens).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            pessoaId: DEMO_IDS.pessoaB1,
            telefone: '+5511999990002',
            modeloChave: 'lembrete_antes',
            textoFinal: 'Tentativa cruzada',
            origemBloco: 'dinheiro',
            origemId: null,
            canal: 'whatsapp_assistido',
            situacao: 'preparada',
            chaveIdempotencia: 'dinheiro.lembrete_antes:cruzado',
          }),
        ),
      '42501',
    )

    // COM.4: a mensagem do envio assistido continua fora do alcance dele, e nenhuma coluna além do andamento muda.
    const assistidas = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx
        .update(mensagens)
        .set({ situacao: 'enviada', enviadaEm: new Date() })
        .where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1))
        .returning({ id: mensagens.id }),
    )
    expect(assistidas).toEqual([])
    expect(await comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) => tx.update(mensagens).set({ canal: 'api' }).where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1)).returning({ id: mensagens.id }))).toEqual([])
    for (const proibido of [{ textoFinal: 'Outro texto' }, { telefone: '+5521900000001' }]) {
      await esperarErroPg(
        () =>
          comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
            tx.update(mensagens).set(proibido).where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1)),
          ),
        '42501',
      )
    }
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(mensagens).where(eq(mensagens.id, DEMO_IDS.mensagemPreparadaA1)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table public.mensagens`),
        ),
      '42501',
    )

    // RLS de app_sistema em public.modelos_mensagem: SELECT apenas do espaço ativo, zero sem espaço,
    // 42501 em INSERT/UPDATE/DELETE/TRUNCATE.
    const modelosA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.select({ id: modelosMensagem.id, espacoId: modelosMensagem.espacoId }).from(modelosMensagem),
    )
    expect(modelosA).toEqual([{ id: DEMO_IDS.modeloLembreteDepoisA, espacoId: DEMO_IDS.espacoA }])

    const modelosSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.select({ id: modelosMensagem.id }).from(modelosMensagem),
    )
    expect(modelosSemEspaco).toEqual([])

    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(modelosMensagem).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            chave: 'boas_vindas',
            titulo: 'Indevido',
            texto: 'Indevido',
            categoriaMeta: 'utilidade',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(modelosMensagem).set({ texto: 'Indevido' }).where(eq(modelosMensagem.id, DEMO_IDS.modeloLembreteDepoisA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(modelosMensagem).where(eq(modelosMensagem.id, DEMO_IDS.modeloLembreteDepoisA)),
        ),
      '42501',
    )

    // Funções estreitas privado.contatos_pessoas_sistema e privado.pessoas_dos_vinculos_sistema:
    // SECURITY DEFINER com search_path="", EXECUTE exclusivo de app_sistema, isoladas por app.espaco_id.
    const metaFuncoes = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in ('contatos_pessoas_sistema', 'pessoas_dos_vinculos_sistema')
      order by p.proname
    `)
    expect(metaFuncoes.rows).toHaveLength(2)
    for (const fn of metaFuncoes.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_usuario).toBe(false)
      expect(fn.exec_auth).toBe(false)
      expect(fn.exec_sistema).toBe(true)
      expect(fn.exec_publico).toBe(false)
    }

    const contatosA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ id: string; nome: string; telefone: string | null }>(sql`
        select id::text as id, nome, telefone
        from privado.contatos_pessoas_sistema(array[${DEMO_IDS.carlaA}::uuid, ${DEMO_IDS.pessoaB1}::uuid])
      `),
    )
    expect(contatosA.rows).toEqual([
      { id: DEMO_IDS.carlaA, nome: 'Carla Souza', telefone: '+5521999990020' },
    ])

    const contatosSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.contatos_pessoas_sistema(array[${DEMO_IDS.carlaA}::uuid])`),
    )
    expect(contatosSemEspaco.rows).toEqual([])

    const vinculosA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ vinculo_id: string; pessoa_id: string; pessoa_nome: string }>(sql`
        select vinculo_id::text as vinculo_id, pessoa_id::text as pessoa_id, pessoa_nome
        from privado.pessoas_dos_vinculos_sistema(array[${DEMO_IDS.vinculoA3}::uuid, ${DEMO_IDS.vinculoB1}::uuid])
      `),
    )
    expect(vinculosA.rows).toEqual([
      { vinculo_id: DEMO_IDS.vinculoA3, pessoa_id: DEMO_IDS.anaA, pessoa_nome: 'Ana Souza' },
    ])

    const vinculosSemEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.pessoas_dos_vinculos_sistema(array[${DEMO_IDS.vinculoA3}::uuid])`),
    )
    expect(vinculosSemEspaco.rows).toEqual([])

    // app_usuario (dono ou equipe), app_auth e app_publico recebem 42501 nas funções estreitas.
    for (const chamada of [
      sql`select * from privado.contatos_pessoas_sistema(array[${DEMO_IDS.carlaA}::uuid])`,
      sql`select * from privado.pessoas_dos_vinculos_sistema(array[${DEMO_IDS.vinculoA3}::uuid])`,
    ]) {
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(chamada)),
        '42501',
      )
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) => tx.execute(chamada)),
        '42501',
      )
      await esperarErroPg(
        () => comBancoAuthNoBanco(banco!.db, (tx) => tx.execute(chamada)),
        '42501',
      )
      await esperarErroPg(
        () => comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) => tx.execute(chamada)),
        '42501',
      )
    }
  })

  it('restringe funções de automacoes (AUT.1) com SECURITY DEFINER, search_path="" e privilégios mínimos por papel', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Funções de operador da Rahz: EXECUTE apenas para app_usuario.
    const metaOperador = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in (
          'listar_espacos_rotinas_operador',
          'resumo_tarefas_operador',
          'listar_tarefas_falhas_operador',
          'reenfileirar_tarefa_operador'
        )
      order by p.proname
    `)
    expect(metaOperador.rows).toHaveLength(4)
    for (const fn of metaOperador.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_usuario).toBe(true)
      expect(fn.exec_auth).toBe(false)
      expect(fn.exec_sistema).toBe(false)
      expect(fn.exec_publico).toBe(false)
    }

    // Funções de sistema (AUT.1): EXECUTE apenas para app_sistema.
    const metaSistema = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in (
          'listar_tarefas_desistiram_sistema',
          'reservar_alertas_operacao_por_medida',
          'reservar_alertas_operacao_pendentes'
        )
      order by p.proname
    `)
    expect(metaSistema.rows).toHaveLength(3)
    for (const fn of metaSistema.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_usuario).toBe(false)
      expect(fn.exec_auth).toBe(false)
      expect(fn.exec_sistema).toBe(true)
      expect(fn.exec_publico).toBe(false)
    }

    // Cria usuário membro dos dois espaços (A e B) que não está em privado.operadores_rahz.
    const membroAmbosNaoOperadorId = gerarId()
    await banco.db.insert(authUsers).values({
      id: membroAmbosNaoOperadorId,
      name: 'Membro Ambos Sem Operador',
      email: 'membro-ambos-nao-operador@demo.example',
      emailVerified: true,
    })
    await banco.db.insert(membros).values([
      {
        espacoId: DEMO_IDS.espacoA,
        usuarioId: membroAmbosNaoOperadorId,
        nome: 'Membro Ambos Sem Operador',
        papel: 'rahz',
      },
      {
        espacoId: DEMO_IDS.espacoB,
        usuarioId: membroAmbosNaoOperadorId,
        nome: 'Membro Ambos Sem Operador',
        papel: 'rahz',
      },
    ])

    const [tarefaAntes] = await banco.db
      .select({
        situacao: tarefas.situacao,
        tentativas: tarefas.tentativas,
        ultimoErro: tarefas.ultimoErro,
      })
      .from(tarefas)
      .where(eq(tarefas.id, DEMO_IDS.tarefaDesistiuA))
    expect(tarefaAntes).toEqual({
      situacao: 'desistiu',
      tentativas: 4,
      ultimoErro: 'CONEXAO_BANCO_ERRO',
    })

    // Dono A, equipe A, dono B e membro dos dois espaços (não operador) recebem 42501 nas funções de operador e de sistema.
    const contextosNaoOperadores = [
      CENARIO_DEMO.donoA,
      CENARIO_DEMO.equipeA,
      CENARIO_DEMO.donoB,
      { usuarioId: membroAmbosNaoOperadorId, espacoId: DEMO_IDS.espacoA, papel: 'rahz' as const },
      { usuarioId: membroAmbosNaoOperadorId, espacoId: DEMO_IDS.espacoB, papel: 'rahz' as const },
    ]
    for (const contexto of contextosNaoOperadores) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.listar_espacos_rotinas_operador()`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.resumo_tarefas_operador(now())`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.listar_tarefas_falhas_operador(10)`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(
              sql`select * from privado.reenfileirar_tarefa_operador(${DEMO_IDS.tarefaDesistiuA}::uuid, ${gerarId()}::uuid, now())`,
            ),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.listar_tarefas_desistiram_sistema(10)`),
          ),
        '42501',
      )
    }

    // A tarefa não mudou de situação após todas as tentativas não autorizadas de reenvio.
    const [tarefaDepois] = await banco.db
      .select({
        situacao: tarefas.situacao,
        tentativas: tarefas.tentativas,
        ultimoErro: tarefas.ultimoErro,
      })
      .from(tarefas)
      .where(eq(tarefas.id, DEMO_IDS.tarefaDesistiuA))
    expect(tarefaDepois).toEqual(tarefaAntes)

    // app_sistema, app_auth e app_publico recebem 42501 nas funções de operador.
    await esperarErroPg(
      () =>
        comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.listar_espacos_rotinas_operador()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.listar_tarefas_desistiram_sistema(10)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.listar_tarefas_desistiram_sistema(10)`),
        ),
      '42501',
    )
  })

  it('restringe privado.ex_clientes_campanha_avaliacao_sistema a app_sistema com search_path vazio e isolamento por app.espaco_id (REP.4)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Confere metadados da função SECURITY DEFINER: search_path vazio e EXECUTE exclusivo de app_sistema.
    const meta = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname = 'ex_clientes_campanha_avaliacao_sistema'
    `)
    expect(meta.rows).toHaveLength(1)
    expect(meta.rows[0]).toMatchObject({
      nome: 'ex_clientes_campanha_avaliacao_sistema',
      secdef: true,
      exec_usuario: false,
      exec_auth: false,
      exec_sistema: true,
      exec_publico: false,
    })
    expect(meta.rows[0]?.proconfig).toContain('search_path=""')

    // app_usuario (dono, equipe, membro dos dois espaços), app_auth e app_publico recebem 42501.
    for (const contexto of [
      CENARIO_DEMO.donoA,
      CENARIO_DEMO.equipeA,
      CENARIO_DEMO.donoB,
      CENARIO_DEMO.membroAmbosAtivoA,
    ]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`),
          ),
        '42501',
      )
    }
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select * from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`),
        ),
      '42501',
    )

    // Insere um ex-cliente no espaço A e outro no espaço B para provar isolamento por app.espaco_id.
    const exA = gerarId()
    const exB = gerarId()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone)
      values
        (${exA}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Ex Espaco A', '+5521999980001'),
        (${exB}::uuid, ${DEMO_IDS.espacoB}::uuid, 'Ex Espaco B', '+5511999980002')
    `)
    await banco.db.execute(sql`
      insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
      values
        (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${exA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-01-01', '2026-11-10', 'horario'),
        (${gerarId()}::uuid, ${DEMO_IDS.espacoB}::uuid, ${exB}::uuid, ${DEMO_IDS.grupoB}::uuid, ${DEMO_IDS.localB}::uuid, '2026-01-01', '2026-11-12', 'horario')
    `)

    // Sem espaço ativo na sessão, app_sistema recebe zero linhas.
    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute<{ destinatario_id: string }>(
        sql`select destinatario_id::text as destinatario_id from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      ),
    )
    expect(semEspaco.rows).toEqual([])

    // Com espaço A ativo, app_sistema enxerga só os ex-clientes de A (exA e exAlunoA do seed), nunca os de B.
    const visiveisA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ destinatario_id: string }>(
        sql`select destinatario_id::text as destinatario_id from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      ),
    )
    expect(visiveisA.rows.map((r) => r.destinatario_id)).toEqual([exA, DEMO_IDS.exAlunoA])

    // Com espaço B ativo, app_sistema enxerga só os ex-clientes de B (exB e exAlunoB do seed), nunca os de A.
    const visiveisB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute<{ destinatario_id: string }>(
        sql`select destinatario_id::text as destinatario_id from privado.ex_clientes_campanha_avaliacao_sistema('2026-12-28'::date, 15)`,
      ),
    )
    expect(visiveisB.rows.map((r) => r.destinatario_id)).toEqual([exB, DEMO_IDS.exAlunoB])
  })

  it('ATD.1: restringe privado.reconhecer_pessoas_por_telefone_sistema a app_sistema e isola contatos_recebidos por espaço e papel', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const meta = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_usuario: boolean
      exec_auth: boolean
      exec_sistema: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname = 'reconhecer_pessoas_por_telefone_sistema'
    `)
    expect(meta.rows).toHaveLength(1)
    expect(meta.rows[0]).toMatchObject({
      nome: 'reconhecer_pessoas_por_telefone_sistema',
      secdef: true,
      exec_usuario: false,
      exec_auth: false,
      exec_sistema: true,
      exec_publico: false,
    })
    expect(meta.rows[0]?.proconfig).toContain('search_path=""')

    const momento = '2026-12-26T15:00:00.000Z'
    for (const contexto of [
      CENARIO_DEMO.donoA,
      CENARIO_DEMO.equipeA,
      CENARIO_DEMO.donoB,
      CENARIO_DEMO.membroAmbosAtivoA,
    ]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from privado.reconhecer_pessoas_por_telefone_sistema('+5521999990020', ${momento}::timestamptz)`),
          ),
        '42501',
      )
    }

    // Sem espaço ativo, app_sistema recebe zero linhas.
    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.reconhecer_pessoas_por_telefone_sistema('+5521999990020', ${momento}::timestamptz)`),
    )
    expect(semEspaco.rows).toEqual([])

    // No espaço A reconhece Clara (+5521999990010); no espaço B, o mesmo telefone devolve zero linhas.
    const emA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ pessoa_id: string }>(
        sql`select pessoa_id::text as pessoa_id from privado.reconhecer_pessoas_por_telefone_sistema('+5521999990010', ${momento}::timestamptz)`,
      ),
    )
    expect(emA.rows).toEqual([{ pessoa_id: DEMO_IDS.maeA }])

    const emB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute(sql`select * from privado.reconhecer_pessoas_por_telefone_sistema('+5521999990010', ${momento}::timestamptz)`),
    )
    expect(emB.rows).toEqual([])

    // app_usuario (dono, equipe, rahz) nunca pode gravar nem apagar contatos_recebidos.
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoA]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`
              insert into public.contatos_recebidos (
                id, espaco_id, canal, telefone, pessoa_id, tipo_reconhecido, recebido_em, ultima_mensagem_em, situacao
              ) values (
                ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'whatsapp', '+5521999990999', null, 'desconhecido', now(), now(), 'pendente'
              )
            `),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`delete from public.contatos_recebidos where id = ${DEMO_IDS.contatoRecebidoDesconhecidoA}::uuid`),
          ),
        '42501',
      )
    }

    // app_sistema não pode DELETE nem TRUNCATE em contatos_recebidos.
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`delete from public.contatos_recebidos where id = ${DEMO_IDS.contatoRecebidoDesconhecidoA}::uuid`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`truncate table public.contatos_recebidos`),
        ),
      '42501',
    )
  })
})
