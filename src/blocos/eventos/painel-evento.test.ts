import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { apagarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  cancelarCobranca,
  cobrancaItens,
  cobrancas,
  conferirPendenciaProvedor,
  criarOferta,
  desfazerRecebimento,
  recebimentos,
  registrarRecebimento,
} from '../dinheiro/index.ts'
import { aceites, criarTermo } from '../documentos/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { mensagens } from '../comunicacao/index.ts'
import { pessoas, relacoes, vinculos } from '../pessoas/index.ts'
import {
  cancelarInscricao,
  confirmarInscricao,
  convidarPublico,
  criarEvento,
  eventosEspaco,
  inscrever,
  isentarInscricao,
  inscricoes,
  listarEventos,
  listarOpcoesEvento,
  obterEvento,
  OUVINTE_COBRANCA_EVENTOS,
  type EntradaCriarEvento,
} from './index.ts'

const { donoA, equipeA, donoB } = CENARIO_DEMO
const AGORA = new Date('2026-11-20T15:00:00.000Z')
const opcoes = { agora: AGORA, ouvinte: OUVINTE_COBRANCA_EVENTOS }

let banco: BancoTeste
let taxaId: string
let termo: { id: string; versaoId: string }

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}
function dadosDe<T>(resultado: { ok: true; dados: T } | { ok: false; message: string }): T {
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados
}

beforeAll(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { agora: AGORA })
  taxaId = dadosDe(
    await criarOferta(executar, donoA, { nome: 'Taxa de exame', tipo: 'avulsa', valorCentavos: 9_000, valeDesde: '2026-11-01' }, { agora: AGORA }),
  ).id
  const criado = dadosDe(await criarTermo(executar, donoA, { titulo: 'Autorização de evento', texto: 'Autorizo a participação.' }))
  termo = { id: criado.id, versaoId: criado.versaoAtual.id }
}, 120_000)
afterAll(async () => { await banco?.fechar() })

const novoEvento = async (mudancas: Partial<EntradaCriarEvento> = {}, agora = AGORA) =>
  dadosDe(
    await criarEvento(
      executar,
      donoA,
      { tipo: 'exame_faixa', nome: 'Exame', localId: DEMO_IDS.localA, data: '2026-12-12', prazoInscricao: '2026-12-05', ofertaTaxaId: taxaId, ...mudancas },
      agora,
    ),
  )
// Maior de idade: paga a própria taxa e não depende do responsável financeiro da demonstração.
const novaPessoa = async (nome: string) =>
  (await banco.db.insert(pessoas).values({ espacoId: donoA.espacoId, nome, dataNascimento: '1990-05-10' }).returning())[0]!.id
// Com vínculo hoje, como quem é marcado na lista do exame.
const novoAtivo = async (nome: string) => {
  const pessoaId = await novaPessoa(nome)
  await banco.db.insert(vinculos).values({ espacoId: donoA.espacoId, pessoaId, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localA, inicioEm: '2026-02-01' })
  return pessoaId
}
const pedir = (eventoId: string, pessoaId: string) => inscrever(executar, donoA, eventoId, { pessoaId }, AGORA)
const novaInscricao = async (mudancas: Partial<EntradaCriarEvento> = {}) =>
  dadosDe(await pedir((await novoEvento(mudancas)).id, await novaPessoa('Participante')))
// O aceite só vale de um responsável ligado à pessoa.
const aceitar = async (pessoaId: string) => {
  await banco.db.insert(relacoes).values({ espacoId: donoA.espacoId, pessoaId, relacionadaId: DEMO_IDS.carlaA, tipo: 'mae' })
  await banco.db
    .insert(aceites)
    .values({ espacoId: donoA.espacoId, termoVersaoId: termo.versaoId, aceitoPor: DEMO_IDS.carlaA, emNomeDe: pessoaId, canal: 'link' })
}
const situacaoDe = async (id: string) =>
  (await banco.db.select({ situacao: inscricoes.situacao }).from(inscricoes).where(eq(inscricoes.id, id)))[0]?.situacao
const taxasDe = (inscricaoId: string) =>
  banco.db
    .selectDistinct({ id: cobrancas.id, situacao: cobrancas.situacao, total: cobrancas.valorTotalCentavos, pendencia: cobrancas.pendenciaProvedor })
    .from(cobrancaItens)
    .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
    .where(eq(cobrancaItens.referenciaId, inscricaoId))
    .orderBy(cobrancas.id)
const taxaDe = async (inscricaoId: string) => (await taxasDe(inscricaoId))[0]!
const pagar = async (cobrancaId: string, valorCentavos = 9_000) =>
  dadosDe(await registrarRecebimento(executar, donoA, cobrancaId, { valorCentavos, forma: 'dinheiro' }, opcoes))
