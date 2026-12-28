import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { uuidv7 } from 'uuidv7'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { deslocarDataIso } from '../../lib/agenda.ts'
import type { CadastroRapidoDto } from '../../lib/cadastro-rapido.ts'
import type { InteressadoDto } from '../../lib/interessados.ts'
import type { ListaPresencaCompromissoDto } from '../../lib/presencas.ts'
import { criarTradutor, resolverDicionario } from '../../lib/dicionario.ts'
import { ROTINAS_PRODUCAO } from '../../rotinas/index.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { prepararDia } from '../../servidor/preparo-dia.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { compromissos } from '../agenda/index.ts'
import { eventos } from '../nucleo/index.ts'
import { criarRotasPessoas, vinculos } from '../pessoas/index.ts'
import {
  frequencia,
  frequenciaGrupo,
  gravarPresencaFila,
  listarPresencaAtual,
  obterFrequenciaMediaEspacoNoBanco,
  obterFrequenciaPessoasNoBanco,
  obterListaPresencaCompromisso,
  presencas,
} from '../presenca/index.ts'
import {
  apagarInteressado,
  atualizarInteressado,
  concluirPergunta,
  criarInteressado,
  criarRotasVendas,
  encerrarExperimentaisNoBanco,
  ENCAIXES_VENDAS,
  EXECUTORES_VENDAS,
  ligarOportunidadeAoCadastroNaTransacao,
  listarInteressados,
  marcarExperimental,
  marcarNaoInteressado,
  obterInteressado,
  oportunidades,
  perderInteressado,
  ROTINAS_VENDAS,
  TIPOS_EVENTO_VENDAS,
  usarCadastroExistente,
  voltarInteressado,
  type EntradaCriarInteressado,
} from './index.ts'

const { donoA, equipeA, donoB } = CENARIO_DEMO
let banco: BancoTeste
let hoje: string
let sequencia = 0

beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const res = await banco.db.execute<{ dia: string }>(sql`
    select to_char((now() at time zone fuso)::date, 'YYYY-MM-DD') as dia from public.espacos where id = ${DEMO_IDS.espacoA}::uuid
  `)
  hoje = res.rows[0]!.dia
}, 120_000)
afterAll(async () => { await banco?.fechar() })

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}
const sistema = <T>(espacoId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))

function dadosDe<T>(resultado: { ok: true; dados: T } | { ok: false; message: string }): T {
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados
}
async function codigoDoErro(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (erro) {
    return extrairCodigoErroBanco(erro)
  }
  return 'SEM_ERRO'
}

async function novaAula(deslocamento = 0, grupoId: string = DEMO_IDS.grupoA) {
  const id = uuidv7()
  await banco.db.insert(compromissos).values({
    id,
    espacoId: donoA.espacoId,
    grupoId,
    localId: DEMO_IDS.localColegioX,
    dia: deslocarDataIso(hoje, deslocamento),
    horaInicio: '08:30',
    duracaoMin: 60,
    tipo: 'extra',
  })
  return id
}
// Leva a aula para outro dia, como se o tempo tivesse passado (marcar em dia passado é recusado).
const moverAula = (id: string, deslocamento: number) =>
  banco.db.update(compromissos).set({ dia: deslocarDataIso(hoje, deslocamento) }).where(eq(compromissos.id, id))

const MARINA = { responsavelNome: 'Marina Souza', tipoRelacao: 'mae', criancaNome: 'Lucas', criancaIdade: 7, origem: 'Indicação' } as const
function entrada(mudancas: Partial<EntradaCriarInteressado> = {}): EntradaCriarInteressado {
  sequencia += 1
  return { ...MARINA, telefone: `+55219${String(80000000 + sequencia)}`, ...mudancas }
}
const novo = async (mudancas: Partial<EntradaCriarInteressado> = {}): Promise<InteressadoDto> =>
  dadosDe(await criarInteressado(executar, donoA, entrada(mudancas)))
const ler = async (id: string) => dadosDe(await obterInteressado(executar, donoA, id))
const lista = async (contexto: ContextoSessao, id: string): Promise<ListaPresencaCompromissoDto> =>
  dadosDe(await obterListaPresencaCompromisso(executar, contexto, id))

const marcar = (
  contexto: ContextoSessao,
  compromissoId: string,
  oportunidadeId: string,
  veio: boolean,
  opcoes: { id?: string; em?: Date } = {},
) =>
  executar(contexto, (tx) =>
    gravarPresencaFila(tx, contexto, { id: opcoes.id ?? uuidv7() }, {
      compromissoId,
      oportunidadeId,
      pessoaId: null,
      nomeVisitante: 'Nome do celular',
      situacao: veio ? 'experimental' : 'falta',
      marcadoEm: (opcoes.em ?? new Date()).toISOString(),
    }),
  )

const cartoesHoje = (contexto: ContextoSessao, dataHoje: string) =>
  executar(contexto, (tx) =>
    ENCAIXES_VENDAS[0]!.carregar(
      { tx, espacoId: contexto.espacoId, dataHoje, t: criarTradutor(resolverDicionario('artes_marciais')) } as never,
      { agora: new Date() } as never,
    ),
  )

// Pela rota do cadastro rápido, com a mesma ligação de src/servidor/app.ts.
async function matricular(interessado: InteressadoDto, mudancas: Record<string, unknown> = {}, contexto: ContextoSessao = donoA) {
  const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
  app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
  app.route('/', criarRotasPessoas({
    executarTransacao: (_env, ctx, fn) => executar(ctx, fn),
    aoLigarOportunidade: ligarOportunidadeAoCadastroNaTransacao,
  }) as never)
  const resposta = await app.request('/cadastro-rapido', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nome: interessado.criancaNome,
      dataNascimento: '2019-05-10',
      grupoId: DEMO_IDS.grupoA,
      veioDe: interessado.origem,
      oportunidadeId: interessado.id,
      responsavel: { nome: interessado.responsavelNome, telefone: interessado.telefone, tipo: 'mae' },
      ...mudancas,
    }),
  })
  return { status: resposta.status, dados: (await resposta.json()) as CadastroRapidoDto }
}
const encerrarDia = (dia: string) => sistema(donoA.espacoId, (tx) => encerrarExperimentaisNoBanco(tx, donoA.espacoId, dia))
const contarPessoas = async (nome: string) =>
  Number((await banco.db.execute<{ n: string }>(sql`select count(*) as n from public.pessoas where nome = ${nome}`)).rows[0]!.n)

