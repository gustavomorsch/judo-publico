import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { demoMarcacoes, espacos, gerarId, linksAcesso, membros } from '../../src/blocos/nucleo'
import { compromissos, grupos, locais } from '../../src/blocos/agenda'
import { acordos, assinaturas, cobrancaItens, cobrancas, descontos, ofertas, pausas, precosOferta, recebimentos, regrasPeriodo } from '../../src/blocos/dinheiro'
import { metas, toquesAcao } from '../../src/blocos/gestao'
import { avaliacoes, pedidosAvaliacao } from '../../src/blocos/reputacao'
import { conexoes } from '../../src/blocos/integracoes'
import { organizacoes, pessoas, relacoes, vinculos } from '../../src/blocos/pessoas'
import { extrairCodigoErroBanco } from '../../src/servidor/banco'
import { comTransacaoNoBanco } from '../../src/servidor/transacao'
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

describe('isolamento entre espaços por RLS de sessão (FUN.3)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('isola leitura e escrita em todas as tabelas do public para os quatro usuários e nos dois espaços ativos do membro compartilhado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)

    expect(resultado.tabelasTestadas).toEqual([
      'aceites',
      'acessos_suporte',
      'acordos',
      'alocacoes',
      'assinaturas',
      'avaliacoes',
      'categorias',
      'cobranca_itens',
      'cobrancas',
      'compromissos',
      'conexoes',
      'contas_pagar',
      'contatos_recebidos',
      'contratos_equipe',
      'criterios_nivel',
      'demo_marcacoes',
      'descontos',
      'espacos',
      'eventos',
      'eventos_espaco',
      'excecoes_local',
      'execucoes',
      'feriados_ignorados',
      'grupos',
      'importacoes',
      'inscricoes',
      'janelas_whatsapp',
      'lancamentos',
      'leituras_saude',
      'links_acesso',
      'listas_elegibilidade',
      'listas_elegibilidade_itens',
      'locais',
      'membros',
      'mensagens',
      'metas',
      'modelos_mensagem',
      'niveis',
      'observacoes',
      'ofertas',
      'oportunidades',
      'organizacoes',
      'pagamentos',
      'pausas',
      'pedidos_avaliacao',
      'pedidos_titular',
      'pessoas',
      'precos_oferta',
      'preferencias_envio',
      'presencas',
      'presencas_ligacoes',
      'progressoes',
      'recebimentos',
      'receitas',
      'regras_periodo',
      'relacoes',
      'respostas_saida',
      'riscos',
      'riscos_financeiros',
      'segmentos',
      'tarefas',
      'termo_versoes',
      'termos',
      'toques_acao',
      'vinculos',
    ])
    expect(resultado.tabelasGravaveisTestadas).toEqual([
      'acordos',
      'alocacoes',
      'assinaturas',
      'categorias',
      'cobranca_itens',
      'cobrancas',
      'compromissos',
      'conexoes',
      'contas_pagar',
      'contratos_equipe',
      'criterios_nivel',
      'demo_marcacoes',
      'descontos',
      'eventos',
      'eventos_espaco',
      'excecoes_local',
      'feriados_ignorados',
      'grupos',
      'importacoes',
      'inscricoes',
      'lancamentos',
      'leituras_saude',
      'links_acesso',
      'listas_elegibilidade',
      'listas_elegibilidade_itens',
      'locais',
      'mensagens',
      'metas',
      'modelos_mensagem',
      'niveis',
      'observacoes',
      'ofertas',
      'oportunidades',
      'organizacoes',
      'pagamentos',
      'pausas',
      'pedidos_avaliacao',
      'pedidos_titular',
      'pessoas',
      'precos_oferta',
      'preferencias_envio',
      'presencas',
      'presencas_ligacoes',
      'progressoes',
      'recebimentos',
      'receitas',
      'regras_periodo',
      'relacoes',
      'segmentos',
      'termo_versoes',
      'termos',
      'toques_acao',
      'vinculos',
    ])
    expect(resultado.tabelasSistemaTestadas).toEqual([
      'assinaturas',
      'categorias',
      'cobranca_itens',
      'cobrancas',
      'compromissos',
      'conexoes',
      'contas_pagar',
      'contatos_recebidos',
      'eventos',
      'excecoes_local',
      'execucoes',
      'feriados_ignorados',
      'grupos',
      'janelas_whatsapp',
      'mensagens',
      'modelos_mensagem',
      'ofertas',
      'pausas',
      'preferencias_envio',
      'recebimentos',
      'receitas',
      'regras_periodo',
      'riscos',
      'riscos_financeiros',
      'tarefas',
    ])
    expect(resultado.tabelasSistemaGravaveisTestadas).toEqual([
      'assinaturas',
      'categorias',
      'cobranca_itens',
      'cobrancas',
      'compromissos',
      'contas_pagar',
      'contatos_recebidos',
      'eventos',
      'execucoes',
      'janelas_whatsapp',
      'mensagens',
      'preferencias_envio',
      'recebimentos',
      'riscos',
      'riscos_financeiros',
      'tarefas',
    ])
    // DOC.2, RET.3 e REP.1: link público lê termos/versões, lê e grava aceites, respostas_saida e avaliacoes, sempre presos ao espaço do link.
    expect(resultado.tabelasPublicoTestadas).toEqual(['aceites', 'avaliacoes', 'respostas_saida', 'termo_versoes', 'termos'])
    expect(resultado.tabelasPublicoGravaveisTestadas).toEqual(['aceites', 'avaliacoes', 'respostas_saida'])
    expect(resultado.violacoes).toEqual([])
    expect(resultado.aprovado).toBe(true)
  })

  it('devolve zero linhas fora de comTransacao quando app_usuario consulta sem app.usuario_id', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const leitura = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      const listaEspacos = await tx.select().from(espacos)
      const listaMembros = await tx.select().from(membros)
      const eMembroSemSessao = await tx.execute<{ ok: boolean }>(
        sql`select privado.e_membro(${DEMO_IDS.espacoA}::uuid) as ok`,
      )
      await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', '', true)`)
      const eMembroVazio = await tx.execute<{ ok: boolean }>(
        sql`select privado.e_membro(${DEMO_IDS.espacoA}::uuid) as ok`,
      )
      return {
        espacos: listaEspacos.length,
        membros: listaMembros.length,
        semSessao: eMembroSemSessao.rows[0]?.ok,
        vazio: eMembroVazio.rows[0]?.ok,
      }
    })

    expect(leitura).toEqual({
      espacos: 0,
      membros: 0,
      semSessao: false,
      vazio: false,
    })
  })

  it('garante que app_usuario não tem BYPASSRLS, não é dono das tabelas e não lê tabelas do schema privado', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`create table privado.segredo_teste (id uuid primary key, valor text not null)`)
    await banco.db.execute(sql`insert into privado.segredo_teste (id, valor) values (${gerarId()}::uuid, 'interno')`)

    const papel = await banco.db.execute<{ rolbypassrls: boolean; rolsuper: boolean; rolcanlogin: boolean }>(
      sql`select rolbypassrls, rolsuper, rolcanlogin from pg_catalog.pg_roles where rolname = 'app_usuario'`,
    )
    expect(papel.rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcanlogin: false }])

    const donos = await banco.db.execute<{ tablename: string; tableowner: string }>(
      sql`select tablename, tableowner from pg_catalog.pg_tables where schemaname = 'public' and tablename in ('aceites', 'acessos_suporte', 'acordos', 'assinaturas', 'avaliacoes', 'categorias', 'conexoes', 'contas_pagar', 'contatos_recebidos', 'pagamentos', 'lancamentos', 'cobranca_itens', 'cobrancas', 'compromissos', 'contratos_equipe', 'criterios_nivel', 'demo_marcacoes', 'descontos', 'espacos', 'eventos', 'eventos_espaco', 'excecoes_local', 'execucoes', 'feriados', 'feriados_ignorados', 'grupos', 'importacoes', 'inscricoes', 'links_acesso', 'listas_elegibilidade', 'listas_elegibilidade_itens', 'locais', 'membros', 'mensagens', 'metas', 'modelos_mensagem', 'niveis', 'ofertas', 'oportunidades', 'organizacoes', 'pausas', 'pedidos_avaliacao', 'pessoas', 'precos_oferta', 'preferencias_envio', 'presencas', 'presencas_ligacoes', 'progressoes', 'receitas', 'recebimentos', 'regras_periodo', 'relacoes', 'respostas_saida', 'riscos', 'riscos_financeiros', 'segmentos', 'tarefas', 'termo_versoes', 'termos', 'toques_acao', 'vinculos')`,
    )
    expect(donos.rows).toHaveLength(61)
    for (const linha of donos.rows) {
      expect(linha.tableowner).not.toBe('app_usuario')
      expect(linha.tableowner).not.toBe('app_sistema')
      expect(linha.tableowner).not.toBe('app_publico')
    }

    await esperarErroPg(
      () =>
        banco!.db.transaction(async (tx) => {
          await tx.execute(sql`set local role app_usuario`)
          await tx.execute(sql`select * from privado.segredo_teste`)
        }),
      '42501',
    )
  })

  it('recusa com 42501 tentativa de app_usuario desligar RLS ou gravar em espacos e membros, mantendo dados intactos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const espacosAntes = await banco.db.select().from(espacos)
    const membrosAntes = await banco.db.select().from(membros)

    // Desligar RLS em espacos e membros.
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.espacos disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.membros disable row level security`)),
      '42501',
    )

    // Escrita, atualização, exclusão e truncate em espacos.
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.insert(espacos).values({ id: gerarId(), nome: 'Intruso' })),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(espacos).set({ nome: 'Alterado' }).where(eq(espacos.id, DEMO_IDS.espacoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(espacos).where(eq(espacos.id, DEMO_IDS.espacoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.espacos`)),
      '42501',
    )

    // Escrita, atualização, exclusão e truncate em membros.
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.insert(membros).values({
        espacoId: DEMO_IDS.espacoA,
        usuarioId: gerarId(),
        nome: 'Intruso',
        papel: 'dono',
      })),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(membros).set({ nome: 'Alterado' }).where(eq(membros.espacoId, DEMO_IDS.espacoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(membros).where(eq(membros.espacoId, DEMO_IDS.espacoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.membros`)),
      '42501',
    )

    expect(await banco.db.select().from(espacos)).toEqual(espacosAntes)
    expect(await banco.db.select().from(membros)).toEqual(membrosAntes)
  })

  it('impede troca de espaco_id em membros por gatilho e recusa papel fora da lista permitida', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const membrosAntes = await banco.db.select().from(membros)

    await esperarErroPg(
      () =>
        banco!.db
          .update(membros)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(membros.usuarioId, DEMO_IDS.donoA)),
      '42501',
    )

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.membros (espaco_id, usuario_id, nome, papel)
          values (${DEMO_IDS.espacoA}::uuid, ${gerarId()}::uuid, 'Papel Invalido', 'admin')
        `),
      '23514',
    )

    expect(await banco.db.select().from(membros)).toEqual(membrosAntes)
  })

  it('recusa com 42501 DELETE, TRUNCATE e DISABLE RLS de app_usuario em organizacoes e pessoas, mantendo dados intactos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const orgsAntes = await banco.db.select().from(organizacoes)
    const pessoasAntes = await banco.db.select().from(pessoas)

    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.organizacoes disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.pessoas disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(organizacoes).where(eq(organizacoes.id, DEMO_IDS.organizacaoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.organizacoes`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(pessoas).where(eq(pessoas.id, DEMO_IDS.pessoaA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.pessoas`)),
      '42501',
    )

    expect(await banco.db.select().from(organizacoes)).toEqual(orgsAntes)
    expect(await banco.db.select().from(pessoas)).toEqual(pessoasAntes)

    const marcacoesAntes = await banco.db.select().from(demoMarcacoes)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.demo_marcacoes disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(demoMarcacoes).where(eq(demoMarcacoes.id, DEMO_IDS.demoMarcacaoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.demo_marcacoes`)),
      '42501',
    )
    expect(await banco.db.select().from(demoMarcacoes)).toEqual(marcacoesAntes)

    const locaisAntes = await banco.db.select().from(locais)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.locais disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(locais).where(eq(locais.id, DEMO_IDS.localA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.locais`)),
      '42501',
    )
    expect(await banco.db.select().from(locais)).toEqual(locaisAntes)

    const linksAntes = await banco.db.select().from(linksAcesso)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.links_acesso disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(linksAcesso).where(eq(linksAcesso.id, DEMO_IDS.linkA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.links_acesso`)),
      '42501',
    )
    expect(await banco.db.select().from(linksAcesso)).toEqual(linksAntes)

    const gruposAntes = await banco.db.select().from(grupos)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.grupos disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(grupos).where(eq(grupos.id, DEMO_IDS.grupoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.grupos`)),
      '42501',
    )
    expect(await banco.db.select().from(grupos)).toEqual(gruposAntes)

    const compromissosAntes = await banco.db.select().from(compromissos)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.compromissos disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.compromissos`)),
      '42501',
    )
    expect(await banco.db.select().from(compromissos)).toEqual(compromissosAntes)

    const relacoesAntes = await banco.db.select().from(relacoes)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.relacoes disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(relacoes).where(eq(relacoes.id, DEMO_IDS.relacaoA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.relacoes`)),
      '42501',
    )
    expect(await banco.db.select().from(relacoes)).toEqual(relacoesAntes)

    const vinculosAntes = await banco.db.select().from(vinculos)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.vinculos disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(vinculos).where(eq(vinculos.id, DEMO_IDS.vinculoA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.vinculos`)),
      '42501',
    )
    expect(await banco.db.select().from(vinculos)).toEqual(vinculosAntes)

    const ofertasAntes = await banco.db.select().from(ofertas)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.ofertas disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(ofertas).where(eq(ofertas.id, DEMO_IDS.ofertaMensalSedeA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.ofertas`)),
      '42501',
    )
    expect(await banco.db.select().from(ofertas)).toEqual(ofertasAntes)

    const precosAntes = await banco.db.select().from(precosOferta)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.precos_oferta disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(precosOferta).where(eq(precosOferta.id, DEMO_IDS.precoMensalSedeA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.precos_oferta`)),
      '42501',
    )
    expect(await banco.db.select().from(precosOferta)).toEqual(precosAntes)

    const descontosAntes = await banco.db.select().from(descontos)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.descontos disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(descontos).where(eq(descontos.id, DEMO_IDS.descontoIrmaoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.descontos`)),
      '42501',
    )
    expect(await banco.db.select().from(descontos)).toEqual(descontosAntes)

    const assinaturasAntes = await banco.db.select().from(assinaturas)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.assinaturas disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(assinaturas).where(eq(assinaturas.id, DEMO_IDS.assinaturaA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.assinaturas`)),
      '42501',
    )
    expect(await banco.db.select().from(assinaturas)).toEqual(assinaturasAntes)

    const cobrancasAntes = await banco.db.select().from(cobrancas)
    const itensAntes = await banco.db.select().from(cobrancaItens)
    const recebimentosAntes = await banco.db.select().from(recebimentos)
    const acordosAntes = await banco.db.select().from(acordos)
    const regrasAntes = await banco.db.select().from(regrasPeriodo)
    const pausasAntes = await banco.db.select().from(pausas)
    for (const tabela of ['cobrancas', 'cobranca_itens', 'recebimentos', 'acordos', 'regras_periodo', 'pausas'] as const) {
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.${sql.identifier(tabela)} disable row level security`)),
        '42501',
      )
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.${sql.identifier(tabela)}`)),
        '42501',
      )
    }
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(regrasPeriodo).where(eq(regrasPeriodo.id, DEMO_IDS.regraFeriasJulhoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(pausas).where(eq(pausas.id, DEMO_IDS.pausaA1))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(cobrancas).where(eq(cobrancas.id, DEMO_IDS.cobrancaPagaA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(cobrancaItens).where(eq(cobrancaItens.id, DEMO_IDS.cobrancaItemPagaA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(cobrancaItens).set({ descricao: 'Alterada' }).where(eq(cobrancaItens.id, DEMO_IDS.cobrancaItemPagaA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(recebimentos).where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(recebimentos).set({ valorCentavos: 1 }).where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(acordos).where(eq(acordos.id, DEMO_IDS.acordoNovaDataA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(acordos).set({ tipo: 'desconto' }).where(eq(acordos.id, DEMO_IDS.acordoNovaDataA))),
      '42501',
    )
    expect(await banco.db.select().from(cobrancas)).toEqual(cobrancasAntes)
    expect(await banco.db.select().from(cobrancaItens)).toEqual(itensAntes)
    expect(await banco.db.select().from(recebimentos)).toEqual(recebimentosAntes)
    expect(await banco.db.select().from(acordos)).toEqual(acordosAntes)
    expect(await banco.db.select().from(regrasPeriodo)).toEqual(regrasAntes)
    expect(await banco.db.select().from(pausas)).toEqual(pausasAntes)

    const conexoesAntes = await banco.db.select().from(conexoes)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.conexoes disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(conexoes).where(eq(conexoes.id, DEMO_IDS.conexaoPagamentoFalsoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.conexoes`)),
      '42501',
    )
    // Grant por coluna: app_usuario nunca pode ler credencial_cifrada (nem dono nem rahz).
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`select credencial_cifrada from public.conexoes`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) => tx.execute(sql`select credencial_cifrada from public.conexoes`)),
      '42501',
    )
    expect(await banco.db.select().from(conexoes)).toEqual(conexoesAntes)

    const metasAntes = await banco.db.select().from(metas)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.metas disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(metas).where(eq(metas.id, DEMO_IDS.metaAbaixoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.metas`)),
      '42501',
    )
    expect(await banco.db.select().from(metas)).toEqual(metasAntes)

    const toquesAntes = await banco.db.select().from(toquesAcao)
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.toques_acao disable row level security`)),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.update(toquesAcao).set({ indicadorId: 'dinheiro.recebido' }).where(eq(toquesAcao.id, DEMO_IDS.toqueAcaoAtrasoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(toquesAcao).where(eq(toquesAcao.id, DEMO_IDS.toqueAcaoAtrasoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.toques_acao`)),
      '42501',
    )
    expect(await banco.db.select().from(toquesAcao)).toEqual(toquesAntes)

    const pedidosAvaliacaoAntes = await banco.db.select().from(pedidosAvaliacao)
    const avaliacoesAntes = await banco.db.select().from(avaliacoes)
    for (const tabela of ['pedidos_avaliacao', 'avaliacoes'] as const) {
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`alter table public.${sql.identifier(tabela)} disable row level security`)),
        '42501',
      )
      await esperarErroPg(
        () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.${sql.identifier(tabela)}`)),
        '42501',
      )
    }
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(pedidosAvaliacao).where(eq(pedidosAvaliacao.id, DEMO_IDS.pedidoAvaliacaoA))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.delete(avaliacoes).where(eq(avaliacoes.id, DEMO_IDS.avaliacaoPessoalA))),
      '42501',
    )
    expect(await banco.db.select().from(pedidosAvaliacao)).toEqual(pedidosAvaliacaoAntes)
    expect(await banco.db.select().from(avaliacoes)).toEqual(avaliacoesAntes)
  })
})
