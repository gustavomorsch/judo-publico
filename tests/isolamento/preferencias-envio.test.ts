import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import {
  preferenciasEnvio,
  TIPO_EVENTO_PREFERENCIA_ALTERADA,
} from '../../src/blocos/comunicacao/index.ts'
import { eventos, gerarId, linhaDoTempo, registrarEvento } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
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

describe('COM.7: isolamento e permissões de preferencias_envio', () => {
  let banco: BancoTeste

  beforeEach(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  })

  afterEach(async () => {
    await banco.fechar()
  })

  it('quatro usuários: dono lê e grava em A; Rahz lê em A mas não grava; equipe recebe 0 linhas e 42501; dono B e membro com B ativo não veem A', async () => {
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // Dono A lê e grava no espaço A.
    const lidasDonoA = await executar(CENARIO_DEMO.donoA, (tx) => tx.select().from(preferenciasEnvio))
    expect(lidasDonoA.length).toBeGreaterThan(0)
    expect(lidasDonoA.every((l) => l.espacoId === DEMO_IDS.espacoA)).toBe(true)

    await executar(CENARIO_DEMO.donoA, (tx) =>
      tx.insert(preferenciasEnvio).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.carlaA,
        tipo: 'avisos',
        recebe: false,
        canal: 'dono',
      }),
    )

    // Rahz lê em A, mas recebe 42501 ao tentar inserir ou atualizar.
    const lidasRahzA = await executar(CENARIO_DEMO.membroAmbosAtivoA, (tx) => tx.select().from(preferenciasEnvio))
    expect(lidasRahzA.some((l) => l.pessoaId === DEMO_IDS.carlaA)).toBe(true)
    expect(lidasRahzA.every((l) => l.espacoId === DEMO_IDS.espacoA)).toBe(true)

    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
          tx.insert(preferenciasEnvio).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.carlaA,
            tipo: 'cuidado',
            recebe: false,
            canal: 'dono',
          }),
        ),
      '42501',
    )
    // Em UPDATE, a política RLS USING exige papel='dono': Rahz vê 0 linhas atualizáveis e nada muda.
    const atualizadasRahz = await executar(CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx
        .update(preferenciasEnvio)
        .set({ recebe: true })
        .where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1))
        .returning({ id: preferenciasEnvio.id }),
    )
    expect(atualizadasRahz).toEqual([])
    const [linhaOriginal] = await banco.db
      .select({ recebe: preferenciasEnvio.recebe })
      .from(preferenciasEnvio)
      .where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1))
    expect(linhaOriginal?.recebe).toBe(false)

    // Equipe A lê 0 linhas e recebe 42501 ao gravar.
    const lidasEquipeA = await executar(CENARIO_DEMO.equipeA, (tx) => tx.select().from(preferenciasEnvio))
    expect(lidasEquipeA).toEqual([])
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(preferenciasEnvio).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.carlaA,
            tipo: 'cuidado',
            recebe: false,
            canal: 'dono',
          }),
        ),
      '42501',
    )

    // Dono B e membro de ambos com B ativo leem apenas B, nunca A.
    for (const ctx of [CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
      const lidasB = await executar(ctx, (tx) => tx.select().from(preferenciasEnvio))
      expect(lidasB.length).toBeGreaterThan(0)
      expect(lidasB.every((l) => l.espacoId === DEMO_IDS.espacoB)).toBe(true)
    }

    // Dono A não pode DELETE nem TRUNCATE nem trocar espaco_id.
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx.delete(preferenciasEnvio).where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1)),
        ),
      '42501',
    )
    await esperarErroPg(
      () => executar(CENARIO_DEMO.donoA, (tx) => tx.execute(sql`truncate table public.preferencias_envio`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        banco.db
          .update(preferenciasEnvio)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1)),
      '42501',
    )
  })

  it('app_sistema só grava saída via whatsapp no espaço ativo, sem religar, sem outro canal, sem DELETE e sem ler sem espaço', async () => {
    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => tx.select().from(preferenciasEnvio))
    expect(semEspaco).toEqual([])

    // Pode inserir saída pelo whatsapp.
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.insert(preferenciasEnvio).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.carlaA,
        tipo: 'avisos',
        recebe: false,
        canal: 'whatsapp',
      }),
    )

    // Não pode gravar recebe=true nem canal='dono' nem DELETE.
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(preferenciasEnvio).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.carlaA,
            tipo: 'cuidado',
            recebe: true,
            canal: 'whatsapp',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.insert(preferenciasEnvio).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.carlaA,
            tipo: 'cuidado',
            recebe: false,
            canal: 'dono',
          }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.update(preferenciasEnvio).set({ recebe: true }).where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
          tx.delete(preferenciasEnvio).where(eq(preferenciasEnvio.id, DEMO_IDS.preferenciaEnvioA1)),
        ),
      '42501',
    )
  })

  it.each(['banco', 'linha do tempo'] as const)(
    'evento de preferência alterada: dono e Rahz leem, equipe e outros espaços não leem em %s',
    async (visao) => {
      const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

      const evento = await executar(CENARIO_DEMO.donoA, (tx) =>
        registrarEvento(tx, CENARIO_DEMO.donoA, {
          tipo: TIPO_EVENTO_PREFERENCIA_ALTERADA,
          pessoaId: DEMO_IDS.carlaA,
          alvoTipo: 'preferencia_envio',
          alvoId: DEMO_IDS.preferenciaEnvioA1,
          dados: { tipo: 'avisos', recebe: false, canal: 'dono' },
        }),
      )

      const ler = async (ctx: ContextoSessao) =>
        visao === 'banco'
          ? executar(ctx, (tx) =>
              tx
                .select({ id: eventos.id })
                .from(eventos)
                .where(and(eq(eventos.espacoId, ctx.espacoId), eq(eventos.id, evento.id))),
            )
          : (await linhaDoTempo(DEMO_IDS.carlaA, executar, ctx)).eventos.filter((e) => e.id === evento.id)

      expect(await ler(CENARIO_DEMO.donoA)).toMatchObject([{ id: evento.id }])
      expect(await ler(CENARIO_DEMO.membroAmbosAtivoA)).toMatchObject([{ id: evento.id }])
      expect(await ler(CENARIO_DEMO.equipeA)).toEqual([])
      expect(await ler(CENARIO_DEMO.donoB)).toEqual([])
      expect(await ler(CENARIO_DEMO.membroAmbosAtivoB)).toEqual([])
    },
  )
})
