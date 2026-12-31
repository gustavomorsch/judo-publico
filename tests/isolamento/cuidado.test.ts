import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import {
  ajustarReceitaPacoteNoBanco,
  despacharReceitasNoBanco,
  execucoes,
  executarReceitaNoBanco,
  listarAprovacoesNoBanco,
  receitas,
} from '../../src/blocos/automacoes/index.ts'
import { eventos, gerarId, registrarEvento } from '../../src/blocos/nucleo/index.ts'
import { presencas } from '../../src/blocos/presenca/index.ts'
import { TIPO_EVENTO_AUSENCIA_REGISTRADA } from '../../src/lib/presencas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'
import { listarPendentesAgregados } from '../../src/pendentes/index.ts'
import { CHAVE_RECEITA_CUIDADO } from '../../src/receitas/cuidado.ts'
import { RECEITAS_PRODUCAO } from '../../src/receitas/index.ts'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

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

describe('RET.1: isolamento entre espaços (4 usuários) e permissões mínimas das funções SQL 0171', () => {
  let banco: BancoTeste

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 60_000)

  afterAll(async () => {
    await banco.fechar()
  })

  it('funções da 0171 têm SECURITY DEFINER, search_path vazio, EXECUTE só para app_sistema e não dão SELECT direto em tabelas sensíveis', async () => {
    const funcoesSistema = [
      'privado.vinculos_e_pausas_pessoa_sistema(uuid)',
      'privado.marcacoes_pessoa_sistema(uuid, uuid[])',
      'privado.contato_principal_pessoa_sistema(uuid)',
      'privado.descartar_cuidado_preparado_anterior_sistema(uuid, uuid)',
    ]

    for (const assinatura of funcoesSistema) {
      const privs = await banco.db.execute<{ papel: string; exec: boolean }>(sql`
        select
          p.papel,
          pg_catalog.has_function_privilege(p.papel, ${assinatura}, 'EXECUTE') as exec
        from (values ('app_auth'), ('app_publico'), ('app_sistema'), ('app_usuario')) as p(papel)
        order by p.papel
      `)
      expect(privs.rows, assinatura).toEqual([
        { papel: 'app_auth', exec: false },
        { papel: 'app_publico', exec: false },
        { papel: 'app_sistema', exec: true },
        { papel: 'app_usuario', exec: false },
      ])
    }

    const funcoesTitular = [
      'privado.previa_titular(uuid, text)',
      'privado.apagar_dados_titular_bloco(uuid, text, uuid)',
    ]
    for (const assinatura of funcoesTitular) {
      const privs = await banco.db.execute<{ papel: string; exec: boolean }>(sql`
        select
          p.papel,
          pg_catalog.has_function_privilege(p.papel, ${assinatura}, 'EXECUTE') as exec
        from (values ('app_auth'), ('app_publico'), ('app_sistema'), ('app_usuario')) as p(papel)
        order by p.papel
      `)
      expect(privs.rows, assinatura).toEqual([
        { papel: 'app_auth', exec: false },
        { papel: 'app_publico', exec: false },
        { papel: 'app_sistema', exec: false },
        { papel: 'app_usuario', exec: true },
      ])
    }

    const defs = await banco.db.execute<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(sql`
      select p.proname, p.prosecdef, p.proconfig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in (
          'vinculos_e_pausas_pessoa_sistema',
          'marcacoes_pessoa_sistema',
          'contato_principal_pessoa_sistema',
          'descartar_cuidado_preparado_anterior_sistema',
          'previa_titular',
          'apagar_dados_titular_bloco'
        )
      order by p.proname
    `)
    expect(defs.rows).toHaveLength(6)
    for (const fn of defs.rows) {
      expect(fn.prosecdef, fn.proname).toBe(true)
      expect(fn.proconfig, fn.proname).toContain('search_path=""')
    }

    // app_sistema continua sem SELECT direto em presencas, vinculos, pessoas e relacoes.
    const tabelasProtegidas = await banco.db.execute<{ tabela: string; sel: boolean }>(sql`
      select
        t.tabela,
        pg_catalog.has_table_privilege('app_sistema', 'public.' || t.tabela, 'SELECT') as sel
      from (values ('pessoas'), ('presencas'), ('relacoes'), ('vinculos')) as t(tabela)
      order by t.tabela
    `)
    expect(tabelasProtegidas.rows).toEqual([
      { tabela: 'pessoas', sel: false },
      { tabela: 'presencas', sel: false },
      { tabela: 'relacoes', sel: false },
      { tabela: 'vinculos', sel: false },
    ])

    // Nenhum outro papel pode chamar as funções de sistema da 0171 (42501).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select * from privado.contato_principal_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.descartar_cuidado_preparado_anterior_sistema(${DEMO_IDS.anaA}::uuid, ${gerarId()}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco.db, (tx) =>
          tx.execute(sql`select * from privado.vinculos_e_pausas_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) =>
          tx.execute(sql`select * from privado.marcacoes_pessoa_sistema(${DEMO_IDS.anaA}::uuid, array[${DEMO_IDS.aulaPassadaA}::uuid])`),
        ),
      '42501',
    )
  })

  it('funções da 0171 isolam por app.espaco_id: espaço B e sessão sem espaço recebem zero linhas de pessoa do espaço A', async () => {
    // Sem espaço ativo -> zero linhas.
    const semEspacoContato = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.contato_principal_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
    )
    expect(semEspacoContato.rows).toEqual([])

    const semEspacoVinculos = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.vinculos_e_pausas_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
    )
    expect(semEspacoVinculos.rows).toEqual([])

    const semEspacoMarcacoes = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`select * from privado.marcacoes_pessoa_sistema(${DEMO_IDS.filhoA2}::uuid, array[${DEMO_IDS.aulaFreqA8}::uuid])`),
    )
    expect(semEspacoMarcacoes.rows).toEqual([])

    const semEspacoDescarte = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute<{ total: number }>(sql`
        select privado.descartar_cuidado_preparado_anterior_sistema(${DEMO_IDS.anaA}::uuid, ${gerarId()}::uuid) as total
      `),
    )
    expect(semEspacoDescarte.rows).toEqual([{ total: 0 }])

    // No espaço B consultando dados do espaço A -> zero linhas.
    const espacoBContato = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute(sql`select * from privado.contato_principal_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
    )
    expect(espacoBContato.rows).toEqual([])

    const espacoBVinculos = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute(sql`select * from privado.vinculos_e_pausas_pessoa_sistema(${DEMO_IDS.anaA}::uuid)`),
    )
    expect(espacoBVinculos.rows).toEqual([])

    const espacoBMarcacoes = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute(sql`select * from privado.marcacoes_pessoa_sistema(${DEMO_IDS.filhoA2}::uuid, array[${DEMO_IDS.aulaFreqA8}::uuid])`),
    )
    expect(espacoBMarcacoes.rows).toEqual([])

    const espacoBDescarte = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      tx.execute<{ total: number }>(sql`
        select privado.descartar_cuidado_preparado_anterior_sistema(${DEMO_IDS.anaA}::uuid, ${gerarId()}::uuid) as total
      `),
    )
    expect(espacoBDescarte.rows).toEqual([{ total: 0 }])

    // No espaço A (controle positivo) -> retorna Ana com contato principal Carla e marcações de filhoA2.
    const espacoAContato = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ pessoa_id: string; contato_id: string }>(sql`
        select pessoa_id::text, contato_id::text
        from privado.contato_principal_pessoa_sistema(${DEMO_IDS.anaA}::uuid)
      `),
    )
    expect(espacoAContato.rows).toEqual([{ pessoa_id: DEMO_IDS.anaA, contato_id: DEMO_IDS.carlaA }])

    const espacoAMarcacoes = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute<{ compromisso_id: string; situacao: string | null }>(sql`
        select compromisso_id::text, situacao
        from privado.marcacoes_pessoa_sistema(${DEMO_IDS.filhoA2}::uuid, array[${DEMO_IDS.aulaFreqA8}::uuid])
      `),
    )
    expect(espacoAMarcacoes.rows).toHaveLength(1)
    expect(espacoAMarcacoes.rows[0]).toMatchObject({ compromisso_id: DEMO_IDS.aulaFreqA8 })
    expect(espacoAMarcacoes.rows[0]!.situacao).toBeTruthy()
  })

  it('quatro usuários: aprovação e pendentes de cuidado do espaço A nunca vazam para equipe A, dono B ou membro de ambos com B ativo', async () => {
    const blocos = [...PACOTE_ARTES_MARCIAIS.blocos]
    const agora = new Date()

    // Liga retencao.cuidado no espaço A (com 2 faltas) e registra falta de Ana (que já tem 4 faltas seguidas no seed).
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      ajustarReceitaPacoteNoBanco(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, CHAVE_RECEITA_CUIDADO, {
        ligada: true,
        modo: 'aprovacao',
        parametros: { faltasSeguidas: 2 },
      }),
    )
    await banco.db
      .update(receitas)
      .set({ ligadaEm: new Date(agora.getTime() - 60_000), cursorEm: null })
      .where(eq(receitas.espacoId, DEMO_IDS.espacoA))

    const presencaId = gerarId()
    await banco.db.insert(presencas).values({
      id: presencaId,
      espacoId: DEMO_IDS.espacoA,
      compromissoId: DEMO_IDS.aulaPassadaA,
      pessoaId: DEMO_IDS.anaA,
      situacao: 'falta',
      marcadoEm: agora,
    })
    const ev = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      registrarEvento(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, {
        tipo: TIPO_EVENTO_AUSENCIA_REGISTRADA,
        pessoaId: DEMO_IDS.anaA,
        alvoTipo: 'presenca',
        alvoId: presencaId,
        dados: { compromissoId: DEMO_IDS.aulaPassadaA, situacao: 'falta' },
      }),
    )
    await banco.db.update(eventos).set({ ocorridoEm: agora.toISOString() }).where(eq(eventos.id, ev.id))

    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const txPg = tx as unknown as TransacaoNodePg
      await despacharReceitasNoBanco(txPg, DEMO_IDS.espacoA, RECEITAS_PRODUCAO, agora)
      const agendadas = await txPg
        .select({ id: execucoes.id })
        .from(execucoes)
        .innerJoin(receitas, eq(receitas.id, execucoes.receitaId))
        .where(eq(receitas.chave, CHAVE_RECEITA_CUIDADO))
      for (const agendada of agendadas) {
        await executarReceitaNoBanco(txPg, DEMO_IDS.espacoA, agendada.id, RECEITAS_PRODUCAO, agora)
      }
    })

    // 1) Dono A vê a aprovação de cuidado de Ana.
    const aprovacoesDonoA = await comTransacaoLeituraNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      listarAprovacoesNoBanco(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, RECEITAS_PRODUCAO),
    )
    expect(aprovacoesDonoA.grupos.some((g) => g.chave === CHAVE_RECEITA_CUIDADO)).toBe(true)

    // 2) Equipe A recebe FORBIDDEN em aprovações.
    await expect(
      comTransacaoLeituraNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
        listarAprovacoesNoBanco(tx as unknown as TransacaoNodePg, CENARIO_DEMO.equipeA, RECEITAS_PRODUCAO),
      ),
    ).rejects.toThrow('FORBIDDEN')

    // 3) Dono B vê zero aprovações do espaço A.
    const aprovacoesDonoB = await comTransacaoLeituraNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      listarAprovacoesNoBanco(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoB, RECEITAS_PRODUCAO),
    )
    expect(aprovacoesDonoB.grupos).toEqual([])

    // 4) Membro dos dois espaços: com A ativo vê; com B ativo vê zero do espaço A.
    const membroA: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
    const membroB: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
    const aprovMembroA = await comTransacaoLeituraNoBanco(banco.db, membroA, (tx) =>
      listarAprovacoesNoBanco(tx as unknown as TransacaoNodePg, membroA, RECEITAS_PRODUCAO),
    )
    expect(aprovMembroA.grupos.some((g) => g.chave === CHAVE_RECEITA_CUIDADO)).toBe(true)

    const aprovMembroB = await comTransacaoLeituraNoBanco(banco.db, membroB, (tx) =>
      listarAprovacoesNoBanco(tx as unknown as TransacaoNodePg, membroB, RECEITAS_PRODUCAO),
    )
    expect(aprovMembroB.grupos).toEqual([])

    // Pendentes no espaço B sob membroB nunca expõem nomes ou respostas do espaço A.
    const pendentesB = await comTransacaoLeituraNoBanco(banco.db, membroB, (tx) =>
      listarPendentesAgregados({
        tx: tx as unknown as TransacaoNodePg,
        contexto: membroB,
        espaco: { id: DEMO_IDS.espacoB, blocosLigados: blocos },
        agora,
        pagina: 0,
        limite: 20,
      }),
    )
    expect(JSON.stringify(pendentesB.itens)).not.toContain('Carla')
    expect(JSON.stringify(pendentesB.itens)).not.toContain('Ana')
  })
})
