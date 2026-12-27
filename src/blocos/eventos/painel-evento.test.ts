import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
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
import { pessoas, relacoes } from '../pessoas/index.ts'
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
    const [ana, bia, caio] = [await novaPessoa('Ana Lista'), await novaPessoa('Bia Lista'), await novaPessoa('Caio Lista')]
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
    await confirmarLista('2026-12-11', donoA, '2026-11-18T12:00:00Z', [[await novaPessoa('Desmarcado'), false]])
    const { listasAvaliacao } = dadosDe(await listarOpcoesEvento(executar, donoA, AGORA))
    expect(listasAvaliacao).toContainEqual({ dataAvaliacao: '2026-12-11', incluidos: 0 })
    expect(listasAvaliacao).toContainEqual({ dataAvaliacao: '2026-12-10', incluidos: 2 })
    expect((await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-11' } })).convidados).toBe(0)
  })

  it('junta as listas dos professores, e a do dono substitui as anteriores a ela', async () => {
    const data = '2026-12-09'
    const [duda, enzo, fabi] = [await novaPessoa('Duda'), await novaPessoa('Enzo'), await novaPessoa('Fabi')]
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

  it('grupo e lista salva convidam quem está neles hoje', async () => {
    const doGrupo = await novoEvento({ publico: { tipo: 'grupo', grupoId: DEMO_IDS.grupoA } })
    expect(doGrupo.convidados).toBeGreaterThan(0)
    expect(await convidadosDe(doGrupo.id)).toContain(DEMO_IDS.filhoA1)
    const daLista = await novoEvento({ publico: { tipo: 'segmento', segmentoId: DEMO_IDS.segmentoFaixasAmarelasA } })
    expect((await convidadosDe(daLista.id)).length).toBe(daLista.convidados)
  })

  it('atualizar os convidados só acrescenta quem é novo e não chama de volta quem cancelou', async () => {
    const data = '2026-12-08'
    const [gil, hugo, iris] = [await novaPessoa('Gil'), await novaPessoa('Hugo'), await novaPessoa('Iris')]
    await confirmarLista(data, donoA, '2026-11-15T12:00:00Z', [[gil, true], [hugo, true]])
    const evento = await novoEvento({ publico: { tipo: 'lista_avaliacao', dataAvaliacao: data } })
    const convidar = (contexto = donoA, agora = AGORA) => convidarPublico(executar, contexto, evento.id, agora)
    expect(await convidar()).toEqual({ ok: true, dados: { convidados: 0 } })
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

    // O valor dispensado está no histórico, que a equipe não lê.
    const doSaldo = (contexto: ContextoSessao) =>
      executar(contexto, (tx) =>
        tx.select({ tipo: eventos.tipo }).from(eventos).where(and(eq(eventos.alvoId, taxa.id), inArray(eventos.tipo, ['dinheiro.saldo_dispensado', 'dinheiro.saldo_retomado']))),
      )
    expect(await doSaldo(donoA)).toHaveLength(2)
    expect(await doSaldo(equipeA)).toEqual([])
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