const cancelar = async (id: string) => dadosDe(await cancelarInscricao(executar, donoA, id, AGORA))
const isentar = async (id: string, motivo: 'isencao' | 'outro' = 'isencao') =>
  dadosDe(await cancelarCobranca(executar, donoA, (await taxaDe(id)).id, { motivo }, { agora: AGORA }))
const decidir = async (cobrancaId: string, desfecho: 'devolvida' | 'mantida') =>
  dadosDe(await conferirPendenciaProvedor(executar, donoA, cobrancaId, { agora: AGORA, desfecho }))
const confirmar = (id: string) => confirmarInscricao(executar, donoA, id)
const abrir = async (id: string, contexto = donoA) => dadosDe(await obterEvento(executar, contexto, id, AGORA))
const convidadosDe = async (eventoId: string) =>
  (await banco.db.select({ pessoaId: inscricoes.pessoaId }).from(inscricoes).where(and(eq(inscricoes.eventoId, eventoId), eq(inscricoes.situacao, 'convidado'))))
    .map((linha) => linha.pessoaId)
    .sort()

// Lista de aptos como a NIV.3 grava, com o momento da confirmação escolhido pelo teste.
async function confirmarLista(data: string, por: ContextoSessao, em: string, itens: [pessoaId: string, incluido: boolean][]) {
  const listaId = gerarId()
  await banco.db.execute(sql`
    insert into public.listas_elegibilidade (id, espaco_id, data_avaliacao, confirmada_por, confirmada_em)
    values (${listaId}::uuid, ${donoA.espacoId}::uuid, ${data}::date, ${por.usuarioId}::uuid, ${em}::timestamptz)
  `)
  for (const [pessoaId, incluido] of itens) {
    await banco.db.execute(sql`
      insert into public.listas_elegibilidade_itens (id, espaco_id, lista_id, pessoa_id, nivel_id, proximo_nivel_id, sugerido, incluido)
      select ${gerarId()}::uuid, ${donoA.espacoId}::uuid, ${listaId}::uuid, ${pessoaId}::uuid, min(id::text)::uuid, max(id::text)::uuid, true, ${incluido}
      from public.niveis where espaco_id = ${donoA.espacoId}::uuid
    `)
  }
}

