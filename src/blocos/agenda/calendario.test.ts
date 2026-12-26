import { eq, isNotNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { excecoesDoLocal, excecoesSobrepostas } from '../../lib/calendario.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, eventos, gerarId } from '../nucleo/index.ts'
import {
  apagarExcecaoLocal,
  criarExcecaoLocal,
  definirLocalizacao,
  ignorarFeriado,
  listarDiasFechadosNoBanco,
  obterCalendario,
  respeitarFeriado,
} from './calendario.ts'
import { compromissos, excecoesLocal, feriados, feriadosIgnorados } from './esquema.ts'
import { esquemaCriarExcecaoLocal, esquemaLocalizacaoEspaco, esquemaParametroDataFeriado } from './validacao.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_EM_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_EM_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

// Datas fixas de propósito: os feriados carregados são de 2026 a 2028 e "agora" é sempre informado.
const AGORA = new Date('2026-06-15T15:00:00.000Z')
const FERIAS = {
  localId: DEMO_IDS.localColegioX,
  inicio: '2026-07-01',
  fim: '2026-07-31',
  tipo: 'sem_aula',
  descricao: 'Férias do Colégio X',
} as const

let banco: BancoTeste

const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

async function codigoErroPg(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (erro) {
    return extrairCodigoErroBanco(erro)
  }
  return 'sem erro'
}

const calendario = (contexto: ContextoSessao, ano = 2026) => obterCalendario(executar, contexto, { ano, agora: AGORA })

const eventosDoCalendario = async () =>
  (await banco.db.select().from(eventos)).filter((evento) => /excecao|feriado|localizacao/.test(evento.tipo))

beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora: AGORA })
})
afterAll(async () => banco.fechar())
beforeEach(async () => {
  await banco.db.update(compromissos).set({ situacao: 'prevista', motivoCancelamento: null, excecaoId: null })
    .where(isNotNull(compromissos.excecaoId))
  await banco.db.delete(excecoesLocal)
  await banco.db.delete(feriadosIgnorados)
  await banco.db.update(espacos).set({ uf: 'RJ', municipioIbge: '3304557' }).where(eq(espacos.id, DEMO_IDS.espacoA))
  await banco.db.update(espacos).set({ uf: null, municipioIbge: null }).where(eq(espacos.id, DEMO_IDS.espacoB))
})

