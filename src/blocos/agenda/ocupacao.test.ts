import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId } from '../nucleo/index.ts'
import { vinculos } from '../pessoas/index.ts'
import { grupos } from './esquema.ts'
import { listarGrupos } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AGORA = new Date('2026-11-28T15:00:00.000Z')

// Conta as consultas SQL cruas (tx.execute) feitas dentro da transação.
function criarExecutorContando(banco: BancoTeste, contador: { execute: number }) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => {
      const original = tx as unknown as TransacaoNodePg
      const proxy = new Proxy(original, {
        get(alvo, chave, receptor) {
          const valor = Reflect.get(alvo, chave, receptor)
          if (chave === 'execute' && typeof valor === 'function') {
            return (...args: unknown[]) => {
              contador.execute += 1
              return (valor as (...a: unknown[]) => unknown).apply(alvo, args)
            }
          }
          return typeof valor === 'function' ? (valor as (...a: unknown[]) => unknown).bind(alvo) : valor
        },
      })
      return fn(proxy)
    })
}

describe('ocupação das turmas na lista de grupos (AGD.3)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('conta só os vínculos ativos hoje no fuso do espaço, por grupo, e a equipe vê o mesmo número', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Seed: grupoA tem 2 vínculos ativos. Acrescenta um encerrado e um que só começa amanhã: nenhum conta.
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.pessoaA1,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-03-01',
        fimEm: '2026-10-01',
        motivoSaida: 'horario',
        observacaoSaida: null,
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.pessoaA2,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-11-29',
        fimEm: null,
        motivoSaida: null,
        observacaoSaida: null,
      },
    ])

    const contador = { execute: 0 }
    const listaDono = await listarGrupos(criarExecutorContando(banco, contador), DONO_A, { agora: AGORA })
    expect(listaDono.find((g) => g.id === DEMO_IDS.grupoA)?.ativos).toBe(2)

    const listaEquipe = await listarGrupos(criarExecutorContando(banco, { execute: 0 }), EQUIPE_A, { agora: AGORA })
    expect(listaEquipe.find((g) => g.id === DEMO_IDS.grupoA)?.ativos).toBe(2)

    // 29/11 às 02:00 UTC ainda é 28/11 em São Paulo; às 12:00 UTC já é 29/11 e o vínculo futuro passa a contar.
    const antesDaVirada = await listarGrupos(criarExecutorContando(banco, { execute: 0 }), DONO_A, {
      agora: new Date('2026-11-29T02:00:00.000Z'),
    })
    expect(antesDaVirada.find((g) => g.id === DEMO_IDS.grupoA)?.ativos).toBe(2)
    const depoisDaVirada = await listarGrupos(criarExecutorContando(banco, { execute: 0 }), DONO_A, {
      agora: new Date('2026-11-29T12:00:00.000Z'),
    })
    expect(depoisDaVirada.find((g) => g.id === DEMO_IDS.grupoA)?.ativos).toBe(3)

    // Outro espaço não enxerga nem conta os vínculos de A.
    const listaB = await listarGrupos(criarExecutorContando(banco, { execute: 0 }), DONO_B, { agora: AGORA })
    expect(listaB.map((g) => g.id)).toEqual([DEMO_IDS.grupoB])
    expect(listaB[0]?.ativos).toBe(1)
    expect(contador.execute).toBe(1)
  })

  it('a ocupação sai de uma única consulta agregada, com qualquer número de grupos; grupo sem vínculo mostra 0', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    for (let i = 0; i < 5; i += 1) {
      await banco.db.insert(grupos).values({
        espacoId: DEMO_IDS.espacoA,
        localId: DEMO_IDS.localA,
        nome: `Turma extra ${i}`,
        diasSemana: [1, 3],
        horaInicio: '19:00',
        duracaoMin: 60,
        idadeMin: null,
        idadeMax: null,
        capacidade: null,
        inicioEm: '2026-01-01',
        fimEm: null,
      })
    }

    const contador = { execute: 0 }
    const lista = await listarGrupos(criarExecutorContando(banco, contador), DONO_A, { agora: AGORA })
    expect(lista).toHaveLength(9)
    expect(lista.find(g => g.id === DEMO_IDS.grupoHojeSemEquipe)?.ativos).toBe(0)
    expect(lista.find(g => g.id === DEMO_IDS.grupoPaginaResponsavelManha)?.ativos).toBe(1)
    expect(lista.find(g => g.id === DEMO_IDS.grupoPaginaResponsavelTarde)?.ativos).toBe(1)
    expect(contador.execute).toBe(1)
    expect(lista.filter((g) => g.nome.startsWith('Turma extra')).every((g) => g.ativos === 0)).toBe(true)
  })
})