describe('interessado e experimental (VND.1)', () => {
  it('CA1: cadastra com a experimental e a criança aparece na lista daquela aula como experimental', async () => {
    const aula = await novaAula()
    const interessado = await novo({ compromissoId: aula })
    expect(interessado).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: null, experimental: { compromissoId: aula, dia: hoje } })

    const esperado = [{ oportunidadeId: interessado.id, nome: 'Lucas', veio: null, marcadoEm: null }]
    expect((await lista(donoA, aula)).experimentais).toEqual(esperado)
    // Lista baixada para usar sem sinal.
    const dia = await prepararDia(executar, equipeA)
    expect(dia.listas.find((l) => l.compromisso.id === aula)?.experimentais).toEqual(esperado)
  })

  it('a equipe recebe só o nome da criança, e nada dos grupos dos outros', async () => {
    const aula = await novaAula()
    const alheia = await novaAula(0, DEMO_IDS.grupoHojeSemEquipe)
    const interessado = await novo({ compromissoId: aula })
    await novo({ compromissoId: alheia })
    const recebida = JSON.stringify(await lista(equipeA, aula))
    expect(recebida).toContain('Lucas')
    expect(recebida).not.toContain('Marina')
    expect(recebida).not.toContain(interessado.telefone)
    const alheias = await executar(equipeA, (tx) =>
      tx.execute(sql`select * from privado.experimentais_dos_compromissos(array[${alheia}::uuid])`),
    )
    expect(alheias.rows).toHaveLength(0)
    expect(await executar(equipeA, (tx) => tx.select().from(oportunidades))).toEqual([])
    expect(await codigoDoErro(() => executar(equipeA, (tx) => tx.insert(oportunidades).values({
      espacoId: equipeA.espacoId, telefone: '+5521977776666', origem: 'Site',
    })))).toBe('42501')
    const deB = await executar(donoB, (tx) =>
      tx.execute(sql`select * from privado.experimentais_dos_compromissos(array[${aula}::uuid])`),
    )
    expect(deB.rows).toHaveLength(0)
    expect(await codigoDoErro(() => executar(donoA, (tx) => tx.delete(oportunidades)))).toBe('42501')
  })

  it('CA2: a presença marcada pela equipe muda para "compareceu"; reenviar não duplica e desmarcar no dia volta', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    const item = uuidv7()
    const inicio = Date.now()
    expect(await marcar(equipeA, aula, id, true, { id: item, em: new Date(inicio - 3000) })).toBe('aceito')
    expect(await marcar(equipeA, aula, id, true, { id: item, em: new Date(inicio - 3000) })).toBe('repetido')
    expect(await ler(id)).toMatchObject({ etapa: 'compareceu', proximaAcao: 'perguntar_como_foi', proximaAcaoEm: deslocarDataIso(hoje, 1) })
    expect(await banco.db.select({ nome: presencas.nomeVisitante }).from(presencas).where(eq(presencas.oportunidadeId, id))).toEqual([
      { nome: 'Lucas' },
    ])
    const comPresenca = await lista(equipeA, aula)
    expect(comPresenca.experimentais).toMatchObject([{ oportunidadeId: id, veio: true }])
    expect(comPresenca.visitantes).toEqual([])

    await marcar(equipeA, aula, id, false, { em: new Date(inicio - 1000) })
    expect(await ler(id)).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: null })
    // Marcação antiga que chega atrasada da fila não passa por cima da mais recente.
    await marcar(equipeA, aula, id, true, { em: new Date(inicio - 2000) })
    expect(await ler(id)).toMatchObject({ etapa: 'experimental_marcada' })
    expect((await lista(equipeA, aula)).experimentais).toMatchObject([{ veio: false }])
  })

  it('CA3: no dia seguinte, o Hoje do dono pergunta à Marina; sai quando o dono anota que falou', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, id, true)
    const titulos = async (dia: string) =>
      (await cartoesHoje(donoA, dia)).flatMap((c) => (c.conteudo.tipo === 'lista' ? c.conteudo.itens : []))
        .filter((i) => i.id === id).map((i) => i.titulo)
    expect(await titulos(hoje)).toEqual([])
    expect(await titulos(deslocarDataIso(hoje, 1))).toEqual(['Perguntar à Marina como foi a aula do Lucas'])
    dadosDe(await concluirPergunta(executar, donoA, id))
    expect(await titulos(deslocarDataIso(hoje, 1))).toEqual([])
    expect((await ler(id)).etapa).toBe('compareceu')
    expect(ENCAIXES_VENDAS[0]!.papelMinimo).toBe('dono')
  })

  it('CA4: ao gravar o cadastro vira "matriculado" e leva a presença; repetir não cria outro', async () => {
    const aula = await novaAula()
    const interessado = await novo({ compromissoId: aula, criancaNome: 'Lucas Repetido' })
    await marcar(equipeA, aula, interessado.id, false, { em: new Date(Date.now() - 2000) })
    await marcar(equipeA, aula, interessado.id, true)

    // Falha no fim do cadastro: nada gravado, etapa intacta.
    expect((await matricular(interessado, { grupoId: uuidv7() })).status).toBeGreaterThanOrEqual(400)
    expect(await contarPessoas('Lucas Repetido')).toBe(0)
    expect((await ler(interessado.id)).etapa).toBe('compareceu')

    const { dados: cadastro, status } = await matricular(interessado)
    expect(status).toBe(201)
    expect(cadastro.oportunidadeId).toBe(interessado.id)
    expect(await ler(interessado.id)).toMatchObject({ etapa: 'matriculado', pessoaId: cadastro.pessoa.id, proximaAcao: null })
    expect((await matricular(interessado)).status).toBe(409)
    expect(await contarPessoas('Lucas Repetido')).toBe(1)

    const atuais = await banco.db.execute(sql`
      select situacao from public.presenca_atual where compromisso_id = ${aula}::uuid and pessoa_id = ${cadastro.pessoa.id}::uuid
    `)
    expect(atuais.rows).toEqual([{ situacao: 'experimental' }])
    // Marcação que chega do celular depois da matrícula já nasce ligada à pessoa.
    await marcar(equipeA, aula, interessado.id, true, { em: new Date(Date.now() + 1000) })
    const soltas = await banco.db.execute(sql`
      select id from public.presenca_atual where compromisso_id = ${aula}::uuid and pessoa_id is null
    `)
    expect(soltas.rows).toEqual([])
  })

  it('a equipe não matricula um interessado, mesmo podendo usar o cadastro rápido', async () => {
    const interessado = await novo({ criancaNome: 'Lucas Equipe' })
    expect((await matricular(interessado, {}, equipeA)).status).toBe(403)
    expect(await contarPessoas('Lucas Equipe')).toBe(0)
  })

  it('CA5: sem presença, com a lista feita, vira "não compareceu" depois do fim do dia, com "Remarcar"', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, id, false)
    const encerrar = (dia: string) => sistema(donoA.espacoId, (tx) => encerrarExperimentaisNoBanco(tx, donoA.espacoId, dia))
    await encerrar(hoje)
    expect((await ler(id)).etapa).toBe('experimental_marcada')
    const amanha = deslocarDataIso(hoje, 1)
    expect(await encerrar(amanha)).toBeGreaterThanOrEqual(1)
    expect(await ler(id)).toMatchObject({ etapa: 'nao_compareceu', proximaAcao: 'remarcar', proximaAcaoEm: amanha })
    expect(await encerrar(amanha)).toBe(0)
    const registrados = await banco.db.select({ tipo: eventos.tipo }).from(eventos)
      .where(and(eq(eventos.alvoId, id), eq(eventos.tipo, 'vendas.nao_compareceu')))
    expect(registrados).toHaveLength(1)

    // Correção no dia seguinte: a presença atrasada vale.
    await moverAula(aula, -1)
    await marcar(equipeA, aula, id, true, { em: new Date(Date.now() + 1000) })
    expect(await ler(id)).toMatchObject({ etapa: 'compareceu', proximaAcaoEm: hoje })
    // E desmarcar depois do dia é ausência na hora.
    await marcar(equipeA, aula, id, false, { em: new Date(Date.now() + 2000) })
    expect(await ler(id)).toMatchObject({ etapa: 'nao_compareceu', proximaAcao: 'remarcar' })

    const outra = await novaAula(2)
    expect(dadosDe(await marcarExperimental(executar, donoA, id, outra))).toMatchObject({
      etapa: 'experimental_marcada', proximaAcao: null, experimental: { compromissoId: outra },
    })
    expect((await lista(donoA, aula)).experimentais).toEqual([])
  })

  it('CA5: a rodada diária do agendador faz isso sozinha, no fuso do espaço, e repetir não muda nada', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, id, false)
    const amanha = deslocarDataIso(hoje, 1)
    // 02:00 UTC de amanhã ainda é hoje em São Paulo; 09:00 UTC é o horário da rotina.
    const rodar = (hora: string) => executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria', agora: new Date(`${amanha}T${hora}:00.000Z`), rotinas: ROTINAS_VENDAS, executores: EXECUTORES_VENDAS,
    })
    expect((await rodar('02:00')).falharam).toBe(0)
    expect((await ler(id)).etapa).toBe('experimental_marcada')
    for (let vez = 0; vez < 2; vez++) {
      expect((await rodar('09:00')).falharam).toBe(0)
      expect(await ler(id)).toMatchObject({ etapa: 'nao_compareceu', proximaAcao: 'remarcar', proximaAcaoEm: amanha })
    }
    expect(ROTINAS_PRODUCAO).toContain(ROTINAS_VENDAS[0])
    const tarefa = await banco.db.execute<{ dados: string }>(sql`
      select dados::text as dados from public.tarefas where tipo = 'vendas.encerrar_experimentais'
    `)
    for (const { dados } of tarefa.rows) expect(dados).not.toMatch(/Lucas|Marina|\+55/)
  })

  it('sem lista feita, aula cancelada ou visitante de mesmo nome: ninguém é dado como ausente', async () => {
    const semLista = await novaAula()
    const cancelada = await novaAula()
    const comVisitante = await novaAula()
    const a = await novo({ compromissoId: semLista })
    const b = await novo({ compromissoId: cancelada })
    const c = await novo({ compromissoId: comVisitante })
    await executar(equipeA, (tx) => gravarPresencaFila(tx, equipeA, { id: uuidv7() }, {
      compromissoId: comVisitante, pessoaId: null, nomeVisitante: 'lucas Souza', situacao: 'experimental', marcadoEm: new Date().toISOString(),
    }))
    await banco.db.update(compromissos).set({ situacao: 'cancelada', motivoCancelamento: 'feriado' }).where(eq(compromissos.id, cancelada))
    for (const aula of [semLista, cancelada, comVisitante]) await moverAula(aula, -1)
    await sistema(donoA.espacoId, (tx) => encerrarExperimentaisNoBanco(tx, donoA.espacoId, hoje))

    expect(await ler(a.id)).toMatchObject({ etapa: 'experimental_marcada', experimental: { semRegistro: true } })
    expect(await ler(b.id)).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: 'remarcar', experimental: null })
    expect((await ler(c.id)).etapa).toBe('experimental_marcada')

    // Aula apagada da grade: o interessado fica, sem a aula.
    const apagada = await novaAula(3)
    const d = await novo({ compromissoId: apagada })
    await banco.db.delete(compromissos).where(eq(compromissos.id, apagada))
    expect(await ler(d.id)).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: 'remarcar', experimental: null })
  })

  it('recusa aula passada ou cancelada, cadastro aberto repetido e nova experimental de quem já veio', async () => {
    const passada = await novaAula(-1)
    const aula = await novaAula()
    const dados = entrada({ compromissoId: passada })
    expect(await criarInteressado(executar, donoA, dados)).toMatchObject({ ok: false, status: 409 })
    // A recusa da data desfaz também o cadastro.
    const criado = dadosDe(await criarInteressado(executar, donoA, { ...dados, compromissoId: aula }))
    expect(await criarInteressado(executar, donoA, { ...dados, compromissoId: null, criancaNome: 'LUCAS' })).toMatchObject({ ok: false, status: 409 })
    // Irmão com o mesmo telefone é outro interessado.
    expect(await criarInteressado(executar, donoA, { ...dados, compromissoId: null, criancaNome: 'Bia' })).toMatchObject({ ok: true })
    expect(await marcarExperimental(executar, donoB, criado.id, aula)).toMatchObject({ ok: false, status: 404 })
    await marcar(equipeA, aula, criado.id, true)
    expect(await marcarExperimental(executar, donoA, criado.id, aula)).toMatchObject({ ok: false, status: 409 })
  })

  it('perdido sai da lista aberta, não volta por presença atrasada e reabre ao marcar de novo', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    dadosDe(await perderInteressado(executar, donoA, id))
    await marcar(equipeA, aula, id, true)
    expect((await ler(id)).etapa).toBe('perdido')
    const ids = async (situacao: 'abertos' | 'encerrados') =>
      dadosDe(await listarInteressados(executar, donoA, situacao)).itens.map((i) => i.id)
    expect(await ids('abertos')).not.toContain(id)
    expect(await ids('encerrados')).toContain(id)
    dadosDe(await marcarExperimental(executar, donoA, id, await novaAula(1)))
    expect(await ids('abertos')).toContain(id)
    expect(dadosDe(await atualizarInteressado(executar, donoA, id, { criancaIdade: 8 })).criancaIdade).toBe(8)
  })

  it('remarcar para a aula em que a criança já veio volta para "compareceu", e a rotina não a dá como ausente', async () => {
    const veio = { etapa: 'compareceu', proximaAcao: 'perguntar_como_foi', proximaAcaoEm: deslocarDataIso(hoje, 1) }
    // Dado como perdido por engano depois da presença.
    const aula = await novaAula()
    const a = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, a.id, true)
    dadosDe(await perderInteressado(executar, donoA, a.id))
    expect(dadosDe(await marcarExperimental(executar, donoA, a.id, aula))).toMatchObject(veio)

    // Remarcado para outra data, a presença da primeira chega da fila e o dono volta para ela.
    const outra = await novaAula(1)
    const b = await novo({ compromissoId: aula })
    dadosDe(await marcarExperimental(executar, donoA, b.id, outra))
    await marcar(equipeA, aula, b.id, true)
    expect(await ler(b.id)).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: null, experimental: { compromissoId: outra } })
    expect(dadosDe(await marcarExperimental(executar, donoA, b.id, aula))).toMatchObject(veio)

    // Vale a marcação mais recente: quem foi desmarcado continua esperando.
    const c = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, c.id, true, { em: new Date(Date.now() - 2000) })
    await marcar(equipeA, aula, c.id, false)
    dadosDe(await perderInteressado(executar, donoA, c.id))
    expect(dadosDe(await marcarExperimental(executar, donoA, c.id, aula))).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: null })

    // A rotina confere por conta própria, mesmo com a etapa atrasada.
    await banco.db.update(oportunidades).set({ etapa: 'experimental_marcada', proximaAcao: null, proximaAcaoEm: null })
      .where(eq(oportunidades.id, a.id))
    await encerrarDia(deslocarDataIso(hoje, 1))
    expect((await ler(a.id)).etapa).toBe('experimental_marcada')
    expect((await ler(c.id)).etapa).toBe('nao_compareceu')
  })

  it('depois de remarcar, a aula antiga não mostra visitante solto nem repetido', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    const inicio = Date.now()
    await marcar(equipeA, aula, id, true, { em: new Date(inicio - 4000) })
    await marcar(equipeA, aula, id, true, { em: new Date(inicio - 3000) })
    expect(await listarPresencaAtual(executar, donoA, aula)).toMatchObject([{ situacao: 'experimental' }])
    await marcar(equipeA, aula, id, false, { em: new Date(inicio - 2000) })
    dadosDe(await marcarExperimental(executar, donoA, id, await novaAula(1)))
    expect(await listarPresencaAtual(executar, donoA, aula)).toEqual([])
    expect(await lista(donoA, aula)).toMatchObject({ experimentais: [], visitantes: [] })
    expect((await prepararDia(executar, donoA)).listas.find((l) => l.compromisso.id === aula)?.visitantes).toEqual([])
  })

  it('aula cancelada depois da lista feita não vira ausência, e "Remarcar" sobe na lista', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, id, false)
    const semAcao = await novo({ compromissoId: await novaAula(2) })
    await banco.db.update(compromissos).set({ situacao: 'cancelada', motivoCancelamento: 'feriado' }).where(eq(compromissos.id, aula))
    await encerrarDia(deslocarDataIso(hoje, 1))
    expect(await ler(id)).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: 'remarcar' })
    const ids = dadosDe(await listarInteressados(executar, donoA, 'abertos')).itens.map((i) => i.id)
    expect(ids.indexOf(id)).toBeLessThan(ids.indexOf(semAcao.id))
  })

  it('visitante de mesmo primeiro nome vale também sem o acento', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula, criancaNome: 'Vitória' })
    await executar(equipeA, (tx) => gravarPresencaFila(tx, equipeA, { id: uuidv7() }, {
      compromissoId: aula, pessoaId: null, nomeVisitante: 'vitoria Lima', situacao: 'experimental', marcadoEm: new Date().toISOString(),
    }))
    await encerrarDia(deslocarDataIso(hoje, 1))
    expect((await ler(id)).etapa).toBe('experimental_marcada')
  })

  it('a experimental não muda a frequência de ninguém, tenha vindo ou não', async () => {
    const grupoId = uuidv7()
    await banco.db.execute(sql`
      insert into public.grupos
      select (jsonb_populate_record(g, jsonb_build_object('id', ${grupoId}::text, 'nome', 'Grupo da frequência'))).*
      from public.grupos g where g.id = ${DEMO_IDS.grupoA}::uuid
    `)
    const matriculada = DEMO_IDS.filhoA1
    await banco.db.insert(vinculos).values({
      id: uuidv7(), espacoId: donoA.espacoId, pessoaId: matriculada, grupoId, localId: DEMO_IDS.localColegioX, inicioEm: deslocarDataIso(hoje, -30),
    })
    const periodo = { inicio: hoje, fim: hoje }
    const medir = async (pessoaId: string = matriculada) => {
      const porPessoa = dadosDe(await frequencia(executar, donoA, pessoaId, periodo))
      const porGrupo = dadosDe(await frequenciaGrupo(executar, donoA, grupoId, periodo))
      const retencao = await sistema(donoA.espacoId, (tx) => tx.execute<{ pessoa_id: string | null; marcacoes: Record<string, string> }>(sql`
        select pessoa_id::text, marcacoes from privado.marcacoes_retencao_sistema(${hoje}::date, ${hoje}::date)
      `))
      return {
        pessoa: [porPessoa.presencas, porPessoa.realizadas],
        grupo: [porGrupo.presencas, porGrupo.realizadas, porGrupo.compromissosRealizados],
        lote: (await executar(donoA, (tx) => obterFrequenciaPessoasNoBanco(tx, donoA.espacoId, [{ pessoaId, inicio: hoje }], hoje))).get(pessoaId),
        media: await executar(donoA, (tx) => obterFrequenciaMediaEspacoNoBanco(tx, donoA.espacoId, periodo)),
        foraDaRetencao: Object.keys(retencao.rows.find((l) => l.pessoa_id === null)?.marcacoes ?? {}),
        naRetencao: retencao.rows.find((l) => l.pessoa_id === pessoaId)?.marcacoes ?? {},
      }
    }
    // Uma aula com presença, para a média do espaço ter o que perder.
    const base = await novaAula(0, grupoId)
    const presente = (compromissoId: string) => executar(donoA, (tx) => gravarPresencaFila(tx, donoA, { id: uuidv7() }, {
      compromissoId, pessoaId: matriculada, nomeVisitante: null, situacao: 'presente', marcadoEm: new Date().toISOString(),
    }))
    await presente(base)
    const { pessoa, grupo, lote, media, naRetencao } = await medir()
    const antes = { pessoa, grupo, lote, media }
    expect(naRetencao[base]).toBe('presente')
    expect(antes.grupo).toEqual([1, 1, 1])

    const aula = await novaAula(0, grupoId)
    const interessado = await novo({ compromissoId: aula, criancaNome: 'Lucas Frequencia' })
    const inicio = Date.now() - 10_000
    for (const [i, veio] of [false, true, false].entries()) {
      await marcar(donoA, aula, interessado.id, veio, { em: new Date(inicio + i * 1000) })
      const depois = await medir()
      expect(depois, `veio: ${veio}`).toMatchObject(antes)
      expect(depois.foraDaRetencao).toContain(aula)
    }

    // Quem se matricula no mesmo dia não começa com ausência, nem quando a aula tem outras marcações.
    const { dados: cadastro, status } = await matricular(interessado, { grupoId })
    expect(status).toBe(201)
    const doDia = async () => {
      const { pessoa, lote, naRetencao } = await medir(cadastro.pessoa.id)
      return { pessoa, lote, situacao: naRetencao[aula] }
    }
    // Só a aula de base, em que a criança não foi marcada, conta para ela.
    const soABase = { pessoa: [0, 1], lote: { presencas: 0, realizadas: 1 }, situacao: 'experimental' }
    expect(await doDia()).toEqual(soABase)
    await presente(aula)
    expect(await doDia()).toEqual(soABase)
    expect((await medir()).foraDaRetencao).not.toContain(aula)

    // Aula realizada sem marcação nenhuma continua contando como ausência de todos.
    const semMarcacao = await novaAula(0, grupoId)
    const { pessoa: [presencasAntes, realizadasAntes] } = await medir()
    await banco.db.update(compromissos).set({ situacao: 'realizada' }).where(eq(compromissos.id, semMarcacao))
    const final = await medir()
    expect(final.pessoa).toEqual([presencasAntes, realizadasAntes! + 1])
    expect(final.foraDaRetencao).not.toContain(semMarcacao)
  })

  it('usa o cadastro que já existe só quando está ativo', async () => {
    const interessado = await novo()
    expect(await usarCadastroExistente(executar, donoA, interessado.id, DEMO_IDS.pessoaB1)).toMatchObject({ ok: false, status: 404 })
    expect(await usarCadastroExistente(executar, donoA, interessado.id, DEMO_IDS.maeA)).toMatchObject({ ok: false, status: 409 })
    expect(dadosDe(await usarCadastroExistente(executar, donoA, interessado.id, DEMO_IDS.filhoA1))).toMatchObject({
      etapa: 'matriculado', pessoaId: DEMO_IDS.filhoA1,
    })
  })

  it('cria com o mínimo que uma mensagem traz: telefone e origem', async () => {
    expect(await novo({ responsavelNome: null, tipoRelacao: null, criancaNome: null, criancaIdade: null, origem: 'WhatsApp' })).toMatchObject({
      etapa: 'novo', proximaAcao: 'marcar_experimental', origem: 'WhatsApp',
    })
  })

  it('nenhum evento leva nome ou telefone', async () => {
    const linhas = await banco.db.execute<{ dados: string }>(sql`
      select dados::text as dados from public.eventos where alvo_tipo = 'oportunidade'
    `)
    expect(linhas.rows.length).toBeGreaterThan(10)
    for (const { dados } of linhas.rows) expect(dados).not.toMatch(/Lucas|Marina|\+55/)
  })
})

