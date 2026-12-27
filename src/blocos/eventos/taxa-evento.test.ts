import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { InscricaoCanceladaDto, InscricaoDto } from '../../lib/eventos.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  cancelarCobranca,
  cobrancaItens,
  cobrancas,
  conferirPendenciaProvedor,
  criarOferta,
  desfazerRecebimento,
  ID_ENCAIXE_PENDENCIAS_PROVEDOR,
  ofertas,
  recebimentos,
  registrarAcordo,
  registrarRecebimento,
} from '../dinheiro/index.ts'
import { aceites, criarTermo } from '../documentos/index.ts'
import { processarAvisoPagamentoPadrao } from '../integracoes/index.ts'
import { eventos } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import {
  cancelarInscricao,
  confirmarInscricao,
  criarEvento,
  inscrever,
  inscricoes,
  OUVINTE_COBRANCA_EVENTOS,
  type EntradaCriarEvento,
} from './index.ts'

const { donoA, equipeA, donoB, membroAmbosAtivoA } = CENARIO_DEMO
const AGORA = new Date('2026-11-20T15:00:00.000Z')
const opcoes = { agora: AGORA, ouvinte: OUVINTE_COBRANCA_EVENTOS }
const AVISO = 'Taxa paga: decidir devolução'

let banco: BancoTeste
let taxaId: string
let termo: { id: string; versaoId: string }

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}
function executarSistema<T>(espacoId: string, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))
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

const novoEvento = async (mudancas: Partial<EntradaCriarEvento> = {}) =>
  dadosDe(
    await criarEvento(
      executar,
      donoA,
      { tipo: 'exame_faixa', nome: 'Exame', localId: DEMO_IDS.localA, data: '2026-12-12', prazoInscricao: '2026-12-05', ofertaTaxaId: taxaId, ...mudancas },
      AGORA,
    ),
  )
const pedir = (eventoId: string, pessoaId: string = DEMO_IDS.anaA, situacao: 'inscrito' | 'convidado' = 'inscrito') =>
  inscrever(executar, donoA, eventoId, { pessoaId, situacao }, AGORA)
const novaInscricao = async (mudancas: Partial<EntradaCriarEvento> = {}, pessoaId?: string): Promise<InscricaoDto> =>
  dadosDe(await pedir((await novoEvento(mudancas)).id, pessoaId))
const cancelar = (id: string, contexto = donoA) => cancelarInscricao(executar, contexto, id, AGORA)
const aceitar = (pessoaId: string = DEMO_IDS.anaA, responsavelId: string = DEMO_IDS.carlaA) =>
  banco.db
    .insert(aceites)
    .values({ espacoId: donoA.espacoId, termoVersaoId: termo.versaoId, aceitoPor: responsavelId, emNomeDe: pessoaId, canal: 'link' })
const semAceite = () => banco.db.delete(aceites).where(eq(aceites.termoVersaoId, termo.versaoId))

const situacaoDe = async (id: string) =>
  (await banco.db.select({ situacao: inscricoes.situacao }).from(inscricoes).where(eq(inscricoes.id, id)))[0]?.situacao
const taxasDe = (inscricaoId: string) =>
  banco.db
    .select({
      id: cobrancas.id,
      situacao: cobrancas.situacao,
      pendencia: cobrancas.pendenciaProvedor,
      pagadorId: cobrancas.pagadorId,
      vencimento: cobrancas.vencimento,
      total: cobrancas.valorTotalCentavos,
      descricao: cobrancaItens.descricao,
      tipo: cobrancaItens.tipo,
      referenciaTipo: cobrancaItens.referenciaTipo,
    })
    .from(cobrancaItens)
    .innerJoin(cobrancas, eq(cobrancas.id, cobrancaItens.cobrancaId))
    .where(eq(cobrancaItens.referenciaId, inscricaoId))
    .orderBy(cobrancas.id)
const taxaDe = async (inscricaoId: string) => {
  const taxas = await taxasDe(inscricaoId)
  expect(taxas).toHaveLength(1)
  return taxas[0]!
}
const pagar = async (cobrancaId: string, valorCentavos = 9_000) =>
  dadosDe(await registrarRecebimento(executar, donoA, cobrancaId, { valorCentavos, forma: 'dinheiro' }, opcoes))