describe('convidados do evento (EVT.2)', () => {
  it('usar a lista do exame convida só quem ficou marcado, guarda só IDs e não prepara envio', async () => {
    const [ana, bia, caio] = [await novoAtivo('Ana Lista'), await novoAtivo('Bia Lista'), await novoAtivo('Caio Lista')]
    await confirmarLista('2026-12-10', donoA, '2026-11-18T12:00:00Z', [[ana, true], [bia, true], [caio, false]])
    const saidas = async () =>
      (await banco.db.execute<{ n: number }>(sql`select (select count(*) from public.mensagens)::int + (select count(*) from public.tarefas)::int as n`)).rows[0]!.n
    const antes = await saidas()

    const evento = await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-10' } })
    expect(evento.convidados).toBe(2)
    expect(await convidadosDe(evento.id)).toEqual([ana, bia].sort())
    expect(await saidas()).toBe(antes)
    const historico = await banco.db.select().from(eventos).where(eq(eventos.tipo, 'eventos.convite_registrado'))
    const doEvento = historico.filter((linha) => linha.dados.eventoId === evento.id)
    expect(doEvento.map((linha) => linha.pessoaId).sort()).toEqual([ana, bia].sort())
    expect(JSON.stringify(doEvento)).not.toContain('Lista')
    // Convidar não cobra.
    expect((await abrir(evento.id)).painel).toMatchObject({ convidados: 2, inscritos: 0, confirmados: 0, recebidoCentavos: 0 })
  })

  it('lista confirmada sem ninguém aparece com zero nas opções e cria o evento sem convidados', async () => {
    await confirmarLista('2026-12-11', donoA, '2026-11-18T12:00:00Z', [[await novoAtivo('Desmarcado'), false]])
    const { listasAvaliacao } = dadosDe(await listarOpcoesEvento(executar, donoA, AGORA))
    expect(listasAvaliacao).toContainEqual({ dataAvaliacao: '2026-12-11', incluidos: 0 })
    expect(listasAvaliacao).toContainEqual({ dataAvaliacao: '2026-12-10', incluidos: 2 })
    expect((await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-11' } })).convidados).toBe(0)
  })

  it('junta as listas dos professores, e a do dono substitui as anteriores a ela', async () => {
    const data = '2026-12-09'
    const [duda, enzo, fabi] = [await novoAtivo('Duda'), await novoAtivo('Enzo'), await novoAtivo('Fabi')]
    const convidadosAgora = async () => convidadosDe((await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: data } })).id)
    await confirmarLista(data, equipeA, '2026-11-15T12:00:00Z', [[duda, true]])
    expect(await convidadosAgora()).toEqual([duda])
    // O dono vê todos: quem não está na lista dele saiu.
    await confirmarLista(data, donoA, '2026-11-16T12:00:00Z', [[enzo, true], [fabi, true]])
    expect(await convidadosAgora()).toEqual([enzo, fabi].sort())
    // Depois do dono, o professor confere de novo: vale a decisão mais recente de cada pessoa.
    await confirmarLista(data, equipeA, '2026-11-17T12:00:00Z', [[duda, true], [fabi, false]])
    expect(await convidadosAgora()).toEqual([duda, enzo].sort())
    expect(dadosDe(await listarOpcoesEvento(executar, donoA, AGORA)).listasAvaliacao).toContainEqual({ dataAvaliacao: data, incluidos: 2 })
  })

  it('quem deixou de ser ativo depois da lista não é convidado, e o dono sabe quantos foram', async () => {
    const data = '2026-12-07'
    const [ativa, saiu] = [await novoAtivo('Ativa'), await novoAtivo('Saiu')]
    await confirmarLista(data, donoA, '2026-11-15T12:00:00Z', [[ativa, true], [saiu, true]])
    await banco.db.update(vinculos).set({ fimEm: '2026-11-18', motivoSaida: 'outro' }).where(eq(vinculos.pessoaId, saiu))
    const evento = await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: data } })
    expect(evento).toMatchObject({ convidados: 1, inativos: 1 })
    expect(await convidadosDe(evento.id)).toEqual([ativa])
    expect(await convidarPublico(executar, donoA, evento.id, AGORA)).toEqual({ ok: true, dados: { convidados: 0, inativos: 1 } })
  })

  it('grupo e lista salva convidam quem está neles hoje', async () => {
    const doGrupo = await novoEvento({ publico: { tipo: 'grupo', grupoId: DEMO_IDS.grupoA } })
    expect(doGrupo.convidados).toBeGreaterThan(0)
    expect(await convidadosDe(doGrupo.id)).toContain(DEMO_IDS.filhoA1)
    const daLista = await novoEvento({ publico: { tipo: 'segmento', segmentoId: DEMO_IDS.segmentoFaixasAmarelasA } })
    expect((await convidadosDe(daLista.id)).length).toBe(daLista.convidados)
  })

  it('atualizar os convidados só acrescenta quem é novo e não chama de volta quem cancelou', async () => {
    const data = '2026-12-08'
    const [gil, hugo, iris] = [await novoAtivo('Gil'), await novoAtivo('Hugo'), await novoAtivo('Iris')]
    await confirmarLista(data, donoA, '2026-11-15T12:00:00Z', [[gil, true], [hugo, true]])
    const evento = await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: data } })
    const convidar = (contexto = donoA, agora = AGORA) => convidarPublico(executar, contexto, evento.id, agora)
    expect(await convidar()).toEqual({ ok: true, dados: { convidados: 0, inativos: 0 } })
    const convite = (await abrir(evento.id)).inscricoes.find((item) => item.pessoaId === gil)!
    await cancelar(convite.id)
    await confirmarLista(data, donoA, '2026-11-16T12:00:00Z', [[gil, true], [hugo, true], [iris, true]])
    const resultados = await Promise.all([convidar(), convidar()])
    expect(resultados.map((item) => dadosDe(item).convidados).sort()).toEqual([0, 1])
    expect(await situacaoDe(convite.id)).toBe('cancelado')
    expect(await convidadosDe(evento.id)).toEqual([hugo, iris].sort())

    expect(await convidar(equipeA)).toMatchObject({ ok: false, status: 403 })
    expect(await convidar(donoB)).toMatchObject({ ok: false, status: 404 })
    expect(await convidar(donoA, new Date('2026-12-06T15:00:00Z'))).toMatchObject({ ok: false, status: 409, message: 'Inscrições encerradas em 05/12' })
    await banco.db.update(eventosEspaco).set({ situacao: 'cancelado' }).where(eq(eventosEspaco.id, evento.id))
    expect(await convidar()).toMatchObject({ ok: false, status: 409 })
  })

  it('sem público ou com o prazo vencido nada é registrado', async () => {
    const semPublico = await novoEvento()
    expect(semPublico.convidados).toBeNull()
    expect(await convidarPublico(executar, donoA, semPublico.id, AGORA)).toMatchObject({ ok: false, status: 409 })
    const vencido = await novoEvento({ publico: { tipo: 'grupo', grupoId: DEMO_IDS.grupoA } }, new Date('2026-12-06T15:00:00Z'))
    expect(vencido.convidados).toBeNull()
    expect(await convidadosDe(vencido.id)).toEqual([])
  })
})