describe('interessado: dados pessoais (VND.1)', () => {
  it('apaga quem não virou cadastro, com o nome na lista de presença; equipe e outro espaço não', async () => {
    const aula = await novaAula()
    const { id } = await novo({ compromissoId: aula })
    await marcar(equipeA, aula, id, true)
    expect(await apagarInteressado(executar, equipeA, id)).toMatchObject({ ok: false, status: 403 })
    expect(await apagarInteressado(executar, donoB, id)).toMatchObject({ ok: false, status: 404 })
    dadosDe(await apagarInteressado(executar, donoA, id))
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, id))).toEqual([])
    expect(await banco.db.select().from(presencas).where(eq(presencas.compromissoId, aula))).toEqual([])
  })

  it('exporta e apaga com o titular o registro que virou cadastro e o ainda aberto de mesmo telefone', async () => {
    const aula = await novaAula()
    const interessado = await novo({ compromissoId: aula, criancaNome: 'Lucas Titular' })
    await marcar(equipeA, aula, interessado.id, true)
    const { dados: cadastro, status } = await matricular(interessado)
    expect(status).toBe(201)
    const irmao = await novo({ telefone: interessado.telefone, criancaNome: 'Bia Titular' })

    const titular = cadastro.responsavel.id
    // A criança passa a ter outro responsável; sem isso, a exclusão da mãe é recusada.
    await banco.db.execute(sql`
      update public.relacoes set relacionada_id = ${DEMO_IDS.maeA}::uuid where relacionada_id = ${titular}::uuid
    `)
    const exportado = await executar(donoA, (tx) => exportarTitular(tx, donoA, titular, ['nucleo', 'pessoas']))
    expect(JSON.stringify(exportado)).toContain('Bia Titular')
    expect((await executar(donoA, (tx) => previaTitular(tx, donoA, titular))).contagens.oportunidades).toBe(2)

    await executar(donoA, (tx) => apagarTitular(tx, donoA, titular, cadastro.responsavel.nome))
    for (const id of [interessado.id, irmao.id]) {
      expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, id))).toEqual([])
    }
    // A presença é da criança, que continua cadastrada.
    const restantes = await banco.db.execute(sql`
      select oportunidade_id, pessoa_id from public.presenca_atual where compromisso_id = ${aula}::uuid
    `)
    expect(restantes.rows).toEqual([{ oportunidade_id: null, pessoa_id: cadastro.pessoa.id }])
  })

  it('alcança quem fez o contato e só depois foi cadastrada, com a matrícula em nome de outra pessoa', async () => {
    const aula = await novaAula()
    const interessado = await novo({ compromissoId: aula, responsavelNome: 'Marina Contato', criancaNome: 'Lucas Contato' })
    await marcar(equipeA, aula, interessado.id, true)
    const { dados: cadastro, status } = await matricular(interessado, {
      responsavel: { nome: 'Pai Contato', telefone: entrada().telefone, tipo: 'pai' },
    })
    expect(status).toBe(201)
    const mae = uuidv7()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone)
      values (${mae}::uuid, ${donoA.espacoId}::uuid, 'Marina Contato', ${interessado.telefone})
    `)

    expect((await executar(donoA, (tx) => previaTitular(tx, donoA, mae))).contagens.oportunidades).toBe(1)
    expect(JSON.stringify(await executar(donoA, (tx) => exportarTitular(tx, donoA, mae, ['nucleo', 'pessoas'])))).toContain('Lucas Contato')
    await executar(donoA, (tx) => apagarTitular(tx, donoA, mae, 'Marina Contato'))
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, interessado.telefone))).toEqual([])
    // A criança continua cadastrada, com a presença dela.
    expect(await contarPessoas('Lucas Contato')).toBe(1)
    expect(await listarPresencaAtual(executar, donoA, aula)).toMatchObject([{ pessoaId: cadastro.pessoa.id, situacao: 'experimental' }])
  })

  it.each([
    { caso: 'cadastro sem o nono dígito', cadastroComNove: false },
    { caso: 'interessado sem o nono dígito', cadastroComNove: true },
  ])('alcança o interessado sem ligação pelo telefone: $caso', async ({ cadastroComNove }) => {
    const comNove = entrada().telefone
    const semNove = comNove.replace(/^(\+55\d{2})9/, '$1')
    expect(semNove).toHaveLength(comNove.length - 1)
    const [telefonePessoa, telefoneInteressado] = cadastroComNove ? [comNove, semNove] : [semNove, comNove]
    const pessoa = uuidv7()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone)
      values (${pessoa}::uuid, ${donoA.espacoId}::uuid, 'Marina Digito', ${telefonePessoa})
    `)
    const [criado] = await banco.db.insert(oportunidades)
      .values({ ...MARINA, espacoId: donoA.espacoId, criancaNome: 'Lucas Digito', telefone: telefoneInteressado })
      .returning({ id: oportunidades.id })

    expect.soft((await executar(donoA, (tx) => previaTitular(tx, donoA, pessoa))).contagens.oportunidades).toBe(1)
    expect.soft(JSON.stringify(await executar(donoA, (tx) => exportarTitular(tx, donoA, pessoa, ['nucleo', 'pessoas'])))).toContain('Lucas Digito')
    await executar(donoA, (tx) => apagarTitular(tx, donoA, pessoa, 'Marina Digito'))
    expect.soft(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, criado!.id))).toEqual([])
  })
})

