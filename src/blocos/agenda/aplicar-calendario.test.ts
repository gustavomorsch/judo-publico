import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { deslocarDataIso, TIPO_EVENTO_COMPROMISSO_CANCELADO } from '../../lib/agenda.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, eventos, gerarId } from '../nucleo/index.ts'
import { gravarPresencaFila, presencas } from '../presenca/index.ts'
import { cancelarCompromisso, criarCompromissoExtra } from './acoes-compromisso.ts'
import {
  apagarExcecaoLocal,
  criarExcecaoLocal,
  definirLocalizacao,
  ignorarFeriado,
  listarDiasFechadosNoBanco,
  respeitarFeriado,
} from './calendario.ts'
import { gerarCompromissosNoBanco, listarSemanaAgenda } from './compromissos.ts'
import { compromissos, excecoesLocal, feriadosIgnorados, grupos } from './esquema.ts'
import { atualizarGrupo, encerrarGrupo } from './servico.ts'
import { esquemaCancelarCompromisso, type DadosCriarExcecaoLocal } from './validacao.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_EM_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }

// Datas fixas de propósito: os feriados carregados são de 2026 a 2028 e "agora" é sempre informado.
// Segunda-feira 16/11/2026, 12:00 em São Paulo. A janela de 14 dias vai de 16/11 a 29/11 e inclui o feriado de 20/11.
const AGORA = new Date('2026-11-16T15:00:00.000Z')
const NO_COLEGIO = '0a000000-0000-4000-8000-000000000001'
const NA_SEDE = '0a000000-0000-4000-8000-000000000002'
const FERIAS: DadosCriarExcecaoLocal = {
  localId: DEMO_IDS.localColegioX,
  inicio: '2026-11-23',
  fim: '2026-11-27',
  tipo: 'sem_aula',
  descricao: 'Férias do Colégio X',
}

let banco: BancoTeste

const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
// A rotina diária roda com o papel app_sistema.
const rotina = (agora = AGORA, espacoId: string = DEMO_IDS.espacoA) =>
  comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => gerarCompromissosNoBanco(tx, { espacoId, agora }))

const doGrupo = (grupoId: string) =>
  banco.db.select().from(compromissos).where(eq(compromissos.grupoId, grupoId)).orderBy(compromissos.dia, compromissos.horaInicio)
const dias = async (grupoId: string) => (await doGrupo(grupoId)).map((c) => c.dia)
const situacoes = async (grupoId: string) =>
  Object.fromEntries((await doGrupo(grupoId)).map((c) => [c.dia, c.motivoCancelamento ?? c.situacao]))
const idDoDia = async (grupoId: string, dia: string) => (await doGrupo(grupoId)).find((c) => c.dia === dia)!.id

async function criar(dados: Partial<DadosCriarExcecaoLocal> = {}, contexto = DONO_A) {
  const resultado = await criarExcecaoLocal(executar, contexto, { ...FERIAS, ...dados })
  if (!resultado.ok) throw new Error(resultado.message)
  return { id: resultado.dados.excecao.id, ...resultado.dados.compromissos }
}
async function apagar(id: string, agora = AGORA) {
  const resultado = await apagarExcecaoLocal(executar, DONO_A, id, { agora })
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados.devolvidos
}

beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora: AGORA })
  // Só os dois grupos deste arquivo geram compromissos: um em cada local, todos os dias.
  await banco.db.execute(sql`truncate public.compromissos cascade`)
  await banco.db.update(grupos).set({ fimEm: '2026-02-01', inicioEm: '2026-01-01' })
  const base = {
    espacoId: DEMO_IDS.espacoA, diasSemana: [1, 2, 3, 4, 5, 6, 7], duracaoMin: 60, inicioEm: '2026-01-01',
  }
  await banco.db.insert(grupos).values([
    { ...base, id: NO_COLEGIO, localId: DEMO_IDS.localColegioX, nome: 'No colégio', horaInicio: '17:00' },
    { ...base, id: NA_SEDE, localId: DEMO_IDS.localA, nome: 'Na sede', horaInicio: '18:00' },
  ])
})
afterAll(async () => banco.fechar())
beforeEach(async () => {
  await banco.db.execute(sql`truncate public.compromissos cascade`)
  await banco.db.delete(excecoesLocal)
  await banco.db.delete(feriadosIgnorados)
  await banco.db.update(espacos).set({ uf: 'RJ', municipioIbge: '3304557' }).where(eq(espacos.id, DEMO_IDS.espacoA))
  await banco.db.update(grupos).set({ horaInicio: '17:00', localId: DEMO_IDS.localColegioX, fimEm: null }).where(eq(grupos.id, NO_COLEGIO))
})

