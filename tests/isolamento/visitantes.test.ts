import { eq, sql } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { presencas, presencasLigacoes } from '../../src/blocos/presenca/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, type ContextoSessao } from '../../src/servidor/transacao.ts'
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

describe('isolamento de presencas_ligacoes e presenca_atual com visitantes (PRE.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('isola leitura entre os quatro usuários, bloqueia INSERT de equipe, impede UPDATE/DELETE e bloqueia troca de espaco_id', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const ler = (ctx: ContextoSessao) =>
      comTransacaoNoBanco(banco!.db, ctx, (tx) =>
        tx.select({ id: presencasLigacoes.id, espacoId: presencasLigacoes.espacoId }).from(presencasLigacoes),
      )

    expect(await ler(CENARIO_DEMO.donoA)).toEqual([
      { id: DEMO_IDS.presencaLigacaoA, espacoId: DEMO_IDS.espacoA },
    ])
    expect(await ler(CENARIO_DEMO.equipeA)).toEqual([
      { id: DEMO_IDS.presencaLigacaoA, espacoId: DEMO_IDS.espacoA },
    ])
    expect(await ler(CENARIO_DEMO.donoB)).toEqual([
      { id: DEMO_IDS.presencaLigacaoB, espacoId: DEMO_IDS.espacoB },
    ])
    expect(await ler(CENARIO_DEMO.membroAmbosAtivoA)).toEqual([
      { id: DEMO_IDS.presencaLigacaoA, espacoId: DEMO_IDS.espacoA },
    ])
    expect(await ler(CENARIO_DEMO.membroAmbosAtivoB)).toEqual([
      { id: DEMO_IDS.presencaLigacaoB, espacoId: DEMO_IDS.espacoB },
    ])

    // Sem sessão: app_usuario vê zero linhas.
    const semSessao = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      return tx.select({ id: presencasLigacoes.id }).from(presencasLigacoes)
    })
    expect(semSessao).toEqual([])

    // Cria uma presença de visitante livre no espaço A para testar INSERT.
    const presencaLivreA = uuidv7()
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.insert(presencas).values({
        id: presencaLivreA,
        espacoId: DEMO_IDS.espacoA,
        compromissoId: DEMO_IDS.aulaPassadaA,
        pessoaId: null,
        nomeVisitante: 'Visitante RLS',
        situacao: 'experimental',
        marcadoEm: new Date(Date.now() - 10_000),
      }),
    )

    // Equipe não pode inserir em presencas_ligacoes (42501).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(presencasLigacoes).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            presencaId: presencaLivreA,
            pessoaId: DEMO_IDS.pessoaA2,
          }),
        ),
      '42501',
    )

    // Dono A não pode ligar presença do espaço B (42501 / 23503).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(presencasLigacoes).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoB,
            presencaId: DEMO_IDS.presencaVisitanteB,
            pessoaId: DEMO_IDS.pessoaB1,
          }),
        ),
      '42501',
    )

    // Gatilho recusa ligar presença que já nasceu com pessoa_id (23514).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(presencasLigacoes).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            presencaId: DEMO_IDS.presencaA,
            pessoaId: DEMO_IDS.pessoaA2,
          }),
        ),
      '23514',
    )

    // Dono A consegue inserir no próprio espaço e presenca_atual passa a expor pessoaA2 sem abrir UPDATE em presencas.
    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.insert(presencasLigacoes).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        presencaId: presencaLivreA,
        pessoaId: DEMO_IDS.pessoaA2,
      }),
    )

    const visaoDonoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.execute<{ pessoa_id: string | null; situacao: string }>(sql`
        select pessoa_id::text as pessoa_id, situacao
        from public.presenca_atual
        where id = ${presencaLivreA}::uuid
      `),
    )
    expect(visaoDonoA.rows).toEqual([{ pessoa_id: DEMO_IDS.pessoaA2, situacao: 'experimental' }])

    const visaoDonoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.execute<{ pessoa_id: string | null }>(sql`
        select pessoa_id::text as pessoa_id
        from public.presenca_atual
        where id = ${presencaLivreA}::uuid
      `),
    )
    expect(visaoDonoB.rows).toEqual([])

    // UPDATE e DELETE permanecem proibidos para app_usuario (42501).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(presencasLigacoes)
            .set({ pessoaId: DEMO_IDS.pessoaA1 })
            .where(eq(presencasLigacoes.id, DEMO_IDS.presencaLigacaoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.delete(presencasLigacoes).where(eq(presencasLigacoes.id, DEMO_IDS.presencaLigacaoA)),
        ),
      '42501',
    )

    // Gatilho impedir_troca_de_espaco bloqueia troca de espaco_id mesmo como dono da tabela.
    await esperarErroPg(
      () =>
        banco!.db
          .update(presencasLigacoes)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(presencasLigacoes.id, DEMO_IDS.presencaLigacaoA)),
      '42501',
    )
  })
})