// Só dá para desfazer no dia do registro, carimbado pelo relógio do banco: o pedido usa esse mesmo momento.
const desfazer = async (cobrancaId: string, recebimentoId: string) => {
  const [linha] = await banco.db.select({ criadoEm: recebimentos.criadoEm }).from(recebimentos).where(eq(recebimentos.id, recebimentoId))
  return desfazerRecebimento(executar, donoA, cobrancaId, recebimentoId, { ...opcoes, agora: linha!.criadoEm })
}
const tiposNoHistorico = async (inscricaoId: string) =>
  (await banco.db.select({ tipo: eventos.tipo }).from(eventos).where(eq(eventos.alvoId, inscricaoId)).orderBy(eventos.ocorridoEm, eventos.id)).map(
    (item) => item.tipo,
  )

// Baixa automática sem HTTP: o mesmo processamento da origem do provedor falso, como app_sistema.
let sequencia = 0
async function avisar(cobrancaId: string, estado: 'recebida' | 'estornada' = 'recebida', valor = 9_000) {
  const idExterno = `falso_din18_${cobrancaId}`
  await banco.db.update(cobrancas).set({ idExterno }).where(eq(cobrancas.id, cobrancaId))
  sequencia += 1
  await executarSistema(donoA.espacoId, (tx) =>
    Promise.resolve(
      processarAvisoPagamentoPadrao({
        webhook: { tx, espacoId: donoA.espacoId, agora: AGORA } as Parameters<typeof processarAvisoPagamentoPadrao>[0]['webhook'],
        traduzido: {
          espacoId: donoA.espacoId,
          idEventoExterno: `evt_${sequencia}`,
          idExterno,
          idPagamentoExterno: `pag_${sequencia}`,
          estado,
          valorRecebidoCentavos: valor,
          taxaCentavos: 0,
          data: AGORA,
          forma: 'pix',
        } as Parameters<typeof processarAvisoPagamentoPadrao>[0]['traduzido'],
      }),
    ),
  )
}

describe('taxa do evento: cobrar na inscrição (DIN.18)', () => {
  it('CA1: inscrever a Ana cria uma cobrança avulsa de R$ 90,00 ligada à inscrição', async () => {
    const inscricao = await novaInscricao()
    expect(inscricao.situacao).toBe('inscrito')
    expect(await taxaDe(inscricao.id)).toMatchObject({
      situacao: 'aberta',
      pendencia: null,
      pagadorId: DEMO_IDS.carlaA,
      vencimento: '2026-12-05',
      total: 9_000,
      descricao: 'Taxa de exame: Ana',
      tipo: 'avulsa',
      referenciaTipo: 'inscricao_evento',
    })
    // O histórico do dinheiro não aponta para a inscrição nem leva o nome.
    const doDinheiro = await banco.db.select().from(eventos).where(eq(eventos.alvoId, (await taxaDe(inscricao.id)).id))
    expect(JSON.stringify(doDinheiro)).not.toContain(inscricao.id)
    expect(JSON.stringify(doDinheiro)).not.toContain('Ana')
  })

  it('repetir o pedido não cria a segunda cobrança; convite não cobra e só cobra ao virar inscrição', async () => {
    const evento = await novoEvento()
    const convite = dadosDe(await pedir(evento.id, DEMO_IDS.anaA, 'convidado'))
    expect(await taxasDe(convite.id)).toEqual([])
    expect(dadosDe(await pedir(evento.id))).toMatchObject({ id: convite.id, situacao: 'inscrito' })
    expect(await pedir(evento.id)).toMatchObject({ ok: false, status: 409 })
    expect(await pedir(evento.id, DEMO_IDS.anaA, 'convidado')).toMatchObject({ ok: false, status: 409 })
    await taxaDe(convite.id)
  })

  it('dois pedidos juntos deixam uma inscrição e uma cobrança', async () => {
    const evento = await novoEvento()
    const resultados = await Promise.all([pedir(evento.id), pedir(evento.id)])
    expect(resultados.filter((item) => item.ok)).toHaveLength(1)
    const [linha] = await banco.db.select().from(inscricoes).where(eq(inscricoes.eventoId, evento.id))
    await taxaDe(linha!.id)
  })

  it('evento sem prazo vence no dia do evento, e evento sem taxa não cobra', async () => {
    expect((await taxaDe((await novaInscricao({ prazoInscricao: undefined })).id)).vencimento).toBe('2026-12-12')
    expect(await taxasDe((await novaInscricao({ ofertaTaxaId: null })).id)).toEqual([])
  })

  it('sem responsável, sem preço ou com oferta inativa nada fica gravado, nem o convite muda', async () => {
    const evento = await novoEvento()
    const convite = dadosDe(await pedir(evento.id, DEMO_IDS.pessoaA2, 'convidado'))
    expect(await pedir(evento.id, DEMO_IDS.pessoaA2)).toMatchObject({ ok: false, status: 400, message: 'Marque um responsável financeiro' })
    expect(await situacaoDe(convite.id)).toBe('convidado')
    expect(await tiposNoHistorico(convite.id)).toEqual(['eventos.convite_registrado'])

    const outra = dadosDe(
      await criarOferta(executar, donoA, { nome: 'Taxa futura', tipo: 'avulsa', valorCentavos: 9_000, valeDesde: '2027-03-01' }, { agora: AGORA }),
    )
    const semPreco = await novoEvento({ ofertaTaxaId: outra.id })
    expect(await pedir(semPreco.id)).toMatchObject({ ok: false, status: 400 })
    await banco.db.update(ofertas).set({ ativa: false }).where(eq(ofertas.id, outra.id))
    expect(await pedir(semPreco.id)).toMatchObject({ ok: false })
    expect(await banco.db.select().from(inscricoes).where(eq(inscricoes.eventoId, semPreco.id))).toEqual([])
  })

  it('maior de idade sem responsável paga a própria taxa; o nome longo cabe na descrição', async () => {
    const [adulto] = await banco.db
      .insert(pessoas)
      .values({ espacoId: donoA.espacoId, nome: 'Joaquim Exemplo', dataNascimento: '1990-05-10' })
      .returning()
    const oferta = dadosDe(
      await criarOferta(executar, donoA, { nome: 'T'.repeat(118), tipo: 'avulsa', valorCentavos: 9_000, valeDesde: '2026-11-01' }, { agora: AGORA }),
    )
    const taxa = await taxaDe((await novaInscricao({ ofertaTaxaId: oferta.id }, adulto!.id)).id)
    expect(taxa.pagadorId).toBe(adulto!.id)
    expect(taxa.descricao).toHaveLength(120)
    expect(taxa.descricao.endsWith(': Joaquim')).toBe(true)
  })
})