describe('feriados do espaço (AGD.8)', () => {
  it('CA1: espaço do Rio de Janeiro mostra nacionais, estaduais e municipais, um item por data', async () => {
    const { feriados: dias, localizacao } = await calendario(DONO_A)

    expect(localizacao).toEqual({ uf: 'RJ', municipioIbge: '3304557' })
    expect(dias.map((dia) => dia.data)).toEqual([
      '2026-01-01', '2026-01-20', '2026-02-17', '2026-04-03', '2026-04-21', '2026-04-23', '2026-05-01',
      '2026-06-04', '2026-09-07', '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25',
    ])
    const abrangencias = (data: string) => dias.find((dia) => dia.data === data)?.itens.map((item) => item.abrangencia)
    expect(abrangencias('2026-01-01')).toEqual(['nacional'])
    expect(abrangencias('2026-06-04')).toEqual(['estadual'])
    expect(abrangencias('2026-01-20')).toEqual(['municipal'])
    expect(abrangencias('2026-04-23')).toEqual(['estadual', 'municipal'])
    expect(abrangencias('2026-11-20')).toEqual(['nacional', 'estadual', 'municipal'])
  })

  it.each([
    [2026, '2026-02-17', '2026-04-03', '2026-06-04'],
    [2027, '2027-02-09', '2027-03-26', '2027-05-27'],
    [2028, '2028-02-29', '2028-04-14', '2028-06-15'],
  ])('carga de %i: 10 nacionais, 4 estaduais, 3 municipais e as datas móveis conferidas', async (ano, carnaval, paixao, corpus) => {
    const linhas = (await banco.db.select().from(feriados)).filter((linha) => linha.data.startsWith(String(ano)))
    const total = (abrangencia: string) => linhas.filter((linha) => linha.abrangencia === abrangencia).length
    expect([total('nacional'), total('estadual'), total('municipal')]).toEqual([10, 4, 3])
    const dataDe = (nome: string) => linhas.find((linha) => linha.nome === nome)?.data
    expect(dataDe('Terça-feira de Carnaval')).toBe(carnaval)
    expect(dataDe('Paixão de Cristo')).toBe(paixao)
    expect(dataDe('Corpus Christi')).toBe(corpus)
  })

  it('sem localização mostra só os nacionais; só com o estado, inclui os estaduais', async () => {
    const semLugar = await calendario(DONO_B)
    expect(semLugar.feriados.flatMap((dia) => dia.itens).every((item) => item.abrangencia === 'nacional')).toBe(true)
    expect(semLugar.feriados).toHaveLength(10)

    await definirLocalizacao(executar, DONO_B, { uf: 'RJ', municipioIbge: null })
    const soEstado = await calendario(DONO_B)
    expect(new Set(soEstado.feriados.flatMap((dia) => dia.itens).map((item) => item.abrangencia))).toEqual(
      new Set(['nacional', 'estadual']),
    )

    await definirLocalizacao(executar, DONO_B, { uf: 'SP', municipioIbge: null })
    expect((await calendario(DONO_B)).feriados).toHaveLength(10)
  })

  it('sem ano informado usa o ano atual no fuso do espaço, não em UTC', async () => {
    const agora = new Date('2027-01-01T01:30:00.000Z')
    expect((await obterCalendario(executar, DONO_A, { agora })).ano).toBe(2026)
  })

  it('CA3: "temos aula" em 20/11 marca a data inteira, com os três feriados do dia, e pode ser desfeito', async () => {
    expect((await ignorarFeriado(executar, DONO_A, '2026-11-20')).ok).toBe(true)
    expect((await ignorarFeriado(executar, DONO_A, '2026-11-20')).ok).toBe(true)

    const dia = (await calendario(DONO_A)).feriados.find((item) => item.data === '2026-11-20')
    expect(dia?.itens).toHaveLength(3)
    expect(dia?.ignorado).toBe(true)
    // Só esta data e só este espaço.
    expect((await calendario(DONO_A)).feriados.filter((item) => item.ignorado)).toHaveLength(1)
    expect((await calendario(DONO_A, 2027)).feriados.some((item) => item.ignorado)).toBe(false)
    expect((await calendario(DONO_B)).feriados.some((item) => item.ignorado)).toBe(false)

    await respeitarFeriado(executar, DONO_A, '2026-11-20')
    expect((await calendario(DONO_A)).feriados.some((item) => item.ignorado)).toBe(false)
  })

  it('recusa "temos aula" em data que não é feriado para o espaço', async () => {
    expect(await ignorarFeriado(executar, DONO_A, '2026-03-10')).toMatchObject({ ok: false, status: 404 })
    expect(await ignorarFeriado(executar, DONO_B, '2026-01-20')).toMatchObject({ ok: false, status: 404 })
    expect(await banco.db.select().from(feriadosIgnorados)).toEqual([])
  })

  it('CA4: app_usuario recebe 42501 ao inserir, alterar ou apagar na tabela global de feriados', async () => {
    const antes = await banco.db.select().from(feriados)
    for (const contexto of [DONO_A, EQUIPE_A, AMBOS_EM_A]) {
      expect(await codigoErroPg(() => executar(contexto, (tx) =>
        tx.insert(feriados).values({ data: '2026-03-10', nome: 'Inventado', abrangencia: 'nacional' })))).toBe('42501')
      expect(await codigoErroPg(() => executar(contexto, (tx) => tx.update(feriados).set({ nome: 'Trocado' })))).toBe('42501')
      expect(await codigoErroPg(() => executar(contexto, (tx) => tx.delete(feriados)))).toBe('42501')
    }
    expect(await banco.db.select().from(feriados)).toEqual(antes)
  })

  it('banco recusa abrangência incoerente com estado e município, e feriado repetido', async () => {
    const inserir = (valores: typeof feriados.$inferInsert) =>
      codigoErroPg(() => banco.db.insert(feriados).values(valores))
    const base = { data: '2026-03-10', nome: 'Teste' }
    expect(await inserir({ ...base, abrangencia: 'nacional', uf: 'RJ' })).toBe('23514')
    expect(await inserir({ ...base, abrangencia: 'estadual' })).toBe('23514')
    expect(await inserir({ ...base, abrangencia: 'municipal', uf: 'RJ' })).toBe('23514')
    expect(await inserir({ data: '2026-12-25', nome: 'Natal', abrangencia: 'nacional' })).toBe('23505')
  })
})

