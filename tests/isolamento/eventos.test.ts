import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { eventos, gerarId, registrarEvento } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, comTransacaoSistemaSemEspacoNoBanco, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

async function esperarErroPg(fn: () => Promise<unknown>, codigo: string) {
  let capturado: unknown
  try { await fn() } catch (erro) { capturado = erro }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigo)
}

function entrada(espacoId: string, pessoaId: string) {
  return { espacoId, tipo: 'pessoa.atualizada', pessoaId, alvoTipo: 'pessoa', alvoId: pessoaId, dados: { camposAlterados: ['nome'] } }
}

describe('eventos somente de acréscimo (NUC.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('substitui autor e momento inventados pelo usuário da sessão e pelo relógio do banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const resultado = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, async (tx) => {
      await tx.execute(sql`select pg_catalog.set_config('teste.antes_evento', clock_timestamp()::text, true)`)
      return tx.execute<{ ator_id: string; momento_confiavel: boolean }>(sql`
        insert into public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, ator_id, ocorrido_em, dados)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'pessoa.criada',
          ${DEMO_IDS.pessoaA1}::uuid, 'pessoa', ${DEMO_IDS.pessoaA1}::uuid,
          ${DEMO_IDS.equipeA}::uuid, '2000-01-01T00:00:00Z', '{}')
        returning ator_id,
          ocorrido_em >= current_setting('teste.antes_evento')::timestamptz
          and ocorrido_em <= clock_timestamp() as momento_confiavel
      `)
    })

    expect(resultado.rows).toEqual([{ ator_id: DEMO_IDS.donoA, momento_confiavel: true }])
  })

  it('nega UPDATE, DELETE, TRUNCATE e alteração de RLS, com privilégios mínimos explícitos para cada papel', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const antes = await banco.db.select().from(eventos)
    const privilegios = await banco.db.execute<{ papel: string; sel: boolean; ins: boolean; upd: boolean; del: boolean; trunc: boolean }>(sql`
      select papel, has_table_privilege(papel, 'public.eventos', 'SELECT') as sel,
        has_table_privilege(papel, 'public.eventos', 'INSERT') as ins,
        has_table_privilege(papel, 'public.eventos', 'UPDATE') as upd,
        has_table_privilege(papel, 'public.eventos', 'DELETE') as del,
        has_table_privilege(papel, 'public.eventos', 'TRUNCATE') as trunc
      from (values ('app_usuario'), ('app_sistema'), ('app_auth')) as papeis(papel) order by papel
    `)
    expect(privilegios.rows).toEqual([
      { papel: 'app_auth', sel: false, ins: false, upd: false, del: false, trunc: false },
      { papel: 'app_sistema', sel: true, ins: true, upd: false, del: false, trunc: false },
      { papel: 'app_usuario', sel: true, ins: true, upd: false, del: false, trunc: false },
    ])
    for (const operacao of [
      sql`update public.eventos set tipo = 'evento.falso' where id = ${DEMO_IDS.eventoA}::uuid`,
      sql`delete from public.eventos where id = ${DEMO_IDS.eventoA}::uuid`,
      sql`truncate table public.eventos`,
      sql`alter table public.eventos disable row level security`,
    ]) {
      await esperarErroPg(() => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) => tx.execute(operacao)), '42501')
      await esperarErroPg(() => comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) => tx.execute(operacao)), '42501')
    }
    await esperarErroPg(() => banco!.db.execute(sql`update public.eventos set espaco_id = ${DEMO_IDS.espacoB}::uuid
      where id = ${DEMO_IDS.eventoA}::uuid`), '42501')
    expect(await banco.db.select().from(eventos)).toEqual(antes)
  })

  it('tarefa interna sem usuário grava autor nulo e momento do banco, inclusive após sessão de usuário na mesma conexão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => tx.select().from(eventos))
    const registro = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      await tx.execute(sql`select pg_catalog.set_config('teste.antes_evento', clock_timestamp()::text, true)`)
      return tx.execute<{ ator_id: string | null; momento_confiavel: boolean }>(sql`
        insert into public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, ator_id, ocorrido_em)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'pessoa.atualizada',
          ${DEMO_IDS.pessoaA1}::uuid, 'pessoa', ${DEMO_IDS.pessoaA1}::uuid,
          ${DEMO_IDS.donoA}::uuid, '2000-01-01T00:00:00Z')
        returning ator_id, ocorrido_em >= current_setting('teste.antes_evento')::timestamptz
          and ocorrido_em <= clock_timestamp() as momento_confiavel
      `)
    })
    expect(registro.rows).toEqual([{ ator_id: null, momento_confiavel: true }])
    const viaServico = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => registrarEvento(
      tx as unknown as TransacaoNodePg, { espacoId: DEMO_IDS.espacoA },
      { tipo: 'pessoa.atualizada', pessoaId: DEMO_IDS.pessoaA1, alvoTipo: 'pessoa', alvoId: DEMO_IDS.pessoaA1 },
    ))
    expect(viaServico.atorId).toBeNull()
    expect(viaServico.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('isola leitura e inserção dos quatro usuários, inclusive membro dos dois com cada espaço ativo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.equipeA, CENARIO_DEMO.donoB,
      CENARIO_DEMO.membroAmbosAtivoA, CENARIO_DEMO.membroAmbosAtivoB]) {
      const emA = contexto.espacoId === DEMO_IDS.espacoA
      const pessoaPropria = emA ? DEMO_IDS.pessoaA1 : DEMO_IDS.pessoaB1
      const outroEspaco = emA ? DEMO_IDS.espacoB : DEMO_IDS.espacoA
      const outraPessoa = emA ? DEMO_IDS.pessoaB1 : DEMO_IDS.pessoaA1
      const visiveis = await comTransacaoNoBanco(banco.db, contexto, (tx) => tx.select().from(eventos))
      expect(visiveis.length).toBeGreaterThan(0)
      expect(visiveis.every((evento) => evento.espacoId === contexto.espacoId)).toBe(true)
      const [inserido] = await comTransacaoNoBanco(banco.db, contexto, (tx) =>
        tx.insert(eventos).values(entrada(contexto.espacoId, pessoaPropria)).returning())
      expect(inserido).toMatchObject({ espacoId: contexto.espacoId, atorId: contexto.usuarioId })
      await esperarErroPg(() => comTransacaoNoBanco(banco!.db, contexto, (tx) =>
        tx.insert(eventos).values(entrada(outroEspaco, outraPessoa))), '42501')
    }
  })

  it('recusa referências a pessoa de outro espaço pela FK composta, sem persistir evento', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const antes = await banco.db.select().from(eventos)
    await esperarErroPg(() => comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
      tx.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaB1))), '23503')
    await esperarErroPg(() => banco!.db.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaB1)), '23503')
    expect(await banco.db.select().from(eventos)).toEqual(antes)
  })

  it('sem sessão ou vínculo não lê nem insere, e sistema não opera fora do espaço ativo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const semUsuario = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      await tx.execute(sql`select set_config('app.espaco_id', ${DEMO_IDS.espacoA}, true)`)
      return tx.select().from(eventos)
    })
    expect(semUsuario).toEqual([])
    await esperarErroPg(() => banco!.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      await tx.execute(sql`select set_config('app.espaco_id', ${DEMO_IDS.espacoA}, true)`)
      return tx.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaA1))
    }), '42501')
    const semVinculo = { ...CENARIO_DEMO.donoA, usuarioId: gerarId() }
    expect(await comTransacaoNoBanco(banco.db, semVinculo, (tx) => tx.select().from(eventos))).toEqual([])
    await esperarErroPg(() => comTransacaoNoBanco(banco!.db, semVinculo, (tx) =>
      tx.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaA1))), '42501')
    expect(await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => tx.select().from(eventos))).toEqual([])
    const sistemaB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) => tx.select().from(eventos))
    expect(sistemaB.map((evento) => evento.id)).toEqual([DEMO_IDS.eventoB])
    await esperarErroPg(() => comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoB, (tx) =>
      tx.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaA1))), '42501')
    await esperarErroPg(() => comTransacaoSistemaSemEspacoNoBanco(banco!.db, (tx) =>
      tx.insert(eventos).values(entrada(DEMO_IDS.espacoA, DEMO_IDS.pessoaA1))), '42501')
  })
})