describe('taxa do evento: pagar confirma (DIN.18)', () => {
  it('CA2: baixa manual com o termo aceito confirma; pagamento parcial ainda não', async () => {
    await aceitar()
    const { id } = await novaInscricao({ termoExigidoId: termo.id })
    const taxa = await taxaDe(id)
    await pagar(taxa.id, 4_000)
    expect(await situacaoDe(id)).toBe('inscrito')
    await pagar(taxa.id, 5_000)
    expect(await situacaoDe(id)).toBe('confirmado')
    expect(await tiposNoHistorico(id)).toEqual(['eventos.inscricao_feita', 'eventos.inscricao_confirmada'])
    await semAceite()
  })

  it('CA2: paga sem o termo, o recebimento vale e a inscrição espera; depois do aceite o dono confirma', async () => {
    const { id } = await novaInscricao({ termoExigidoId: termo.id })
    const taxa = await taxaDe(id)
    expect((await pagar(taxa.id)).cobranca.situacao).toBe('paga')
    expect(await situacaoDe(id)).toBe('inscrito')
    expect(await confirmarInscricao(executar, donoA, id)).toMatchObject({ ok: false, details: { pendencias: ['autorizacao'] } })
    await aceitar()
    expect(await situacaoDe(id)).toBe('inscrito')
    expect(await confirmarInscricao(executar, donoA, id)).toMatchObject({ ok: true, dados: { situacao: 'confirmado' } })
    await semAceite()
  })

  it('CA2: a baixa automática, como app_sistema, confirma com termo e só registra o pagamento sem ele', async () => {
    const semTermo = await novaInscricao({ termoExigidoId: termo.id })
    await avisar((await taxaDe(semTermo.id)).id)
    expect(await taxaDe(semTermo.id)).toMatchObject({ situacao: 'paga', pendencia: null })
    expect(await situacaoDe(semTermo.id)).toBe('inscrito')

    await aceitar()
    const comTermo = await novaInscricao({ termoExigidoId: termo.id })
    await avisar((await taxaDe(comTermo.id)).id)
    expect(await situacaoDe(comTermo.id)).toBe('confirmado')
    const [confirmacao] = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.alvoId, comTermo.id), eq(eventos.tipo, 'eventos.inscricao_confirmada')))
    expect(confirmacao).toMatchObject({ pessoaId: DEMO_IDS.anaA, dados: { eventoId: comTermo.eventoId } })
    await semAceite()
  })

  it('desconto que quita também confirma, e a taxa não pode ser parcelada', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    expect(
      await registrarAcordo(executar, donoA, taxa.id, { tipo: 'parcelamento', vencimentos: ['2026-12-05', '2027-01-05'] }, opcoes),
    ).toMatchObject({ ok: false, status: 409, message: expect.stringContaining('não pode ser parcelada') })
    expect((await taxaDe(id)).situacao).toBe('aberta')
    await pagar(taxa.id, 5_000)
    dadosDe(await registrarAcordo(executar, donoA, taxa.id, { tipo: 'desconto', valorCentavos: 4_000, motivo: 'outro' }, opcoes))
    expect(await situacaoDe(id)).toBe('confirmado')
  })

  it('desfazer o recebimento do dia volta a inscrição para inscrito', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    const { recebimento } = await pagar(taxa.id)
    expect(await situacaoDe(id)).toBe('confirmado')
    dadosDe(await desfazer(taxa.id, recebimento.id))
    expect(await situacaoDe(id)).toBe('inscrito')
    expect((await taxaDe(id)).situacao).toBe('aberta')
    expect(await tiposNoHistorico(id)).toContain('eventos.confirmacao_desfeita')
  })

  it('cobrança cancelada por outro motivo deixa a inscrição sem confirmar; cancelar e inscrever de novo cobra outra vez', async () => {
    const { id, eventoId } = await novaInscricao()
    dadosDe(await cancelarCobranca(executar, donoA, (await taxaDe(id)).id, { motivo: 'erro_lancamento' }, { agora: AGORA }))
    expect(await confirmarInscricao(executar, donoA, id)).toMatchObject({ ok: false, details: { pendencias: ['pagamento'] } })
    expect(dadosDe(await cancelar(id)).avisoTaxa).toBeNull()
    dadosDe(await pedir(eventoId))
    expect((await taxasDe(id)).map((item) => item.situacao).sort()).toEqual(['aberta', 'cancelada'])
  })
})