describe('períodos por local (AGD.8)', () => {
  it('CA2: férias do Colégio X aparecem no calendário daquele local e não no de outro', async () => {
    const criada = await criarExcecaoLocal(executar, DONO_A, FERIAS)
    expect(criada).toMatchObject({ ok: true, dados: { excecao: { ...FERIAS, localNome: 'Colégio X' } } })

    const { excecoes } = await calendario(DONO_A)
    expect(excecoes).toHaveLength(1)
    expect(excecoesDoLocal(excecoes, DEMO_IDS.localColegioX)).toMatchObject([FERIAS])
    expect(excecoesDoLocal(excecoes, DEMO_IDS.localA)).toEqual([])
    expect((await calendario(DONO_A, 2027)).excecoes).toEqual([])
  })

  it('período que vira o ano aparece nos dois anos, e o de todos os locais aparece em cada local', async () => {
    await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, localId: null, inicio: '2026-12-20', fim: '2027-01-10' })
    for (const ano of [2026, 2027]) {
      const { excecoes } = await calendario(DONO_A, ano)
      expect(excecoesDoLocal(excecoes, DEMO_IDS.localA)).toMatchObject([{ localId: null, localNome: null }])
    }
  })

  it('aceita períodos sobrepostos, avisa quais coincidem e recusa só a repetição exata', async () => {
    await criarExcecaoLocal(executar, DONO_A, FERIAS)
    const geral = { ...FERIAS, localId: null, inicio: '2026-07-31', fim: '2026-08-05', descricao: 'Recesso geral' }
    const outroLocal = { ...FERIAS, localId: DEMO_IDS.localA, inicio: '2026-07-10', fim: '2026-07-12', descricao: 'Obra' }
    expect((await criarExcecaoLocal(executar, DONO_A, geral)).ok).toBe(true)
    expect((await criarExcecaoLocal(executar, DONO_A, outroLocal)).ok).toBe(true)

    const { excecoes } = await calendario(DONO_A)
    const ferias = excecoes.find((item) => item.descricao === FERIAS.descricao)!
    expect(excecoesSobrepostas(ferias, excecoes).map((item) => item.descricao)).toEqual(['Recesso geral'])

    for (const repetida of [FERIAS, geral]) {
      expect(await criarExcecaoLocal(executar, DONO_A, { ...repetida, descricao: 'Outra' })).toMatchObject({ ok: false, status: 409 })
    }
  })

  it('valida fim antes do início, período longo, datas impossíveis, descrição e campos extras', () => {
    const erro = (dados: object) => esquemaCriarExcecaoLocal.safeParse({ ...FERIAS, ...dados }).success
    expect(erro({})).toBe(true)
    expect(erro({ fim: '2026-07-01' })).toBe(true)
    expect(erro({ fim: '2026-06-30' })).toBe(false)
    expect(erro({ fim: '2027-07-01' })).toBe(true)
    expect(erro({ fim: '2027-07-02' })).toBe(false)
    expect(erro({ inicio: '2026-02-30' })).toBe(false)
    expect(erro({ inicio: '0202-07-01' })).toBe(false)
    expect(erro({ descricao: '   ' })).toBe(false)
    expect(erro({ descricao: 'x'.repeat(121) })).toBe(false)
    expect(erro({ tipo: 'folga' })).toBe(false)
    expect(erro({ espacoId: DEMO_IDS.espacoB })).toBe(false)
    expect(esquemaParametroDataFeriado.safeParse({ data: '20-11-2026' }).success).toBe(false)
  })

  it('valida estado e cidade juntos', () => {
    const vale = (uf: unknown, municipioIbge: unknown) => esquemaLocalizacaoEspaco.safeParse({ uf, municipioIbge }).success
    expect(vale('RJ', '3304557')).toBe(true)
    expect(vale('SP', null)).toBe(true)
    expect(vale(null, null)).toBe(true)
    expect(vale('SP', '3304557')).toBe(false)
    expect(vale(null, '3304557')).toBe(false)
    expect(vale('RJ', '9999999')).toBe(false)
    expect(vale('XX', null)).toBe(false)
  })

  it('banco recusa período invertido, tipo inválido e local de outro espaço, mesmo sem passar pelo serviço', async () => {
    const inserir = (dados: Partial<typeof excecoesLocal.$inferInsert>) =>
      codigoErroPg(() => banco.db.insert(excecoesLocal).values({ ...FERIAS, espacoId: DEMO_IDS.espacoA, ...dados }))
    expect(await inserir({ fim: '2026-06-30' })).toBe('23514')
    expect(await inserir({ fim: '2027-07-02' })).toBe('23514')
    expect(await inserir({ tipo: 'folga' as never })).toBe('23514')
    expect(await inserir({ localId: DEMO_IDS.localB })).toBe('23503')
    expect(await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, localId: DEMO_IDS.localB })).toMatchObject({ ok: false, status: 404 })
  })

  it('registra eventos só com IDs e campos mudados, sem a descrição, e nada quando nada muda', async () => {
    const antes = (await eventosDoCalendario()).length
    const criada = await criarExcecaoLocal(executar, DONO_A, FERIAS)
    if (!criada.ok) throw new Error('Período não criado.')
    await apagarExcecaoLocal(executar, DONO_A, criada.dados.excecao.id)
    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    await respeitarFeriado(executar, DONO_A, '2026-11-20')
    await respeitarFeriado(executar, DONO_A, '2026-11-20')
    await definirLocalizacao(executar, DONO_A, { uf: 'RJ', municipioIbge: '3304557' })
    await definirLocalizacao(executar, DONO_A, { uf: 'SP', municipioIbge: null })

    const novos = (await eventosDoCalendario()).slice(antes)
    expect(novos.map((evento) => evento.tipo).sort()).toEqual([
      'agenda.excecao_local_apagada',
      'agenda.excecao_local_criada',
      'agenda.feriado_ignorado',
      'agenda.feriado_respeitado',
      'agenda.localizacao_alterada',
    ])
    expect(JSON.stringify(novos)).not.toContain(FERIAS.descricao)
  })
})

