import { and, asc, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { grupos } from '../agenda/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import {
  assinaturas,
  atualizarPausa,
  atualizarRegraPeriodo,
  calcularValorComDescontoPeriodo,
  cobrancaItens,
  criarPausa,
  criarRegraPeriodo,
  dataEstaNoPeriodoInclusivo,
  gerarCobrancasDoEspacoNoBanco,
  listarPausasAssinatura,
  listarPausasEspaco,
  listarRegrasPeriodo,
  montarDescricaoItemCobrancaComRegra,
  obterPlanoEPagamentoPessoa,
  pausas,
  resolverExcecaoCompetencia,
  TIPOS_EVENTO_PAUSA,
  TIPOS_EVENTO_REGRA_PERIODO,
} from './index.ts'

const AGORA_BASE = new Date('2026-06-01T15:00:00.000Z')

function criarExecucaoBanco(banco: BancoTeste) {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarEnvTeste(): Bindings {
  return {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'segredo-din11-ferias-e-pausas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_din11',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }
}

async function autenticar(
  app: ReturnType<typeof criarApp>,
  env: Bindings,
  codigos: Array<{ email: string; codigo: string }>,
  tarefas: Promise<unknown>[],
  email: string,
): Promise<string> {
  const resPedir = await app.request(
    'http://localhost/api/auth/pedir-codigo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.91' },
      body: JSON.stringify({ email }),
    },
    env,
  )
  expect(resPedir.status).toBe(200)
  await Promise.all(tarefas.splice(0))
  const codigo = codigos.filter((c) => c.email === email).at(-1)?.codigo
  expect(codigo).toMatch(/^\d{6}$/)

  const resVerificar = await app.request(
    'http://localhost/api/auth/verificar-codigo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.91' },
      body: JSON.stringify({ email, codigo }),
    },
    env,
  )
  expect(resVerificar.status).toBe(200)
  const cookies = (
    resVerificar.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie?.() ?? [resVerificar.headers.get('set-cookie') ?? '']
  return cookies
    .filter(Boolean)
    .map((c) => c.split(';', 1)[0]!)
    .join('; ')
}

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

describe('regras puras de férias, pausas e exceções (DIN.11)', () => {
  it('calcula desconto percentual com arredondamento half-up e piso de 1 centavo', () => {
    // 50% de R$ 150,00 = R$ 75,00
    expect(calcularValorComDescontoPeriodo(15000, 50)).toBe(7500)
    // 33% de R$ 99,99 = 9999 - round(3299.67) = 9999 - 3300 = 6699 (R$ 66,99)
    expect(calcularValorComDescontoPeriodo(9999, 33)).toBe(6699)
    // Empate de meio centavo (50% de R$ 0,03 = 1,5 centavo -> abate 2 -> fica 1 centavo)
    expect(calcularValorComDescontoPeriodo(3, 50)).toBe(1)
    // Piso nunca abaixo de 1 centavo (99% de 1 centavo -> continua 1 centavo)
    expect(calcularValorComDescontoPeriodo(1, 99)).toBe(1)
  })

  it('monta descrição do item com nome da regra entre parênteses', () => {
    expect(montarDescricaoItemCobrancaComRegra('Mensal Sede', '2026-07-01', 'Férias de julho')).toBe(
      'Mensal Sede 07/2026 (Férias de julho)',
    )
  })

  it('aplica período inclusivo nas bordas: inicio, fim, um dia antes e um dia depois', () => {
    expect(dataEstaNoPeriodoInclusivo('2026-07-01', '2026-07-01', '2026-07-31')).toBe(true)
    expect(dataEstaNoPeriodoInclusivo('2026-07-31', '2026-07-01', '2026-07-31')).toBe(true)
    expect(dataEstaNoPeriodoInclusivo('2026-06-30', '2026-07-01', '2026-07-31')).toBe(false)
    expect(dataEstaNoPeriodoInclusivo('2026-08-01', '2026-07-01', '2026-07-31')).toBe(false)
  })

  it('respeita prioridade pausa individual > regra do local (inclusive normal) > regra geral', () => {
    const regraGeral = {
      id: 'r-geral',
      nome: 'Férias de julho',
      inicio: '2026-07-01',
      fim: '2026-07-31',
      regra: 'pausar' as const,
      percentual: null,
      localId: null,
      ativa: true,
    }
    const regraLocalNormal = {
      id: 'r-local',
      nome: 'Colégio X normal',
      inicio: '2026-07-01',
      fim: '2026-07-31',
      regra: 'normal' as const,
      percentual: null,
      localId: 'local-x',
      ativa: true,
    }
    const pausa = {
      id: 'p-1',
      assinaturaId: 'a-1',
      inicio: '2026-07-01',
      fim: '2026-07-31',
      ativa: true,
    }

    // Sem pausa e no local X: regra local 'normal' vence regra geral 'pausar'.
    expect(
      resolverExcecaoCompetencia({
        vencimento: '2026-07-10',
        localId: 'local-x',
        pausasAssinatura: [],
        regrasEspaco: [regraGeral, regraLocalNormal],
      }),
    ).toEqual({ acao: 'normal', origem: 'regra_local', regraId: 'r-local' })

    // Com pausa individual no local X: pausa individual vence regra local 'normal'.
    expect(
      resolverExcecaoCompetencia({
        vencimento: '2026-07-10',
        localId: 'local-x',
        pausasAssinatura: [pausa],
        regrasEspaco: [regraGeral, regraLocalNormal],
      }),
    ).toEqual({ acao: 'pausar', origem: 'pausa', pausaId: 'p-1' })

    // Outro local sem regra específica: cai na regra geral 'pausar'.
    expect(
      resolverExcecaoCompetencia({
        vencimento: '2026-07-10',
        localId: 'local-sede',
        pausasAssinatura: [],
        regrasEspaco: [regraGeral, regraLocalNormal],
      }),
    ).toEqual({ acao: 'pausar', origem: 'regra_geral', regraId: 'r-geral' })
  })
})