describe('painel do evento (EVT.2)', () => {
  it('CA1 e CA3: conta o funil, as faltas e o recebido, e as faltas são as mesmas que o banco recusa', async () => {
    const evento = await novoEvento({ termoExigidoId: termo.id })
    const inscreverNova = async (nome: string, autorizada: boolean) => {
      const pessoaId = await novaPessoa(nome)
      if (autorizada) await aceitar(pessoaId)
      return dadosDe(await pedir(evento.id, pessoaId)).id
    }
    dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId: await novaPessoa('Só convidada'), situacao: 'convidado' }, AGORA))
    const confirmada = await inscreverNova('Confirmada', true)
    await pagar((await taxaDe(confirmada)).id)
    const semTermo = await inscreverNova('Sem termo', false)
    await pagar((await taxaDe(semTermo)).id)
    const semPagar = await inscreverNova('Sem pagar', true)
    await pagar((await taxaDe(semPagar)).id, 2_000)
    const semNada = await inscreverNova('Sem nada', false)
    const isenta = await inscreverNova('Isenta sem termo', false)
    await isentar(isenta)
    const cancelada = await inscreverNova('Cancelada', true)
    await cancelar(cancelada)

    const aberto = await abrir(evento.id)
    expect(aberto.painel).toEqual({
      convidados: 6,
      inscritos: 5,
      confirmados: 1,
      semAutorizacao: 3,
      semPagamento: 2,
      recebidoCentavos: 20_000,
    })
    expect(aberto).toMatchObject({ inscricoesAbertas: true, localNome: expect.any(String) })
    const pendencias = Object.fromEntries(aberto.inscricoes.map((item) => [item.id, item.pendencias]))
    expect(pendencias[confirmada]).toEqual([])
    for (const id of [semTermo, semPagar, semNada, isenta]) {
      expect(await confirmar(id), id).toMatchObject({ ok: false, details: { pendencias: pendencias[id] } })
    }
    expect(pendencias[semNada]).toEqual(['autorizacao', 'pagamento'])
    expect(pendencias[isenta]).toEqual(['autorizacao'])
  })

  it('CA4: a equipe recebe só os inscritos das próprias turmas e nada de dinheiro', async () => {
    const evento = await novoEvento({ termoExigidoId: termo.id })
    const daTurma = dadosDe(await pedir(evento.id, DEMO_IDS.filhoA1)).id
    const deFora = dadosDe(await pedir(evento.id, await novaPessoa('De fora'))).id
    const taxa = await taxaDe(deFora)
    await pagar(taxa.id)
    await pagar((await taxaDe(daTurma)).id)
    await cancelar(daTurma)
    expect((await abrir(evento.id)).inscricoes).toHaveLength(2)

    const daEquipe = await abrir(evento.id, equipeA)
    expect(daEquipe.inscricoes.map((item) => item.id)).toEqual([daTurma])
    expect(daEquipe.painel).toEqual({ convidados: 0, inscritos: 0, confirmados: 0, semAutorizacao: 0 })
    const lista = dadosDe(await listarEventos(executar, equipeA, AGORA))
    expect(lista.proximos.find((item) => item.id === evento.id)?.painel).toEqual({ convidados: 0, inscritos: 0, confirmados: 0 })
    for (const resposta of [daEquipe, lista]) {
      expect(JSON.stringify(resposta)).not.toMatch(/centavos|pagamento|devolu|taxa/i)
    }
    expect(dadosDe(await listarEventos(executar, donoA, AGORA)).proximos.find((item) => item.id === evento.id)).toMatchObject({ devolucoes: 1 })
    expect(await listarOpcoesEvento(executar, equipeA, AGORA)).toMatchObject({ ok: false, status: 403 })
  })

  it('CA4: na inscrição da própria turma, a equipe vê a falta de autorização, mas não a de pagamento', async () => {
    const evento = await novoEvento({ termoExigidoId: termo.id })
    dadosDe(await pedir(evento.id, DEMO_IDS.filhoA1))
    expect((await abrir(evento.id)).inscricoes[0]!.pendencias).toEqual(['autorizacao', 'pagamento'])
    const daEquipe = await abrir(evento.id, equipeA)
    expect(daEquipe.inscricoes[0]!.pendencias).toEqual(['autorizacao'])
    expect(JSON.stringify(daEquipe)).not.toMatch(/centavos|pagamento|devolu|taxa/i)
  })

  it('separa próximos e passados pelo dia no fuso do espaço, e um espaço não vê o outro', async () => {
    const hoje = await novoEvento({ nome: 'Hoje', data: '2026-11-20', prazoInscricao: undefined })
    const ontem = await novoEvento({ nome: 'Ontem', data: '2026-11-19', prazoInscricao: undefined })
    // 23h30 de 20/11 em São Paulo já é 21/11 em UTC.
    const lista = dadosDe(await listarEventos(executar, donoA, new Date('2026-11-21T02:30:00.000Z')))
    expect(lista.proximos[0]).toMatchObject({ id: hoje.id })
    expect(lista.passados[0]).toMatchObject({ id: ontem.id })
    expect(lista.haMaisPassados).toBe(false)
    const deB = dadosDe(await listarEventos(executar, donoB, AGORA))
    expect([...deB.proximos, ...deB.passados].map((item) => item.id)).toEqual([DEMO_IDS.eventoEspacoB])
  })
})

