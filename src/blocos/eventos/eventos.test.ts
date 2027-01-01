import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { montarFicha } from '../../encaixes/index.ts'
import type { EventoEspacoDto, InscricaoDto } from '../../lib/eventos.ts'
import { criarApp } from '../../servidor/app.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { cobrancaItens, cobrancas, registrarRecebimento } from '../dinheiro/index.ts'
import { aceites, criarTermo, publicarVersao, termos } from '../documentos/index.ts'
import { eventos } from '../nucleo/index.ts'
import { ofertas } from '../dinheiro/index.ts'
import { locais } from '../agenda/index.ts'
import {
  confirmarInscricao,
  criarEvento,
  criarRotasDemoEventos,
  criarRotasEventos,
  eventosEspaco,
  inscrever,
  inscricoes,
  obterEvento,
  type EntradaCriarEvento,
} from './index.ts'

const { donoA, equipeA, donoB, membroAmbosAtivoA } = CENARIO_DEMO
// Relógio próprio: nenhum caso depende do dia em que a suíte roda.
const AGORA = new Date('2026-11-20T15:00:00.000Z')
const EXAME: EntradaCriarEvento = {
  tipo: 'exame_faixa',
  nome: 'Exame de faixa de dezembro',
  data: '2026-12-12',
  hora: '09:30',
  localId: DEMO_IDS.localA,
  prazoInscricao: '2026-12-05',
  ofertaTaxaId: DEMO_IDS.ofertaAvulsaA,
  termoExigidoId: DEMO_IDS.termoViagemA,
  camposInscricao: ['peso'],
}

let banco: BancoTeste
beforeAll(async () => {
  banco = await prepararBanco()
  // O preço da taxa no seed vale a partir de uma data relativa ao dia semeado.
  await semearEspacosDemo(banco.db, { agora: AGORA })
}, 120_000)
afterAll(async () => { await banco?.fechar() })

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function dadosDe<T>(resultado: { ok: true; dados: T } | { ok: false; message: string }): T {
  if (!resultado.ok) throw new Error(resultado.message)
  return resultado.dados
}

const novoEvento = async (mudancas: Partial<EntradaCriarEvento> = {}): Promise<EventoEspacoDto> =>
  dadosDe(await criarEvento(executar, donoA, { ...EXAME, ...mudancas }, AGORA))
const novaInscricao = async (eventoId: string, pessoaId: string): Promise<InscricaoDto> =>
  dadosDe(await inscrever(executar, donoA, eventoId, { pessoaId }, AGORA))
const situacaoNoBanco = async (id: string) =>
  (await banco.db.select({ situacao: inscricoes.situacao }).from(inscricoes).where(eq(inscricoes.id, id)))[0]?.situacao

async function codigoDoErro(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (erro) {
    return extrairCodigoErroBanco(erro)
  }
  return 'SEM_ERRO'
}

// Termo do espaço que já pode ser aceito hoje (o de viagem espera a confirmação adicional da COM.12).
async function novoTermo() {
  return dadosDe(await criarTermo(executar, donoA, { titulo: 'Autorização de evento', texto: 'Autorizo a participação.' }))
}
async function aceitar(termoVersaoId: string, pessoaId: string, responsavelId: string) {
  await banco.db
    .insert(aceites)
    .values({ espacoId: donoA.espacoId, termoVersaoId, aceitoPor: responsavelId, emNomeDe: pessoaId, canal: 'link' })
}
// A cobrança da taxa nasce com a inscrição (DIN.18).
async function cobrarTaxa(inscricaoId: string) {
  const [item] = await banco.db.select().from(cobrancaItens).where(eq(cobrancaItens.referenciaId, inscricaoId))
  return item!.cobrancaId
}
const receber = async (cobrancaId: string, valorCentavos: number) =>
  dadosDe(await registrarRecebimento(executar, donoA, cobrancaId, { valorCentavos, forma: 'pix' }, { agora: AGORA }))