describe('a rotina respeita o calendário (AGD.9)', () => {
  it('CA1: não cria aulas em 20/11 nem nos dias das férias do Colégio X para os grupos daquele local', async () => {
    await criar()
    await rotina()

    expect(await dias(NO_COLEGIO)).toEqual([
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-21', '2026-11-22', '2026-11-28', '2026-11-29',
    ])
    // O outro local só perde o feriado.
    const naSede = await dias(NA_SEDE)
    expect(naSede).toHaveLength(13)
    expect(naSede).not.toContain('2026-11-20')
  })

  it('segue a mesma regra de listarDiasFechadosNoBanco e pode repetir sem criar nem mudar nada', async () => {
    await criar()
    await criar({ localId: null, inicio: '2026-11-28', fim: '2026-11-28', descricao: 'Mudança' })
    await criar({ inicio: '2026-11-17', fim: '2026-11-18', tipo: 'horario_especial', descricao: 'Prova' })
    await rotina()

    for (const [grupoId, localId] of [[NO_COLEGIO, DEMO_IDS.localColegioX], [NA_SEDE, DEMO_IDS.localA]] as const) {
      const fechados = await executar(DONO_A, (tx) =>
        listarDiasFechadosNoBanco(tx, DEMO_IDS.espacoA, { localId, inicio: '2026-11-16', fim: '2026-11-29' }))
      const fora = new Set(fechados.map((dia) => dia.data))
      const janela = Array.from({ length: 14 }, (_, i) => deslocarDataIso('2026-11-16', i))
      expect(await dias(grupoId)).toEqual(janela.filter((dia) => !fora.has(dia)))
    }

    const antes = await banco.db.select().from(compromissos)
    expect(await rotina()).toBe(0)
    expect(await banco.db.select().from(compromissos)).toEqual(antes)
  })

  it('feriado ignorado tem aula, só no espaço que ignorou; feriado estadual e municipal seguem a localização', async () => {
    await banco.db.insert(feriadosIgnorados).values({ espacoId: DEMO_IDS.espacoB, data: '2026-11-20' })
    await rotina()
    expect(await dias(NO_COLEGIO)).not.toContain('2026-11-20')

    await banco.db.insert(feriadosIgnorados).values({ espacoId: DEMO_IDS.espacoA, data: '2026-11-20' })
    await rotina()
    expect(await dias(NO_COLEGIO)).toContain('2026-11-20')

    // 20/01 é só municipal.
    await banco.db.execute(sql`truncate public.compromissos cascade`)
    const janeiro = new Date('2027-01-18T15:00:00.000Z')
    await rotina(janeiro)
    expect(await dias(NO_COLEGIO)).not.toContain('2027-01-20')
    await banco.db.update(espacos).set({ municipioIbge: null }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await rotina(janeiro)
    expect(await dias(NO_COLEGIO)).toContain('2027-01-20')
  })

  it('usa o dia no fuso do espaço, não em UTC', async () => {
    // 20/11 às 22:30 em São Paulo já é 21/11 em UTC. A janela começa em 20/11, que é feriado.
    await rotina(new Date('2026-11-21T01:30:00.000Z'))
    const gerados = await dias(NO_COLEGIO)
    expect(gerados[0]).toBe('2026-11-21')
    expect(gerados.at(-1)).toBe('2026-12-03')
  })
})

describe('cadastrar o período cancela o que estava previsto (AGD.9)', () => {
  it('CA2: aulas já geradas ficam canceladas com "Recesso: Férias do Colégio X", só naquele local e período', async () => {
    await rotina()
    const { id, cancelados, comPresenca } = await criar()
    expect({ cancelados, comPresenca }).toEqual({ cancelados: 5, comPresenca: 0 })

    const canceladas = await banco.db.select().from(compromissos).where(eq(compromissos.situacao, 'cancelada'))
    expect(canceladas.map((c) => c.dia).sort()).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'])
    for (const c of canceladas) {
      expect(c).toMatchObject({ grupoId: NO_COLEGIO, motivoCancelamento: 'recesso', excecaoId: id })
    }

    const semana = await listarSemanaAgenda(executar, DONO_A, { inicio: '2026-11-23', agora: AGORA })
    const doColegio = semana!.compromissos.filter((c) => c.grupoId === NO_COLEGIO && c.situacao === 'cancelada')
    expect(doColegio).toHaveLength(5)
    expect(doColegio[0]).toMatchObject({ motivoCancelamento: 'recesso', motivoDetalhe: 'Férias do Colégio X' })

    // Um evento de cancelamento por aula, sem a descrição.
    const gravados = (await banco.db.select().from(eventos).where(eq(eventos.tipo, TIPO_EVENTO_COMPROMISSO_CANCELADO)))
      .filter((evento) => canceladas.some((c) => c.id === evento.alvoId))
    expect(gravados).toHaveLength(5)
    expect(gravados[0]).toMatchObject({ alvoTipo: 'compromisso', atorId: DEMO_IDS.donoA, dados: { motivo: 'recesso', excecaoId: id } })
    expect(JSON.stringify(gravados)).not.toContain('Férias')

    // A rotina seguinte não recria por cima.
    expect(await rotina()).toBe(0)
  })

  it('"horário especial" não cancela; período de todos os locais cancela nos dois', async () => {
    await rotina()
    expect(await criar({ tipo: 'horario_especial' })).toMatchObject({ cancelados: 0, comPresenca: 0 })
    expect(await criar({ localId: null, inicio: '2026-11-28', fim: '2026-11-29' })).toMatchObject({ cancelados: 4 })
  })

  it('CA4: aula com chamada não é cancelada e é contada para o aviso', async () => {
    await rotina()
    const comChamada = await idDoDia(NO_COLEGIO, '2026-11-24')
    // Chamada de verdade: é a marcação que torna a aula realizada (o gatilho usa o relógio do banco, e o dia já passou).
    await banco.db.insert(presencas).values({
      id: gerarId(), espacoId: DEMO_IDS.espacoA, compromissoId: comChamada,
      situacao: 'visitante', nomeVisitante: 'Visitante Fictício', marcadoEm: AGORA,
    })
    const { id, cancelados, comPresenca } = await criar()
    expect({ cancelados, comPresenca }).toEqual({ cancelados: 4, comPresenca: 1 })
    expect((await situacoes(NO_COLEGIO))['2026-11-24']).toBe('realizada')
    await apagar(id)
    expect((await situacoes(NO_COLEGIO))['2026-11-24']).toBe('realizada')
  })

  it('falha no meio não deixa nada: período e cancelamentos são uma transação só', async () => {
    await rotina()
    await expect(executar(DONO_A, async (tx) => {
      await criarExcecaoLocal((_, fn) => fn(tx), DONO_A, FERIAS)
      throw new Error('falha depois de cancelar')
    })).rejects.toThrow('falha depois de cancelar')
    expect(await banco.db.select().from(excecoesLocal)).toEqual([])
    expect(new Set(Object.values(await situacoes(NO_COLEGIO)))).toEqual(new Set(['prevista']))
  })
})

describe('apagar o período devolve o que ele cancelou (AGD.9)', () => {
  it('CA3: voltam as que ele cancelou, com o mesmo registro; as canceladas por outro motivo continuam', async () => {
    await rotina()
    const chuva = await idDoDia(NO_COLEGIO, '2026-11-25')
    expect((await cancelarCompromisso(executar, DONO_A, chuva, { motivo: 'chuva' }, { agora: AGORA })).ok).toBe(true)
    const antes = (await doGrupo(NO_COLEGIO)).map((c) => c.id)

    const { id, cancelados } = await criar()
    expect(cancelados).toBe(4)
    expect(await apagar(id)).toBe(4)

    const depois = await doGrupo(NO_COLEGIO)
    expect(depois.map((c) => c.id)).toEqual(antes)
    expect(depois.filter((c) => c.situacao === 'cancelada')).toMatchObject([{ id: chuva, motivoCancelamento: 'chuva', excecaoId: null }])
    expect(await banco.db.select().from(excecoesLocal)).toEqual([])
  })

  it('no meio do recesso, voltam todas as que ele cancelou, inclusive as que já passaram', async () => {
    await rotina()
    const { id, cancelados } = await criar()
    expect(cancelados).toBe(5)
    // 25/11 às 17:30 em São Paulo: três das cinco aulas já começaram.
    expect(await apagar(id, new Date('2026-11-25T20:30:00.000Z'))).toBeGreaterThanOrEqual(5)
    expect(await situacoes(NO_COLEGIO)).toMatchObject({
      '2026-11-23': 'prevista', '2026-11-24': 'prevista', '2026-11-25': 'prevista', '2026-11-26': 'prevista', '2026-11-27': 'prevista',
    })
    expect((await doGrupo(NO_COLEGIO)).every((c) => c.excecaoId === null)).toBe(true)
  })

  it('período que começa no passado: a chamada enviada depois é recusada, e volta a ser aceita ao apagar o período', async () => {
    await rotina()
    // 25/11 ao meio-dia em São Paulo: a aula de 23/11 passou, e a chamada dela ainda não chegou.
    const agora = new Date('2026-11-25T15:00:00.000Z')
    const semChamada = await idDoDia(NO_COLEGIO, '2026-11-23')
    const { id } = await criar()
    expect((await situacoes(NO_COLEGIO))['2026-11-23']).toBe('recesso')

    const enviarChamada = () => executar(DONO_A, (tx) => gravarPresencaFila(tx, DONO_A, { id: gerarId() }, {
      compromissoId: semChamada, pessoaId: null, nomeVisitante: 'Visitante Fictício',
      situacao: 'visitante', marcadoEm: '2026-11-23T20:30:00.000Z',
    }))
    // CANCELADO é a tradução do PRE03 do banco.
    await expect(enviarChamada()).rejects.toMatchObject({ codigo: 'CANCELADO' })

    await apagar(id, agora)
    expect((await situacoes(NO_COLEGIO))['2026-11-23']).toBe('prevista')
    expect(await enviarChamada()).toBe('aceito')
    expect((await situacoes(NO_COLEGIO))['2026-11-23']).toBe('realizada')
  })

  it('cria as que a rotina deixou de criar por causa do período', async () => {
    const { id } = await criar()
    await rotina()
    expect(await dias(NO_COLEGIO)).not.toContain('2026-11-24')
    expect(await apagar(id)).toBe(5)
    expect(await dias(NO_COLEGIO)).toHaveLength(13)
  })

  it('períodos sobrepostos: a aula só volta quando o último que a fecha é apagado, em qualquer ordem', async () => {
    for (const ordem of [[0, 1], [1, 0]] as const) {
      await banco.db.execute(sql`truncate public.compromissos cascade`)
      await rotina()
      const ferias = await criar()
      const geral = await criar({ localId: null, inicio: '2026-11-26', fim: '2026-11-28', descricao: 'Recesso geral' })
      expect([ferias.cancelados, geral.cancelados]).toEqual([5, 4])
      const ids = [ferias.id, geral.id]

      await apagar(ids[ordem[0]]!)
      const meio = await doGrupo(NO_COLEGIO)
      expect(meio.filter((c) => c.dia === '2026-11-26' || c.dia === '2026-11-27')).toMatchObject([
        { situacao: 'cancelada', excecaoId: ids[ordem[1]] },
        { situacao: 'cancelada', excecaoId: ids[ordem[1]] },
      ])
      await apagar(ids[ordem[1]]!)
      expect(new Set(Object.values(await situacoes(NO_COLEGIO)))).toEqual(new Set(['prevista']))
    }
  })

  it('aula extra volta igual, e o dia que virou feriado nesse meio-tempo não volta', async () => {
    await banco.db.insert(feriadosIgnorados).values({ espacoId: DEMO_IDS.espacoA, data: '2026-11-20' })
    await rotina()
    const extra = await criarCompromissoExtra(executar, DONO_A, { grupoId: NO_COLEGIO, dia: '2026-11-21', horaInicio: '09:00' }, { agora: AGORA })
    if (!extra.ok) throw new Error(extra.message)
    const { id, cancelados } = await criar({ inicio: '2026-11-20', fim: '2026-11-21' })
    expect(cancelados).toBe(3)

    await respeitarFeriado(executar, DONO_A, '2026-11-20', { agora: AGORA })
    expect(await apagar(id)).toBe(2)
    expect((await situacoes(NO_COLEGIO))['2026-11-20']).toBe('feriado')
    const [linha] = await banco.db.select().from(compromissos).where(eq(compromissos.id, extra.dados.id))
    expect(linha).toMatchObject({ situacao: 'prevista', tipo: 'extra', excecaoId: null })
  })
})

describe('mudanças de grade e de feriado durante o recesso (AGD.9)', () => {
  it('mudar o horário do grupo refaz a grade: ao apagar o período, volta só o horário novo', async () => {
    await rotina()
    const { id } = await criar()
    expect((await atualizarGrupo(executar, DONO_A, NO_COLEGIO, { horaInicio: '19:00' }, { agora: AGORA })).ok).toBe(true)
    expect(await dias(NO_COLEGIO)).not.toContain('2026-11-24')
    await apagar(id)
    const em24 = (await doGrupo(NO_COLEGIO)).filter((c) => c.dia === '2026-11-24')
    expect(em24).toMatchObject([{ horaInicio: '19:00:00', situacao: 'prevista' }])
  })

  it('mudar o grupo para um local aberto cria as aulas lá; encerrar o grupo não deixa aula para voltar', async () => {
    await rotina()
    const { id } = await criar()
    await atualizarGrupo(executar, DONO_A, NO_COLEGIO, { localId: DEMO_IDS.localA }, { agora: AGORA })
    expect((await doGrupo(NO_COLEGIO)).filter((c) => c.dia === '2026-11-24')).toMatchObject([
      { localId: DEMO_IDS.localA, situacao: 'prevista' },
    ])

    await atualizarGrupo(executar, DONO_A, NO_COLEGIO, { localId: DEMO_IDS.localColegioX }, { agora: AGORA })
    await encerrarGrupo(executar, DONO_A, NO_COLEGIO, { fimEm: '2026-11-22' }, { agora: AGORA })
    await apagar(id)
    expect((await dias(NO_COLEGIO)).at(-1)).toBe('2026-11-21')
  })

  it('"temos aula" cria as aulas da data na hora; desfazer tira as previstas e poupa extra, realizada e cancelada', async () => {
    await rotina()
    await ignorarFeriado(executar, DONO_A, '2026-11-20', { agora: AGORA })
    expect(await dias(NO_COLEGIO)).toContain('2026-11-20')
    expect(await dias(NA_SEDE)).toContain('2026-11-20')

    await banco.db.update(compromissos).set({ situacao: 'realizada' }).where(eq(compromissos.id, await idDoDia(NA_SEDE, '2026-11-20')))
    await criarCompromissoExtra(executar, DONO_A, { grupoId: NO_COLEGIO, dia: '2026-11-20', horaInicio: '09:00' }, { agora: AGORA })
    const total = (await banco.db.select().from(compromissos)).length

    await respeitarFeriado(executar, DONO_A, '2026-11-20', { agora: AGORA })
    expect((await doGrupo(NO_COLEGIO)).filter((c) => c.dia === '2026-11-20')).toMatchObject([{ tipo: 'extra', situacao: 'prevista' }])
    expect(await dias(NA_SEDE)).toContain('2026-11-20')
    expect(await banco.db.select().from(compromissos)).toHaveLength(total - 1)
  })

  it('informar a cidade depois tira as aulas do feriado municipal, e trocar de cidade as traz de volta', async () => {
    const agora = new Date('2027-01-18T15:00:00.000Z')
    await banco.db.update(espacos).set({ uf: null, municipioIbge: null }).where(eq(espacos.id, DEMO_IDS.espacoA))
    await rotina(agora)
    expect(await dias(NA_SEDE)).toContain('2027-01-20')
    await definirLocalizacao(executar, DONO_A, { uf: 'RJ', municipioIbge: '3304557' }, { agora })
    expect(await dias(NA_SEDE)).not.toContain('2027-01-20')
    await definirLocalizacao(executar, DONO_A, { uf: 'RJ', municipioIbge: null }, { agora })
    expect(await dias(NA_SEDE)).toContain('2027-01-20')
  })
})

describe('banco, papéis e concorrência (AGD.9)', () => {
  const codigoErro = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (erro) {
      return extrairCodigoErroBanco(erro)
    }
    return 'sem erro'
  }

  it('o banco recusa ligação com período de outro espaço, com outro motivo ou em aula não cancelada', async () => {
    await rotina()
    const alvo = eq(compromissos.id, await idDoDia(NO_COLEGIO, '2026-11-24'))
    const { id } = await criar({ inicio: '2026-11-29', fim: '2026-11-29' })
    const deB = await criar({ localId: null }, DONO_B)
    const gravar = (valores: Partial<typeof compromissos.$inferInsert>) =>
      codigoErro(() => banco.db.update(compromissos).set(valores).where(alvo))

    expect(await gravar({ excecaoId: id })).toBe('23514')
    expect(await gravar({ situacao: 'cancelada', motivoCancelamento: 'chuva', excecaoId: id })).toBe('23514')
    expect(await gravar({ situacao: 'cancelada', motivoCancelamento: 'recesso', excecaoId: deB.id })).toBe('23503')
    // Período com aula ligada não some por fora do serviço.
    expect(await codigoErro(() => banco.db.delete(excecoesLocal).where(eq(excecoesLocal.id, id)))).toMatch(/^2300[13]$/)
  })

  it('"recesso" é só do sistema: ninguém escolhe ao cancelar à mão', () => {
    expect(esquemaCancelarCompromisso.safeParse({ motivo: 'recesso' }).success).toBe(false)
    expect(esquemaCancelarCompromisso.safeParse({ motivo: 'chuva' }).success).toBe(true)
  })

  it('cada espaço só mexe nas próprias aulas, também para o membro dos dois; equipe não cadastra nem apaga', async () => {
    const [emB] = await banco.db.insert(compromissos).values({
      espacoId: DEMO_IDS.espacoB, grupoId: DEMO_IDS.grupoB, localId: DEMO_IDS.localB, dia: '2026-11-24', horaInicio: '18:00', duracaoMin: 60,
    }).returning({ id: compromissos.id })
    await rotina()
    const { id } = await criar({ localId: null }, AMBOS_EM_A)
    const situacaoB = async () =>
      (await banco.db.select().from(compromissos).where(and(eq(compromissos.id, emB!.id), eq(compromissos.situacao, 'prevista')))).length
    expect(await situacaoB()).toBe(1)

    expect(await apagarExcecaoLocal(executar, DONO_B, id, { agora: AGORA })).toMatchObject({ ok: false, status: 404 })
    expect(await apagarExcecaoLocal(executar, EQUIPE_A, id, { agora: AGORA })).toMatchObject({ ok: false, status: 404 })
    expect((await situacoes(NO_COLEGIO))['2026-11-24']).toBe('recesso')
    expect(await codigoErro(() => criar({ inicio: '2026-11-17', fim: '2026-11-17' }, EQUIPE_A))).toBe('42501')
    expect((await situacoes(NO_COLEGIO))['2026-11-17']).toBe('prevista')
  })

  it('a rotina e as mudanças de calendário e de grade pegam a mesma trava antes de gravar', async () => {
    const travas = (tx: { execute: TransacaoNodePg['execute'] }) =>
      tx.execute<{ classid: string; objid: string }>(sql`
        select classid::text, objid::text from pg_catalog.pg_locks
        where locktype = 'advisory' and pid = pg_catalog.pg_backend_pid()
      `).then((r) => r.rows)
    const daRotina = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      await gerarCompromissosNoBanco(tx, { espacoId: DEMO_IDS.espacoA, agora: AGORA })
      return travas(tx as unknown as TransacaoNodePg)
    })
    expect(daRotina).toHaveLength(1)

    const { id } = await criar()
    const naTransacao = (fn: (ex: typeof executar) => Promise<unknown>) =>
      executar(DONO_A, async (tx) => {
        await fn((_, interno) => interno(tx))
        return travas(tx)
      })
    const acoes: Array<(ex: typeof executar) => Promise<unknown>> = [
      (ex) => criarExcecaoLocal(ex, DONO_A, { ...FERIAS, inicio: '2026-11-24' }),
      (ex) => apagarExcecaoLocal(ex, DONO_A, id, { agora: AGORA }),
      (ex) => ignorarFeriado(ex, DONO_A, '2026-11-20', { agora: AGORA }),
      (ex) => atualizarGrupo(ex, DONO_A, NO_COLEGIO, { duracaoMin: 75 }, { agora: AGORA }),
      (ex) => encerrarGrupo(ex, DONO_A, NA_SEDE, { fimEm: '2026-12-31' }, { agora: AGORA }),
    ]
    for (const acao of acoes) expect(await naTransacao(acao)).toEqual(daRotina)
    await banco.db.update(grupos).set({ fimEm: null }).where(eq(grupos.id, NA_SEDE))
  })
})
