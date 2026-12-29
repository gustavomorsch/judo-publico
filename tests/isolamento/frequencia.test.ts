import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { compromissos, grupos } from '../../src/blocos/agenda/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { pessoas, vinculos } from '../../src/blocos/pessoas/index.ts'
import {
  ausenciasSeguidas,
  frequencia,
  frequenciaGrupo,
  listarFrequenciaGrupos,
  presencas,
} from '../../src/blocos/presenca/index.ts'
import { comTransacaoLeituraNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
const AGORA = new Date('2026-11-28T15:00:00.000Z')

describe('isolamento de frequência com os quatro usuários e restrição de alocação da equipe (PRE.7)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('isola leitura entre espaços e restringe equipe apenas aos grupos alocados', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })

    // Cria grupoA2 (sem alocação para equipeA) com 1 pessoa e 1 presença em espacoA.
    const grupoRestritoA = gerarId()
    const pessoaRestritaA = gerarId()
    const aulaRestritaA = gerarId()
    await banco.db.insert(grupos).values({
      id: grupoRestritoA,
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localA,
      nome: 'Grupo Restrito Isolamento',
      diasSemana: [1],
      horaInicio: '19:00',
      duracaoMin: 60,
      inicioEm: '2026-01-01',
      fimEm: null,
    })
    await banco.db.insert(pessoas).values({
      id: pessoaRestritaA,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Pessoa Restrita Isolamento',
      telefone: '+5521998881111',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: pessoaRestritaA,
      grupoId: grupoRestritoA,
      localId: DEMO_IDS.localA,
      inicioEm: '2026-02-01',
      fimEm: null,
    })
    await banco.db.insert(compromissos).values({
      id: aulaRestritaA,
      espacoId: DEMO_IDS.espacoA,
      grupoId: grupoRestritoA,
      localId: DEMO_IDS.localA,
      dia: '2026-11-20',
      horaInicio: '19:00',
      duracaoMin: 60,
      situacao: 'realizada',
      tipo: 'extra',
    })
    await banco.db.insert(presencas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      compromissoId: aulaRestritaA,
      pessoaId: pessoaRestritaA,
      nomeVisitante: null,
      situacao: 'presente',
      marcadoEm: AGORA,
    })

    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoLeituraNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
    const opcoes = { agora: () => AGORA }

    // 1. Dono A vê todos os grupos e pessoas do espaço A (inclusive grupoHojeSemEquipe da seed), nunca do espaço B.
    const donoAGrupos = await listarFrequenciaGrupos(executar, DONO_A, undefined, opcoes)
    expect(donoAGrupos.ok).toBe(true)
    if (donoAGrupos.ok) {
      expect(donoAGrupos.dados.grupos.map((g) => g.grupoId).sort()).toEqual(
        [DEMO_IDS.grupoA, DEMO_IDS.grupoHojeSemEquipe, DEMO_IDS.grupoPaginaResponsavelManha, DEMO_IDS.grupoPaginaResponsavelTarde, grupoRestritoA].sort(),
      )
    }
    expect((await frequencia(executar, DONO_A, pessoaRestritaA, undefined, opcoes)).ok).toBe(true)
    expect(await frequencia(executar, DONO_A, DEMO_IDS.filhoB1, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await frequenciaGrupo(executar, DONO_A, DEMO_IDS.grupoB, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })

    // 2. Equipe A vê somente grupoA e alunos dele; nunca grupoRestritoA nem espaço B.
    const equipeAGrupos = await listarFrequenciaGrupos(executar, EQUIPE_A, undefined, opcoes)
    expect(equipeAGrupos.ok).toBe(true)
    if (equipeAGrupos.ok) {
      expect(equipeAGrupos.dados.grupos.map((g) => g.grupoId)).toEqual([DEMO_IDS.grupoA])
    }
    expect((await frequencia(executar, EQUIPE_A, DEMO_IDS.filhoA1, undefined, opcoes)).ok).toBe(true)
    expect(await frequencia(executar, EQUIPE_A, pessoaRestritaA, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await ausenciasSeguidas(executar, EQUIPE_A, pessoaRestritaA, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await frequenciaGrupo(executar, EQUIPE_A, grupoRestritoA, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await frequencia(executar, EQUIPE_A, DEMO_IDS.filhoB1, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })

    // 3. Dono B vê só espaço B, nunca espaço A.
    const donoBGrupos = await listarFrequenciaGrupos(executar, DONO_B, undefined, opcoes)
    expect(donoBGrupos.ok).toBe(true)
    if (donoBGrupos.ok) {
      expect(donoBGrupos.dados.grupos.map((g) => g.grupoId)).toEqual([DEMO_IDS.grupoB])
    }
    expect((await frequencia(executar, DONO_B, DEMO_IDS.filhoB1, undefined, opcoes)).ok).toBe(true)
    expect(await frequencia(executar, DONO_B, DEMO_IDS.filhoA1, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await frequenciaGrupo(executar, DONO_B, DEMO_IDS.grupoA, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })

    // 4. Membro dos dois espaços vê apenas os dados do espaço ativo.
    expect((await frequencia(executar, AMBOS_A, DEMO_IDS.filhoA1, undefined, opcoes)).ok).toBe(true)
    expect(await frequencia(executar, AMBOS_A, DEMO_IDS.filhoB1, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
    expect((await frequencia(executar, AMBOS_B, DEMO_IDS.filhoB1, undefined, opcoes)).ok).toBe(true)
    expect(await frequencia(executar, AMBOS_B, DEMO_IDS.filhoA1, undefined, opcoes)).toMatchObject({
      ok: false,
      status: 404,
    })
  })
})