describe('taxa do evento: cancelar a inscrição (DIN.18)', () => {
  it('CA3: antes do pagamento, a cobrança é cancelada junto, e reinscrever cria só uma nova', async () => {
    const { id, eventoId } = await novaInscricao()
    expect(dadosDe(await cancelar(id))).toMatchObject({ situacao: 'cancelado', avisoTaxa: null })
    expect(await taxaDe(id)).toMatchObject({ situacao: 'cancelada', pendencia: null })
    expect(await cancelar(id)).toMatchObject({ ok: false, status: 409, message: 'Esta inscrição já está cancelada.' })
    expect(await tiposNoHistorico(id)).toEqual(['eventos.inscricao_feita', 'eventos.inscricao_cancelada'])

    expect(dadosDe(await pedir(eventoId))).toMatchObject({ id, situacao: 'inscrito' })
    expect((await taxasDe(id)).map((item) => item.situacao).sort()).toEqual(['aberta', 'cancelada'])
  })

  it('CA4: já paga, a cobrança continua paga e o dono recebe o aviso; voltar aproveita o pagamento', async () => {
    const { id, eventoId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    expect(dadosDe(await cancelar(id))).toMatchObject({ situacao: 'cancelado', avisoTaxa: AVISO })
    expect(await taxaDe(id)).toMatchObject({ situacao: 'paga', pendencia: 'devolucao' })
    expect(await banco.db.select().from(recebimentos).where(eq(recebimentos.cobrancaId, taxa.id))).toMatchObject([{ desfeitoEm: null }])

    expect(dadosDe(await pedir(eventoId))).toMatchObject({ id, situacao: 'confirmado' })
    expect(await taxaDe(id)).toMatchObject({ id: taxa.id, situacao: 'paga', pendencia: null })
  })

  it('CA4: o dono encerra o aviso depois de decidir, sem mexer no pagamento', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    await pagar(taxa.id)
    dadosDe(await cancelar(id))
    expect(await conferirPendenciaProvedor(executar, donoA, taxa.id, { agora: AGORA })).toMatchObject({ ok: false, status: 400 })
    expect((await taxaDe(id)).pendencia).toBe('devolucao')
    dadosDe(await conferirPendenciaProvedor(executar, donoA, taxa.id, { agora: AGORA, desfecho: 'mantida' }))
    expect(await taxaDe(id)).toMatchObject({ situacao: 'paga', pendencia: null })
  })

  it('pagamento parcial também fica e avisa; desfazer o recebimento depois cancela a cobrança', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    const { recebimento } = await pagar(taxa.id, 3_000)
    expect(dadosDe(await cancelar(id)).avisoTaxa).toBe(AVISO)
    expect(await taxaDe(id)).toMatchObject({ situacao: 'paga', total: 3_000, pendencia: 'devolucao' })
    const desfeito = dadosDe(await desfazer(taxa.id, recebimento.id))
    expect(desfeito.cobranca.situacao).toBe('cancelada')
    expect(await taxaDe(id)).toMatchObject({ situacao: 'cancelada', pendencia: null })
    expect(await situacaoDe(id)).toBe('cancelado')
  })

  it('estorno do provedor não desconfirma sozinho; ao cancelar, o aviso de estorno continua e voltar cobra de novo', async () => {
    const { id, eventoId } = await novaInscricao()
    const taxa = await taxaDe(id)
    await avisar(taxa.id)
    await avisar(taxa.id, 'estornada')
    expect(await situacaoDe(id)).toBe('confirmado')
    expect(dadosDe(await cancelar(id)).avisoTaxa).toBeNull()
    expect((await taxaDe(id)).pendencia).toBe('estorno')
    expect(dadosDe(await pedir(eventoId)).situacao).toBe('inscrito')
    expect((await taxasDe(id)).map((item) => item.situacao).sort()).toEqual(['aberta', 'paga'])
  })

  it('pagamento que chega depois do cancelamento não confirma: vira pagamento divergente', async () => {
    const { id } = await novaInscricao()
    const taxa = await taxaDe(id)
    dadosDe(await cancelar(id))
    expect(await registrarRecebimento(executar, donoA, taxa.id, { valorCentavos: 9_000, forma: 'pix' }, opcoes)).toMatchObject({ ok: false, status: 409 })
    await avisar(taxa.id)
    expect(await taxaDe(id)).toMatchObject({ situacao: 'cancelada', pendencia: 'pagamento_divergente' })
    expect(await situacaoDe(id)).toBe('cancelado')
  })

  it('pagar e cancelar juntos terminam coerentes, em qualquer ordem', async () => {
    for (const cancelarPrimeiro of [true, false]) {
      const { id } = await novaInscricao()
      const taxa = await taxaDe(id)
      const pagamento = () => registrarRecebimento(executar, donoA, taxa.id, { valorCentavos: 9_000, forma: 'pix' }, opcoes)
      const cancelamento = () => cancelar(id)
      await Promise.all<unknown>(cancelarPrimeiro ? [cancelamento(), pagamento()] : [pagamento(), cancelamento()])
      expect(await situacaoDe(id)).toBe('cancelado')
      const { situacao, pendencia } = await taxaDe(id)
      expect([situacao, pendencia]).toEqual(cancelarPrimeiro ? ['cancelada', null] : ['paga', 'devolucao'])
    }
  })

  it('cancela depois do prazo, mas não depois da presença registrada', async () => {
    const { id } = await novaInscricao()
    expect(await cancelarInscricao(executar, donoA, id, new Date('2026-12-08T15:00:00.000Z'))).toMatchObject({ ok: true })
    for (const situacao of ['compareceu', 'ausente'] as const) {
      const outra = await novaInscricao()
      await banco.db.update(inscricoes).set({ situacao }).where(eq(inscricoes.id, outra.id))
      expect(await cancelar(outra.id)).toMatchObject({ ok: false, status: 409 })
      expect((await taxaDe(outra.id)).situacao).toBe('aberta')
    }
  })
})