describe('isolamento e papéis do calendário (AGD.8)', () => {
  it('cada espaço vê só os seus períodos e feriados ignorados, inclusive para quem é membro dos dois', async () => {
    const emA = await criarExcecaoLocal(executar, DONO_A, FERIAS)
    const emB = await criarExcecaoLocal(executar, DONO_B, { ...FERIAS, localId: DEMO_IDS.localB, descricao: 'Férias B' })
    if (!emA.ok || !emB.ok) throw new Error('Períodos não criados.')
    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    await ignorarFeriado(executar, DONO_B, '2026-12-25')

    // Sem filtro de espaço na consulta: quem separa é a RLS.
    const ver = (contexto: ContextoSessao) => executar(contexto, async (tx) => ({
      periodos: (await tx.select().from(excecoesLocal)).map((linha) => linha.id),
      ignorados: (await tx.select().from(feriadosIgnorados)).map((linha) => linha.data),
    }))
    for (const contexto of [DONO_A, EQUIPE_A, AMBOS_EM_A]) {
      expect(await ver(contexto)).toEqual({ periodos: [emA.dados.excecao.id], ignorados: ['2026-11-20'] })
    }
    for (const contexto of [DONO_B, AMBOS_EM_B]) {
      expect(await ver(contexto)).toEqual({ periodos: [emB.dados.excecao.id], ignorados: ['2026-12-25'] })
    }

    // Apagar o do outro espaço não encontra nada, nem pelo serviço nem direto no banco.
    for (const contexto of [DONO_B, AMBOS_EM_B]) {
      expect(await apagarExcecaoLocal(executar, contexto, emA.dados.excecao.id)).toMatchObject({ ok: false, status: 404 })
      await executar(contexto, async (tx) => {
        await tx.delete(excecoesLocal).where(eq(excecoesLocal.id, emA.dados.excecao.id))
        await tx.delete(feriadosIgnorados).where(eq(feriadosIgnorados.espacoId, DEMO_IDS.espacoA))
      })
    }
    expect(await ver(DONO_A)).toEqual({ periodos: [emA.dados.excecao.id], ignorados: ['2026-11-20'] })
  })

  it('banco recusa gravar em outro espaço e barra a equipe ao criar, apagar e mudar a localização', async () => {
    for (const [contexto, espacoId] of [
      [DONO_A, DEMO_IDS.espacoB], [DONO_B, DEMO_IDS.espacoA], [AMBOS_EM_A, DEMO_IDS.espacoB], [EQUIPE_A, DEMO_IDS.espacoA],
    ] as const) {
      expect(await codigoErroPg(() => executar(contexto, (tx) =>
        tx.insert(excecoesLocal).values({ ...FERIAS, localId: null, espacoId })))).toBe('42501')
      expect(await codigoErroPg(() => executar(contexto, (tx) =>
        tx.insert(feriadosIgnorados).values({ espacoId, data: '2026-11-20' })))).toBe('42501')
    }

    await criarExcecaoLocal(executar, DONO_A, FERIAS)
    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    await executar(EQUIPE_A, async (tx) => {
      expect(await tx.delete(excecoesLocal).returning()).toEqual([])
      expect(await tx.delete(feriadosIgnorados).returning()).toEqual([])
    })
    expect(await codigoErroPg(() => definirLocalizacao(executar, EQUIPE_A, { uf: 'SP', municipioIbge: null }))).toBe('42501')
    expect(await banco.db.select().from(excecoesLocal)).toHaveLength(1)
    expect(await banco.db.select().from(feriadosIgnorados)).toHaveLength(1)
  })

  it('dono muda a localização só do próprio espaço, e espacos segue sem UPDATE direto', async () => {
    const lugares = async () => Object.fromEntries((await banco.db.select().from(espacos)).map((e) => [e.id, e.uf]))
    await definirLocalizacao(executar, DONO_A, { uf: 'SP', municipioIbge: null })
    expect(await lugares()).toEqual({ [DEMO_IDS.espacoA]: 'SP', [DEMO_IDS.espacoB]: null })
    await definirLocalizacao(executar, AMBOS_EM_B, { uf: 'RJ', municipioIbge: null })
    expect(await lugares()).toEqual({ [DEMO_IDS.espacoA]: 'SP', [DEMO_IDS.espacoB]: 'RJ' })

    // Papel ou espaço forjado no contexto não passa: quem decide é o vínculo gravado em membros.
    expect(await codigoErroPg(() =>
      definirLocalizacao(executar, { ...DONO_A, espacoId: DEMO_IDS.espacoB }, { uf: 'BA', municipioIbge: null }))).not.toBe('sem erro')
    expect(await codigoErroPg(() =>
      executar({ ...EQUIPE_A, papel: 'dono' }, (tx) =>
        tx.execute(sql`select privado.definir_localizacao_espaco('BA', null)`)))).toBe('42501')
    expect(await lugares()).toEqual({ [DEMO_IDS.espacoA]: 'SP', [DEMO_IDS.espacoB]: 'RJ' })

    for (const troca of [{ nome: 'Outro' }, { uf: 'BA' }]) {
      expect(await codigoErroPg(() => executar(DONO_A, (tx) => tx.update(espacos).set(troca)))).toBe('42501')
    }
  })

  it('não há UPDATE para app_usuario e espaco_id não muda nem para o dono do banco', async () => {
    await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, localId: null })
    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    expect(await codigoErroPg(() => executar(DONO_A, (tx) => tx.update(excecoesLocal).set({ descricao: 'Outra' })))).toBe('42501')
    expect(await codigoErroPg(() => executar(DONO_A, (tx) => tx.update(feriadosIgnorados).set({ data: '2026-12-25' })))).toBe('42501')
    for (const tabela of ['excecoes_local', 'feriados_ignorados']) {
      expect(await codigoErroPg(() =>
        banco.db.execute(sql`update public.${sql.identifier(tabela)} set espaco_id = ${DEMO_IDS.espacoB}::uuid`),
      )).not.toBe('sem erro')
    }
    const donos = await banco.db.select({ espacoId: excecoesLocal.espacoId }).from(excecoesLocal)
    expect(donos).toEqual([{ espacoId: DEMO_IDS.espacoA }])
  })
})

