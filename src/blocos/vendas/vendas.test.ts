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
import { criarRotasPessoas } from '../pessoas/index.ts'
import { gravarPresencaFila, obterListaPresencaCompromisso, presencas } from '../presenca/index.ts'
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
  obterInteressado,
  oportunidades,
  perderInteressado,
  ROTINAS_VENDAS,
  usarCadastroExistente,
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
