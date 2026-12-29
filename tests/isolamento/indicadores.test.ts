import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { compromissos } from '../../src/blocos/agenda/index.ts'
import {
  acordos,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  recebimentos,
  registrarRecebimento,
} from '../../src/blocos/dinheiro/index.ts'
import { calcularIndicadores } from '../../src/blocos/gestao/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../../src/blocos/pessoas/index.ts'
import { presencas, presencasLigacoes } from '../../src/blocos/presenca/index.ts'
import { INDICADORES_PRODUCAO } from '../../src/indicadores/index.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

const AGORA_ISO = new Date('2026-12-15T15:00:00.000Z')

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorEscrita(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

describe('isolamento entre espaços no catálogo de indicadores (GES.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('isola os 11 indicadores entre espaço A e espaço B para os quatro usuários (dono A, equipe A, dono B e membro dos dois)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Limpa cobranças e presenças dos dois espaços dentro de uma transação (gatilho adiado conferir_total_cobranca).
    await banco.db.transaction(async (tx) => {
      for (const espacoId of [DEMO_IDS.espacoA, DEMO_IDS.espacoB]) {
        await tx.delete(acordos).where(eq(acordos.espacoId, espacoId))
        await tx.delete(recebimentos).where(eq(recebimentos.espacoId, espacoId))
        await tx.delete(cobrancaItens).where(eq(cobrancaItens.espacoId, espacoId))
        await tx.delete(cobrancas).where(eq(cobrancas.espacoId, espacoId))
        await tx.delete(presencasLigacoes).where(eq(presencasLigacoes.espacoId, espacoId))
        await tx.delete(presencas).where(eq(presencas.espacoId, espacoId))
        await tx.delete(compromissos).where(eq(compromissos.espacoId, espacoId))
        // Garante vínculos do seed ativos antes de 2026-12 independentemente do dia em que o teste roda.
        await tx
          .update(vinculos)
          .set({ inicioEm: '2026-01-10' })
          .where(eq(vinculos.espacoId, espacoId))
      }
    })

    const executarEscrita = criarExecutorEscrita(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // Espaço A: cria 1 cobrança recebida (R$ 300,00) e 1 em atraso (R$ 150,00) do pessoaA1.
    const cobAPaga = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Mensalidade A paga', competencia: '2026-12-01', valorCentavos: 30_000 }],
      },
      { agora: AGORA_ISO },
    )
    expect(cobAPaga.ok).toBe(true)
    if (!cobAPaga.ok) throw new Error('cobAPaga')
    await registrarRecebimento(
      executarEscrita,
      DONO_A,
      cobAPaga.dados.id,
      { valorCentavos: 30_000, forma: 'pix', recebidoEm: '2026-12-09T15:00:00.000Z' },
      { agora: AGORA_ISO },
    )

    const cobAAtraso = await criarCobranca(
      executarEscrita,
      DONO_A,
      {
        pagadorId: DEMO_IDS.filhoA1,
        vencimento: '2026-12-05',
        itens: [{ descricao: 'Mensalidade A atraso', competencia: '2026-12-01', valorCentavos: 15_000 }],
      },
      { agora: AGORA_ISO },
    )
    expect(cobAAtraso.ok).toBe(true)

    // Espaço A: 1 aula realizada com chamada e 100% presente (filhoA1 e filhoA2 em grupoA).
    const aulaA = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaA,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-04',
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'grupo',
      situacao: 'realizada',
    })
    await banco.db.insert(presencas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aulaA,
        pessoaId: DEMO_IDS.filhoA1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-04T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aulaA,
        pessoaId: DEMO_IDS.filhoA2,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-04T20:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoA,
      },
    ])

    // Espaço B: cria mais 1 pessoa ativa (além de pessoaB1 já no seed) -> 2 ativos em B.
    const pessoaExtraB = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaExtraB,
      espacoId: DEMO_IDS.espacoB,
      nome: 'Participante Extra B',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoB,
      pessoaId: pessoaExtraB,
      grupoId: DEMO_IDS.grupoB,
      localId: DEMO_IDS.localB,
      inicioEm: '2026-01-10',
      fimEm: null,
    })

    // Espaço B: 1 cobrança paga (R$ 77,00) e 0 em atraso (100% pagos no prazo, 2 ativos em dia).
    const cobBPaga = await criarCobranca(
      executarEscrita,
      DONO_B,
      {
        pagadorId: DEMO_IDS.pessoaB1,
        vencimento: '2026-12-10',
        itens: [{ descricao: 'Mensalidade B paga', competencia: '2026-12-01', valorCentavos: 7_700 }],
      },
      { agora: AGORA_ISO },
    )
    expect(cobBPaga.ok).toBe(true)
    if (!cobBPaga.ok) throw new Error('cobBPaga')
    await registrarRecebimento(
      executarEscrita,
      DONO_B,
      cobBPaga.dados.id,
      { valorCentavos: 7_700, forma: 'pix', recebidoEm: '2026-12-10T15:00:00.000Z' },
      { agora: AGORA_ISO },
    )

    // Espaço B: 2 aulas acontecidas, só 1 com chamada (50%), 1 presente e 1 falta (50%).
    const aulaB1 = gerarId()
    await banco.db.insert(compromissos).values([
      {
        id: aulaB1,
        espacoId: DEMO_IDS.espacoB,
        grupoId: DEMO_IDS.grupoB,
        localId: DEMO_IDS.localB,
        dia: '2026-12-04',
        horaInicio: '18:00',
        duracaoMin: 60,
        tipo: 'grupo',
        situacao: 'realizada',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoB,
        grupoId: DEMO_IDS.grupoB,
        localId: DEMO_IDS.localB,
        dia: '2026-12-06',
        horaInicio: '18:00',
        duracaoMin: 60,
        tipo: 'grupo',
        situacao: 'prevista',
      },
    ])
    await banco.db.insert(presencas).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoB,
        compromissoId: aulaB1,
        pessoaId: DEMO_IDS.filhoB1,
        situacao: 'presente',
        marcadoEm: new Date('2026-12-04T21:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoB,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoB,
        compromissoId: aulaB1,
        pessoaId: pessoaExtraB,
        situacao: 'falta',
        marcadoEm: new Date('2026-12-04T21:10:00.000Z'),
        marcadoPor: DEMO_IDS.donoB,
      },
    ])

    // 1) Dono A vê apenas dados do espaço A.
    const resDonoA = await calcularIndicadores(executarLeitura, DONO_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_ISO,
    })
    expect(resDonoA.ok).toBe(true)
    if (!resDonoA.ok) throw new Error('resDonoA')
    const mapaA = Object.fromEntries(resDonoA.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaA['dinheiro.recebido']).toBe(30_000)
    expect(mapaA['dinheiro.em_atraso']).toBe(15_000)
    expect(mapaA['dinheiro.pagos_ate_vencimento']).toBe(50)
    expect(mapaA['presenca.compromissos_com_presenca']).toBe(100)
    expect(mapaA['presenca.frequencia_media']).toBe(100)
    expect(mapaA['gestao.clientes_ativos_em_dia']).toBe((mapaA['pessoas.clientes_ativos'] as number) - 1)

    // 2) Dono B vê apenas dados do espaço B (nunca soma nada de A).
    const resDonoB = await calcularIndicadores(executarLeitura, DONO_B, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_ISO,
    })
    expect(resDonoB.ok).toBe(true)
    if (!resDonoB.ok) throw new Error('resDonoB')
    const mapaB = Object.fromEntries(resDonoB.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaB).toEqual({
      'gestao.clientes_ativos_em_dia': 2,
      'pessoas.clientes_ativos': 2,
      'pessoas.entradas': 0,
      'pessoas.saidas': 0,
      'presenca.compromissos_com_presenca': 50,
      'presenca.frequencia_media': 50,
      'dinheiro.recebido': 7_700,
      'dinheiro.em_atraso': 0,
      'dinheiro.pagos_ate_vencimento': 100,
      'retencao.em_risco': 0,
      'niveis.sugestoes_aceitas': null,
      'atendimento.respostas_em_24h': null,
    })

    // 3) Membro dos dois espaços vê exatamente A quando A está ativo e exatamente B quando B está ativo.
    const resAmbosA = await calcularIndicadores(executarLeitura, AMBOS_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_ISO,
    })
    const resAmbosB = await calcularIndicadores(executarLeitura, AMBOS_B, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_ISO,
    })
    expect(resAmbosA.ok).toBe(true)
    expect(resAmbosB.ok).toBe(true)
    if (!resAmbosA.ok || !resAmbosB.ok) throw new Error('ambos')
    expect(resAmbosA.dados.indicadores).toEqual(resDonoA.dados.indicadores)
    expect(resAmbosB.dados.indicadores).toEqual(resDonoB.dados.indicadores)

    // 4) Equipe A não vê nenhum indicador de dinheiro e não mistura nada de B (e respeita EQP.2).
    const resEquipeA = await calcularIndicadores(executarLeitura, EQUIPE_A, {
      periodo: '2026-12',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_ISO,
    })
    expect(resEquipeA.ok).toBe(true)
    if (!resEquipeA.ok) throw new Error('resEquipeA')
    expect(resEquipeA.dados.indicadores.map((i) => i.id)).toEqual([
      'pessoas.clientes_ativos',
      'presenca.compromissos_com_presenca',
      'presenca.frequencia_media',
    ])
    // Equipe A está alocada somente em grupoA (2 ativos: filhoA1 e filhoA2), não vendo os demais grupos de A nem B.
    const mapaEquipeA = Object.fromEntries(resEquipeA.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(mapaEquipeA['pessoas.clientes_ativos']).toBe(2)
    expect(mapaEquipeA['presenca.compromissos_com_presenca']).toBe(100)
    expect(mapaEquipeA['presenca.frequencia_media']).toBe(100)

    // Prova extra de RLS: mesmo tentando chamar calcularIndicadores de A com usuário só de B, espaço não é visível (404).
    const invasao = await calcularIndicadores(
      executarLeitura,
      { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      { periodo: '2026-12', indicadores: INDICADORES_PRODUCAO, agora: () => AGORA_ISO },
    )
    expect(invasao.ok).toBe(false)
    if (!invasao.ok) {
      expect(invasao.status).toBe(404)
    }

    // Garante que nenhuma cobrança de A vazou para B via SQL direto no contexto de B.
    const checkB = await comTransacaoLeituraNoBanco(banco.db, DONO_B, (tx) =>
      tx.execute(sql`select count(*)::int as total from public.cobrancas`),
    )
    expect(checkB.rows[0]).toEqual({ total: 1 })
  })
})