describe('interessado: rotas (VND.1)', () => {
  const montar = (contexto: ContextoSessao) => {
    const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    app.route('/', criarRotasVendas({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn) }) as never)
    return app
  }
  const json = (corpo: unknown, method = 'POST') => ({
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  })

  it('todas recusam a equipe com 403', async () => {
    const app = montar(equipeA)
    const id = uuidv7()
    for (const [caminho, opcoes] of [
      ['/', {}], ['/', json(entrada())], ['/datas', {}], [`/${id}`, {}], [`/${id}`, json({ origem: 'Site' }, 'PATCH')],
      [`/${id}/experimental`, json({ compromissoId: id })], [`/${id}/pergunta-feita`, json({})], [`/${id}/perder`, json({})],
      [`/${id}/nao-interessado`, json({})], [`/${id}/voltar`, json({})],
      [`/${id}/usar-cadastro`, json({ pessoaId: id })], [`/${id}/apagar`, json({})],
    ] as const) {
      expect((await app.request(caminho, opcoes as RequestInit)).status, caminho).toBe(403)
    }
  })

  it('cadastra, lista e valida por campo', async () => {
    const app = montar(donoA)
    const criado = await app.request('/', json(entrada({ telefone: '(21) 98888-1234', criancaNome: 'Rota' })))
    expect(criado.status).toBe(201)
    expect(criado.headers.get('Cache-Control')).toBe('no-store')
    const { id, telefone } = (await criado.json()) as InteressadoDto
    expect(telefone).toBe('+5521988881234')
    expect(JSON.stringify(await (await app.request('/')).json())).toContain(id)
    const aula = await novaAula(1)
    expect(JSON.stringify(await (await app.request('/datas')).json())).toContain(aula)
    const invalido = await app.request('/', json({ ...entrada(), telefone: '123', criancaNome: '' }))
    expect(invalido.status).toBe(400)
    const erro = (await invalido.json()) as { error: { details: Record<string, string[]> } }
    expect(Object.keys(erro.error.details).sort()).toEqual(['criancaNome', 'telefone'])
    expect((await app.request('/nao-e-id')).status).toBe(404)
  })

  it('erro inesperado vai ao log sem dado pessoal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    app.use('*', async (c, next) => { c.set('contexto', donoA); await next() })
    app.route('/', criarRotasVendas({ executarTransacao: async () => { throw new Error('Marina +5521') } }) as never)
    expect((await app.request('/', json(entrada()))).status).toBe(500)
    expect(String(log.mock.calls[0]?.[0])).not.toMatch(/Marina|\+55/)
    log.mockRestore()
  })
})