describe('isenção conta como taxa paga (EVT.2)', () => {
  it('com o termo aceito, a isenção permite confirmar; sem o termo ou por outro motivo, não', async () => {
    const isenta = await novaInscricao({ termoExigidoId: termo.id })
    await isentar(isenta.id)
    // A isenção não confirma sozinha.
    expect(await situacaoDe(isenta.id)).toBe('inscrito')
    expect(await confirmar(isenta.id)).toMatchObject({ ok: false, details: { pendencias: ['autorizacao'] } })
    await aceitar(isenta.pessoaId)
    expect(await confirmar(isenta.id)).toMatchObject({ ok: true, dados: { situacao: 'confirmado' } })

    for (const motivo of ['erro_lancamento', 'duplicada', 'acordo', 'encerramento', 'outro'] as const) {
      const outra = await novaInscricao()
      await banco.db.update(cobrancas).set({ situacao: 'cancelada', motivoCancelamento: motivo }).where(eq(cobrancas.id, (await taxaDe(outra.id)).id))
      expect(await confirmar(outra.id), motivo).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    }
  })

  it('o dono isenta pela inscrição; equipe, parte paga e taxa já isenta são recusadas', async () => {
    const { id } = await novaInscricao()
    expect(await isentarInscricao(executar, equipeA, id, AGORA)).toMatchObject({ ok: false, status: 403 })
    expect((await taxaDe(id)).situacao).toBe('aberta')
    expect(await isentarInscricao(executar, donoA, id, AGORA)).toMatchObject({ ok: true, dados: { id, situacao: 'inscrito' } })
    const [taxa] = await banco.db.select().from(cobrancas).where(eq(cobrancas.id, (await taxaDe(id)).id))
    expect(taxa).toMatchObject({ situacao: 'cancelada', motivoCancelamento: 'isencao' })
    expect(await isentarInscricao(executar, donoA, id, AGORA)).toMatchObject({ ok: false, status: 409 })
    expect(await confirmar(id)).toMatchObject({ ok: true })

    const comParte = await novaInscricao()
    await pagar((await taxaDe(comParte.id)).id, 3_000)
    expect(await isentarInscricao(executar, donoA, comParte.id, AGORA)).toMatchObject({ ok: false, status: 409 })
    expect((await taxaDe(comParte.id)).situacao).toBe('parcial')

    // Só quem está inscrito: a taxa de quem já saiu não é assunto de isenção.
    const saiu = await novaInscricao()
    await banco.db.update(inscricoes).set({ situacao: 'cancelado' }).where(eq(inscricoes.id, saiu.id))
    expect(await isentarInscricao(executar, donoA, saiu.id, AGORA)).toMatchObject({ ok: false, status: 409 })
    expect((await taxaDe(saiu.id)).situacao).toBe('aberta')
  })

  it('só oferece isentar quando há taxa em aberto sem nada pago, e nunca para a equipe', async () => {
    const evento = await novoEvento()
    const pessoaId = await novoAtivo('Isentável')
    const { id } = dadosDe(await pedir(evento.id, pessoaId))
    const item = async (contexto = donoA) => (await abrir(evento.id, contexto)).inscricoes.find((linha) => linha.id === id)
    expect(await item()).toMatchObject({ podeIsentar: true })
    expect((await item(equipeA)) ?? {}).not.toHaveProperty('podeIsentar')
    await pagar((await taxaDe(id)).id, 3_000)
    expect(await item()).not.toHaveProperty('podeIsentar')
    // Inscrição anterior à cobrança da taxa: falta o pagamento, mas não há o que isentar.
    const [semCobranca] = await banco.db
      .insert(inscricoes)
      .values({ espacoId: donoA.espacoId, eventoId: evento.id, pessoaId: await novaPessoa('Sem cobrança'), situacao: 'inscrito' })
      .returning()
    const linha = (await abrir(evento.id)).inscricoes.find((outra) => outra.id === semCobranca!.id)
    expect(linha).toMatchObject({ pendencias: ['pagamento'] })
    expect(linha).not.toHaveProperty('podeIsentar')
  })

  it('o gatilho decide igual sem passar pelo serviço, e outra cobrança em aberto derruba a isenção', async () => {
    const { id } = await novaInscricao()
    const direto = async () => {
      try {
        const linhas = await executar(donoA, (tx) => tx.update(inscricoes).set({ situacao: 'confirmado' }).where(eq(inscricoes.id, id)).returning())
        return linhas.length
      } catch (erro) {
        return extrairCodigoErroBanco(erro)
      }
    }
    expect(await direto()).toBe('23514')
    await isentar(id)
    const [isenta] = await banco.db.select().from(cobrancas).where(eq(cobrancas.id, (await taxaDe(id)).id))
    const outraId = gerarId()
    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values({ ...isenta!, id: outraId, situacao: 'aberta', motivoCancelamento: null })
      await tx.insert(cobrancaItens).values({
        espacoId: donoA.espacoId, cobrancaId: outraId, tipo: 'avulsa', descricao: 'Segunda taxa', valorCentavos: 9_000,
        referenciaTipo: 'inscricao_evento', referenciaId: id,
      })
    })
    expect(await direto()).toBe('23514')
    await banco.db.update(cobrancas).set({ situacao: 'cancelada', motivoCancelamento: 'duplicada' }).where(eq(cobrancas.id, outraId))
    expect(await direto()).toBe(1)
  })

  it('quem é isento, cancela e volta continua isento', async () => {
    const { id, eventoId, pessoaId } = await novaInscricao()
    await isentar(id)
    expect((await cancelar(id)).avisoTaxa).toBeNull()
    expect(dadosDe(await pedir(eventoId, pessoaId))).toMatchObject({ id, situacao: 'confirmado' })
    expect(await taxasDe(id)).toHaveLength(1)
  })
})