describe('taxa do evento: papéis, espaços e titular (DIN.18)', () => {
  it('equipe não cancela, outro espaço não encontra e app_sistema só confirma', async () => {
    const { id } = await novaInscricao()
    expect(await cancelar(id, equipeA)).toMatchObject({ ok: false, status: 403 })
    expect(await cancelar(id, donoB)).toMatchObject({ ok: false, status: 404 })
    expect(await cancelar(DEMO_IDS.inscricaoB1, membroAmbosAtivoA)).toMatchObject({ ok: false, status: 404 })
    const taxa = await taxaDe(id)
    expect(await executar(equipeA, (tx) => tx.select().from(cobrancas).where(eq(cobrancas.id, taxa.id)))).toEqual([])

    const codigo = async (consulta: ReturnType<typeof sql>, espacoId = donoA.espacoId) => {
      try {
        const { rows } = await executarSistema(espacoId, (tx) => tx.execute(consulta))
        return rows.length
      } catch (erro) {
        return extrairCodigoErroBanco(erro)
      }
    }
    expect(await codigo(sql`select id from public.inscricoes where id = ${id}::uuid`)).toBe(1)
    expect(await codigo(sql`select id from public.inscricoes where id = ${id}::uuid`, donoB.espacoId)).toBe(0)
    expect(await codigo(sql`select campos_extras from public.inscricoes`)).toBe('42501')
    expect(await codigo(sql`update public.inscricoes set resultado = 'x'`)).toBe('42501')
    expect(await codigo(sql`delete from public.inscricoes`)).toBe('42501')
    expect(await codigo(sql`update public.inscricoes set situacao = 'cancelado' where id = ${id}::uuid returning id`)).toBe('42501')
    // Sem pagamento, nem o sistema confirma: quem recusa é o gatilho.
    expect(await codigo(sql`update public.inscricoes set situacao = 'confirmado' where id = ${id}::uuid returning id`)).toBe('23514')
    expect(await codigo(sql`update public.inscricoes set situacao = 'confirmado' where id = ${id}::uuid returning id`, donoB.espacoId)).toBe(0)
  })

  it('app_sistema não confirma quem é só convidado, mesmo com a taxa paga, e só alcança as colunas de que precisa', async () => {
    const { id, eventoId } = await novaInscricao()
    await pagar((await taxaDe(id)).id)
    dadosDe(await cancelar(id))
    dadosDe(await pedir(eventoId, DEMO_IDS.anaA, 'convidado'))
    expect((await taxaDe(id)).situacao).toBe('paga')
    // O gatilho aceitaria: quem barra é a política, que só alcança "inscrito".
    const { rows } = await executarSistema(donoA.espacoId, (tx) =>
      tx.execute(sql`update public.inscricoes set situacao = 'confirmado' where id = ${id}::uuid returning id`),
    )
    expect(rows).toEqual([])
    expect(await situacaoDe(id)).toBe('convidado')

    const colunas = await banco.db.execute<{ coluna: string; le: boolean; altera: boolean; insere: boolean }>(sql`
      select attname::text as coluna,
        has_column_privilege('app_sistema', attrelid, attnum, 'SELECT') as le,
        has_column_privilege('app_sistema', attrelid, attnum, 'UPDATE') as altera,
        has_column_privilege('app_sistema', attrelid, attnum, 'INSERT') as insere
      from pg_attribute
      where attrelid = 'public.inscricoes'::regclass and attnum > 0 and not attisdropped
      order by attname
    `)
    expect(colunas.rows.filter((linha) => linha.le).map((linha) => linha.coluna)).toEqual(['espaco_id', 'evento_id', 'id', 'pessoa_id', 'situacao'])
    expect(colunas.rows.filter((linha) => linha.altera).map((linha) => linha.coluna)).toEqual(['situacao'])
    expect(colunas.rows.filter((linha) => linha.insere)).toEqual([])
  })

  it('titular: taxa em aberto impede a exclusão mesmo com outro pagador; depois, a cobrança fica sem nome nem ligação', async () => {
    const { id } = await novaInscricao({}, DEMO_IDS.bentoA)
    const taxa = await taxaDe(id)
    const previa = await executar(donoA, (tx) => previaTitular(tx, donoA, DEMO_IDS.bentoA))
    expect(previa.impedimento).toBe('Primeiro resolva as cobranças em aberto')
    await pagar(taxa.id)
    dadosDe(await cancelar(id))

    const exportado = await executar(donoA, (tx) => exportarTitular(tx, donoA, DEMO_IDS.bentoA, ['nucleo']))
    expect(exportado.blocos.eventos!.inscricoes).toContainEqual(
      expect.objectContaining({ id, taxa: [{ situacao: 'paga', valorTotalCentavos: 9_000, vencimento: '2026-12-05' }] }),
    )
    // Com a taxa paga e a inscrição cancelada, a devolução precisa ser decidida antes (EVT.2).
    dadosDe(await conferirPendenciaProvedor(executar, donoA, taxa.id, { agora: AGORA, desfecho: 'mantida' }))
    await executar(donoA, (tx) => apagarTitular(tx, donoA, DEMO_IDS.bentoA, previa.nome))
    const [item] = await banco.db.select().from(cobrancaItens).where(eq(cobrancaItens.cobrancaId, taxa.id))
    expect(item).toMatchObject({ descricao: 'Dados removidos a pedido do titular', referenciaTipo: null, referenciaId: null, valorCentavos: 9_000 })
    expect((await banco.db.select().from(cobrancas).where(eq(cobrancas.id, taxa.id)))[0]).toMatchObject({ situacao: 'paga', pagadorId: DEMO_IDS.carlaA })
    expect(JSON.stringify(await banco.db.select().from(eventos))).not.toContain(id)
  })
})

