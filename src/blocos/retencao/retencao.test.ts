import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import {
  AGORA_RET,
  calcularRiscos,
  lancarAulas,
  lancarQuedaDaAna,
  lerAlerta,
  adiarCobrancas,
  semearRetencao,
  tornarTitular,
} from '../../../tests/fixtures/retencao.ts'
import { criarPiorCasoAlertas, NOME_ALERTA_LIMITE } from '../../../tests/fixtures/retencao.pior-caso.ts'
import { PACOTE_ARTES_MARCIAIS, PACOTES_POR_ID, type Pacote } from '../../pacotes/index.ts'
import type { ContextoSessao } from '../../servidor/transacao.ts'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const TITULAR: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }

describe('sinal de afastamento no Hoje (RET.2)', () => {
  let banco: BancoTeste
  beforeEach(async () => {
    banco = await prepararBanco()
    await semearRetencao(banco)
  })
  afterEach(() => banco.fechar())

  it('CA1 e CA4: Ana aparece para o dono com a queda de 90% para 40% e o WhatsApp da Carla', async () => {
    await lancarQuedaDaAna(banco)
    await adiarCobrancas(banco)
    await calcularRiscos(banco)

    expect(await lerAlerta(banco, DONO)).toEqual({
      titulo: 'Sinais de afastamento (1)',
      itens: [
        {
          id: DEMO_IDS.anaA,
          titulo: 'Ana Souza',
          detalhe: 'Frequência caiu de 90% para 40%. Ligar para a Carla.',
          acao: { rotulo: 'WhatsApp', destino: 'https://wa.me/5521999990020', rotuloAcessivel: 'WhatsApp de Carla' },
        },
      ],
    })
  })

  it('CA2: titular vê o mesmo alerta sem o sinal de pagamento, que só o dono recebe', async () => {
    await lancarQuedaDaAna(banco)
    await tornarTitular(banco)
    await calcularRiscos(banco)

    const dono = (await lerAlerta(banco, DONO))!
    const titular = (await lerAlerta(banco, TITULAR))!
    expect(dono.itens.find((i) => i.id === DEMO_IDS.anaA)!.detalhe).toBe(
      'Frequência caiu de 90% para 40%. Pagamento atrasado há mais de 15 dias. Ligar para a Carla.',
    )
    expect(titular.itens).toHaveLength(1)
    expect(titular.itens[0]!.detalhe).toBe(
      'Frequência caiu de 90% para 40%. Ligar para a Carla.',
    )
    expect(JSON.stringify(titular).toLowerCase()).not.toMatch(/pagamento|atras/)
  })

  it('CA2: quem só chega ao risco alto somando o pagamento aparece para o dono e não para o titular', async () => {
    // Última presença há 18 dias: 3 pontos de frequência, mais 2 de atraso.
    await lancarAulas(banco, [{ dia: '2026-11-10', ana: 'presente' }, { dia: '2026-11-24', ana: 'falta' }])
    await tornarTitular(banco)
    await calcularRiscos(banco)

    expect((await lerAlerta(banco, DONO))!.itens.map((i) => i.id)).toEqual([DEMO_IDS.anaA])
    expect(await lerAlerta(banco, TITULAR)).toBeNull()
  })

  it('CA3: sem sinais não aparece, e quem volta a frequentar sai no cálculo seguinte', async () => {
    await adiarCobrancas(banco)
    await lancarAulas(banco, [
      { dia: '2026-11-17', ana: 'presente', bento: 'presente' },
      ...['2026-11-19', '2026-11-24', '2026-11-26'].map((dia) => ({ dia, ana: 'falta' as const, bento: 'presente' as const })),
    ])
    await calcularRiscos(banco)
    expect((await lerAlerta(banco, DONO))!.itens.map((i) => i.id)).toEqual([DEMO_IDS.anaA])

    await lancarAulas(banco, [{ dia: '2026-11-28', ana: 'presente', bento: 'presente' }])
    await calcularRiscos(banco, new Date('2026-11-29T15:00:00.000Z'))
    expect(await lerAlerta(banco, DONO)).toBeNull()

    const linhas = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.riscos where pessoa_id = ${DEMO_IDS.anaA}::uuid`,
    )
    expect(linhas.rows).toEqual([{ total: 1 }])
  })

  it('CA3: a queda acumulada só sai quando o percentual do mês se recupera ou o mês vira', async () => {
    await lancarQuedaDaAna(banco)
    await adiarCobrancas(banco)
    await lancarAulas(banco, [{ dia: '2026-11-27', ana: 'presente', bento: 'presente' }])
    await calcularRiscos(banco)
    expect((await lerAlerta(banco, DONO))!.itens[0]!.detalhe).toContain('Frequência caiu de 90% para 45%.')
    await calcularRiscos(banco, new Date('2026-12-01T15:00:00.000Z'))
    expect(await lerAlerta(banco, DONO)).toBeNull()
  })

  it('mostra o dia da semana em que a pessoa falta sempre', async () => {
    await adiarCobrancas(banco)
    await lancarAulas(banco, ['2026-11-10', '2026-11-12', '2026-11-17', '2026-11-19', '2026-11-24', '2026-11-26'].map(
      (dia, i) => ({ dia, ana: i % 2 === 0 ? 'falta' as const : 'presente' as const, bento: 'presente' as const }),
    ))
    await calcularRiscos(banco)
    expect((await lerAlerta(banco, DONO))!.itens.map((i) => i.detalhe)).toEqual(['Faltou nas últimas 3 terças. Ligar para a Carla.'])
  })

  it('CA3: vínculo encerrado zera o risco no cálculo seguinte, inclusive o financeiro', async () => {
    await lancarQuedaDaAna(banco)
    await calcularRiscos(banco)
    await banco.db.execute(sql`update public.vinculos set fim_em = '2026-11-28', motivo_saida = 'horario' where id = ${DEMO_IDS.vinculoA3}::uuid`)
    await calcularRiscos(banco)
    const linhas = await banco.db.execute(sql`
      select pontos, sinais from public.riscos where pessoa_id = ${DEMO_IDS.anaA}::uuid
      union all select pontos, sinais from public.riscos_financeiros where pessoa_id = ${DEMO_IDS.anaA}::uuid
    `)
    expect(linhas.rows).toEqual([{ pontos: 0, sinais: [] }, { pontos: 0, sinais: [] }])
  })

  it('CA5: pesos diferentes no pacote de teste mudam a lista', async () => {
    await lancarQuedaDaAna(banco)
    await adiarCobrancas(banco)
    const registro = PACOTES_POR_ID as Record<string, Pacote>
    const pacote = (pesos: object, pontosRiscoAlto = 4, limites: object = {}): Pacote => ({
      ...PACOTE_ARTES_MARCIAIS,
      id: 'pacote-teste',
      configuracao: {
        ...PACOTE_ARTES_MARCIAIS.configuracao,
        retencao: { pesos: { ...PACOTE_ARTES_MARCIAIS.configuracao.retencao.pesos, ...pesos }, limites: { ...PACOTE_ARTES_MARCIAIS.configuracao.retencao.limites, ...limites }, pontosRiscoAlto },
      },
    })
    await banco.db.execute(sql`update public.espacos set pacote_id = 'pacote-teste' where id = ${DEMO_IDS.espacoA}::uuid`)
    try {
      registro['pacote-teste'] = pacote({})
      await calcularRiscos(banco)
      expect((await lerAlerta(banco, DONO))!.itens.map((i) => i.id)).toEqual([DEMO_IDS.anaA])

      registro['pacote-teste'] = pacote({ quedaFrequencia: 1 })
      await calcularRiscos(banco)
      expect(await lerAlerta(banco, DONO)).toBeNull()

      registro['pacote-teste'] = pacote({ quedaFrequencia: 1 }, 1)
      expect((await lerAlerta(banco, DONO))!.itens.map((i) => i.id)).toEqual([DEMO_IDS.anaA])

      // Queda da Ana: 50 pontos percentuais.
      registro['pacote-teste'] = pacote({}, 4, { quedaPontosPercentuais: 51 })
      await calcularRiscos(banco)
      expect(await lerAlerta(banco, DONO)).toBeNull()
    } finally {
      delete registro['pacote-teste']
    }
  })

  it('atraso conta a partir do 16º dia', async () => {
    await adiarCobrancas(banco)
    const vencer = (dia: string) => banco.db.execute(sql`
      update public.cobrancas set vencimento = ${dia}::date
      where id = ${DEMO_IDS.cobrancaLembreteDepoisA}::uuid`)
    const pontos = async () => (await banco.db.execute<{ pontos: number }>(
      sql`select pontos from public.riscos_financeiros where pessoa_id = ${DEMO_IDS.anaA}::uuid`)).rows[0]!.pontos
    await vencer('2026-11-13')
    await calcularRiscos(banco)
    expect(await pontos()).toBe(0)
    await vencer('2026-11-12')
    await calcularRiscos(banco)
    expect(await pontos()).toBe(2)
  })

  it('atraso de parcela de acordo conta para quem é atendido pela assinatura da cobrança original', async () => {
    await adiarCobrancas(banco)
    await banco.db.execute(sql`update public.cobranca_itens set assinatura_id = ${DEMO_IDS.assinaturaA3}::uuid where id = ${DEMO_IDS.cobrancaItemParceladaOriginalA}::uuid`)
    const pontos = async () => (await banco.db.execute<{ pontos: number }>(
      sql`select pontos from public.riscos_financeiros where pessoa_id = ${DEMO_IDS.anaA}::uuid`)).rows[0]!.pontos
    await calcularRiscos(banco)
    expect(await pontos()).toBe(0)
    await banco.db.execute(sql`update public.cobrancas set vencimento = '2026-11-12' where id = ${DEMO_IDS.cobrancaParcelaA1}::uuid`)
    await calcularRiscos(banco)
    expect(await pontos()).toBe(2)
  })

  it('pior caso: com 1.234 alertas o cartão mostra 10, avisa o total e começa por quem tem mais pontos', async () => {
    await calcularRiscos(banco)
    await criarPiorCasoAlertas(banco)
    const alerta = (await lerAlerta(banco, DONO))!
    expect(alerta).toMatchObject({ titulo: 'Sinais de afastamento (1.234)', subtitulo: 'Mostrando os 10 com mais sinais' })
    expect(alerta.itens).toHaveLength(10)
    expect(alerta.itens[0]).toMatchObject({ id: DEMO_IDS.anaA, titulo: NOME_ALERTA_LIMITE })
    // Sem responsável nem telefone cadastrado, a sugestão usa a própria pessoa e não oferece botão.
    expect(alerta.itens[1]!.detalhe).toContain('Ligar para Pessoa (sem telefone cadastrado).')
    expect(alerta.itens[1]!.acao).toBeUndefined()
  })

  it('sem telefone no contato, sugere a ligação e não oferece o botão', async () => {
    await lancarQuedaDaAna(banco)
    await adiarCobrancas(banco)
    await banco.db.execute(sql`update public.pessoas set telefone = null where id = ${DEMO_IDS.carlaA}::uuid`)
    await calcularRiscos(banco)
    const item = (await lerAlerta(banco, DONO))!.itens[0]!
    expect(item.detalhe).toContain('Ligar para a Carla (sem telefone cadastrado).')
    expect(item.acao).toBeUndefined()
  })
})

// Davi também aparece por volta do meio do mês, pela queda que as presenças da PRE.7 já semeavam.
it('seed de demonstração mostra Ana primeiro no Hoje do dono em qualquer dia do mês, sem Bento e com no máximo dois alertas', async () => {
  for (const agora of [new Date('2026-12-01T15:00:00.000Z'), new Date('2026-12-11T15:00:00.000Z'), AGORA_RET, new Date()]) {
    const banco = await prepararBanco()
    try {
      await semearEspacosDemo(banco.db, { agora })
      const itens = (await lerAlerta(banco, DONO, agora))!.itens
      expect([[DEMO_IDS.anaA], [DEMO_IDS.anaA, DEMO_IDS.filhoA2]]).toContainEqual(itens.map((i) => i.id))
      expect(itens[0]!.detalhe).toContain('Faltou as 4 últimas aulas. Não veio nos últimos 14 dias.')
      expect(itens[0]!.detalhe).toContain('Ligar para a Carla')
    } finally {
      await banco.fechar()
    }
  }
}, 60_000)