describe('decidir a devolução (EVT.2)', () => {
  it('"devolvi": o aviso some, o valor sai do recebido e quem volta paga de novo', async () => {
    const { id, eventoId, pessoaId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    await cancelar(id)
    const antes = await abrir(eventoId)
    expect(antes.inscricoes[0]).toMatchObject({ situacao: 'cancelado', devolucao: { cobrancaId: taxa.id, recebidoCentavos: 9_000 } })
    expect(antes.painel.recebidoCentavos).toBe(9_000)
    await decidir(taxa.id, 'devolvida')
    const depois = await abrir(eventoId)
    expect(depois.inscricoes[0]).not.toHaveProperty('devolucao')
    expect(depois.painel.recebidoCentavos).toBe(0)

    expect(dadosDe(await pedir(eventoId, pessoaId))).toMatchObject({ id, situacao: 'inscrito' })
    expect((await taxasDe(id)).map((item) => item.situacao).sort()).toEqual(['aberta', 'paga'])
    expect(await confirmar(id)).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    const nova = (await taxasDe(id)).find((item) => item.situacao === 'aberta')!
    await pagar(nova.id)
    expect(await situacaoDe(id)).toBe('confirmado')
    expect((await abrir(eventoId)).painel.recebidoCentavos).toBe(9_000)
  })

  it('"fiquei com o valor": quem volta não paga de novo, e cancelar outra vez avisa de novo', async () => {
    const { id, eventoId, pessoaId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    await cancelar(id)
    await decidir(taxa.id, 'mantida')
    expect((await abrir(eventoId)).painel.recebidoCentavos).toBe(9_000)
    expect(dadosDe(await pedir(eventoId, pessoaId)).situacao).toBe('confirmado')
    expect(await taxasDe(id)).toHaveLength(1)
    expect((await cancelar(id)).avisoTaxa).toBe('Taxa paga: decidir devolução')
  })

  it('decidir duas vezes, sem desfecho ou pela equipe é recusado', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    await cancelar(id)
    const conferir = (contexto: ContextoSessao, desfecho?: 'devolvida') => conferirPendenciaProvedor(executar, contexto, taxa.id, { agora: AGORA, desfecho })
    expect(await conferir(equipeA, 'devolvida')).toMatchObject({ ok: false })
    expect(await conferir(donoB, 'devolvida')).toMatchObject({ ok: false, status: 404 })
    expect(await conferir(donoA)).toMatchObject({ ok: false, status: 400 })
    expect((await taxaDe(id)).pendencia).toBe('devolucao')
    dadosDe(await conferir(donoA, 'devolvida'))
    expect((await conferir(donoA, 'devolvida')).ok).toBe(false)
    // O valor já voltou: o recebimento não pode mais ser desfeito.
    const [linha] = await banco.db.select().from(recebimentos).where(eq(recebimentos.cobrancaId, taxa.id))
    expect(await desfazerRecebimento(executar, donoA, taxa.id, linha!.id, { ...opcoes, agora: linha!.criadoEm })).toMatchObject({ ok: false, status: 409 })
  })

  it('quem pagou uma parte e cancelou não deve o restante; se voltar, deve de novo', async () => {
    const { id, eventoId, pessoaId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id, 3_000)
    await cancelar(id)
    expect(await taxaDe(id)).toMatchObject({ situacao: 'paga', total: 3_000, pendencia: 'devolucao' })
    expect((await abrir(eventoId)).inscricoes[0]!.devolucao).toEqual({ cobrancaId: taxa.id, recebidoCentavos: 3_000 })
    await decidir(taxa.id, 'mantida')

    // A parte paga não vale como a taxa inteira.
    expect(dadosDe(await pedir(eventoId, pessoaId)).situacao).toBe('inscrito')
    expect(await taxaDe(id)).toMatchObject({ id: taxa.id, situacao: 'parcial', total: 9_000, pendencia: null })
    expect(await confirmar(id)).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    await pagar(taxa.id, 6_000)
    expect(await situacaoDe(id)).toBe('confirmado')

    const saldo = executar(donoA, (tx) =>
      tx.select({ tipo: eventos.tipo }).from(eventos).where(and(eq(eventos.alvoId, taxa.id), inArray(eventos.tipo, ['dinheiro.saldo_dispensado', 'dinheiro.saldo_retomado']))),
    )
    expect(await saldo).toHaveLength(2)
  })

  it('a equipe não lê nada do dinheiro no histórico, nem por consulta direta', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id, 3_000)
    await cancelar(id)
    await isentar((await novaInscricao()).id)
    const tipos = async (contexto: ContextoSessao) =>
      new Set((await executar(contexto, (tx) => tx.select({ tipo: eventos.tipo }).from(eventos))).map((linha) => linha.tipo))
    const doDono = await tipos(donoA)
    for (const tipo of ['cobranca_criada', 'recebimento_registrado', 'cobranca_cancelada', 'saldo_dispensado']) {
      expect(doDono).toContain(`dinheiro.${tipo}`)
    }
    const daEquipe = [...(await tipos(equipeA))]
    expect(daEquipe.filter((tipo) => tipo.startsWith('dinheiro.'))).toEqual([])
    expect(daEquipe).toContain('eventos.inscricao_feita')
  })

  it('desfazer uma parte depois de decidido dispensa mais um pouco, sem avisar de novo, e quem volta deve tudo', async () => {
    const { id, eventoId, pessoaId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id, 3_000)
    const { recebimento } = await pagar(taxa.id, 2_000)
    await cancelar(id)
    await decidir(taxa.id, 'mantida')
    const [linha] = await banco.db.select().from(recebimentos).where(eq(recebimentos.id, recebimento.id))
    dadosDe(await desfazerRecebimento(executar, donoA, taxa.id, recebimento.id, { ...opcoes, agora: linha!.criadoEm }))
    const [depois] = await banco.db.select().from(cobrancas).where(eq(cobrancas.id, taxa.id))
    expect(depois).toMatchObject({
      situacao: 'paga', valorTotalCentavos: 3_000, saldoDispensadoCentavos: 6_000, pendenciaProvedor: null, desfechoDevolucao: 'mantida',
    })
    dadosDe(await pedir(eventoId, pessoaId))
    expect(await taxaDe(id)).toMatchObject({ situacao: 'parcial', total: 9_000 })
  })

  it('mudar o saldo descarta o lembrete preparado com o valor antigo', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id, 3_000)
    const mensagemId = gerarId()
    await banco.db.insert(mensagens).values({
      id: mensagemId, espacoId: donoA.espacoId, pessoaId: DEMO_IDS.carlaA, telefone: '+5521999990020', modeloChave: 'lembrete_pagamento',
      textoFinal: 'Teste', origemBloco: 'dinheiro', origemId: taxa.id, chaveIdempotencia: `teste:${mensagemId}`,
    })
    const situacao = async () => (await banco.db.select().from(mensagens).where(eq(mensagens.id, mensagemId)))[0]!.situacao
    expect(await situacao()).toBe('preparada')
    await cancelar(id)
    expect(await situacao()).toBe('descartada')
  })

  it('o desfecho só vale para o aviso de devolução', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    await banco.db.update(cobrancas).set({ pendenciaProvedor: 'pagamento_divergente', pendenciaProvedorEm: AGORA }).where(eq(cobrancas.id, taxa.id))
    expect(await conferirPendenciaProvedor(executar, donoA, taxa.id, { agora: AGORA, desfecho: 'devolvida' })).toMatchObject({ ok: false, status: 409 })
    expect((await taxaDe(id)).pendencia).toBe('pagamento_divergente')
  })

  it('quem volta depois de o pagador ser apagado volta a ter pagador, ou recebe uma recusa clara', async () => {
    for (const menor of [false, true]) {
      const { id, eventoId, pessoaId } = await novaInscricao()
      const taxa = await taxaDe(id)
      await pagar(taxa.id, 3_000)
      await cancelar(id)
      await decidir(taxa.id, 'mantida')
      await banco.db.update(cobrancas).set({ pagadorId: null }).where(eq(cobrancas.id, taxa.id))
      if (menor) await banco.db.update(pessoas).set({ dataNascimento: '2018-05-10' }).where(eq(pessoas.id, pessoaId))
      const volta = await pedir(eventoId, pessoaId)
      const [cobranca] = await banco.db.select().from(cobrancas).where(eq(cobrancas.id, taxa.id))
      if (menor) {
        expect(volta).toMatchObject({ ok: false, status: 400 })
        expect(cobranca).toMatchObject({ situacao: 'paga', valorTotalCentavos: 3_000, desfechoDevolucao: 'mantida' })
        expect(await situacaoDe(id)).toBe('cancelado')
      } else {
        expect(volta).toMatchObject({ ok: true, dados: { situacao: 'inscrito' } })
        expect(cobranca).toMatchObject({ situacao: 'parcial', valorTotalCentavos: 9_000, pagadorId: pessoaId })
      }
    }
  })

  it('a pessoa não é apagada enquanto a devolução espera decisão', async () => {
    const { id, pessoaId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    await cancelar(id)
    const impedimento = 'Primeiro decida a devolução da taxa do evento'
    expect(await executar(donoA, (tx) => previaTitular(tx, donoA, pessoaId))).toMatchObject({ impedimento })
    await expect(executar(donoA, (tx) => apagarTitular(tx, donoA, pessoaId, 'Participante'))).rejects.toMatchObject({ status: 409, message: impedimento })
    expect(await situacaoDe(id)).toBe('cancelado')
    await decidir(taxa.id, 'devolvida')
    await executar(donoA, (tx) => apagarTitular(tx, donoA, pessoaId, 'Participante'))
    expect(await situacaoDe(id)).toBeUndefined()
  })
})

