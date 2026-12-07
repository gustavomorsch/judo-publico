import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { contratosEquipe } from '../../src/blocos/equipe/index.ts'
import { gerarId, membros } from '../../src/blocos/nucleo/index.ts'
import { pessoas } from '../../src/blocos/pessoas/index.ts'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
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

describe('isolamento, privilégios e encerramento de equipe (EQP.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('mantém conceder_acesso_equipe e encerrar_acesso_equipe como SECURITY DEFINER com search_path vazio e EXECUTE só para app_usuario', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const meta = await banco.db.execute<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
      usu: boolean
      auth: boolean
      sis: boolean
      pub: boolean
    }>(sql`
      select
        p.proname,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as usu,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as auth,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as sis,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as pub
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in ('conceder_acesso_equipe', 'encerrar_acesso_equipe')
      order by p.proname
    `)

    expect(meta.rows).toEqual([
      {
        proname: 'conceder_acesso_equipe',
        prosecdef: true,
        proconfig: ['search_path=""'],
        usu: true,
        auth: false,
        sis: false,
        pub: false,
      },
      {
        proname: 'encerrar_acesso_equipe',
        prosecdef: true,
        proconfig: ['search_path=""'],
        usu: true,
        auth: false,
        sis: false,
        pub: false,
      },
    ])

    // Outros papéis recebem 42501 ao chamar as funções diretamente.
    await esperarErroPg(
      () =>
        comBancoAuthNoBanco(banco!.db, (tx) =>
          tx.execute(
            sql`select * from privado.conceder_acesso_equipe(${gerarId()}::uuid, 'x@demo.example', 'X')`,
          ),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.execute(sql`select privado.encerrar_acesso_equipe(${DEMO_IDS.equipeA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoPublicaSemLinkNoBanco(banco!.db, (tx) =>
          tx.execute(sql`select privado.encerrar_acesso_equipe(${DEMO_IDS.equipeA}::uuid)`),
        ),
      '42501',
    )
  })

  it('isola contratos_equipe para os quatro usuários: equipeA vê 0 linhas e recebe 42501 ao escrever, donoA e donoB veem só o próprio espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const leituraDonoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.select().from(contratosEquipe),
    )
    const leituraEquipeA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(contratosEquipe),
    )
    const leituraDonoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.select().from(contratosEquipe),
    )
    const leituraAmbosA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select().from(contratosEquipe),
    )
    const leituraAmbosB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx.select().from(contratosEquipe),
    )

    expect(leituraDonoA.map((c) => c.id)).toEqual([DEMO_IDS.contratoEquipeA])
    expect(leituraEquipeA).toEqual([])
    expect(leituraDonoB.map((c) => c.id)).toEqual([DEMO_IDS.contratoEquipeB])
    expect(leituraAmbosA.map((c) => c.id)).toEqual([DEMO_IDS.contratoEquipeA])
    expect(leituraAmbosB.map((c) => c.id)).toEqual([DEMO_IDS.contratoEquipeB])

    // equipeA não pode chamar conceder_acesso_equipe, encerrar_acesso_equipe nem inserir em contratos_equipe.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.execute(
            sql`select * from privado.conceder_acesso_equipe(${gerarId()}::uuid, 'intruso@demo.example', 'Intruso')`,
          ),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.execute(sql`select privado.encerrar_acesso_equipe(${DEMO_IDS.equipeA}::uuid)`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(contratosEquipe).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.pessoaA1,
            usuarioId: DEMO_IDS.equipeA,
            funcao: 'auxiliar',
            forma: 'voluntario',
            inicioEm: '2026-11-28',
            fimEm: '2026-11-28',
          }),
        ),
      '42501',
    )

    // DELETE em contratos_equipe é recusado com 42501 até para o dono.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.execute(sql`delete from public.contratos_equipe where id = ${DEMO_IDS.contratoEquipeA}::uuid`),
        ),
      '42501',
    )
  })

  it('membro encerrado em A deixa de passar em e_membro, papel_atual, meus_espacos* e RLS em A, mas continua acessando B se também for membro ativo lá', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Torna equipeA (Rodolfo) também membro ativo no espaço B.
    await banco.db.insert(membros).values({
      espacoId: DEMO_IDS.espacoB,
      usuarioId: DEMO_IDS.equipeA,
      nome: 'Rodolfo',
      papel: 'equipe',
      somenteSuporte: false,
      encerradoEm: null,
    })

    await banco.db.execute(sql`update public.contratos_equipe set usuario_id=${DEMO_IDS.equipeA}::uuid, fim_em=null where espaco_id=${DEMO_IDS.espacoB}::uuid`)
    await banco.db.execute(sql`update public.alocacoes set fim_em=null where espaco_id=${DEMO_IDS.espacoB}::uuid`)
    // Dono A encerra o acesso do Rodolfo em A.
    const encerradoEm = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, async (tx) => {
      const res = await tx.execute<{ encerrado_em: string | null }>(
        sql`select privado.encerrar_acesso_equipe(${DEMO_IDS.equipeA}::uuid)::text as encerrado_em`,
      )
      return res.rows[0]?.encerrado_em
    })
    expect(encerradoEm).toBeTruthy()

    // No espaço A: e_membro=false, papel_atual=NULL, 0 linhas em pessoas/membros.
    const estadoEmA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, async (tx) => {
      const [checks, listaPessoas, listaMembros] = await Promise.all([
        tx.execute<{ e_membro: boolean; papel: string | null }>(sql`
          select
            privado.e_membro(${DEMO_IDS.espacoA}::uuid) as e_membro,
            privado.papel_atual() as papel
        `),
        tx.select().from(pessoas),
        tx.select().from(membros),
      ])
      return {
        eMembro: checks.rows[0]?.e_membro,
        papel: checks.rows[0]?.papel,
        totalPessoas: listaPessoas.length,
        totalMembros: listaMembros.length,
      }
    })
    expect(estadoEmA).toEqual({
      eMembro: false,
      papel: null,
      totalPessoas: 0,
      totalMembros: 0,
    })

    // meus_espacos* devolve apenas espaço B (sem espaço A).
    const espacosRodolfo = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.equipeA, async (tx) => {
      const [m1, m2, m3] = await Promise.all([
        tx.execute<{ id: string }>(sql`select id::text as id from privado.meus_espacos()`),
        tx.execute<{ id: string }>(sql`select id::text as id from privado.meus_espacos_com_pacote()`),
        tx.execute<{ id: string }>(sql`select id::text as id from privado.meus_espacos_com_contexto()`),
      ])
      return {
        m1: m1.rows.map((r) => r.id),
        m2: m2.rows.map((r) => r.id),
        m3: m3.rows.map((r) => r.id),
      }
    })
    expect(espacosRodolfo).toEqual({
      m1: [DEMO_IDS.espacoB],
      m2: [DEMO_IDS.espacoB],
      m3: [DEMO_IDS.espacoB],
    })

    // No espaço B: continua passando em e_membro, papel_atual='equipe' e lendo pessoas de B.
    const estadoEmB = await comTransacaoNoBanco(
      banco.db,
      { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoB, papel: 'equipe' },
      async (tx) => {
        const [checks, listaPessoas] = await Promise.all([
          tx.execute<{ e_membro: boolean; papel: string | null }>(sql`
            select
              privado.e_membro(${DEMO_IDS.espacoB}::uuid) as e_membro,
              privado.papel_atual() as papel
          `),
          tx.select().from(pessoas),
        ])
        return {
          eMembro: checks.rows[0]?.e_membro,
          papel: checks.rows[0]?.papel,
          totalPessoas: listaPessoas.length,
        }
      },
    )
    expect(estadoEmB.eMembro).toBe(true)
    expect(estadoEmB.papel).toBe('equipe')
    expect(estadoEmB.totalPessoas).toBeGreaterThan(0)

    // E quando encerra em B também, usuario_e_membro vira false.
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.execute(sql`select privado.encerrar_acesso_equipe(${DEMO_IDS.equipeA}::uuid)`),
    )
    const aindaMembro = await comBancoAuthNoBanco(banco.db, async (tx) => {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select privado.usuario_e_membro(${DEMO_IDS.equipeA}::uuid) as ok`,
      )
      return res.rows[0]?.ok
    })
    expect(aindaMembro).toBe(false)
  })
})