describe('eventos: criar (EVT.1)', () => {
  it('CA1: grava o exame de dezembro com data, local, prazo, a taxa e o termo exigido', async () => {
    const evento = await novoEvento()
    const [gravado] = await banco.db
      .select({
        tipo: eventosEspaco.tipo,
        nome: eventosEspaco.nome,
        data: eventosEspaco.data,
        hora: eventosEspaco.hora,
        prazo: eventosEspaco.prazoInscricao,
        campos: eventosEspaco.camposInscricao,
        situacao: eventosEspaco.situacao,
        localId: locais.id,
        taxa: ofertas.nome,
        termo: termos.titulo,
        tipoTermo: termos.tipo,
      })
      .from(eventosEspaco)
      .innerJoin(locais, eq(locais.id, eventosEspaco.localId))
      .innerJoin(ofertas, eq(ofertas.id, eventosEspaco.ofertaTaxaId))
      .innerJoin(termos, eq(termos.id, eventosEspaco.termoExigidoId))
      .where(eq(eventosEspaco.id, evento.id))
    expect(gravado).toEqual({
      tipo: 'exame_faixa',
      nome: 'Exame de faixa de dezembro',
      data: '2026-12-12',
      hora: '09:30:00',
      prazo: '2026-12-05',
      campos: ['peso'],
      situacao: 'aberto',
      localId: DEMO_IDS.localA,
      taxa: 'Taxa de exame',
      termo: 'Viagem e eventos fora da escola',
      tipoTermo: 'viagem',
    })
    // O histórico guarda só o identificador do evento do espaço.
    const historico = await banco.db.select().from(eventos).where(eq(eventos.alvoId, evento.id))
    expect(historico).toMatchObject([{ tipo: 'eventos.evento_criado', alvoTipo: 'evento_espaco', pessoaId: null, dados: {} }])
  })

  it('aceita os três públicos e recusa público, taxa, termo, local, tipo e campo que não servem', async () => {
    await banco.db.execute(sql`
      insert into public.listas_elegibilidade (id, espaco_id, data_avaliacao, confirmada_por)
      select gen_random_uuid(), ${donoA.espacoId}::uuid, '2026-12-12', ${donoA.usuarioId}::uuid
    `)
    for (const publico of [
      { tipo: 'segmento', segmentoId: DEMO_IDS.segmentoFaixasAmarelasA },
      { tipo: 'grupo', grupoId: DEMO_IDS.grupoA },
      { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-12' },
    ] as const) {
      expect((await novoEvento({ publico })).publico).toEqual(publico)
    }

    const recusas: [string, Partial<EntradaCriarEvento>][] = [
      ['publico', { publico: { tipo: 'segmento', segmentoId: DEMO_IDS.segmentoAtivosB } }],
      ['publico', { publico: { tipo: 'grupo', grupoId: DEMO_IDS.grupoB } }],
      ['publico', { publico: { tipo: 'lista_avaliacao', dataAvaliacao: '2026-12-13' } }],
      ['ofertaTaxaId', { ofertaTaxaId: DEMO_IDS.ofertaMensalSedeA }],
      ['termoExigidoId', { termoExigidoId: DEMO_IDS.termoB }],
      // "mensagens" é pessoal do responsável, não autoriza a criança.
      ['termoExigidoId', { termoExigidoId: '019a0000-0000-7000-8000-000000008102' }],
      ['localId', { localId: DEMO_IDS.localB }],
      ['localId', { localTexto: 'Ginásio municipal' }],
      ['tipo', { tipo: 'viagem_internacional' }],
      ['camposInscricao', { camposInscricao: ['altura'] }],
      ['prazoInscricao', { prazoInscricao: '2026-12-13' }],
    ]
    for (const [campo, mudanca] of recusas) {
      const resultado = await criarEvento(executar, donoA, { ...EXAME, ...mudanca }, AGORA)
      expect(resultado, JSON.stringify(mudanca)).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
      expect(Object.keys((resultado as { details: object }).details)).toEqual([campo])
    }
  })

  it('sem prazo informado vale o dia do evento, e o banco recusa prazo depois dele', async () => {
    const evento = await novoEvento({ prazoInscricao: undefined })
    expect(evento.prazoInscricao).toBe('2026-12-12')
    expect(
      await codigoDoErro(() =>
        banco.db.update(eventosEspaco).set({ prazoInscricao: '2026-12-13' }).where(eq(eventosEspaco.id, evento.id)),
      ),
    ).toBe('23514')
  })
})

describe('eventos: inscrever (EVT.1)', () => {
  it('CA3: o banco recusa a inscrição de uma pessoa de outro espaço', async () => {
    const evento = await novoEvento()
    const valores = { espacoId: donoA.espacoId, eventoId: evento.id, situacao: 'inscrito' as const }
    // Direto no banco, sem passar pelo serviço e nem pela RLS: quem recusa é a chave composta.
    expect(await codigoDoErro(() => banco.db.insert(inscricoes).values({ ...valores, pessoaId: DEMO_IDS.filhoB1 }))).toBe('23503')
    expect(await codigoDoErro(() => executar(donoA, (tx) => tx.insert(inscricoes).values({ ...valores, pessoaId: DEMO_IDS.filhoB1 })))).toBe('23503')
    // E um evento de outro espaço também não recebe inscrição.
    expect(
      await codigoDoErro(() =>
        banco.db.insert(inscricoes).values({ ...valores, eventoId: DEMO_IDS.eventoEspacoB, pessoaId: DEMO_IDS.filhoA1 }),
      ),
    ).toBe('23503')
    expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoB1 }, AGORA)).toMatchObject({ ok: false, status: 404 })
    expect(await banco.db.select().from(inscricoes).where(eq(inscricoes.eventoId, evento.id))).toEqual([])
  })

  it('CA4: aceita até o fim do dia do prazo, no fuso do espaço, e depois recusa com a data', async () => {
    const evento = await novoEvento()
    const ultimoMinuto = new Date('2026-12-06T02:59:59.000Z')
    const viradaDoDia = new Date('2026-12-06T03:00:00.000Z')
    expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1 }, ultimoMinuto)).toMatchObject({ ok: true })
    for (const situacao of ['inscrito', 'convidado'] as const) {
      expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA2, situacao }, viradaDoDia)).toEqual({
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Inscrições encerradas em 05/12',
      })
    }
    expect(await banco.db.select().from(inscricoes).where(eq(inscricoes.eventoId, evento.id))).toHaveLength(1)
  })

  it('o convidado vira inscrito sem duplicar, guarda os campos do pacote e uma repetição é recusada', async () => {
    const evento = await novoEvento()
    const convite = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1, situacao: 'convidado' }, AGORA))
    expect(convite).toMatchObject({ situacao: 'convidado', camposExtras: {} })
    const inscrita = dadosDe(
      await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1, camposExtras: { peso: 31.5 } }, AGORA),
    )
    expect(inscrita).toMatchObject({ id: convite.id, situacao: 'inscrito', camposExtras: { peso: 31.5 } })
    for (const situacao of ['inscrito', 'convidado'] as const) {
      expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1, situacao }, AGORA)).toMatchObject({
        ok: false,
        status: 409,
        message: 'Esta pessoa já está neste evento.',
      })
    }
    expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA2, camposExtras: { peso: 900 } }, AGORA)).toMatchObject({
      ok: false,
      status: 400,
      details: { 'camposExtras.peso': ['Use um valor até 250.'] },
    })
    // Um evento que não pede peso recusa o campo.
    const semCampos = await novoEvento({ camposInscricao: [] })
    expect(await inscrever(executar, donoA, semCampos.id, { pessoaId: DEMO_IDS.filhoA2, camposExtras: { peso: 30 } }, AGORA)).toMatchObject({ ok: false, status: 400 })

    // Histórico só com identificadores: nem nome, nem peso.
    const historico = await banco.db.select().from(eventos).where(eq(eventos.alvoId, inscrita.id))
    expect(historico.map((item) => item.tipo).sort()).toEqual(['eventos.convite_registrado', 'eventos.inscricao_feita'])
    for (const item of historico) {
      expect(item).toMatchObject({ pessoaId: DEMO_IDS.filhoA1, alvoTipo: 'inscricao', dados: { eventoId: evento.id } })
    }
  })

  it('um evento que não está aberto não recebe inscrição', async () => {
    const evento = await novoEvento()
    await banco.db.update(eventosEspaco).set({ situacao: 'cancelado' }).where(eq(eventosEspaco.id, evento.id))
    expect(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1 }, AGORA)).toMatchObject({
      ok: false,
      status: 409,
      message: 'Este evento não aceita mais inscrições.',
    })
  })
})