describe('listarDiasFechadosNoBanco', () => {
  const fechados = (localId: string, inicio: string, fim: string) =>
    executar(DONO_A, (tx) => listarDiasFechadosNoBanco(tx, DEMO_IDS.espacoA, { localId, inicio, fim }))

  it('fecha feriado não ignorado e período "sem aula" do local ou geral, dentro do intervalo', async () => {
    const ferias = await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, inicio: '2026-04-20', fim: '2026-04-21' })
    await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, localId: null, inicio: '2026-04-24', fim: '2026-05-10', descricao: 'Recesso' })
    if (!ferias.ok) throw new Error('Período não criado.')

    const noColegio = await fechados(DEMO_IDS.localColegioX, '2026-04-21', '2026-04-25')
    expect(noColegio.map((dia) => dia.data)).toEqual(['2026-04-21', '2026-04-23', '2026-04-24', '2026-04-25'])
    expect(noColegio[0]?.motivos).toEqual([
      { tipo: 'feriado', nomes: ['Tiradentes'] },
      { tipo: 'excecao', excecaoId: ferias.dados.excecao.id, descricao: FERIAS.descricao },
    ])
    expect((await fechados(DEMO_IDS.localA, '2026-04-20', '2026-04-22')).map((dia) => dia.data)).toEqual(['2026-04-21'])
  })

  it('"horário especial" não fecha, e ignorar o feriado não anula o período do mesmo dia', async () => {
    await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, tipo: 'horario_especial' })
    expect(await fechados(DEMO_IDS.localColegioX, '2026-07-01', '2026-07-31')).toEqual([])

    await ignorarFeriado(executar, DONO_A, '2026-11-20')
    expect(await fechados(DEMO_IDS.localColegioX, '2026-11-20', '2026-11-20')).toEqual([])
    await criarExcecaoLocal(executar, DONO_A, { ...FERIAS, inicio: '2026-11-20', fim: '2026-11-20' })
    expect(await fechados(DEMO_IDS.localColegioX, '2026-11-20', '2026-11-20')).toMatchObject([
      { data: '2026-11-20', motivos: [{ tipo: 'excecao' }] },
    ])
  })
})

it('apagar período inexistente devolve 404', async () => {
  expect(await apagarExcecaoLocal(executar, DONO_A, gerarId())).toMatchObject({ ok: false, status: 404 })
})
