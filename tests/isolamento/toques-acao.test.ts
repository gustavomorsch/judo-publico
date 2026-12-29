import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { toquesAcao } from '../../src/blocos/gestao/index.ts'
import { comBancoAuthNoBanco } from '../../src/servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoSistemaNoBanco,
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

describe('isolamento e RLS de public.toques_acao (GES.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('isola os quatro usuários, permite leitura a dono/rahz, gravação só ao dono em nome próprio e nega outros papéis', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // 1) Leitura pelos quatro usuários: donoA e membroAmbos(A) só veem A; donoB e membroAmbos(B) só veem B; equipeA vê 0 linhas.
    const donoA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx.select().from(toquesAcao),
    )
    expect(donoA.length).toBeGreaterThan(0)
    expect(donoA.every((linha) => linha.espacoId === DEMO_IDS.espacoA)).toBe(true)

    const equipeA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(toquesAcao),
    )
    expect(equipeA).toEqual([])

    const donoB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoB, (tx) =>
      tx.select().from(toquesAcao),
    )
    expect(donoB.length).toBeGreaterThan(0)
    expect(donoB.every((linha) => linha.espacoId === DEMO_IDS.espacoB)).toBe(true)

    const ambosA = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select().from(toquesAcao),
    )
    expect(ambosA.every((linha) => linha.espacoId === DEMO_IDS.espacoA)).toBe(true)

    const ambosB = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.membroAmbosAtivoB, (tx) =>
      tx.select().from(toquesAcao),
    )
    expect(ambosB.every((linha) => linha.espacoId === DEMO_IDS.espacoB)).toBe(true)

    // 2) Dono insere em nome próprio e a hora vem do banco (ignora tocado_em forjado).
    const dataFalsa = new Date('2000-01-01T00:00:00.000Z')
    const [inserido] = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      tx
        .insert(toquesAcao)
        .values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'dinheiro.em_atraso',
          membroId: DEMO_IDS.donoA,
          tocadoEm: dataFalsa,
        })
        .returning(),
    )
    expect(inserido?.membroId).toBe(DEMO_IDS.donoA)
    expect(inserido!.tocadoEm.getUTCFullYear()).toBeGreaterThanOrEqual(2025)

    // 3) Tentativa do dono de gravar em nome de outro membro (equipeA) -> 42501 (gatilho + RLS).
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(toquesAcao).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            indicadorId: 'dinheiro.em_atraso',
            membroId: DEMO_IDS.equipeA,
          }),
        ),
      '42501',
    )

    // 4) Tentativa de Rahz e equipe de inserir -> 42501.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
          tx.insert(toquesAcao).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            indicadorId: 'dinheiro.em_atraso',
            membroId: DEMO_IDS.membroAmbos,
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(toquesAcao).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            indicadorId: 'dinheiro.em_atraso',
            membroId: DEMO_IDS.equipeA,
          }),
        ),
      '42501',
    )

    // 5) Nenhum acesso para app_publico, app_auth ou app_sistema.
    await esperarErroPg(
      () =>
        comTransacaoPublicaNoBanco(banco!.db, CENARIO_DEMO.publicoA, (tx) =>
          tx.select().from(toquesAcao),
        ),
      '42501',
    )
    await esperarErroPg(
      () => comBancoAuthNoBanco(banco!.db, (tx) => tx.execute(sql`select * from public.toques_acao`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco!.db, DEMO_IDS.espacoA, (tx) =>
          tx.select().from(toquesAcao),
        ),
      '42501',
    )

    // 6) Troca de espaco_id bloqueada pelo gatilho mesmo como dono do banco.
    await esperarErroPg(
      () =>
        banco!.db
          .update(toquesAcao)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(toquesAcao.id, DEMO_IDS.toqueAcaoAtrasoA)),
      '42501',
    )

    // 7) CHECK recusa indicador_id fora do padrão.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.donoA, (tx) =>
          tx.insert(toquesAcao).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            indicadorId: 'INVAL-ID',
            membroId: DEMO_IDS.donoA,
          }),
        ),
      '23514',
    )
  })
})
