import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS as D, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import {
  ENCAIXES_PRESENCA,
  listarCompromissosSemPresenca,
  percentualComChamada,
} from '../../src/blocos/presenca/index.ts'
import { executarEncaixesHoje } from '../../src/encaixes/index.ts'
import {
  comTransacaoLeituraNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

// Quarta 02/12/2026 10:00 em America/Sao_Paulo:
// - Aulas de ontem (01/12) sem chamada estão dentro da janela da equipe (presenca.pendentes).
// - Aulas de 3 dias atrás (28/11) estão fora da janela (presenca.sem_registro).
const AGORA_SEED = new Date('2026-12-01T21:15:00.000Z')
const AGORA_LEITURA = new Date('2026-12-02T13:00:00.000Z')

describe('isolamento entre espaços e papéis nos lembretes de chamada esquecida (PRE.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('isola encaixes, listagem do dono e percentualComChamada entre os quatro usuários (dono A, equipe A, dono B, membro dos dois espaços)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_SEED })

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    async function lerHojePresenca(ctx: ContextoSessao, presencaLigado = true) {
      return executar(ctx, (tx) =>
        executarEncaixesHoje({
          tx,
          contexto: ctx,
          espaco: {
            id: ctx.espacoId,
            nome: ctx.espacoId === D.espacoA ? 'Judô Exemplo' : 'Judô Filial Demo',
            pacoteId: 'artes-marciais',
            dicionario: {},
            blocosLigados: presencaLigado ? ['nucleo', 'agenda', 'presenca'] : ['nucleo', 'agenda'],
          },
          agora: AGORA_LEITURA,
          encaixes: ENCAIXES_PRESENCA,
        }),
      )
    }

    const donoA: ContextoSessao = { usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' }
    const equipeA: ContextoSessao = { usuarioId: D.equipeA, espacoId: D.espacoA, papel: 'equipe' }
    const donoB: ContextoSessao = { usuarioId: D.donoB, espacoId: D.espacoB, papel: 'dono' }
    const membroNoA: ContextoSessao = { usuarioId: D.membroAmbos, espacoId: D.espacoA, papel: 'rahz' }
    const membroNoB: ContextoSessao = { usuarioId: D.membroAmbos, espacoId: D.espacoB, papel: 'rahz' }

    // 1. Dono A vê pendentes de ontem (incluindo grupoHojeSemEquipe) e 1 aula sem chamada de 3 dias atrás, nunca do espaço B.
    const hojeDonoA = await lerHojePresenca(donoA)
    expect(hojeDonoA.cartoes.map((c) => c.id)).toEqual(['presenca.pendentes', 'presenca.sem_registro'])
    expect(JSON.stringify(hojeDonoA.cartoes)).toContain('Infantil 6 a 9')
    expect(JSON.stringify(hojeDonoA.cartoes)).toContain('Iniciação, demonstração do dia')
    expect(JSON.stringify(hojeDonoA.cartoes)).not.toContain('Juvenil Filial')

    // 2. Equipe A vê SOMENTE pendentes da turma alocada (Infantil 6 a 9), não vê grupoHojeSemEquipe e nunca recebe presenca.sem_registro.
    const hojeEquipeA = await lerHojePresenca(equipeA)
    expect(hojeEquipeA.cartoes.map((c) => c.id)).toEqual(['presenca.pendentes'])
    expect(JSON.stringify(hojeEquipeA.cartoes)).toContain('Infantil 6 a 9')
    expect(JSON.stringify(hojeEquipeA.cartoes)).not.toContain('Iniciação, demonstração do dia')
    expect(JSON.stringify(hojeEquipeA.cartoes)).not.toContain('Juvenil Filial')

    // 3. Dono B vê SOMENTE dados do espaço B, nunca do espaço A.
    const hojeDonoB = await lerHojePresenca(donoB)
    expect(hojeDonoB.cartoes.map((c) => c.id)).toEqual(['presenca.sem_registro'])
    expect(JSON.stringify(hojeDonoB.cartoes)).not.toContain('Infantil 6 a 9')
    expect(JSON.stringify(hojeDonoB.cartoes)).not.toContain('Colégio X')

    // 4. Membro dos dois espaços alternando espaço ativo: cada espaço devolve só seus próprios dados.
    const hojeMembroA = await lerHojePresenca(membroNoA)
    const hojeMembroB = await lerHojePresenca(membroNoB)
    expect(hojeMembroA.cartoes).toEqual(hojeDonoA.cartoes)
    expect(hojeMembroB.cartoes).toEqual(hojeDonoB.cartoes)

    const listaMembroA = await listarCompromissosSemPresenca(executar, membroNoA, {
      agora: () => AGORA_LEITURA,
    })
    const listaMembroB = await listarCompromissosSemPresenca(executar, membroNoB, {
      agora: () => AGORA_LEITURA,
    })
    expect(listaMembroA.ok && listaMembroA.dados.itens.map((i) => i.id)).toEqual([D.aulaSemPresencaA])
    expect(listaMembroB.ok && listaMembroB.dados.itens.map((i) => i.id)).toEqual([D.aulaSemPresencaB])

    // 5. percentualComChamada respeita isolamento por espaço ativo.
    const pctA = await percentualComChamada(
      executar,
      membroNoA,
      { inicio: '2026-11-28', fim: '2026-11-30' },
      { agora: () => AGORA_LEITURA },
    )
    const pctB = await percentualComChamada(
      executar,
      membroNoB,
      { inicio: '2026-11-28', fim: '2026-11-30' },
      { agora: () => AGORA_LEITURA },
    )
    // No espaço A: 28/11 (sem chamada) e 30/11 (aulaFreqA8 com chamada) -> 1 de 2 = 50%.
    expect(pctA).toEqual({
      ok: true,
      dados: { periodo: { inicio: '2026-11-28', fim: '2026-11-30' }, comPresenca: 1, realizadas: 2, percentual: 50 },
    })
    // No espaço B: 28/11 (sem chamada) e 29/11 (aulaPassadaB com chamada) -> 1 de 2 = 50%, mas só com registros do espaço B.
    expect(pctB).toEqual({
      ok: true,
      dados: { periodo: { inicio: '2026-11-28', fim: '2026-11-30' }, comPresenca: 1, realizadas: 2, percentual: 50 },
    })

    // Remove aulaPassadaB no espaço B e confirma que espaço A permanece inalterado enquanto espaço B cai para 0%.
    await banco.db.execute(sql`
      delete from public.presencas_ligacoes
      where espaco_id = ${D.espacoB}::uuid
        and presenca_id in (
          select id from public.presencas
          where espaco_id = ${D.espacoB}::uuid and compromisso_id = ${D.aulaPassadaB}::uuid
        )
    `)
    await banco.db.execute(sql`
      delete from public.presencas where espaco_id = ${D.espacoB}::uuid and compromisso_id = ${D.aulaPassadaB}::uuid
    `)
    await banco.db.execute(sql`
      delete from public.compromissos where espaco_id = ${D.espacoB}::uuid and id = ${D.aulaPassadaB}::uuid
    `)
    const pctAApos = await percentualComChamada(
      executar,
      donoA,
      { inicio: '2026-11-28', fim: '2026-11-30' },
      { agora: () => AGORA_LEITURA },
    )
    const pctBApos = await percentualComChamada(
      executar,
      donoB,
      { inicio: '2026-11-28', fim: '2026-11-30' },
      { agora: () => AGORA_LEITURA },
    )
    expect(pctAApos).toEqual(pctA)
    expect(pctBApos).toEqual({
      ok: true,
      dados: { periodo: { inicio: '2026-11-28', fim: '2026-11-30' }, comPresenca: 0, realizadas: 1, percentual: 0 },
    })

    // 6. Bloco presenca desligado não executa os encaixes.
    const hojeDesligado = await lerHojePresenca(donoA, false)
    expect(hojeDesligado.cartoes).toEqual([])
  })
})
