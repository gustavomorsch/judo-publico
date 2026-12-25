import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { eventos, registrarEvento, gerarId } from '../../src/blocos/nucleo/index.ts'
import { categorias, contasPagar, pagamentos, acordos, assinaturas, cobrancaItens, cobrancas, descontos, ofertas, precosOferta, recebimentos } from '../../src/blocos/dinheiro/index.ts'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type ContextoSessao,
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

describe('isolamento e acesso a dinheiro por privado.pode_ver_dinheiro() (DIN.1)', () => {
  let banco: BancoTeste

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  }, 30_000)

  afterAll(async () => {
    await banco?.fechar()
  })

  it('define privado.pode_ver_dinheiro() como STABLE, sem SECURITY DEFINER, search_path vazio e EXECUTE só para app_usuario', async () => {
    const meta = await banco.db.execute<{
      provolatile: string
      prosecdef: boolean
      proconfig: string[] | null
      usuario: boolean
      auth: boolean
      sistema: boolean
      publico: boolean
      publico_geral: boolean
    }>(sql`
      select
        p.provolatile,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as publico,
        exists (
          select 1 from pg_catalog.aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as publico_geral
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'pode_ver_dinheiro'
    `)

    expect(meta.rows).toEqual([
      {
        provolatile: 's',
        prosecdef: false,
        proconfig: ['search_path=""'],
        usuario: true,
        auth: false,
        sistema: false,
        publico: false,
        publico_geral: false,
      },
    ])

    await esperarErroPg(
      () => comBancoAuthNoBanco(banco.db, (tx) => tx.execute(sql`select privado.pode_ver_dinheiro()`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`select privado.pode_ver_dinheiro()`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(banco.db, CENARIO_DEMO.publicoA, (tx) =>
          tx.execute(sql`select privado.pode_ver_dinheiro()`),
        ),
      '42501',
    )
  })

  it('usa apenas privado.pode_ver_dinheiro() nas políticas de RLS de app_usuario em ofertas, precos_oferta, descontos, assinaturas, cobrancas, cobranca_itens, recebimentos e acordos, sem chamar papel_atual() direto', async () => {
    const politicas = await banco.db.execute<{
      tablename: string
      policyname: string
      roles: string[]
      cmd: string
      qual: string | null
      with_check: string | null
    }>(sql`
      select tablename, policyname, roles::text[] as roles, cmd, qual, with_check
      from pg_catalog.pg_policies
      where schemaname = 'public'
        and tablename in ('ofertas', 'precos_oferta', 'descontos', 'assinaturas', 'cobrancas', 'cobranca_itens', 'recebimentos', 'acordos')
      order by tablename, policyname
    `)

    const deUsuario = politicas.rows.filter((p) => p.roles.includes('app_usuario'))
    const deSistema = politicas.rows.filter((p) => p.roles.includes('app_sistema'))
    expect(deUsuario).toHaveLength(22)
    expect(deSistema).toHaveLength(12)
    for (const politica of deUsuario) {
      const expressoes = [politica.qual, politica.with_check].filter((v): v is string => v !== null)
      expect(expressoes.length).toBeGreaterThan(0)
      for (const expr of expressoes) {
        expect(expr).toContain('pode_ver_dinheiro()')
        expect(expr).not.toContain('papel_atual()')
      }
    }
    const tabelasSistemaEsperadas = new Set(['assinaturas', 'ofertas', 'cobrancas', 'cobranca_itens', 'recebimentos', 'acordos'])
    for (const politica of deSistema) {
      expect(tabelasSistemaEsperadas.has(politica.tablename)).toBe(true)
      const expressoes = [politica.qual, politica.with_check].filter((v): v is string => v !== null)
      expect(expressoes.length).toBeGreaterThan(0)
      for (const expr of expressoes) {
        expect(expr).toContain('app.espaco_id')
      }
    }
  })

  it('CA4: avalia privado.pode_ver_dinheiro() com os quatro usuários, suporte vigente e rejeita app.papel forjado', async () => {
    async function avaliar(usuarioId: string | null, espacoId: string | null) {
      return banco.db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_usuario`)
        if (usuarioId !== null) {
          await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', ${usuarioId}, true)`)
        }
        if (espacoId !== null) {
          await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${espacoId}, true)`)
        }
        // Forja app.papel para provar que a função não confia em variável de sessão do cliente.
        await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
        const res = await tx.execute<{ pode: boolean }>(sql`select privado.pode_ver_dinheiro() as pode`)
        return res.rows[0]?.pode
      })
    }

    expect(await avaliar(DEMO_IDS.donoA, DEMO_IDS.espacoA)).toBe(true)
    expect(await avaliar(DEMO_IDS.equipeA, DEMO_IDS.espacoA)).toBe(false)
    expect(await avaliar(DEMO_IDS.donoB, DEMO_IDS.espacoB)).toBe(true)
    expect(await avaliar(DEMO_IDS.membroAmbos, DEMO_IDS.espacoA)).toBe(true)
    expect(await avaliar(DEMO_IDS.membroAmbos, DEMO_IDS.espacoB)).toBe(true)
    // Espaço alheio ou sessão ausente.
    expect(await avaliar(DEMO_IDS.donoA, DEMO_IDS.espacoB)).toBe(false)
    expect(await avaliar(null, DEMO_IDS.espacoA)).toBe(false)
    expect(await avaliar(DEMO_IDS.donoA, null)).toBe(false)
    expect(await avaliar('invalido', DEMO_IDS.espacoA)).toBe(false)

    // Membro dos dois espaços com papel dono em A e equipe em B muda o resultado ao trocar o espaço ativo.
    try {
      await banco.db.execute(sql`
        update public.membros set papel = 'dono'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoA}::uuid
      `)
      await banco.db.execute(sql`
        update public.membros set papel = 'equipe'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
      expect(await avaliar(DEMO_IDS.membroAmbos, DEMO_IDS.espacoA)).toBe(true)
      expect(await avaliar(DEMO_IDS.membroAmbos, DEMO_IDS.espacoB)).toBe(false)
    } finally {
      await banco.db.execute(sql`
        update public.membros set papel = 'rahz'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid
          and espaco_id in (${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.espacoB}::uuid)
      `)
    }
  })

  it('CA4 e DIN.6 CA5: equipe recebe zero linhas em todas as tabelas de dinheiro e falha com 42501 em escrita direta', async () => {
    const leituraEquipe = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, async (tx) => {
      await tx.execute(sql`select pg_catalog.set_config('app.papel', 'dono', true)`)
      const listaOfertas = await tx.select({ id: ofertas.id }).from(ofertas)
      const listaPrecos = await tx.select({ id: precosOferta.id }).from(precosOferta)
      const listaDescontos = await tx.select({ id: descontos.id }).from(descontos)
      const listaAssinaturas = await tx.select({ id: assinaturas.id }).from(assinaturas)
      const listaCobrancas = await tx.select({ id: cobrancas.id }).from(cobrancas)
      const listaItens = await tx.select({ id: cobrancaItens.id }).from(cobrancaItens)
      const listaRecebimentos = await tx.select({ id: recebimentos.id }).from(recebimentos)
      const listaAcordos = await tx.select({ id: acordos.id }).from(acordos)
      return {
        ofertas: listaOfertas.length,
        precos: listaPrecos.length,
        descontos: listaDescontos.length,
        assinaturas: listaAssinaturas.length,
        cobrancas: listaCobrancas.length,
        cobrancaItens: listaItens.length,
        recebimentos: listaRecebimentos.length,
        acordos: listaAcordos.length,
      }
    })
    expect(leituraEquipe).toEqual({
      ofertas: 0,
      precos: 0,
      descontos: 0,
      assinaturas: 0,
      cobrancas: 0,
      cobrancaItens: 0,
      recebimentos: 0,
      acordos: 0,
    })

    // INSERT como equipe falha com 42501 por RLS.
    const contextoEquipeForjado: ContextoSessao = {
      usuarioId: DEMO_IDS.equipeA,
      espacoId: DEMO_IDS.espacoA,
      papel: 'dono',
    }
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(ofertas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            nome: 'Oferta indevida',
            tipo: 'avulsa',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(precosOferta).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            ofertaId: DEMO_IDS.ofertaMensalSedeA,
            valorCentavos: 9900,
            valeDesde: '2030-01-01',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(descontos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            nome: 'Desconto indevido',
            tipo: 'percentual',
            valor: 1000,
            motivo: 'bolsa',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(assinaturas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            vinculoId: DEMO_IDS.vinculoA4,
            ofertaId: DEMO_IDS.ofertaMensalSedeA,
            descontoId: null,
            valorCombinadoCentavos: 18000,
            pagadorId: DEMO_IDS.carlaA,
            recebedor: 'espaco',
            organizacaoRecebedoraId: null,
            diaVencimento: 10,
            creditosSaldo: null,
            inicioEm: '2026-12-01',
            fimEm: null,
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(cobrancas).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pagadorId: DEMO_IDS.carlaA,
            vencimento: '2026-12-10',
            valorTotalCentavos: 18000,
            situacao: 'aberta',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(cobrancaItens).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: DEMO_IDS.cobrancaAtrasoA,
            assinaturaId: null,
            descricao: 'Item indevido',
            competencia: '2026-12-01',
            valorCentavos: 1000,
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(recebimentos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: DEMO_IDS.cobrancaAtrasoA,
            valorCentavos: 1000,
            taxaCentavos: 0,
            forma: 'pix',
            origem: 'manual',
            registradoPor: DEMO_IDS.equipeA,
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, contextoEquipeForjado, (tx) =>
          tx.insert(acordos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId: DEMO_IDS.cobrancaAtrasoA,
            pagadorId: DEMO_IDS.carlaA,
            tipo: 'nova_data',
            detalhes: { vencimentoOriginal: '2026-12-01', vencimentoNovo: '2026-12-20' },
            criadoPor: DEMO_IDS.equipeA,
          }),
        ),
      '42501',
    )

    // UPDATE como equipe afeta 0 linhas.
    const atualizados = await comTransacaoNoBanco(banco.db, contextoEquipeForjado, async (tx) => {
      const a = await tx
        .update(ofertas)
        .set({ nome: 'Tentativa equipe' })
        .where(eq(ofertas.id, DEMO_IDS.ofertaMensalSedeA))
        .returning({ id: ofertas.id })
      const b = await tx
        .update(precosOferta)
        .set({ valorCentavos: 100 })
        .where(eq(precosOferta.id, DEMO_IDS.precoMensalSedeA1))
        .returning({ id: precosOferta.id })
      const c = await tx
        .update(descontos)
        .set({ ativo: false })
        .where(eq(descontos.id, DEMO_IDS.descontoIrmaoA))
        .returning({ id: descontos.id })
      const d = await tx
        .update(assinaturas)
        .set({ diaVencimento: 15 })
        .where(eq(assinaturas.id, DEMO_IDS.assinaturaA1))
        .returning({ id: assinaturas.id })
      const e = await tx
        .update(cobrancas)
        .set({ situacao: 'paga' })
        .where(eq(cobrancas.id, DEMO_IDS.cobrancaAtrasoA))
        .returning({ id: cobrancas.id })
      return { ofertas: a.length, precos: b.length, descontos: c.length, assinaturas: d.length, cobrancas: e.length }
    })
    expect(atualizados).toEqual({ ofertas: 0, precos: 0, descontos: 0, assinaturas: 0, cobrancas: 0 })
  })

  it('DIN.2: isola descontos pelos quatro usuários e restringe privilégios ao mínimo necessário', async () => {
    const privs = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(sql`
      select
        p.papel,
        pg_catalog.has_table_privilege(p.papel, 'public.descontos', 'SELECT') as sel,
        pg_catalog.has_table_privilege(p.papel, 'public.descontos', 'INSERT') as ins,
        pg_catalog.has_table_privilege(p.papel, 'public.descontos', 'UPDATE') as upd,
        pg_catalog.has_table_privilege(p.papel, 'public.descontos', 'DELETE') as del,
        pg_catalog.has_table_privilege(p.papel, 'public.descontos', 'TRUNCATE') as trunc
      from (values ('app_usuario'), ('app_auth'), ('app_sistema'), ('app_publico')) as p(papel)
      order by p.papel
    `)
    expect(privs.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_publico', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_usuario', sel: true, ins: true, upd: true, del: false, trunc: false },
    ])

    const visivelDonoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.select({ id: descontos.id, espacoId: descontos.espacoId }).from(descontos),
    )
    expect(visivelDonoA).toEqual([{ id: DEMO_IDS.descontoIrmaoA, espacoId: DEMO_IDS.espacoA }])

    const visivelEquipeA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select({ id: descontos.id }).from(descontos),
    )
    expect(visivelEquipeA).toEqual([])

    const visivelDonoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.select({ id: descontos.id, espacoId: descontos.espacoId }).from(descontos),
    )
    expect(visivelDonoB).toEqual([{ id: DEMO_IDS.descontoFilialB, espacoId: DEMO_IDS.espacoB }])

    const visivelAmbosA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select({ id: descontos.id, espacoId: descontos.espacoId }).from(descontos),
    )
    expect(visivelAmbosA).toEqual([{ id: DEMO_IDS.descontoIrmaoA, espacoId: DEMO_IDS.espacoA }])

    const visivelAmbosB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx.select({ id: descontos.id, espacoId: descontos.espacoId }).from(descontos),
    )
    expect(visivelAmbosB).toEqual([{ id: DEMO_IDS.descontoFilialB, espacoId: DEMO_IDS.espacoB }])

    // Prova que descontos depende de privado.pode_ver_dinheiro() na RLS: membro dos dois com papel equipe em B recebe zero linhas.
    try {
      await banco.db.execute(sql`
        update public.membros set papel = 'equipe'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
      const visivelComoEquipeEmB = await comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'dono' },
        (tx) => tx.select({ id: descontos.id }).from(descontos),
      )
      expect(visivelComoEquipeEmB).toEqual([])
    } finally {
      await banco.db.execute(sql`
        update public.membros set papel = 'rahz'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
    }
  })

  it('DIN.4: isola assinaturas pelos quatro usuários, prova dependência de pode_ver_dinheiro() e restringe privilégios de cada papel', async () => {
    const privs = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(sql`
      select
        p.papel,
        pg_catalog.has_table_privilege(p.papel, 'public.assinaturas', 'SELECT') as sel,
        pg_catalog.has_table_privilege(p.papel, 'public.assinaturas', 'INSERT') as ins,
        pg_catalog.has_table_privilege(p.papel, 'public.assinaturas', 'UPDATE') as upd,
        pg_catalog.has_table_privilege(p.papel, 'public.assinaturas', 'DELETE') as del,
        pg_catalog.has_table_privilege(p.papel, 'public.assinaturas', 'TRUNCATE') as trunc
      from (values ('app_usuario'), ('app_auth'), ('app_sistema'), ('app_publico')) as p(papel)
      order by p.papel
    `)
    expect(privs.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_publico', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: true, ins: true, upd: true, del: false, trunc: false },
      { papel: 'app_usuario', sel: true, ins: true, upd: true, del: false, trunc: false },
    ])

    const visivelDonoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.select({ id: assinaturas.id, espacoId: assinaturas.espacoId }).from(assinaturas),
    )
    expect(visivelDonoA.map((a) => a.id).sort()).toEqual([
      DEMO_IDS.assinaturaA1,
      DEMO_IDS.assinaturaA2,
      DEMO_IDS.assinaturaA3,
    ])
    expect(visivelDonoA.every((a) => a.espacoId === DEMO_IDS.espacoA)).toBe(true)

    const visivelEquipeA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select({ id: assinaturas.id }).from(assinaturas),
    )
    expect(visivelEquipeA).toEqual([])

    const visivelDonoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.select({ id: assinaturas.id, espacoId: assinaturas.espacoId }).from(assinaturas),
    )
    expect(visivelDonoB).toEqual([{ id: DEMO_IDS.assinaturaB1, espacoId: DEMO_IDS.espacoB }])

    const visivelAmbosA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select({ id: assinaturas.id, espacoId: assinaturas.espacoId }).from(assinaturas),
    )
    expect(visivelAmbosA.map((a) => a.id).sort()).toEqual([
      DEMO_IDS.assinaturaA1,
      DEMO_IDS.assinaturaA2,
      DEMO_IDS.assinaturaA3,
    ])

    const visivelAmbosB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx.select({ id: assinaturas.id, espacoId: assinaturas.espacoId }).from(assinaturas),
    )
    expect(visivelAmbosB).toEqual([{ id: DEMO_IDS.assinaturaB1, espacoId: DEMO_IDS.espacoB }])

    // Prova que assinaturas depende de privado.pode_ver_dinheiro() na RLS: membro dos dois rebaixado a equipe em B recebe zero linhas.
    try {
      await banco.db.execute(sql`
        update public.membros set papel = 'equipe'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
      const visivelComoEquipeEmB = await comTransacaoNoBanco(
        banco.db,
        { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'dono' },
        (tx) => tx.select({ id: assinaturas.id }).from(assinaturas),
      )
      expect(visivelComoEquipeEmB).toEqual([])
    } finally {
      await banco.db.execute(sql`
        update public.membros set papel = 'rahz'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
    }
  })

  it('impede troca de espaco_id por gatilho em ofertas, precos_oferta, descontos e assinaturas mesmo como dono do banco', async () => {
    await esperarErroPg(
      () =>
        banco.db
          .update(ofertas)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(ofertas.id, DEMO_IDS.ofertaMensalSedeA)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(precosOferta)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(precosOferta.id, DEMO_IDS.precoMensalSedeA1)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(descontos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(descontos.id, DEMO_IDS.descontoIrmaoA)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(assinaturas)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(assinaturas.id, DEMO_IDS.assinaturaA1)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(cobrancas)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(cobrancas.id, DEMO_IDS.cobrancaPagaA)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(cobrancaItens)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(cobrancaItens.id, DEMO_IDS.cobrancaItemPagaA)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(recebimentos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA)),
      '42501',
    )
  })

  it('DIN.6 (CA5) e DIN.7: isola cobrancas, cobranca_itens e recebimentos pelos quatro usuários, prova dependência de pode_ver_dinheiro() e restringe privilégios de cada papel', async () => {
    for (const [tabela, updUsuario, privSistema] of [
      ['cobrancas', true, { sel: true, ins: true, upd: true }],
      ['cobranca_itens', false, { sel: true, ins: true, upd: false }],
      ['recebimentos', false, { sel: true, ins: true, upd: false }],
    ] as const) {
      const privs = await banco.db.execute<{
        papel: string
        sel: boolean
        ins: boolean
        upd: boolean
        del: boolean
        trunc: boolean
      }>(sql`
        select
          p.papel,
          pg_catalog.has_table_privilege(p.papel, ${`public.${tabela}`}, 'SELECT') as sel,
          pg_catalog.has_table_privilege(p.papel, ${`public.${tabela}`}, 'INSERT') as ins,
          pg_catalog.has_table_privilege(p.papel, ${`public.${tabela}`}, 'UPDATE') as upd,
          pg_catalog.has_table_privilege(p.papel, ${`public.${tabela}`}, 'DELETE') as del,
          pg_catalog.has_table_privilege(p.papel, ${`public.${tabela}`}, 'TRUNCATE') as trunc
        from (values ('app_usuario'), ('app_auth'), ('app_sistema'), ('app_publico')) as p(papel)
        order by p.papel
      `)
      expect(privs.rows, tabela).toEqual([
        { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
        { papel: 'app_publico', sel: false, ins: false, upd: false, del: false, trunc: false },
        { papel: 'app_sistema', ...privSistema, del: false, trunc: false },
        { papel: 'app_usuario', sel: true, ins: true, upd: updUsuario, del: false, trunc: false },
      ])
    }

    async function lerResumo(contexto: ContextoSessao) {
      return comTransacaoNoBanco(banco.db, contexto, async (tx) => {
        const c = await tx.select({ id: cobrancas.id, espacoId: cobrancas.espacoId }).from(cobrancas)
        const i = await tx.select({ id: cobrancaItens.id, espacoId: cobrancaItens.espacoId }).from(cobrancaItens)
        const r = await tx.select({ id: recebimentos.id, espacoId: recebimentos.espacoId }).from(recebimentos)
        return {
          cobrancas: c.map((x) => x.id).sort(),
          cobrancasEspacos: [...new Set(c.map((x) => x.espacoId))],
          itens: i.map((x) => x.id).sort(),
          itensEspacos: [...new Set(i.map((x) => x.espacoId))],
          recebimentos: r.map((x) => x.id).sort(),
          recebimentosEspacos: [...new Set(r.map((x) => x.espacoId))],
        }
      })
    }

    const esperadoA = {
      cobrancas: [
        DEMO_IDS.cobrancaPagaA,
        DEMO_IDS.cobrancaParcialA,
        DEMO_IDS.cobrancaAtrasoA,
        DEMO_IDS.cobrancaCanceladaA,
        DEMO_IDS.cobrancaAtrasoAntigoA,
        DEMO_IDS.cobrancaParceladaOriginalA,
        DEMO_IDS.cobrancaParcelaA1,
        DEMO_IDS.cobrancaParcelaA2,
        DEMO_IDS.cobrancaAvulsaA,
        DEMO_IDS.cobrancaLembreteAntesA,
        DEMO_IDS.cobrancaLembreteDepoisA,
        DEMO_IDS.cobrancaLembretePagaCarlaA,
      ].sort(),
      cobrancasEspacos: [DEMO_IDS.espacoA],
      itens: [
        DEMO_IDS.cobrancaItemPagaA,
        DEMO_IDS.cobrancaItemParcialA,
        DEMO_IDS.cobrancaItemAtrasoA,
        DEMO_IDS.cobrancaItemCanceladaA,
        DEMO_IDS.cobrancaItemAtrasoAntigoA,
        DEMO_IDS.cobrancaItemParceladaOriginalA,
        DEMO_IDS.cobrancaItemParcelaA1,
        DEMO_IDS.cobrancaItemParcelaA2,
        DEMO_IDS.cobrancaItemAvulsaA,
        DEMO_IDS.cobrancaItemLembreteAntesA,
        DEMO_IDS.cobrancaItemLembreteDepoisA,
        DEMO_IDS.cobrancaItemLembretePagaCarlaA,
      ].sort(),
      itensEspacos: [DEMO_IDS.espacoA],
      recebimentos: [
        DEMO_IDS.recebimentoPagaA,
        DEMO_IDS.recebimentoParcialA,
        DEMO_IDS.recebimentoLembretePagaCarlaA,
      ].sort(),
      recebimentosEspacos: [DEMO_IDS.espacoA],
    }

    const esperadoB = {
      cobrancas: [DEMO_IDS.cobrancaPagaB],
      cobrancasEspacos: [DEMO_IDS.espacoB],
      itens: [DEMO_IDS.cobrancaItemPagaB],
      itensEspacos: [DEMO_IDS.espacoB],
      recebimentos: [DEMO_IDS.recebimentoPagaB],
      recebimentosEspacos: [DEMO_IDS.espacoB],
    }

    const vazio = {
      cobrancas: [],
      cobrancasEspacos: [],
      itens: [],
      itensEspacos: [],
      recebimentos: [],
      recebimentosEspacos: [],
    }

    expect(await lerResumo(CENARIO_DEMO.donoA)).toEqual(esperadoA)
    expect(await lerResumo(CENARIO_DEMO.equipeA)).toEqual(vazio)
    expect(await lerResumo(CENARIO_DEMO.donoB)).toEqual(esperadoB)
    expect(await lerResumo(CENARIO_DEMO.membroAmbosAtivoA)).toEqual(esperadoA)
    expect(await lerResumo(CENARIO_DEMO.membroAmbosAtivoB)).toEqual(esperadoB)

    // Membro dos dois rebaixado a equipe em B recebe zero linhas nas três tabelas.
    try {
      await banco.db.execute(sql`
        update public.membros set papel = 'equipe'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
      expect(
        await lerResumo({ usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'dono' }),
      ).toEqual(vazio)
    } finally {
      await banco.db.execute(sql`
        update public.membros set papel = 'rahz'
        where usuario_id = ${DEMO_IDS.membroAmbos}::uuid and espaco_id = ${DEMO_IDS.espacoB}::uuid
      `)
    }
  })

  it('DIN.7: restringe privado.cobranca_tem_recebimento(uuid) a app_sistema com search_path vazio e isola pelo espaço ativo', async () => {
    const meta = await banco.db.execute<{
      provolatile: string
      prosecdef: boolean
      proconfig: string[] | null
      usuario: boolean
      auth: boolean
      sistema: boolean
      publico: boolean
      publico_geral: boolean
    }>(sql`
      select
        p.provolatile,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as publico,
        exists (
          select 1 from pg_catalog.aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as publico_geral
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'cobranca_tem_recebimento'
    `)

    expect(meta.rows).toEqual([
      {
        provolatile: 's',
        prosecdef: true,
        proconfig: ['search_path=""'],
        usuario: false,
        auth: false,
        sistema: true,
        publico: false,
        publico_geral: false,
      },
    ])

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.execute(sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco.db, (tx) =>
          tx.execute(sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(banco.db, CENARIO_DEMO.publicoA, (tx) =>
          tx.execute(sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid)`),
        ),
      '42501',
    )

    const resultadoSistemaA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const pagaA = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid) as tem`,
      )
      const atrasoA = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaAtrasoA}::uuid) as tem`,
      )
      // Cobrança de outro espaço (B) não pode vazar existência de recebimento.
      const pagaB = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaB}::uuid) as tem`,
      )
      return {
        pagaA: pagaA.rows[0]?.tem,
        atrasoA: atrasoA.rows[0]?.tem,
        pagaB: pagaB.rows[0]?.tem,
      }
    })
    expect(resultadoSistemaA).toEqual({ pagaA: true, atrasoA: false, pagaB: false })

    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, async (tx) => {
      const res = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_recebimento(${DEMO_IDS.cobrancaPagaA}::uuid) as tem`,
      )
      return res.rows[0]?.tem
    })
    expect(semEspaco).toBe(false)
  })

  it('DIN.8: restringe UPDATE em recebimentos por coluna, protege com RLS/gatilhos e ignora desfeito em cobranca_tem_recebimento', async () => {
    const colPrivs = await banco.db.execute<{
      coluna: string
      usuario_upd: boolean
      sistema_upd: boolean
      auth_upd: boolean
      publico_upd: boolean
    }>(sql`
      select
        c.coluna,
        pg_catalog.has_column_privilege('app_usuario', 'public.recebimentos', c.coluna, 'UPDATE') as usuario_upd,
        pg_catalog.has_column_privilege('app_sistema', 'public.recebimentos', c.coluna, 'UPDATE') as sistema_upd,
        pg_catalog.has_column_privilege('app_auth', 'public.recebimentos', c.coluna, 'UPDATE') as auth_upd,
        pg_catalog.has_column_privilege('app_publico', 'public.recebimentos', c.coluna, 'UPDATE') as publico_upd
      from (values
        ('desfeito_em'),
        ('desfeito_por'),
        ('atualizado_em'),
        ('valor_centavos'),
        ('forma'),
        ('origem'),
        ('cobranca_id'),
        ('registrado_por'),
        ('espaco_id')
      ) as c(coluna)
    `)

    expect(colPrivs.rows).toEqual([
      { coluna: 'desfeito_em', usuario_upd: true, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'desfeito_por', usuario_upd: true, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'atualizado_em', usuario_upd: true, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'valor_centavos', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'forma', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'origem', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'cobranca_id', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'registrado_por', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
      { coluna: 'espaco_id', usuario_upd: false, sistema_upd: false, auth_upd: false, publico_upd: false },
    ])

    // Dono A não pode atualizar valor_centavos via app_usuario (42501 por privilégio de coluna).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(recebimentos)
            .set({ valorCentavos: 100 })
            .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA)),
        ),
      '42501',
    )

    // Mesmo o dono do banco não pode alterar valor_centavos em recebimentos (gatilho validar_desfazer_recebimento).
    await esperarErroPg(
      () =>
        banco.db
          .update(recebimentos)
          .set({ valorCentavos: 100 })
          .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA)),
      '42501',
    )

    // Equipe A, dono B e membroAmbos com B ativo afetam 0 linhas ao tentar desfazer recebimento de A.
    const equipeTentativa = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      (tx) =>
        tx
          .update(recebimentos)
          .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.equipeA })
          .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA))
          .returning({ id: recebimentos.id }),
    )
    expect(equipeTentativa).toHaveLength(0)

    const donoBTentativa = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx
        .update(recebimentos)
        .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.donoB })
        .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA))
        .returning({ id: recebimentos.id }),
    )
    expect(donoBTentativa).toHaveLength(0)

    const ambosBTentativa = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx
        .update(recebimentos)
        .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.membroAmbos })
        .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA))
        .returning({ id: recebimentos.id }),
    )
    expect(ambosBTentativa).toHaveLength(0)

    // Dono A não pode falsificar desfeito_por para outro usuário do mesmo espaço.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(recebimentos)
            .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.equipeA })
            .where(eq(recebimentos.id, DEMO_IDS.recebimentoPagaA)),
        ),
      '42501',
    )

    // Cria cobrança isolada com um recebimento manual e um de provedor para testar gatilhos e cobranca_tem_recebimento.
    const cobrancaTesteId = gerarId()
    const itemTesteId = gerarId()
    const recManualId = gerarId()
    const recProvedorId = gerarId()

    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values({
        id: cobrancaTesteId,
        espacoId: DEMO_IDS.espacoA,
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-25',
        valorTotalCentavos: 20000,
        situacao: 'paga',
      })
      await tx.insert(cobrancaItens).values({
        id: itemTesteId,
        espacoId: DEMO_IDS.espacoA,
        cobrancaId: cobrancaTesteId,
        assinaturaId: null,
        descricao: 'Teste desfazer isolamento',
        competencia: '2026-12-01',
        valorCentavos: 20000,
      })
      await tx.insert(recebimentos).values([
        {
          id: recManualId,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobrancaTesteId,
          valorCentavos: 10000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          registradoPor: DEMO_IDS.donoA,
        },
        {
          id: recProvedorId,
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: cobrancaTesteId,
          valorCentavos: 10000,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'provedor',
          registradoPor: null,
        },
      ])
    })

    // Recebimento de provedor não pode ser desfeito nem no banco (23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(recebimentos)
            .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.donoA })
            .where(eq(recebimentos.id, recProvedorId)),
        ),
      '23514',
    )

    // Recebimento manual pode ser desfeito por dono A, mas não pode voltar atrás nem ser re-editado.
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx
        .update(recebimentos)
        .set({ desfeitoEm: new Date(), desfeitoPor: DEMO_IDS.donoA })
        .where(eq(recebimentos.id, recManualId)),
    )

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(recebimentos)
            .set({ desfeitoEm: null, desfeitoPor: null })
            .where(eq(recebimentos.id, recManualId)),
        ),
      '23514',
    )

    // Cobrança com único recebimento desfeito: privado.cobranca_tem_recebimento retorna false.
    const cobrancaUnicaId = gerarId()
    const itemUnicoId = gerarId()
    const recUnicoId = gerarId()
    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values({
        id: cobrancaUnicaId,
        espacoId: DEMO_IDS.espacoA,
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-26',
        valorTotalCentavos: 10000,
        situacao: 'aberta',
      })
      await tx.insert(cobrancaItens).values({
        id: itemUnicoId,
        espacoId: DEMO_IDS.espacoA,
        cobrancaId: cobrancaUnicaId,
        assinaturaId: null,
        descricao: 'Teste cobranca_tem_recebimento desfeito',
        competencia: '2026-12-01',
        valorCentavos: 10000,
      })
      await tx.insert(recebimentos).values({
        id: recUnicoId,
        espacoId: DEMO_IDS.espacoA,
        cobrancaId: cobrancaUnicaId,
        valorCentavos: 10000,
        taxaCentavos: 0,
        forma: 'pix',
        origem: 'manual',
        registradoPor: DEMO_IDS.donoA,
        desfeitoEm: new Date(),
        desfeitoPor: DEMO_IDS.donoA,
      })
    })

    const temRecebimentoAtivo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const res = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_recebimento(${cobrancaUnicaId}::uuid) as tem`,
      )
      return res.rows[0]?.tem
    })
    expect(temRecebimentoAtivo).toBe(false)
  })

  it('DIN.9: isola acordos entre os quatro usuários, nega UPDATE/DELETE/TRUNCATE e restringe privado.cobranca_tem_acordo a app_sistema', async () => {
    const privs = await banco.db.execute<{
      papel: string
      sel: boolean
      ins: boolean
      upd: boolean
      del: boolean
      trunc: boolean
    }>(sql`
      select
        p.papel,
        pg_catalog.has_table_privilege(p.papel, 'public.acordos', 'SELECT') as sel,
        pg_catalog.has_table_privilege(p.papel, 'public.acordos', 'INSERT') as ins,
        pg_catalog.has_table_privilege(p.papel, 'public.acordos', 'UPDATE') as upd,
        pg_catalog.has_table_privilege(p.papel, 'public.acordos', 'DELETE') as del,
        pg_catalog.has_table_privilege(p.papel, 'public.acordos', 'TRUNCATE') as trunc
      from (values ('app_usuario'), ('app_auth'), ('app_sistema'), ('app_publico')) as p(papel)
      order by p.papel
    `)
    expect(privs.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_publico', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_usuario', sel: true, ins: true, upd: false, del: false, trunc: false },
    ])

    // Os 4 usuários: donoA vê só A, equipeA vê 0, donoB vê só B, membroAmbos muda conforme espaço ativo.
    const lerIds = (ctx: ContextoSessao) =>
      comTransacaoNoBanco(banco.db, ctx, async (tx) => {
        const linhas = await tx.select({ id: acordos.id, espacoId: acordos.espacoId }).from(acordos)
        return {
          ids: linhas.map((l) => l.id).sort(),
          espacos: [...new Set(linhas.map((l) => l.espacoId))],
        }
      })

    const esperadoAcordosA = {
      ids: [DEMO_IDS.acordoNovaDataA, DEMO_IDS.acordoParcelamentoA].sort(),
      espacos: [DEMO_IDS.espacoA],
    }
    const esperadoAcordosB = {
      ids: [DEMO_IDS.acordoNovaDataB],
      espacos: [DEMO_IDS.espacoB],
    }

    expect(await lerIds(CENARIO_DEMO.donoA)).toEqual(esperadoAcordosA)
    expect(await lerIds(CENARIO_DEMO.equipeA)).toEqual({ ids: [], espacos: [] })
    expect(await lerIds(CENARIO_DEMO.donoB)).toEqual(esperadoAcordosB)
    expect(await lerIds(CENARIO_DEMO.membroAmbosAtivoA)).toEqual(esperadoAcordosA)
    expect(await lerIds(CENARIO_DEMO.membroAmbosAtivoB)).toEqual(esperadoAcordosB)

    // Troca de espaco_id bloqueada pelo gatilho impedir_troca_de_espaco mesmo como dono da tabela.
    await esperarErroPg(
      () =>
        banco.db
          .update(acordos)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(acordos.id, DEMO_IDS.acordoNovaDataA)),
      '42501',
    )

    // INSERT cruzado (donoA tentando gravar em espacoB) falha com 42501 por RLS, não por FK.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(acordos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            cobrancaId: DEMO_IDS.cobrancaPagaB,
            pagadorId: DEMO_IDS.pessoaB1,
            tipo: 'nova_data',
            detalhes: { vencimentoOriginal: '2026-12-01', vencimentoNovo: '2026-12-20' },
            criadoPor: DEMO_IDS.donoB,
          }),
        ),
      '42501',
    )

    // Função estreita privado.cobranca_tem_acordo: SECURITY DEFINER + search_path="", EXECUTE só para app_sistema.
    const meta = await banco.db.execute<{
      provolatile: string
      prosecdef: boolean
      proconfig: string[] | null
      usuario: boolean
      auth: boolean
      sistema: boolean
      publico: boolean
    }>(sql`
      select
        p.provolatile,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sistema,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'cobranca_tem_acordo'
    `)
    expect(meta.rows).toEqual([
      {
        provolatile: 's',
        prosecdef: true,
        proconfig: ['search_path=""'],
        usuario: false,
        auth: false,
        sistema: true,
        publico: false,
      },
    ])

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`select privado.cobranca_tem_acordo(${DEMO_IDS.cobrancaAtrasoAntigoA}::uuid)`),
        ),
      '42501',
    )
    const resultadoSistema = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const comAcordoA = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_acordo(${DEMO_IDS.cobrancaAtrasoAntigoA}::uuid) as tem`,
      )
      const semAcordoA = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_acordo(${DEMO_IDS.cobrancaAtrasoA}::uuid) as tem`,
      )
      const acordoOutroEspacoB = await tx.execute<{ tem: boolean }>(
        sql`select privado.cobranca_tem_acordo(${DEMO_IDS.cobrancaPagaB}::uuid) as tem`,
      )
      return {
        comAcordoA: comAcordoA.rows[0]?.tem,
        semAcordoA: semAcordoA.rows[0]?.tem,
        acordoOutroEspacoB: acordoOutroEspacoB.rows[0]?.tem,
      }
    })
    expect(resultadoSistema).toEqual({
      comAcordoA: true,
      semAcordoA: false,
      acordoOutroEspacoB: false,
    })
  })

  it('DIN.10: isola cobranças avulsas e barra FK composta de oferta_id entre espaços', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Cobrança avulsa do espaço A só é visível para dono A e membroAmbos com A ativo; nunca equipe A, dono B ou membroAmbos com B ativo.
    const lerAvulsa = (contexto: typeof CENARIO_DEMO.donoA) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) =>
        tx
          .select({ id: cobrancaItens.id, tipo: cobrancaItens.tipo, ofertaId: cobrancaItens.ofertaId })
          .from(cobrancaItens)
          .where(eq(cobrancaItens.id, DEMO_IDS.cobrancaItemAvulsaA)),
      )

    expect(await lerAvulsa(CENARIO_DEMO.donoA)).toEqual([
      { id: DEMO_IDS.cobrancaItemAvulsaA, tipo: 'avulsa', ofertaId: null },
    ])
    expect(await lerAvulsa(CENARIO_DEMO.membroAmbosAtivoA)).toEqual([
      { id: DEMO_IDS.cobrancaItemAvulsaA, tipo: 'avulsa', ofertaId: null },
    ])
    expect(await lerAvulsa(CENARIO_DEMO.equipeA)).toEqual([])
    expect(await lerAvulsa(CENARIO_DEMO.donoB)).toEqual([])
    expect(await lerAvulsa(CENARIO_DEMO.membroAmbosAtivoB)).toEqual([])

    // Tentar ligar um item avulso do espaço A a uma oferta do espaço B falha pela FK composta (espaco_id, oferta_id).
    await esperarErroPg(
      () =>
        banco!.db.transaction(async (tx) => {
          const cobrancaId = gerarId()
          await tx.insert(cobrancas).values({
            id: cobrancaId,
            espacoId: DEMO_IDS.espacoA,
            pagadorId: DEMO_IDS.carlaA,
            vencimento: '2026-12-20',
            valorTotalCentavos: 10000,
            situacao: 'aberta',
          })
          await tx.insert(cobrancaItens).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            cobrancaId,
            assinaturaId: null,
            tipo: 'avulsa',
            descricao: 'Cruzada',
            competencia: null,
            motivoAjuste: null,
            ofertaId: DEMO_IDS.ofertaMensalB,
            referenciaTipo: null,
            referenciaId: null,
            valorCentavos: 10000,
          })
        }),
      '23503',
    )
  })
  it('DIN.13: quatro usuários só leem contas e pagamentos do espaço ativo; equipe e sem sessão recebem zero (CA5)', async () => {
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoA, CENARIO_DEMO.membroAmbosAtivoB]) {
      await comTransacaoNoBanco(banco.db, contexto, async (tx) => {
        const contas = await tx.select().from(contasPagar)
        const baixas = await tx.select().from(pagamentos)
        expect(contas.length).toBeGreaterThan(0)
        expect(baixas.length).toBeGreaterThan(0)
        expect(contas.every((c) => c.espacoId === contexto.espacoId)).toBe(true)
        expect(baixas.every((p) => p.espacoId === contexto.espacoId)).toBe(true)
      })
    }
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, async (tx) => {
      expect(await tx.select().from(contasPagar)).toEqual([])
      expect(await tx.select().from(pagamentos)).toEqual([])
      expect(await tx.update(contasPagar).set({ recorrente: false }).returning()).toEqual([])
    })
    await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      expect(await tx.select().from(contasPagar)).toEqual([])
      expect(await tx.select().from(pagamentos)).toEqual([])
    })
  })
  it('DIN.13: FKs recusam favorecido, categoria e pagamento de outro espaço no banco (CA4)', async () => {
    const despesa = (await banco.db.select().from(categorias).where(sql`espaco_id = ${DEMO_IDS.espacoA}::uuid and tipo = 'despesa'`).limit(1))[0]!
    const [pessoaB] = (await banco.db.execute<{ id: string }>(sql`select id from public.pessoas where espaco_id = ${DEMO_IDS.espacoB}::uuid limit 1`)).rows
    const [orgB] = (await banco.db.execute<{ id: string }>(sql`select id from public.organizacoes where espaco_id = ${DEMO_IDS.espacoB}::uuid limit 1`)).rows
    const base = { espacoId: DEMO_IDS.espacoA, categoriaId: despesa.id, valorCentavos: 100, vencimento: '2026-06-05', competencia: '2026-06-01' }
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.insert(contasPagar).values({ ...base, favorecidoPessoaId: pessoaB!.id })), '23503')
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.insert(contasPagar).values({ ...base, favorecidoOrganizacaoId: orgB!.id })), '23503')
    const [receita] = await banco.db.select().from(categorias).where(sql`espaco_id = ${DEMO_IDS.espacoA}::uuid and tipo = 'receita'`).limit(1)
    await esperarErroPg(() => banco.db.insert(contasPagar).values({ ...base, categoriaId: receita!.id, favorecidoTexto: 'Teste' }), '23503')
    const [categoriaB] = await banco.db.select().from(categorias).where(eq(categorias.espacoId, DEMO_IDS.espacoB)).limit(1)
    await esperarErroPg(() => banco.db.insert(contasPagar).values({ ...base, categoriaId: categoriaB!.id, favorecidoTexto: 'Teste' }), '23503')
    const [contaB] = await banco.db.select().from(contasPagar).where(eq(contasPagar.espacoId, DEMO_IDS.espacoB)).limit(1)
    await esperarErroPg(() => banco.db.insert(pagamentos).values({ espacoId: DEMO_IDS.espacoA, contaId: contaB!.id, pagoEm: new Date(), valorCentavos: 1, forma: 'pix' }), '23503')
    expect(await banco.db.select().from(pagamentos).where(eq(pagamentos.contaId, contaB!.id))).toHaveLength(0)
  })
  it('DIN.13: CHECK completo, situação obrigatória e espaço imutável nas duas tabelas', async () => {
    const categoria = (await banco.db.select().from(categorias).where(sql`espaco_id = ${DEMO_IDS.espacoA}::uuid and tipo = 'despesa'`).limit(1))[0]!
    const base = { espacoId: DEMO_IDS.espacoA, categoriaId: categoria.id, valorCentavos: 100, vencimento: '2026-06-05', competencia: '2026-06-01' }
    await esperarErroPg(() => banco.db.insert(contasPagar).values(base), '23514')
    await esperarErroPg(() => banco.db.insert(contasPagar).values({ ...base, favorecidoTexto: '' }), '23514')
    const [pessoaA] = (await banco.db.execute<{ id: string }>(sql`select id from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid limit 1`)).rows
    await esperarErroPg(() => banco.db.insert(contasPagar).values({ ...base, favorecidoTexto: 'Teste', favorecidoPessoaId: pessoaA!.id }), '23514')
    await esperarErroPg(() => banco.db.insert(contasPagar).values({ ...base, favorecidoTexto: 'Teste', valorCentavos: 0 }), '23514')
    await esperarErroPg(() => banco.db.execute(sql`insert into public.contas_pagar (id, espaco_id, categoria_id, favorecido_texto, valor_centavos, vencimento, competencia, situacao) values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${categoria.id}::uuid, 'Teste', 1, '2026-06-05', '2026-06-01', null)`), '23502')
    const [conta] = await banco.db.select().from(contasPagar).where(eq(contasPagar.espacoId, DEMO_IDS.espacoA)).limit(1)
    const [pagamento] = await banco.db.select().from(pagamentos).where(eq(pagamentos.espacoId, DEMO_IDS.espacoA)).limit(1)
    await esperarErroPg(() => banco.db.update(contasPagar).set({ espacoId: DEMO_IDS.espacoB }).where(eq(contasPagar.id, conta!.id)), '42501')
    await esperarErroPg(() => banco.db.update(pagamentos).set({ espacoId: DEMO_IDS.espacoB }).where(eq(pagamentos.id, pagamento!.id)), '42501')
    await esperarErroPg(() => banco.db.update(contasPagar).set({ vencimento: '2026-07-05' }).where(eq(contasPagar.id, conta!.id)), '23514')
    expect((await banco.db.select().from(contasPagar).where(eq(contasPagar.id, conta!.id)))[0]).toEqual(conta)
    expect((await banco.db.select().from(pagamentos).where(eq(pagamentos.id, pagamento!.id)))[0]).toEqual(pagamento)
  })
  it('DIN.13: sistema só lê e insere contas do espaço ativo, não altera série nem lê pagamentos', async () => {
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      const contas = await tx.select().from(contasPagar)
      expect(contas.length).toBeGreaterThan(0)
      expect(contas.every((c) => c.espacoId === DEMO_IDS.espacoA)).toBe(true)
    })
    await comTransacaoSistemaSemEspacoNoBanco(banco.db, async (tx) => { expect(await tx.select().from(contasPagar)).toEqual([]) })
    await esperarErroPg(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.select().from(pagamentos)), '42501')
    await esperarErroPg(() => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.update(contasPagar).set({ recorrente: false })), '42501')
  })

  it('DIN.13: equipe não insere contas nem pagamentos e não consulta seus eventos', async () => {
    const conta = (await banco.db.select().from(contasPagar).where(eq(contasPagar.espacoId, DEMO_IDS.espacoA)).limit(1))[0]!
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) => tx.insert(contasPagar).values({ ...conta, id: gerarId() })), '42501')
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) => tx.insert(pagamentos).values({ espacoId: DEMO_IDS.espacoA, contaId: conta.id, pagoEm: new Date(), valorCentavos: 1, forma: 'pix' })), '42501')
    const alvoId = gerarId()
    const tipos = ['dinheiro.conta_criada', 'dinheiro.conta_paga', 'dinheiro.conta_recorrente_gerada', 'dinheiro.conta_recorrencia_alterada']
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, async (tx) => {
      for (const tipo of tipos) await registrarEvento(tx as unknown as import('../../src/servidor/transacao.ts').TransacaoNodePg, CENARIO_DEMO.donoA, { tipo, alvoTipo: 'conta_pagar', alvoId, dados: { valorCentavos: 100 } })
    })
    expect(await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)))).toHaveLength(4)
    expect(await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) => tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)))).toEqual([])
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.delete(contasPagar)), '42501')
    await esperarErroPg(() => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.update(pagamentos).set({ valorCentavos: 2 })), '42501')
  })

  it('INT.3: equipe recebe zero linhas nos eventos de baixa automática e pendência do provedor, dono de B não vê eventos de A, e app_sistema só lê/insere recebimentos no espaço ativo', async () => {
    const alvoId = gerarId()
    const tiposInt3 = [
      'dinheiro.pagamento_recebido',
      'dinheiro.estorno_pendente',
      'dinheiro.pagamento_divergente',
      'dinheiro.pendencia_provedor_conferida',
    ]
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      for (const tipo of tiposInt3) {
        await registrarEvento(
          tx as unknown as import('../../src/servidor/transacao.ts').TransacaoNodePg,
          { espacoId: DEMO_IDS.espacoA },
          { tipo, alvoTipo: 'cobranca', alvoId, dados: { cobrancaId: alvoId } },
        )
      }
    })

    const eventosDonoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)),
    )
    expect(eventosDonoA).toHaveLength(4)

    const eventosEquipeA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)),
    )
    expect(eventosEquipeA).toEqual([])

    const eventosDonoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)),
    )
    expect(eventosDonoB).toEqual([])

    const eventosAmbosEmA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)),
    )
    expect(eventosAmbosEmA).toHaveLength(4)

    const eventosAmbosEmB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx.select().from(eventos).where(eq(eventos.alvoId, alvoId)),
    )
    expect(eventosAmbosEmB).toEqual([])

    // app_sistema não insere recebimento em espaço B enquanto a sessão está no espaço A (42501).
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(recebimentos).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            cobrancaId: DEMO_IDS.cobrancaPagaB,
            recebidoEm: new Date(),
            valorCentavos: 100,
            taxaCentavos: 0,
            forma: 'pix',
            origem: 'provedor',
            idExterno: `int3-cruzado-${gerarId()}`,
            registradoPor: null,
          }),
        ),
      '42501',
    )

    // CHECK recusa id_externo em recebimento manual (23514).
    await esperarErroPg(
      () =>
        banco.db.insert(recebimentos).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          cobrancaId: DEMO_IDS.cobrancaAtrasoA,
          recebidoEm: new Date(),
          valorCentavos: 100,
          taxaCentavos: 0,
          forma: 'pix',
          origem: 'manual',
          idExterno: 'nao-pode-manual',
          registradoPor: DEMO_IDS.donoA,
        }),
      '23514',
    )
  })
})