describe('eventos: confirmar (EVT.1)', () => {
  it('CA2: só confirma com o termo aceito e a taxa paga, os dois', async () => {
    const termo = await novoTermo()
    const evento = await novoEvento({ termoExigidoId: termo.id })
    const inscricao = await novaInscricao(evento.id, DEMO_IDS.filhoA1)
    const confirmar = () => confirmarInscricao(executar, donoA, inscricao.id)

    expect(await confirmar()).toEqual({
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Para confirmar, falta a autorização e o pagamento da taxa.',
      details: { pendencias: ['autorizacao', 'pagamento'] },
    })
    // O aceite de outra criança não vale para esta.
    await aceitar(termo.versaoAtual.id, DEMO_IDS.filhoA2, DEMO_IDS.maeA)
    expect(await confirmar()).toMatchObject({ details: { pendencias: ['autorizacao', 'pagamento'] } })
    await aceitar(termo.versaoAtual.id, DEMO_IDS.filhoA1, DEMO_IDS.maeA)
    expect(await confirmar()).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })

    const cobrancaId = await cobrarTaxa(inscricao.id)
    expect(await confirmar()).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    await receber(cobrancaId, 5_000)
    expect(await confirmar()).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    expect(await situacaoNoBanco(inscricao.id)).toBe('inscrito')
    expect(await banco.db.select().from(eventos).where(and(eq(eventos.alvoId, inscricao.id), eq(eventos.tipo, 'eventos.inscricao_confirmada')))).toEqual([])

    await receber(cobrancaId, 7_000)
    // Paga, mas com estorno pendente no provedor, ainda não vale.
    await banco.db.update(cobrancas).set({ pendenciaProvedor: 'estorno', pendenciaProvedorEm: AGORA }).where(eq(cobrancas.id, cobrancaId))
    expect(await confirmar()).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    await banco.db.update(cobrancas).set({ pendenciaProvedor: null, pendenciaProvedorEm: null }).where(eq(cobrancas.id, cobrancaId))

    expect(await confirmar()).toMatchObject({ ok: true, dados: { situacao: 'confirmado' } })
    expect(await situacaoNoBanco(inscricao.id)).toBe('confirmado')
    expect(await confirmar()).toMatchObject({ ok: false, status: 409, message: 'Só dá para confirmar quem está inscrito.' })
  })

  it('CA2: a taxa paga sem o termo, ou com aceite de versão antiga, não confirma', async () => {
    const termo = await novoTermo()
    const evento = await novoEvento({ termoExigidoId: termo.id })
    const inscricao = await novaInscricao(evento.id, DEMO_IDS.filhoA1)
    await receber(await cobrarTaxa(inscricao.id), 12_000)
    expect(await confirmarInscricao(executar, donoA, inscricao.id)).toMatchObject({ ok: false, details: { pendencias: ['autorizacao'] } })
    await aceitar(termo.versaoAtual.id, DEMO_IDS.filhoA1, DEMO_IDS.maeA)
    dadosDe(await publicarVersao(executar, donoA, termo.id, { texto: 'Autorizo a participação, com transporte.' }))
    expect(await confirmarInscricao(executar, donoA, inscricao.id)).toMatchObject({
      ok: false,
      message: 'Para confirmar, falta a autorização.',
      details: { pendencias: ['autorizacao'] },
    })
  })

  it('CA2: a regra vale também para gravação direta no banco, em INSERT e UPDATE', async () => {
    const evento = await novoEvento()
    const inscricao = await novaInscricao(evento.id, DEMO_IDS.filhoA1)
    const confirmado = { situacao: 'confirmado' as const }
    expect(await codigoDoErro(() => banco.db.update(inscricoes).set(confirmado).where(eq(inscricoes.id, inscricao.id)))).toBe('23514')
    expect(
      await codigoDoErro(() =>
        banco.db.insert(inscricoes).values({ espacoId: donoA.espacoId, eventoId: evento.id, pessoaId: DEMO_IDS.filhoA2, ...confirmado }),
      ),
    ).toBe('23514')
  })

  it('sem taxa e sem termo a confirmação é direta, mas só de quem está inscrito', async () => {
    const evento = await novoEvento({ tipo: 'festa', nome: 'Festa', ofertaTaxaId: null, termoExigidoId: null })
    const convite = dadosDe(await inscrever(executar, donoA, evento.id, { pessoaId: DEMO_IDS.filhoA1, situacao: 'convidado' }, AGORA))
    expect(await confirmarInscricao(executar, donoA, convite.id)).toMatchObject({ ok: false, status: 409 })
    await novaInscricao(evento.id, DEMO_IDS.filhoA1)
    expect(await confirmarInscricao(executar, donoA, convite.id)).toMatchObject({ ok: true, dados: { situacao: 'confirmado' } })
  })
})