describe('interessado: não é interessado (ATD.8)', () => {
  async function criarWhatsappSemCrianca(telefone: string, extras: Partial<typeof oportunidades.$inferInsert> = {}) {
    const id = uuidv7()
    await banco.db.insert(oportunidades).values({
      id,
      espacoId: donoA.espacoId,
      etapa: 'novo',
      responsavelNome: 'Contato Perfil',
      responsavelNomeAConfirmar: true,
      telefone,
      tipoRelacao: 'outro',
      criancaNome: null,
      criancaIdade: 6,
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: hoje,
      ...extras,
    })
    return id
  }

  it('CHECK do banco recusa nao_interessado_em fora de perdido ou com responsavel_nome preenchido', async () => {
    const tel1 = entrada().telefone
    expect(
      await codigoDoErro(() =>
        banco.db.insert(oportunidades).values({
          id: uuidv7(),
          espacoId: donoA.espacoId,
          etapa: 'novo',
          telefone: tel1,
          origem: 'WhatsApp',
          naoInteressadoEm: new Date(),
        }),
      ),
    ).toBe('23514')

    const tel2 = entrada().telefone
    expect(
      await codigoDoErro(() =>
        banco.db.insert(oportunidades).values({
          id: uuidv7(),
          espacoId: donoA.espacoId,
          etapa: 'perdido',
          responsavelNome: 'Nome Proibido',
          telefone: tel2,
          origem: 'WhatsApp',
          naoInteressadoEm: new Date(),
        }),
      ),
    ).toBe('23514')
  })

  it('marca só WhatsApp novo sem nome da criança, limpa dados pessoais, bloqueia edições e limpa marca ao ligar cadastro', async () => {
    // 1. Fora das regras -> 409 com mensagem clara.
    const manualIndicacao = await novo({ origem: 'Indicação', criancaNome: null, criancaIdade: null })
    const resOrigem = await marcarNaoInteressado(executar, donoA, manualIndicacao.id)
    expect(resOrigem).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    const waComCrianca = await novo({ origem: 'WhatsApp', criancaNome: 'Pedro', criancaIdade: 8 })
    const resCrianca = await marcarNaoInteressado(executar, donoA, waComCrianca.id)
    expect(resCrianca).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    const waPerdidoComum = await criarWhatsappSemCrianca(entrada().telefone, { etapa: 'perdido', proximaAcao: null, proximaAcaoEm: null })
    const resEtapa = await marcarNaoInteressado(executar, donoA, waPerdidoComum)
    expect(resEtapa).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // 2. Dentro das regras: marca, limpa campos e registra evento próprio só com IDs.
    const tel = entrada().telefone
    const id = await criarWhatsappSemCrianca(tel)
    const momentoMarca = new Date('2026-12-28T15:00:00.000Z')
    const marcado = dadosDe(await marcarNaoInteressado(executar, donoA, id, momentoMarca))
    expect(marcado).toMatchObject({
      id,
      etapa: 'perdido',
      responsavelNome: null,
      responsavelNomeAConfirmar: false,
      tipoRelacao: null,
      criancaNome: null,
      criancaIdade: null,
      proximaAcao: null,
      proximaAcaoEm: null,
      telefone: tel,
      origem: 'WhatsApp',
      naoInteressadoEm: '2026-12-28T15:00:00.000Z',
    })

    // Pedido repetido não dá erro nem grava segundo evento.
    const repetido = dadosDe(await marcarNaoInteressado(executar, donoA, id, new Date('2026-12-28T15:05:00.000Z')))
    expect(repetido.naoInteressadoEm).toBe('2026-12-28T15:00:00.000Z')
    const eventosMarca = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, donoA.espacoId), eq(eventos.alvoId, id)))
    expect(eventosMarca.map((e) => e.tipo)).toEqual([TIPOS_EVENTO_VENDAS.naoInteressado])
    expect(eventosMarca[0]!.dados).toEqual({})

    // 3. Enquanto marcado: editar, marcar experimental e perder devolvem 409 pedindo para voltar à lista antes.
    const aulaId = await novaAula(2)
    expect(await atualizarInteressado(executar, donoA, id, { origem: 'Instagram' })).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
    })
    expect(await marcarExperimental(executar, donoA, id, aulaId, new Date(), { criancaNome: 'Bia' })).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
    })
    expect(await perderInteressado(executar, donoA, id)).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
    })

    // 4. Fica fora de abertos e encerrados (listas e contagens), e aparece em nao_interessados.
    const abertos = dadosDe(await listarInteressados(executar, donoA, 'abertos'))
    const encerrados = dadosDe(await listarInteressados(executar, donoA, 'encerrados'))
    const descartados = dadosDe(await listarInteressados(executar, donoA, 'nao_interessados'))
    expect(abertos.itens.some((i) => i.id === id)).toBe(false)
    expect(encerrados.itens.some((i) => i.id === id)).toBe(false)
    expect(descartados.itens.some((i) => i.id === id)).toBe(true)
    expect(descartados.contagens.naoInteressados).toBeGreaterThanOrEqual(1)

    // 5. Se for ligado a um cadastro ativo (usarCadastroExistente), a marca é limpa na mesma gravação.
    const alunoAtivoId = uuidv7()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome)
      values (${alunoAtivoId}::uuid, ${donoA.espacoId}::uuid, 'Aluno Ativo ATD8')
    `)
    await banco.db.insert(vinculos).values({
      id: uuidv7(),
      espacoId: donoA.espacoId,
      pessoaId: alunoAtivoId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: hoje,
    })
    const matriculado = dadosDe(await usarCadastroExistente(executar, donoA, id, alunoAtivoId))
    expect(matriculado).toMatchObject({
      id,
      etapa: 'matriculado',
      pessoaId: alunoAtivoId,
      naoInteressadoEm: null,
    })
  })

  it('voltar recusa 409 se já houver outro aberto com o mesmo telefone (com ou sem nono dígito) e pega trava 4101 antes da linha', async () => {
    const comNove = entrada().telefone
    const semNove = comNove.replace(/^(\+55\d{2})9/, '$1')
    const idMarcado = await criarWhatsappSemCrianca(comNove)

    // Envolve a transação para registrar a ordem real entre a trava advisory (semente 4101)
    // e o SELECT ... FOR NO KEY UPDATE na linha de oportunidades.
    const rastrearOrdemTravas = (
      tx: TransacaoNodePg,
      chaveAlvo: { classid: string; objid: string },
    ) => {
      const eventosTrava: string[] = []
      const consultarLockAdvisoryAtivo = async () => {
        const locks = await tx.execute<{ classid: string; objid: string }>(sql`
          select classid::bigint::text as classid, objid::bigint::text as objid
          from pg_catalog.pg_locks
          where locktype = 'advisory'
        `)
        return locks.rows.some((l) => l.classid === chaveAlvo.classid && l.objid === chaveAlvo.objid)
      }
      const proxy = new Proxy(tx, {
        get(alvo, prop, receptor) {
          if (prop === 'execute') {
            return async (consulta: Parameters<TransacaoNodePg['execute']>[0]) => {
              const tinhaAntes = await consultarLockAdvisoryAtivo()
              const res = await alvo.execute(consulta)
              const temDepois = await consultarLockAdvisoryAtivo()
              if (!tinhaAntes && temDepois) eventosTrava.push('advisory_4101')
              return res
            }
          }
          if (prop === 'select') {
            return (...args: Parameters<TransacaoNodePg['select']>) => {
              const builder = alvo.select(...args)
              const envolverFor = <T extends object>(obj: T): T =>
                new Proxy(obj, {
                  get(bAlvo, bProp, bRec) {
                    const valor = Reflect.get(bAlvo, bProp, bRec)
                    if (typeof valor !== 'function') return valor
                    if (bProp === 'for') {
                      return (...forArgs: unknown[]) => {
                        const modo = String(forArgs[0] ?? '')
                        if (modo === 'no key update') {
                          eventosTrava.push('linha_for_no_key_update')
                        }
                        return (valor as (...a: unknown[]) => unknown).apply(bAlvo, forArgs)
                      }
                    }
                    return (...mArgs: unknown[]) => {
                      const prox = (valor as (...a: unknown[]) => unknown).apply(bAlvo, mArgs)
                      return prox && typeof prox === 'object' ? envolverFor(prox) : prox
                    }
                  },
                })
              return envolverFor(builder)
            }
          }
          const valor = Reflect.get(alvo, prop, receptor)
          return typeof valor === 'function' ? valor.bind(alvo) : valor
        },
      })
      return { proxy, eventosTrava, consultarLockAdvisoryAtivo }
    }

    const chaveHash = await banco.db.execute<{ classid: string; objid: string }>(sql`
      select (((h >> 32) & x'ffffffff'::bigint)::text) as classid,
             ((h & x'ffffffff'::bigint)::text) as objid
      from (select pg_catalog.hashtextextended(${`${donoA.espacoId}:${comNove}`}, 4101) as h) q
    `)
    const chaveEsperada = chaveHash.rows[0]!

    // Verifica que marcarNaoInteressado adquire pg_advisory_xact_lock(..., 4101) ANTES do FOR NO KEY UPDATE na linha.
    let ordemNaMarca: string[] = []
    let lockAtivoNoFimDaMarca = false
    const resultadoMarca = await marcarNaoInteressado(
      (ctx, fn) =>
        executar(ctx, async (tx) => {
          const { proxy, eventosTrava, consultarLockAdvisoryAtivo } = rastrearOrdemTravas(tx, chaveEsperada)
          const r = await fn(proxy)
          ordemNaMarca = eventosTrava
          lockAtivoNoFimDaMarca = await consultarLockAdvisoryAtivo()
          return r
        }),
      donoA,
      idMarcado,
    )
    expect(resultadoMarca.ok).toBe(true)
    expect(lockAtivoNoFimDaMarca).toBe(true)
    expect(ordemNaMarca).toEqual(['advisory_4101', 'linha_for_no_key_update'])

    // Outro interessado aberto com o mesmo número SEM o nono dígito impede voltar (409).
    const outroAberto = await novo({ telefone: semNove, criancaNome: 'Outro Filho' })
    const resConflito = await voltarInteressado(executar, donoA, idMarcado)
    expect(resConflito).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Ao encerrar o outro aberto, voltar funciona, adquire a trava 4101 ANTES do FOR NO KEY UPDATE e não duplica evento ao repetir.
    expect((await perderInteressado(executar, donoA, outroAberto.id)).ok).toBe(true)
    let ordemNoVoltar: string[] = []
    let lockAtivoNoFimDoVoltar = false
    const voltado = dadosDe(
      await voltarInteressado(
        (ctx, fn) =>
          executar(ctx, async (tx) => {
            const { proxy, eventosTrava, consultarLockAdvisoryAtivo } = rastrearOrdemTravas(tx, chaveEsperada)
            const r = await fn(proxy)
            ordemNoVoltar = eventosTrava
            lockAtivoNoFimDoVoltar = await consultarLockAdvisoryAtivo()
            return r
          }),
        donoA,
        idMarcado,
      ),
    )
    expect(lockAtivoNoFimDoVoltar).toBe(true)
    expect(ordemNoVoltar).toEqual(['advisory_4101', 'linha_for_no_key_update'])
    expect(voltado).toMatchObject({
      id: idMarcado,
      etapa: 'novo',
      naoInteressadoEm: null,
      proximaAcao: 'responder',
      proximaAcaoEm: hoje,
    })

    // Repetir voltar não grava segundo evento nem dá erro.
    const repetido = dadosDe(await voltarInteressado(executar, donoA, idMarcado))
    expect(repetido.etapa).toBe('novo')
    const eventosVoltar = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, donoA.espacoId),
          eq(eventos.alvoId, idMarcado),
          eq(eventos.tipo, TIPOS_EVENTO_VENDAS.naoInteressadoDesfeito),
        ),
      )
    expect(eventosVoltar).toHaveLength(1)
    expect(eventosVoltar[0]!.dados).toEqual({})
  })
})