describe('férias, pausas, exceções e geração de cobranças no banco (DIN.11)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  async function limparDadosDinheiroBase(b: BancoTeste) {
    await b.db.execute(
      sql`truncate table public.pausas, public.regras_periodo, public.acordos, public.recebimentos, public.cobranca_itens, public.cobrancas`,
    )
  }

  it('CA1: regra "Férias de julho: desconto de 50%" gera julho com metade do valor, arredondamento exato e descrição com nome da regra', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    // Limpa cobrança prévia de junho/julho e ajusta assinaturas:
    // assinaturaA1 = R$ 150,00 (dia 10) e assinaturaA2 = R$ 99,99 (dia 10).
    await banco.db
      .update(assinaturas)
      .set({ valorCombinadoCentavos: 15000, diaVencimento: 10, inicioEm: '2026-05-01' })
      .where(eq(assinaturas.id, DEMO_IDS.assinaturaA1))
    await banco.db
      .update(assinaturas)
      .set({ valorCombinadoCentavos: 9999, diaVencimento: 10, inicioEm: '2026-05-01' })
      .where(eq(assinaturas.id, DEMO_IDS.assinaturaA2))

    // Cria regra "Férias de julho" com 50% de desconto.
    const regraCriada = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Férias de julho',
      inicio: '2026-07-01',
      fim: '2026-07-31',
      regra: 'desconto',
      percentual: 50,
    })
    expect(regraCriada.ok).toBe(true)

    // Também cria regra de 33% em agosto para provar o arredondamento de R$ 99,99 -> R$ 66,99.
    const regraAgosto = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Promoção de agosto',
      inicio: '2026-08-01',
      fim: '2026-08-31',
      regra: 'desconto',
      percentual: 33,
    })
    expect(regraAgosto.ok).toBe(true)

    // Roda a rotina com relógio simulado em junho (30/06 -> 10 dias antes de 10/07).
    const resumoJunho = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-06-30T15:00:00.000Z'),
      }),
    )
    expect(resumoJunho.itensCriados).toBe(4) // 2 de junho + 2 de julho

    const itensJulho = await banco.db
      .select({
        assinaturaId: cobrancaItens.assinaturaId,
        valorCentavos: cobrancaItens.valorCentavos,
        descricao: cobrancaItens.descricao,
        competencia: cobrancaItens.competencia,
      })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.competencia, '2026-07-01'),
        ),
      )
      .orderBy(asc(cobrancaItens.assinaturaId))

    expect(itensJulho).toEqual([
      {
        assinaturaId: DEMO_IDS.assinaturaA1,
        valorCentavos: 7500, // 50% de R$ 150,00 = R$ 75,00
        descricao: 'Mensal Sede 07/2026 (Férias de julho)',
        competencia: '2026-07-01',
      },
      {
        assinaturaId: DEMO_IDS.assinaturaA2,
        valorCentavos: 4999, // 9999 - round(4999.5) = 9999 - 5000 = 4999
        descricao: 'Mensal Sede 07/2026 (Férias de julho)',
        competencia: '2026-07-01',
      },
    ])

    // Roda em 31/07 para gerar agosto com 33%: R$ 99,99 -> R$ 66,99 (6699 centavos).
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-07-31T15:00:00.000Z'),
      }),
    )
    const itemAgostoA2 = await banco.db
      .select({ valorCentavos: cobrancaItens.valorCentavos, descricao: cobrancaItens.descricao })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.assinaturaId, DEMO_IDS.assinaturaA2),
          eq(cobrancaItens.competencia, '2026-08-01'),
        ),
      )
    expect(itemAgostoA2).toEqual([
      { valorCentavos: 6699, descricao: 'Mensal Sede 08/2026 (Promoção de agosto)' },
    ])
  })

  it('CA2: regra "pausar" em janeiro não cria item de janeiro para nenhuma assinatura recorrente, mas não altera pacotes de créditos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-12-01T15:00:00.000Z') })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    const criada = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Recesso de janeiro',
      inicio: '2027-01-01',
      fim: '2027-01-31',
      regra: 'pausar',
    })
    expect(criada.ok).toBe(true)

    // Cria uma assinatura de pacote de créditos começando em 15/01/2027 para provar que créditos não mudam.
    const assinaturaCreditosId = gerarId()
    await banco.db.insert(assinaturas).values({
      id: assinaturaCreditosId,
      espacoId: DEMO_IDS.espacoA,
      vinculoId: DEMO_IDS.vinculoA4,
      ofertaId: DEMO_IDS.ofertaCreditosA,
      descontoId: null,
      valorCombinadoCentavos: 32000,
      pagadorId: DEMO_IDS.carlaA,
      recebedor: 'espaco',
      organizacaoRecebedoraId: null,
      diaVencimento: 15,
      creditosSaldo: 10,
      inicioEm: '2027-01-15',
      fimEm: null,
    })

    // Roda a rotina em 15/01/2027: janeiro pausado para todas as recorrentes; pacote de créditos gera normalmente.
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-15T15:00:00.000Z'),
      }),
    )

    const itensJan = await banco.db
      .select({
        assinaturaId: cobrancaItens.assinaturaId,
        valorCentavos: cobrancaItens.valorCentavos,
      })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.competencia, '2027-01-01'),
        ),
      )

    expect(itensJan).toEqual([
      { assinaturaId: assinaturaCreditosId, valorCentavos: 32000 },
    ])
  })

  it('CA3: pausa individual de 01/12 a 31/01 por lesão pula dezembro e janeiro só daquele cadastro e retoma em fevereiro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: new Date('2026-11-15T15:00:00.000Z') })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    const pausaCriada = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-12-01',
      fim: '2027-01-31',
      motivo: 'lesao',
    })
    expect(pausaCriada.ok).toBe(true)

    // Roda em dezembro (05/12), janeiro (05/01) e fevereiro (05/02).
    for (const dataIso of ['2026-12-05', '2027-01-05', '2027-02-05']) {
      await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date(`${dataIso}T15:00:00.000Z`),
        }),
      )
    }

    const itensA1 = await banco.db
      .select({ competencia: cobrancaItens.competencia })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.assinaturaId, DEMO_IDS.assinaturaA1),
        ),
      )
      .orderBy(asc(cobrancaItens.competencia))
    expect(itensA1.map((i) => i.competencia)).toEqual(['2027-02-01'])

    const itensA2 = await banco.db
      .select({ competencia: cobrancaItens.competencia })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.assinaturaId, DEMO_IDS.assinaturaA2),
        ),
      )
      .orderBy(asc(cobrancaItens.competencia))
    expect(itensA2.map((i) => i.competencia)).toEqual(['2026-12-01', '2027-01-01', '2027-02-01'])
  })

  it('CA4: regra ligada ao local "Colégio X" muda só cobranças daquele local, e regra local "normal" sobrepõe regra geral "pausar"', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    // vinculoA1 e vinculoA2 estão no Colégio X (seed); cria grupo e vínculo na Sede (localA) para comparar os dois locais.
    const grupoSedeId = gerarId()
    const vinculoSedeId = gerarId()
    const assinaturaSedeId = gerarId()
    await banco.db.insert(grupos).values({
      id: grupoSedeId,
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localA,
      nome: 'Infantil Sede',
      diasSemana: [2, 4],
      horaInicio: '15:00',
      duracaoMin: 60,
      inicioEm: '2026-01-01',
      fimEm: null,
    })
    await banco.db.insert(vinculos).values({
      id: vinculoSedeId,
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.bentoA,
      grupoId: grupoSedeId,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-05-01',
      fimEm: null,
    })
    await banco.db.insert(assinaturas).values({
      id: assinaturaSedeId,
      espacoId: DEMO_IDS.espacoA,
      vinculoId: vinculoSedeId,
      ofertaId: DEMO_IDS.ofertaMensalSedeA,
      descontoId: null,
      valorCombinadoCentavos: 20000,
      pagadorId: DEMO_IDS.carlaA,
      recebedor: 'espaco',
      organizacaoRecebedoraId: null,
      diaVencimento: 10,
      creditosSaldo: null,
      inicioEm: '2026-05-01',
      fimEm: null,
    })

    // Julho: regra somente no Colégio X com desconto de 50% -> Colégio X (assinaturaA1) metade, Sede (assinaturaSedeId) cheio.
    const regraLocalJulho = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Férias Colégio X',
      inicio: '2026-07-01',
      fim: '2026-07-31',
      regra: 'desconto',
      percentual: 50,
      localId: DEMO_IDS.localColegioX,
    })
    expect(regraLocalJulho.ok).toBe(true)

    // Agosto: regra geral 'pausar' + regra local no Colégio X 'normal' -> Sede pausada, Colégio X cobra normal!
    const regraGeralAgosto = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Recesso geral agosto',
      inicio: '2026-08-01',
      fim: '2026-08-31',
      regra: 'pausar',
      localId: null,
    })
    expect(regraGeralAgosto.ok).toBe(true)
    const regraLocalAgostoNormal = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Colégio X funciona em agosto',
      inicio: '2026-08-01',
      fim: '2026-08-31',
      regra: 'normal',
      localId: DEMO_IDS.localColegioX,
    })
    expect(regraLocalAgostoNormal.ok).toBe(true)

    // Roda em 05/07 (julho) e 05/08 (agosto).
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-07-05T15:00:00.000Z'),
      }),
    )
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-08-05T15:00:00.000Z'),
      }),
    )

    const itensJulho = await banco.db
      .select({
        assinaturaId: cobrancaItens.assinaturaId,
        valorCentavos: cobrancaItens.valorCentavos,
        descricao: cobrancaItens.descricao,
      })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.competencia, '2026-07-01'),
        ),
      )
    const mapaJulho = new Map(itensJulho.map((i) => [i.assinaturaId, i]))
    // Sede (localA) não mudou:
    expect(mapaJulho.get(assinaturaSedeId)).toEqual({
      assinaturaId: assinaturaSedeId,
      valorCentavos: 20000,
      descricao: 'Mensal Sede 07/2026',
    })
    // Colégio X (assinaturaA1) teve desconto de 50%:
    expect(mapaJulho.get(DEMO_IDS.assinaturaA1)).toEqual({
      assinaturaId: DEMO_IDS.assinaturaA1,
      valorCentavos: 9000,
      descricao: 'Mensal Sede 07/2026 (Férias Colégio X)',
    })

    // Agosto: apenas assinaturas do Colégio X (A1 e A2) cobradas no valor cheio; Sede pausada pela regra geral.
    const itensAgosto = await banco.db
      .select({
        assinaturaId: cobrancaItens.assinaturaId,
        valorCentavos: cobrancaItens.valorCentavos,
        descricao: cobrancaItens.descricao,
      })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.competencia, '2026-08-01'),
        ),
      )
      .orderBy(asc(cobrancaItens.assinaturaId))
    expect(itensAgosto).toEqual([
      {
        assinaturaId: DEMO_IDS.assinaturaA1,
        valorCentavos: 18000,
        descricao: 'Mensal Sede 08/2026',
      },
      {
        assinaturaId: DEMO_IDS.assinaturaA2,
        valorCentavos: 16200,
        descricao: 'Mensal Sede 08/2026',
      },
    ])
  })

  it('bordas de data na geração, reexecuções idempotentes, efeito não retroativo e orçamento de paginação sem travar por pausas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    // Ajusta assinaturaA1 para vencer dia 10 e assinaturaA2 para vencer dia 11; cria regra de 10/07 a 10/07 (1 único dia!).
    await banco.db
      .update(assinaturas)
      .set({ diaVencimento: 10, valorCombinadoCentavos: 10000, inicioEm: '2026-05-01' })
      .where(eq(assinaturas.id, DEMO_IDS.assinaturaA1))
    await banco.db
      .update(assinaturas)
      .set({ diaVencimento: 11, valorCombinadoCentavos: 10000, inicioEm: '2026-05-01' })
      .where(eq(assinaturas.id, DEMO_IDS.assinaturaA2))

    await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Dia exato 10/07',
      inicio: '2026-07-10',
      fim: '2026-07-10',
      regra: 'desconto',
      percentual: 50,
    })

    // Roda em 05/07: vencimento 10/07 cai na borda (inicio === fim === 10/07 -> desconto), 11/07 fica 1 dia fora (cheio).
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-07-05T15:00:00.000Z'),
      }),
    )
    const itensJul = await banco.db
      .select({ assinaturaId: cobrancaItens.assinaturaId, valorCentavos: cobrancaItens.valorCentavos })
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.competencia, '2026-07-01')))
    const mapaJul = new Map(itensJul.map((i) => [i.assinaturaId, i.valorCentavos]))
    expect(mapaJul.get(DEMO_IDS.assinaturaA1)).toBe(5000)
    expect(mapaJul.get(DEMO_IDS.assinaturaA2)).toBe(10000)

    // Efeito não retroativo: pausar assinaturaA2 para julho DEPOIS que a cobrança já saiu não altera a cobrança existente.
    const pausaTardia = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA2, {
      inicio: '2026-07-01',
      fim: '2026-07-31',
      motivo: 'viagem',
    })
    expect(pausaTardia.ok).toBe(true)
    const aindaExiste = await banco.db
      .select({ valorCentavos: cobrancaItens.valorCentavos })
      .from(cobrancaItens)
      .where(
        and(
          eq(cobrancaItens.espacoId, DEMO_IDS.espacoA),
          eq(cobrancaItens.assinaturaId, DEMO_IDS.assinaturaA2),
          eq(cobrancaItens.competencia, '2026-07-01'),
        ),
      )
    expect(aindaExiste).toEqual([{ valorCentavos: 10000 }])

    // Orçamento de paginação (simula limite pequeno: 2 páginas x 2 = 4 assinaturas) com 5 pausadas na frente (dia 5)
    // e 1 assinatura ativa atrás (dia 20): a ativa DEVE ser gerada porque pausadas são puladas em SQL!
    await limparDadosDinheiroBase(banco)
    const pausaAssinaturaA1 = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-09-01',
      fim: '2026-09-30',
      motivo: 'viagem',
    })
    expect(pausaAssinaturaA1.ok).toBe(true)

    // Cria 4 pessoas + vínculos + assinaturas pausadas com diaVencimento = 5 (na frente na ordenação)
    // e 1 ativa sem pausa com diaVencimento = 20 (atrás na ordenação).
    for (let i = 0; i < 4; i += 1) {
      const pId = gerarId()
      const vId = gerarId()
      const aId = gerarId()
      await banco.db.insert(pessoas).values({
        id: pId,
        espacoId: DEMO_IDS.espacoA,
        nome: `Pausado Lote ${i + 1}`,
        nomeBusca: `pausado lote ${i + 1}`,
      })
      await banco.db.insert(vinculos).values({
        id: vId,
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localA,
        inicioEm: '2026-05-01',
      })
      await banco.db.insert(assinaturas).values({
        id: aId,
        espacoId: DEMO_IDS.espacoA,
        vinculoId: vId,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        valorCombinadoCentavos: 15000,
        pagadorId: pId,
        recebedor: 'espaco',
        diaVencimento: 5,
        inicioEm: '2026-05-01',
      })
      await criarPausa(executar, CENARIO_DEMO.donoA, aId, {
        inicio: '2026-09-01',
        fim: '2026-09-30',
        motivo: 'outro',
      })
    }

    await banco.db
      .update(assinaturas)
      .set({ diaVencimento: 20 })
      .where(eq(assinaturas.id, DEMO_IDS.assinaturaA2))

    // Executa 2 vezes no mesmo dia e em dia seguinte com limitePorPagina = 2, maxPaginas = 2 (máx 4 assinaturas).
    // Com 5 pausadas na frente, o filtro SQL pula as pausadas e gera assinaturaA2 imediatamente sem truncar!
    const r1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-09-12T15:00:00.000Z'),
        limitePorPagina: 2,
        maxPaginas: 2,
      }),
    )
    expect(r1.itensCriados).toBe(1)
    expect(r1.truncado).toBe(false)

    // Reexecução no mesmo dia e no dia seguinte: 0 itens criados, 0 assinaturas reavaliadas.
    const r2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-09-12T18:00:00.000Z'),
        limitePorPagina: 2,
        maxPaginas: 2,
      }),
    )
    const r3 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-09-13T15:00:00.000Z'),
        limitePorPagina: 2,
        maxPaginas: 2,
      }),
    )
    expect(r2.itensCriados).toBe(0)
    expect(r2.assinaturasAvaliadas).toBe(0)
    expect(r3.itensCriados).toBe(0)
    expect(r3.assinaturasAvaliadas).toBe(0)
  })

  it('recusa sobreposição no mesmo alcance e na mesma assinatura, aceita após encerrar e grava eventos sem texto livre nem motivo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    await limparDadosDinheiroBase(banco)
    const executar = criarExecucaoBanco(banco)

    const r1 = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Férias sensíveis segredo',
      inicio: '2026-10-01',
      fim: '2026-10-31',
      regra: 'desconto',
      percentual: 40,
    })
    expect(r1.ok).toBe(true)
    if (!r1.ok) return

    // Sobreposição geral (inclusive 1 dia de borda 31/10) é recusada com 409.
    const sobreposta = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Outra geral',
      inicio: '2026-10-31',
      fim: '2026-11-10',
      regra: 'pausar',
    })
    expect(sobreposta).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Regra de local no mesmo período É permitida (alcances diferentes).
    const localMesmoPeriodo = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Local normal',
      inicio: '2026-10-01',
      fim: '2026-10-31',
      regra: 'normal',
      localId: DEMO_IDS.localColegioX,
    })
    expect(localMesmoPeriodo.ok).toBe(true)

    // Outra regra no MESMO local e período sobreposto é recusada.
    const localSobreposta = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Local duplicada',
      inicio: '2026-10-15',
      fim: '2026-11-05',
      regra: 'pausar',
      localId: DEMO_IDS.localColegioX,
    })
    expect(localSobreposta).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Encerrar a regra geral libera o período para nova regra geral.
    const encerrada = await atualizarRegraPeriodo(executar, CENARIO_DEMO.donoA, r1.dados.id, {
      ativa: false,
    })
    expect(encerrada.ok).toBe(true)

    const novaAposEncerrar = await criarRegraPeriodo(executar, CENARIO_DEMO.donoA, {
      nome: 'Nova geral após encerrar',
      inicio: '2026-10-01',
      fim: '2026-10-31',
      regra: 'pausar',
    })
    expect(novaAposEncerrar.ok).toBe(true)

    // Pausas sobrepostas na mesma assinatura são recusadas; encerrar libera o período.
    const p1 = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-11-01',
      fim: '2026-11-30',
      motivo: 'lesao',
    })
    expect(p1.ok).toBe(true)
    if (!p1.ok) return

    const pSobreposta = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-11-15',
      fim: '2026-12-15',
      motivo: 'viagem',
    })
    expect(pSobreposta).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    const pEncerrada = await atualizarPausa(executar, CENARIO_DEMO.donoA, p1.dados.id, {
      ativa: false,
    })
    expect(pEncerrada.ok).toBe(true)

    const pNova = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-11-01',
      fim: '2026-11-30',
      motivo: 'viagem',
    })
    expect(pNova.ok).toBe(true)

    // Eventos nunca levam o nome livre da regra nem o motivo da pausa.
    const listaEventos = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados })
      .from(eventos)
      .where(eq(eventos.espacoId, DEMO_IDS.espacoA))

    const eventosDin11 = listaEventos.filter(
      (e) =>
        Object.values(TIPOS_EVENTO_REGRA_PERIODO).includes(e.tipo as never) ||
        Object.values(TIPOS_EVENTO_PAUSA).includes(e.tipo as never),
    )
    expect(eventosDin11.length).toBeGreaterThanOrEqual(5)
    const textoEventos = JSON.stringify(eventosDin11)
    expect(textoEventos).not.toContain('Férias sensíveis segredo')
    expect(textoEventos).not.toContain('lesao')
    expect(textoEventos).not.toContain('viagem')
  })

  it('CHECKs no banco recusam regra/percentual inconsistente, fim < inicio, motivo inválido e pausa ativa sem assinatura', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })

    // Desconto sem percentual
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.regras_periodo (id, espaco_id, nome, inicio, fim, regra, percentual)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Inválida', '2026-07-01', '2026-07-31', 'desconto', null)
        `),
      '23514',
    )
    // Pausar com percentual preenchido
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.regras_periodo (id, espaco_id, nome, inicio, fim, regra, percentual)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Inválida 2', '2026-07-01', '2026-07-31', 'pausar', 50)
        `),
      '23514',
    )
    // fim < inicio
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.regras_periodo (id, espaco_id, nome, inicio, fim, regra, percentual)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Invertida', '2026-07-31', '2026-07-01', 'pausar', null)
        `),
      '23514',
    )
    // Motivo de pausa fora da lista fechada
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.pausas (id, espaco_id, assinatura_id, inicio, fim, motivo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.assinaturaA1}::uuid, '2026-07-01', '2026-07-31', 'texto livre proibido')
        `),
      '23514',
    )
    // Pausa ativa com assinatura_id nulo
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.pausas (id, espaco_id, assinatura_id, inicio, fim, motivo, ativa)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, null, '2026-07-01', '2026-07-31', null, true)
        `),
      '23514',
    )
  })

  it('LGPD: prévia conta pausas, exportação inclui pausas e exclusão limpa motivo ("lesao") mantendo o registro histórico', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecucaoBanco(banco)

    // Cria pausa com motivo 'lesao' (dado de saúde) na assinatura do Gabriel (filhoA1).
    const pausaLesao = await criarPausa(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1, {
      inicio: '2026-12-01',
      fim: '2027-01-31',
      motivo: 'lesao',
    })
    expect(pausaLesao.ok).toBe(true)
    if (!pausaLesao.ok) return

    const previa = await executar(CENARIO_DEMO.donoA, (tx) =>
      previaTitular(tx, CENARIO_DEMO.donoA, DEMO_IDS.filhoA1),
    )
    expect(previa.contagens.pausas).toBe(1)

    const exportado = await executar(CENARIO_DEMO.donoA, (tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, DEMO_IDS.filhoA1, ['dinheiro']),
    )
    expect(exportado.blocos.dinheiro?.pausas).toHaveLength(1)
    expect(exportado.blocos.dinheiro?.pausas?.[0]).toMatchObject({
      id: pausaLesao.dados.id,
      motivo: 'lesao',
    })

    // Apaga o titular Gabriel: a pausa PERMANECE na tabela, mas motivo = NULL, ativa = false e assinatura_id = NULL.
    await executar(CENARIO_DEMO.donoA, (tx) =>
      apagarTitular(tx, CENARIO_DEMO.donoA, DEMO_IDS.filhoA1, 'Gabriel Exemplo'),
    )

    const pausasPreservadas = await banco.db
      .select({
        id: pausas.id,
        assinaturaId: pausas.assinaturaId,
        motivo: pausas.motivo,
        ativa: pausas.ativa,
        inicio: pausas.inicio,
        fim: pausas.fim,
      })
      .from(pausas)
      .where(and(eq(pausas.espacoId, DEMO_IDS.espacoA), eq(pausas.id, pausaLesao.dados.id)))

    expect(pausasPreservadas).toEqual([
      {
        id: pausaLesao.dados.id,
        assinaturaId: null,
        motivo: null,
        ativa: false,
        inicio: '2026-12-01',
        fim: '2027-01-31',
      },
    ])
  })

  it('HTTP e autorização: equipe recebe 403 em todas as rotas de regras e pausas; dono opera e recebe 404 para outro espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })

    const codigos: Array<{ email: string; codigo: string }> = []
    const tarefas: Promise<unknown>[] = []
    const env = criarEnvTeste()
    const app = criarApp({
      executarBancoAuth: (_env, fn) =>
        comBancoAuthNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) =>
          fn(tx as unknown as TransacaoNodePg),
        ),
      executarTransacao: (_env, contexto, fn) =>
        comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacaoSistema: (_env, espacoId, fn) =>
        comTransacaoSistemaNoBanco(banco!.db, espacoId, (tx) =>
          fn(tx as unknown as TransacaoNodePg),
        ),
      agora: () => AGORA_BASE,
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const match = corpo.text?.match(/\b(\d{6})\b/)
        if (corpo.to?.[0] && match?.[1]) {
          codigos.push({ email: corpo.to[0], codigo: match[1] })
        }
        return new Response(JSON.stringify({ id: 'mail_din11' }), { status: 200 })
      },
      agendarSegundoPlano: (p) => {
        tarefas.push(p)
      },
    })

    const cookieEquipe = await autenticar(app, env, codigos, tarefas, DEMO_EMAILS.equipeA)
    const cookieDono = await autenticar(app, env, codigos, tarefas, DEMO_EMAILS.donoA)

    const rotasRestritas: Array<[string, string, unknown?]> = [
      ['GET', '/api/regras-periodo'],
      [
        'POST',
        '/api/regras-periodo',
        { nome: 'Teste', inicio: '2026-10-01', fim: '2026-10-31', regra: 'pausar' },
      ],
      ['PATCH', `/api/regras-periodo/${DEMO_IDS.regraFeriasJulhoA}`, { ativa: false }],
      ['GET', `/api/assinaturas/${DEMO_IDS.assinaturaA1}/pausas`],
      [
        'POST',
        `/api/assinaturas/${DEMO_IDS.assinaturaA1}/pausas`,
        { inicio: '2026-10-01', fim: '2026-10-31', motivo: 'viagem' },
      ],
      ['GET', '/api/pausas'],
      ['PATCH', `/api/pausas/${DEMO_IDS.pausaA1}`, { ativa: false }],
    ]

    for (const [metodo, caminho, corpo] of rotasRestritas) {
      const res = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: {
            cookie: cookieEquipe,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          body: corpo ? JSON.stringify(corpo) : undefined,
        },
        env,
      )
      expect(res.status, `${metodo} ${caminho} para equipe`).toBe(403)
    }

    // Dono lista regras (inclui seed) e cria uma nova regra + encerra.
    const resListarRegras = await app.request(
      'http://localhost/api/regras-periodo',
      { headers: { cookie: cookieDono } },
      env,
    )
    expect(resListarRegras.status).toBe(200)
    const dadosRegras = (await resListarRegras.json()) as { regras: Array<{ id: string; nome: string }> }
    expect(dadosRegras.regras.map((r) => r.nome)).toContain('Férias de julho')

    const resCriarRegra = await app.request(
      'http://localhost/api/regras-periodo',
      {
        method: 'POST',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Recesso de outubro',
          inicio: '2026-10-01',
          fim: '2026-10-15',
          regra: 'desconto',
          percentual: 25,
        }),
      },
      env,
    )
    expect(resCriarRegra.status).toBe(201)
    const { regra: criada } = (await resCriarRegra.json()) as { regra: { id: string } }

    const resEncerrarRegra = await app.request(
      `http://localhost/api/regras-periodo/${criada.id}`,
      {
        method: 'PATCH',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativa: false }),
      },
      env,
    )
    expect(resEncerrarRegra.status).toBe(200)

    // Dono cria pausa na assinaturaA1, lista pela assinatura e pelo espaço, vê na ficha e encerra.
    const resCriarPausa = await app.request(
      `http://localhost/api/assinaturas/${DEMO_IDS.assinaturaA1}/pausas`,
      {
        method: 'POST',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inicio: '2026-11-01', fim: '2026-11-30', motivo: 'lesao' }),
      },
      env,
    )
    expect(resCriarPausa.status).toBe(201)
    const { pausa: pausaCriada } = (await resCriarPausa.json()) as { pausa: { id: string } }

    const resListarPausasAss = await app.request(
      `http://localhost/api/assinaturas/${DEMO_IDS.assinaturaA1}/pausas`,
      { headers: { cookie: cookieDono } },
      env,
    )
    expect(resListarPausasAss.status).toBe(200)
    expect(((await resListarPausasAss.json()) as { pausas: unknown[] }).pausas).toHaveLength(1)

    const resListarPausasEspaco = await app.request(
      'http://localhost/api/pausas',
      { headers: { cookie: cookieDono } },
      env,
    )
    expect(resListarPausasEspaco.status).toBe(200)
    const dadosPausasEspaco = (await resListarPausasEspaco.json()) as {
      pausas: Array<{ id: string; pessoaNome: string | null }>
    }
    expect(dadosPausasEspaco.pausas.some((p) => p.id === pausaCriada.id)).toBe(true)

    // Verifica que obterPlanoEPagamentoPessoa devolve a pausa vigente/futura na assinatura.
    const executar = criarExecucaoBanco(banco)
    const plano = await obterPlanoEPagamentoPessoa(executar, CENARIO_DEMO.donoA, DEMO_IDS.filhoA1, {
      agora: AGORA_BASE,
    })
    expect(plano.ok).toBe(true)
    if (plano.ok) {
      expect(plano.dados.vinculos[0]?.vigente?.pausas?.map((p) => p.id)).toContain(pausaCriada.id)
    }

    const resEncerrarPausa = await app.request(
      `http://localhost/api/pausas/${pausaCriada.id}`,
      {
        method: 'PATCH',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativa: false }),
      },
      env,
    )
    expect(resEncerrarPausa.status).toBe(200)

    // Cross-space: dono de A recebe 404 ao tentar alterar regra ou pausa de B.
    const resRegraB = await app.request(
      `http://localhost/api/regras-periodo/${DEMO_IDS.regraFeriasJulhoB}`,
      {
        method: 'PATCH',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativa: false }),
      },
      env,
    )
    expect(resRegraB.status).toBe(404)

    const resPausaB = await app.request(
      `http://localhost/api/pausas/${DEMO_IDS.pausaB1}`,
      {
        method: 'PATCH',
        headers: { cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativa: false }),
      },
      env,
    )
    expect(resPausaB.status).toBe(404)

    // Confirma serviço listarRegrasPeriodo e listarPausasEspaco diretamente.
    const rLista = await listarRegrasPeriodo(executar, CENARIO_DEMO.donoA, { agora: AGORA_BASE })
    const pLista = await listarPausasEspaco(executar, CENARIO_DEMO.donoA, { agora: AGORA_BASE })
    const pAss = await listarPausasAssinatura(executar, CENARIO_DEMO.donoA, DEMO_IDS.assinaturaA1)
    expect(rLista.ok && pLista.ok && pAss.ok).toBe(true)
  })
})