describe('eventos: papéis, espaços e titular (EVT.1)', () => {
  it('a equipe vê o evento sem a taxa e só os inscritos dos próprios grupos; não grava nem pelo banco', async () => {
    const doDono = dadosDe(await obterEvento(executar, donoA, DEMO_IDS.eventoEspacoA))
    expect(doDono.ofertaTaxaId).toBe(DEMO_IDS.ofertaAvulsaA)
    expect(doDono.inscricoes.map((item) => item.pessoaId).sort()).toEqual([DEMO_IDS.pessoaA1, DEMO_IDS.anaA, DEMO_IDS.bentoA].sort())

    const daEquipe = dadosDe(await obterEvento(executar, equipeA, DEMO_IDS.eventoEspacoA))
    expect(daEquipe).not.toHaveProperty('ofertaTaxaId')
    const alcance = await executar(equipeA, (tx) =>
      tx.execute<{ id: string }>(sql`select id::text as id from public.pessoas where privado.pode_acessar_pessoa(id)`),
    )
    const visiveis = new Set(alcance.rows.map((linha) => linha.id))
    expect(daEquipe.inscricoes.map((item) => item.id).sort()).toEqual(
      doDono.inscricoes.filter((item) => visiveis.has(item.pessoaId)).map((item) => item.id).sort(),
    )
    expect(daEquipe.inscricoes.length).toBeLessThan(doDono.inscricoes.length)

    expect(await criarEvento(executar, equipeA, EXAME, AGORA)).toMatchObject({ ok: false, status: 403 })
    expect(await inscrever(executar, equipeA, DEMO_IDS.eventoEspacoA, { pessoaId: DEMO_IDS.filhoA1 }, AGORA)).toMatchObject({ ok: false, status: 403 })
    expect(await confirmarInscricao(executar, equipeA, DEMO_IDS.inscricaoA2)).toMatchObject({ ok: false, status: 403 })
    const linha = { espacoId: donoA.espacoId, eventoId: DEMO_IDS.eventoEspacoA, pessoaId: DEMO_IDS.pessoaA2, situacao: 'inscrito' as const }
    expect(await codigoDoErro(() => executar(equipeA, (tx) => tx.insert(inscricoes).values(linha)))).toBe('42501')
    const alteradas = await executar(equipeA, (tx) => tx.update(inscricoes).set({ situacao: 'ausente' }).returning())
    expect(alteradas).toEqual([])
  })

  it('o dono de B e quem está nos dois espaços só alcançam o espaço ativo, inclusive em UPDATE', async () => {
    expect(await obterEvento(executar, donoB, DEMO_IDS.eventoEspacoA)).toMatchObject({ ok: false, status: 404 })
    expect(await obterEvento(executar, membroAmbosAtivoA, DEMO_IDS.eventoEspacoB)).toMatchObject({ ok: false, status: 404 })
    expect(await obterEvento(executar, membroAmbosAtivoA, DEMO_IDS.eventoEspacoA)).toMatchObject({ ok: true })
    expect(await confirmarInscricao(executar, donoB, DEMO_IDS.inscricaoA2)).toMatchObject({ ok: false, status: 404 })
    for (const contexto of [donoB, membroAmbosAtivoA]) {
      const alvo = contexto === donoB ? DEMO_IDS.inscricaoA1 : DEMO_IDS.inscricaoB1
      const alteradas = await executar(contexto, (tx) =>
        tx.update(inscricoes).set({ situacao: 'ausente' }).where(eq(inscricoes.id, alvo)).returning(),
      )
      expect(alteradas).toEqual([])
    }
    // Evento, pessoa e espaço da inscrição não mudam depois de gravados.
    for (const coluna of ['evento_id', 'pessoa_id', 'espaco_id']) {
      const codigo = await codigoDoErro(() =>
        executar(donoA, (tx) => tx.execute(sql`update public.inscricoes set ${sql.identifier(coluna)} = ${sql.identifier(coluna)}`)),
      )
      expect(codigo, coluna).toBe('42501')
    }
  })

  it('a prévia, a exportação e a exclusão do titular incluem as inscrições e preservam as dos outros', async () => {
    // Sem taxa: a cobrança em aberto impediria a exclusão (coberto em taxa-evento.test.ts).
    const evento = await novoEvento({ ofertaTaxaId: null })
    const inscricao = await novaInscricao(evento.id, DEMO_IDS.bentoA)
    await novaInscricao(evento.id, DEMO_IDS.anaA)
    const previa = await executar(donoA, (tx) => previaTitular(tx, donoA, DEMO_IDS.bentoA))
    expect(previa.contagens.inscricoes).toBe(2)
    const exportado = await executar(donoA, (tx) => exportarTitular(tx, donoA, DEMO_IDS.bentoA, ['nucleo']))
    expect(exportado.blocos.eventos!.inscricoes).toHaveLength(2)
    expect(exportado.blocos.eventos!.inscricoes).toContainEqual(
      expect.objectContaining({ id: inscricao.id, eventoNome: 'Exame de faixa de dezembro', eventoData: '2026-12-12' }),
    )
    await executar(donoA, (tx) => apagarTitular(tx, donoA, DEMO_IDS.bentoA, previa.nome))
    expect(await banco.db.select().from(inscricoes).where(eq(inscricoes.pessoaId, DEMO_IDS.bentoA))).toEqual([])
    expect(await banco.db.select().from(inscricoes).where(eq(inscricoes.pessoaId, DEMO_IDS.anaA))).toHaveLength(2)
    expect(JSON.stringify(await banco.db.select().from(eventos))).not.toContain(inscricao.id)
  })

  it('a ficha conta a inscrição pelo nome do evento', async () => {
    const evento = await novoEvento({ nome: 'Exame da ficha' })
    await novaInscricao(evento.id, DEMO_IDS.filhoA2)
    const ficha = await executar(donoA, (tx) =>
      montarFicha({
        tx,
        contexto: donoA,
        espaco: { id: donoA.espacoId, blocosLigados: ['nucleo', 'pessoas'] },
        pessoaId: DEMO_IDS.filhoA2,
        agora: AGORA,
        encaixes: [],
      }),
    )
    expect(ficha!.linhaDoTempo.map((item) => item.frase)).toContain('Inscrição em Exame da ficha')
  })
})