describe('confirmar com segurança (EVT.2)', () => {
  it('confirmar trava a cobrança antes de mudar a inscrição', async () => {
    const { id } = await novaInscricao()
    await pagar((await taxaDe(id)).id)
    await banco.db.update(inscricoes).set({ situacao: 'inscrito' }).where(eq(inscricoes.id, id))
    // O PGlite tem uma conexão só e não reproduz a espera. O gatilho recusa a gravação se a linha da cobrança não estiver
    // travada por esta mesma transação (xmax).
    await banco.db.execute(sql`
      create function public.exigir_trava_teste() returns trigger language plpgsql security definer as $$
      begin
        if not exists (
          select 1 from public.cobrancas c join public.cobranca_itens i on i.cobranca_id = c.id
          where i.referencia_id = new.id and c.xmax::text = pg_current_xact_id()::xid::text
        ) then raise exception 'sem trava'; end if;
        return new;
      end; $$`)
    await banco.db.execute(sql`create trigger exigir_trava_teste before update on public.inscricoes for each row execute function public.exigir_trava_teste()`)
    try {
      const semTrava = executar(donoA, (tx) => tx.update(inscricoes).set({ situacao: 'confirmado' }).where(eq(inscricoes.id, id)))
      await expect(semTrava).rejects.toThrow()
      expect(await confirmar(id)).toMatchObject({ ok: true })
    } finally {
      await banco.db.execute(sql`drop trigger exigir_trava_teste on public.inscricoes`)
      await banco.db.execute(sql`drop function public.exigir_trava_teste()`)
    }
  })

  it('confirmar e desfazer o recebimento juntos nunca deixam confirmado sem pagamento', async () => {
    for (const confirmarPrimeiro of [true, false]) {
      const { id } = await novaInscricao()
      const taxa = await taxaDe(id)
      const { recebimento } = await pagar(taxa.id)
      await banco.db.update(inscricoes).set({ situacao: 'inscrito' }).where(eq(inscricoes.id, id))
      const [linha] = await banco.db.select().from(recebimentos).where(eq(recebimentos.id, recebimento.id))
      const desfazer = () => desfazerRecebimento(executar, donoA, taxa.id, recebimento.id, { ...opcoes, agora: linha!.criadoEm })
      await Promise.all<unknown>(confirmarPrimeiro ? [confirmar(id), desfazer()] : [desfazer(), confirmar(id)])
      expect(await situacaoDe(id)).toBe('inscrito')
      expect((await taxaDe(id)).situacao).toBe('aberta')
    }
  })

  it('evento cancelado não confirma ninguém, e um pagamento que chega continua valendo', async () => {
    const { id, eventoId } = await novaInscricao()
    await banco.db.update(eventosEspaco).set({ situacao: 'cancelado' }).where(eq(eventosEspaco.id, eventoId))
    const taxa = await taxaDe(id)
    expect((await pagar(taxa.id)).cobranca.situacao).toBe('paga')
    expect(await situacaoDe(id)).toBe('inscrito')
    expect(await confirmar(id)).toMatchObject({ ok: false, status: 409, message: 'Este evento foi cancelado.' })
  })
})