describe('taxa do evento: pelo app (DIN.18)', () => {
  it('rotas reais: baixa manual, provedor falso, cancelamento e o aviso no Hoje, só para o dono', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    // Limpa os avisos dos casos anteriores para o cartão mostrar só o deste.
    await banco.db
      .update(cobrancas)
      .set({ pendenciaProvedor: null, pendenciaProvedorEm: null })
      .where(inArray(cobrancas.pendenciaProvedor, ['estorno', 'pagamento_divergente', 'devolucao']))
    const codigos = new Map<string, string>()
    const pendencias: Promise<unknown>[] = []
    const env: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: 'a'.repeat(40),
      RESEND_API_KEY: ['re', 'din18', 'sintetico'].join('_'),
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      WEBHOOK_TESTE_SEGREDO: ['segredo', 'webhook', 'din18'].join('-'),
      LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    }
    const app = criarApp({
      agora: () => AGORA,
      fetchEmail: async (_url: string, init?: RequestInit) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
        if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
        return new Response(JSON.stringify({ id: 'email_din18' }), { status: 200 })
      },
      executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, contexto, fn) => executar(contexto, fn),
      executarTransacaoSistema: (_env, espacoId, fn) => executarSistema(espacoId, fn),
      processarTarefaAgora: (_env, alvo, opcoesTarefa) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoesTarefa),
      agendarSegundoPlano: (promessa) => { pendencias.push(promessa) },
    })
    const drenar = async () => { while (pendencias.length > 0) await Promise.all(pendencias.splice(0)) }
    const chamar = (cookie: string | null, caminho: string, corpo?: unknown) =>
      app.fetch(
        new Request(`http://localhost${caminho}`, {
          method: corpo === undefined ? 'GET' : 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.92', ...(cookie ? { Cookie: cookie } : {}) },
          ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
        }),
        env,
      )
    const entrar = async (email: string) => {
      expect((await chamar(null, '/api/auth/pedir-codigo', { email })).status).toBe(200)
      await drenar()
      const resposta = await chamar(null, '/api/auth/verificar-codigo', { email, codigo: codigos.get(email) })
      expect(resposta.status).toBe(200)
      return concluirSegundoFatorSeNecessarioHttp({ app, env, banco, email, respostaVerificarCodigo: resposta, ip: '198.51.100.92' })
    }
    const dono = await entrar(DEMO_EMAILS.donoA)
    const equipe = await entrar(DEMO_EMAILS.equipeA)
    const operador = await entrar(DEMO_EMAILS.membroAmbos)
    const inscreverPelaRota = async () => {
      const resposta = await chamar(dono, `/api/eventos/${(await novoEvento()).id}/inscricoes`, { pessoaId: DEMO_IDS.anaA })
      expect(resposta.status).toBe(201)
      return ((await resposta.json()) as InscricaoDto).id
    }

    // Baixa manual pela rota: o ouvinte ligado em app.ts confirma.
    const manual = await inscreverPelaRota()
    const taxaManual = await taxaDe(manual)
    const recebido = await chamar(dono, `/api/cobrancas/${taxaManual.id}/recebimentos`, { valorCentavos: 9_000, forma: 'dinheiro' })
    expect(recebido.status).toBe(201)
    expect(await situacaoDe(manual)).toBe('confirmado')

    // Provedor falso: rota de teste, webhook assinado, tarefa e baixa como app_sistema.
    const automatica = await inscreverPelaRota()
    const taxaAutomatica = await taxaDe(automatica)
    const idExterno = 'falso_cob_din18_app'
    await banco.db.update(cobrancas).set({ idExterno, estadoProvedor: 'criada' }).where(eq(cobrancas.id, taxaAutomatica.id))
    const paga = await chamar(operador, `/api/rahz/teste/pagar/${idExterno}`, {
      espacoId: donoA.espacoId,
      valorRecebidoCentavos: 9_000,
      taxaCentavos: 199,
      forma: 'pix',
      estado: 'recebida',
      data: AGORA.toISOString(),
    })
    expect(paga.status).toBe(200)
    await drenar()
    expect((await taxaDe(automatica)).situacao).toBe('paga')
    expect(await situacaoDe(automatica)).toBe('confirmado')

    // Cancelar: equipe 403; dono recebe o aviso na resposta e no Hoje.
    expect((await chamar(equipe, `/api/eventos/inscricoes/${automatica}/cancelar`, {})).status).toBe(403)
    const cancelada = await chamar(dono, `/api/eventos/inscricoes/${automatica}/cancelar`, {})
    expect(cancelada.status).toBe(200)
    expect((await cancelada.json()) as InscricaoCanceladaDto).toMatchObject({ situacao: 'cancelado', avisoTaxa: AVISO })
    type Hoje = { cartoes: { id: string; titulo: string; conteudo: { mensagem?: string; itens?: { titulo: string; detalhe: string }[] }; acao?: { rotulo: string; destino: string } }[] }
    const cartao = async (cookie: string) => {
      const resposta = await chamar(cookie, '/api/hoje')
      expect(resposta.status).toBe(200)
      return ((await resposta.json()) as Hoje).cartoes.find((item) => item.id === ID_ENCAIXE_PENDENCIAS_PROVEDOR)
    }
    expect(await cartao(dono)).toMatchObject({
      titulo: AVISO,
      conteudo: { mensagem: expect.stringContaining('Taxa de exame: Ana · R$ 90,00') },
      acao: { rotulo: 'Ver eventos', destino: '/eventos' },
    })
    expect(await cartao(equipe)).toBeUndefined()

    // Duas devoluções viram lista, cada uma dizendo de quem é.
    expect((await chamar(dono, `/api/eventos/inscricoes/${manual}/cancelar`, {})).status).toBe(200)
    expect(await cartao(dono)).toMatchObject({
      titulo: 'Taxas pagas: decidir devolução (2)',
      conteudo: { itens: [{ titulo: AVISO, detalhe: expect.stringContaining('Ana') }, { titulo: AVISO }] },
    })
    expect((await chamar(dono, `/api/cobrancas/${taxaManual.id}/conferir-pendencia`, { desfecho: 'devolvida' })).status).toBe(200)
    expect(await cartao(dono)).toMatchObject({ titulo: AVISO })

    // Com desconto, o cartão continua dizendo de quem é a taxa, e não o nome do ajuste.
    const comDesconto = await inscreverPelaRota()
    const taxaComDesconto = await taxaDe(comDesconto)
    expect((await chamar(dono, `/api/cobrancas/${taxaAutomatica.id}/conferir-pendencia`, { desfecho: 'devolvida' })).status).toBe(200)
    expect((await chamar(dono, `/api/cobrancas/${taxaComDesconto.id}/recebimentos`, { valorCentavos: 5_000, forma: 'dinheiro' })).status).toBe(201)
    const desconto = await chamar(dono, `/api/cobrancas/${taxaComDesconto.id}/acordos`, { tipo: 'desconto', valorCentavos: 4_000, motivo: 'outro' })
    expect(desconto.status).toBe(201)
    expect(await situacaoDe(comDesconto)).toBe('confirmado')
    expect((await chamar(dono, `/api/eventos/inscricoes/${comDesconto}/cancelar`, {})).status).toBe(200)
    expect(await cartao(dono)).toMatchObject({
      titulo: AVISO,
      conteudo: { mensagem: expect.stringMatching(/^Taxa de exame: Ana · R\$ 50,00/) },
    })

    // Sem pagamento, a cobrança é cancelada junto.
    const semPagar = await inscreverPelaRota()
    expect(await (await chamar(dono, `/api/eventos/inscricoes/${semPagar}/cancelar`, {})).json()).toMatchObject({ avisoTaxa: null })
    expect((await taxaDe(semPagar)).situacao).toBe('cancelada')
    vi.restoreAllMocks()
  })
})