describe('eventos: rotas (EVT.1)', () => {
  function appPara(contexto: ContextoSessao, falhar = false) {
    const app = new Hono<{ Variables: { contexto: ContextoSessao; espacoAtivo: { id: string; pacoteId: string } } }>()
    app.use('*', async (c, next) => {
      c.set('contexto', contexto)
      c.set('espacoAtivo', { id: contexto.espacoId, pacoteId: 'artes-marciais' })
      await next()
    })
    const dependencias = {
      agora: () => AGORA,
      executarTransacao: <T,>(_env: unknown, ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
        falhar ? Promise.reject(new Error('falha com Lucas Exemplo')) : executar(ctx, fn),
    }
    app.route('/api/eventos', criarRotasEventos(dependencias))
    app.route('/api/demo/eventos', criarRotasDemoEventos(dependencias))
    return (caminho: string, corpo?: unknown) =>
      app.request(caminho, {
        method: corpo === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
      })
  }

  it('a rota de demonstração cria o evento com taxa e termo e inscreve a pessoa; a confirmação diz o que falta', async () => {
    const pedir = appPara(donoA)
    const criada = await pedir('/api/demo/eventos', { pessoaId: DEMO_IDS.filhoA1 })
    expect(criada.status).toBe(201)
    const { evento, inscricao } = (await criada.json()) as { evento: EventoEspacoDto; inscricao: InscricaoDto }
    expect(evento).toMatchObject({ tipo: 'exame_faixa', data: '2026-12-20', prazoInscricao: '2026-12-10', termoExigidoId: DEMO_IDS.termoViagemA })
    expect(evento.ofertaTaxaId).toBeTruthy()
    expect(inscricao).toMatchObject({ eventoId: evento.id, pessoaId: DEMO_IDS.filhoA1, situacao: 'inscrito' })
    const confirmacao = await pedir(`/api/eventos/inscricoes/${inscricao.id}/confirmar`, {})
    expect(confirmacao.status).toBe(409)
    expect(await confirmacao.json()).toMatchObject({ error: { details: { pendencias: ['autorizacao', 'pagamento'] } } })
  })

  it('dono cria, inscreve e consulta; equipe só consulta e recebe 403 no resto', async () => {
    const dono = appPara(donoA)
    const criado = await dono('/api/eventos', EXAME)
    expect(criado.status).toBe(201)
    expect(criado.headers.get('Cache-Control')).toBe('no-store')
    const { id } = (await criado.json()) as EventoEspacoDto
    expect((await dono(`/api/eventos/${id}/inscricoes`, { pessoaId: DEMO_IDS.filhoA1 })).status).toBe(201)
    expect((await dono('/api/eventos', { ...EXAME, nome: '' })).status).toBe(400)
    expect((await dono('/api/eventos/nao-e-id')).status).toBe(404)

    const equipe = appPara(equipeA)
    const consulta = await equipe(`/api/eventos/${id}`)
    expect(consulta.status).toBe(200)
    expect(await consulta.text()).not.toContain('ofertaTaxaId')
    expect((await equipe('/api/eventos')).status).toBe(200)
    expect((await equipe('/api/eventos/opcoes')).status).toBe(403)
    expect((await dono('/api/eventos/opcoes')).status).toBe(200)
    expect((await dono(`/api/eventos/${id}/convidar`, {})).status).toBe(409)
    for (const [caminho, corpo] of [
      ['/api/eventos', EXAME],
      [`/api/eventos/${id}/convidar`, {}],
      [`/api/eventos/${id}/inscricoes`, { pessoaId: DEMO_IDS.filhoA2 }],
      [`/api/eventos/inscricoes/${DEMO_IDS.inscricaoA2}/confirmar`, {}],
      [`/api/eventos/inscricoes/${DEMO_IDS.inscricaoA2}/cancelar`, {}],
      [`/api/eventos/inscricoes/${DEMO_IDS.inscricaoA2}/isentar`, {}],
      ['/api/demo/eventos', { pessoaId: DEMO_IDS.filhoA2 }],
    ] as const) {
      expect((await equipe(caminho, corpo)).status, caminho).toBe(403)
    }
  })

  it('erro inesperado vira 500 sem dado pessoal no log nem na resposta', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const resposta = await appPara(donoA, true)(`/api/eventos/${DEMO_IDS.eventoEspacoA}`)
    expect(resposta.status).toBe(500)
    expect(await resposta.text()).not.toContain('Lucas')
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain('Lucas')
    log.mockRestore()
  })

  it('a demonstração não existe em produção', async () => {
    const pedido = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
    const app = criarApp({})
    expect((await app.request('/api/demo/eventos', pedido, { AMBIENTE: 'producao' })).status).toBe(404)
    expect((await app.request('/api/demo/eventos', pedido, { AMBIENTE: 'teste' })).status).toBe(401)
  })
})
