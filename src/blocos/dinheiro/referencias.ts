import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import {
  calcularSituacaoCobranca,
  formatarDataIsoBr,
  LIMITE_DESCRICAO_COBRANCA_AVULSA,
  type DesfechoDevolucao,
  type MotivoCancelamentoCobranca,
  type PendenciaProvedorCobranca,
  type SituacaoCobranca,
  type TipoReferenciaItemCobranca,
} from '../../lib/dinheiro.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { idade, obter as obterPessoa, obterResponsavelFinanceiroNoBanco } from '../pessoas/index.ts'
import { descartarMensagensPreparadasPorOrigemNoBanco } from '../comunicacao/index.ts'
import { registrarEvento } from '../nucleo/index.ts'
import { MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO } from './assinaturas.ts'
import { cancelarCobranca, criarCobrancaAvulsaNoBanco, obterSugestaoOfertaAvulsa, TIPOS_EVENTO_COBRANCA } from './cobrancas.ts'
import { cobrancaItens, cobrancas, recebimentos } from './esquema.ts'
import { obterHojeNoEspaco, type ResultadoServicoDinheiro } from './servico.ts'

// O que outro bloco cobra por meio do dinheiro (DIN.18). Só identificadores: o dinheiro não conhece o bloco de origem.
export interface ReferenciaCobranca {
  tipo: TipoReferenciaItemCobranca
  id: string
}

// Quem depende do pagamento é avisado na mesma transação. O app liga o ouvinte, para o dinheiro não importar o outro bloco.
export interface OuvinteCobranca {
  aoPagar(tx: TransacaoNodePg, contexto: Pick<ContextoSessao, 'espacoId'>, cobrancaId: string): Promise<void>
  aoDesfazerRecebimento(tx: TransacaoNodePg, contexto: ContextoSessao, cobrancaId: string): Promise<void>
}

export interface CobrancaDaReferencia {
  id: string
  vencimento: string
  valorTotalCentavos: number
  situacao: SituacaoCobranca
  pendenciaProvedor: PendenciaProvedorCobranca | null
  motivoCancelamento: MotivoCancelamentoCobranca | null
  desfechoDevolucao: DesfechoDevolucao | null
}

type SituacaoDaTaxa = Pick<CobrancaDaReferencia, 'situacao' | 'pendenciaProvedor' | 'motivoCancelamento' | 'desfechoDevolucao'>

const MAIORIDADE = 18

// Vale para a referência: não foi cancelada nem teve o dinheiro devolvido (pelo provedor ou pelo dono).
const cobrancaVale = (item: SituacaoDaTaxa): boolean =>
  item.situacao !== 'cancelada' && item.pendenciaProvedor !== 'estorno' && item.desfechoDevolucao !== 'devolvida'

const cobrancaIsenta = (item: SituacaoDaTaxa): boolean => item.situacao === 'cancelada' && item.motivoCancelamento === 'isencao'

/**
 * Taxa em dia: paga, ou cancelada como "Isenção ou cortesia" sem outra em aberto. É a mesma regra do gatilho
 * privado.conferir_confirmacao_inscricao, que tem a palavra final; mudar uma exige mudar a outra.
 */
export function referenciaEmDia(lista: readonly SituacaoDaTaxa[]): boolean {
  return (
    lista.some((item) => item.situacao === 'paga' && cobrancaVale(item)) ||
    (lista.some(cobrancaIsenta) && !lista.some((item) => item.situacao === 'aberta' || item.situacao === 'parcial'))
  )
}

function consultarCobrancasDaReferencia(tx: TransacaoNodePg, espacoId: string, referencia: ReferenciaCobranca) {
  return tx
    .select({
      id: cobrancas.id,
      vencimento: cobrancas.vencimento,
      valorTotalCentavos: cobrancas.valorTotalCentavos,
      situacao: cobrancas.situacao,
      pendenciaProvedor: cobrancas.pendenciaProvedor,
      motivoCancelamento: cobrancas.motivoCancelamento,
      desfechoDevolucao: cobrancas.desfechoDevolucao,
      saldoDispensadoCentavos: cobrancas.saldoDispensadoCentavos,
      pagadorId: cobrancas.pagadorId,
    })
    .from(cobrancas)
    .innerJoin(cobrancaItens, and(eq(cobrancaItens.espacoId, cobrancas.espacoId), eq(cobrancaItens.cobrancaId, cobrancas.id)))
    .where(
      and(
        eq(cobrancas.espacoId, espacoId),
        eq(cobrancaItens.referenciaTipo, referencia.tipo),
        eq(cobrancaItens.referenciaId, referencia.id),
      ),
    )
    .orderBy(asc(cobrancas.id))
}

export async function listarCobrancasDaReferenciaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  referencia: ReferenciaCobranca,
): Promise<CobrancaDaReferencia[]> {
  return consultarCobrancasDaReferencia(tx, espacoId, referencia)
}

// Espera quem estiver recebendo, desfazendo ou cancelando a cobrança. Chame antes de travar a referência, na mesma ordem
// do recebimento. Só para quem pode atualizar cobranças: FOR UPDATE aplica a política de UPDATE.
export async function travarCobrancasDaReferenciaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  referencia: ReferenciaCobranca,
): Promise<void> {
  await consultarCobrancasDaReferencia(tx, espacoId, referencia).for('update', { of: cobrancas })
}

export interface ResumoTaxaReferencia {
  emDia: boolean
  // Em aberto e sem nenhum recebimento: ainda dá para isentar.
  podeIsentar: boolean
  // Cobrança com o aviso "Taxa paga: decidir devolução" em aberto.
  devolucao: { cobrancaId: string; recebidoCentavos: number } | null
  // Dinheiro que ficou: sem recebimento desfeito, estorno do provedor nem devolução registrada.
  recebidoCentavos: number
}

// Uma consulta para todas as referências (painel do evento). Referência sem cobrança fica fora do mapa.
export async function resumirTaxasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  tipo: TipoReferenciaItemCobranca,
  ids: readonly string[],
): Promise<Map<string, ResumoTaxaReferencia>> {
  if (ids.length === 0) return new Map()
  const linhas = await tx
    .select({
      referenciaId: cobrancaItens.referenciaId,
      id: cobrancas.id,
      situacao: cobrancas.situacao,
      pendenciaProvedor: cobrancas.pendenciaProvedor,
      motivoCancelamento: cobrancas.motivoCancelamento,
      desfechoDevolucao: cobrancas.desfechoDevolucao,
      recebidoCentavos: sql<number>`coalesce(sum(${recebimentos.valorCentavos}), 0)::int`,
    })
    .from(cobrancaItens)
    .innerJoin(cobrancas, and(eq(cobrancas.espacoId, cobrancaItens.espacoId), eq(cobrancas.id, cobrancaItens.cobrancaId)))
    .leftJoin(
      recebimentos,
      and(eq(recebimentos.espacoId, cobrancas.espacoId), eq(recebimentos.cobrancaId, cobrancas.id), isNull(recebimentos.desfeitoEm)),
    )
    .where(
      and(
        eq(cobrancaItens.espacoId, espacoId),
        eq(cobrancaItens.referenciaTipo, tipo),
        // Um parâmetro só: com um por ID, montar a consulta custaria mais CPU que o resto do pedido.
        sql`${cobrancaItens.referenciaId} = any(${`{${ids.join(',')}}`}::uuid[])`,
      ),
    )
    .groupBy(cobrancaItens.referenciaId, cobrancas.id)

  const porReferencia = new Map<string, typeof linhas>()
  for (const linha of linhas) {
    const lista = porReferencia.get(linha.referenciaId!)
    if (lista) lista.push(linha)
    else porReferencia.set(linha.referenciaId!, [linha])
  }
  return new Map(
    [...porReferencia].map(([id, lista]) => {
      const aDecidir = lista.find((item) => item.pendenciaProvedor === 'devolucao')
      return [
        id,
        {
          emDia: referenciaEmDia(lista),
          podeIsentar: lista.some((item) => item.situacao === 'aberta'),
          devolucao: aDecidir ? { cobrancaId: aDecidir.id, recebidoCentavos: aDecidir.recebidoCentavos } : null,
          recebidoCentavos: lista.filter(cobrancaVale).reduce((soma, item) => soma + item.recebidoCentavos, 0),
        },
      ]
    }),
  )
}

// Referências com o aviso "Taxa paga: decidir devolução" em aberto.
export async function listarReferenciasADecidirNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  tipo: TipoReferenciaItemCobranca,
): Promise<string[]> {
  const linhas = await tx
    .selectDistinct({ id: cobrancaItens.referenciaId })
    .from(cobrancas)
    .innerJoin(cobrancaItens, and(eq(cobrancaItens.espacoId, cobrancas.espacoId), eq(cobrancaItens.cobrancaId, cobrancas.id)))
    .where(
      and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.pendenciaProvedor, 'devolucao'), eq(cobrancaItens.referenciaTipo, tipo)),
    )
  return linhas.flatMap((linha) => (linha.id ? [linha.id] : []))
}

export async function listarReferenciasDaCobrancaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  cobrancaId: string,
  tipo: TipoReferenciaItemCobranca,
): Promise<string[]> {
  const linhas = await tx
    .select({ id: cobrancaItens.referenciaId })
    .from(cobrancaItens)
    .where(
      and(
        eq(cobrancaItens.espacoId, espacoId),
        eq(cobrancaItens.cobrancaId, cobrancaId),
        eq(cobrancaItens.referenciaTipo, tipo),
      ),
    )
  return linhas.flatMap((linha) => (linha.id ? [linha.id] : []))
}

const SEM_PAGADOR = {
  ok: false as const,
  status: 400 as const,
  code: 'VALIDATION_FAILED' as const,
  message: MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
  details: { pagadorId: [MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO] },
}

// Paga o responsável financeiro. Sem ele, só a própria pessoa, se a data de nascimento mostrar que é maior de idade.
async function resolverPagador(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoa: { id: string; dataNascimento: string | null },
  agora: Date,
): Promise<string | null> {
  const responsavelId = await obterResponsavelFinanceiroNoBanco(tx, contexto.espacoId, pessoa.id)
  if (responsavelId) return responsavelId
  const hoje = await obterHojeNoEspaco(tx, contexto.espacoId, agora.toISOString())
  return (idade(pessoa, hoje) ?? 0) >= MAIORIDADE ? pessoa.id : null
}

/**
 * Garante uma única cobrança valendo para a referência. Se já houver uma (aberta, parcial ou paga, sem estorno nem
 * devolução), ela é aproveitada: a decisão sobre a devolução é zerada e o restante dispensado volta a valer. Quem é
 * isento continua isento. Em caso de recusa, quem chama desfaz a transação.
 */
export async function cobrarReferenciaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  entrada: { referencia: ReferenciaCobranca; ofertaId: string; pessoaId: string; vencimento: string },
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<{ cobrancaId: string; paga: boolean }>> {
  const agora = opcoes.agora ?? new Date()
  const naTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)

  // Trava como o recebimento: um pagamento ao mesmo tempo ou já aparece aqui, ou espera e encontra a referência valendo.
  const existentes = await consultarCobrancasDaReferencia(tx, contexto.espacoId, entrada.referencia).for('update', { of: cobrancas })
  const valendo = existentes.find(cobrancaVale)
  if (valendo) {
    if (valendo.pendenciaProvedor === 'devolucao' || valendo.desfechoDevolucao !== null) {
      await definirDevolucao(tx, contexto.espacoId, [valendo.id], null)
    }
    if (!valendo.saldoDispensadoCentavos) {
      return { ok: true, dados: { cobrancaId: valendo.id, paga: valendo.situacao === 'paga' } }
    }
    // O pagador pode ter sido apagado a pedido dele, e o restante volta a ser devido por alguém.
    let { pagadorId } = valendo
    if (!pagadorId) {
      const pessoa = await obterPessoa(naTransacao, contexto, entrada.pessoaId)
      if (!pessoa.ok) return { ok: false, status: 404, code: 'NOT_FOUND', message: pessoa.message }
      pagadorId = await resolverPagador(tx, contexto, pessoa.dados, agora)
      if (!pagadorId) return SEM_PAGADOR
    }
    const situacao = await retomarSaldo(tx, contexto, { ...valendo, pagadorId })
    return { ok: true, dados: { cobrancaId: valendo.id, paga: situacao === 'paga' } }
  }
  const isenta = existentes.find(cobrancaIsenta)
  if (isenta) return { ok: true, dados: { cobrancaId: isenta.id, paga: true } }

  const pessoa = await obterPessoa(naTransacao, contexto, entrada.pessoaId)
  if (!pessoa.ok) return { ok: false, status: 404, code: 'NOT_FOUND', message: pessoa.message }
  const pagadorId = await resolverPagador(tx, contexto, pessoa.dados, agora)
  if (!pagadorId) return SEM_PAGADOR

  const sugestao = await obterSugestaoOfertaAvulsa(naTransacao, contexto, entrada.ofertaId, {
    vencimento: entrada.vencimento,
    agora,
  })
  if (!sugestao.ok) return sugestao
  const { descricao, valorCentavos } = sugestao.dados
  if (!valorCentavos) {
    const mensagem = `Informe o preço da taxa para ${formatarDataIsoBr(entrada.vencimento)}.`
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: mensagem, details: { ofertaId: [mensagem] } }
  }

  // Só o primeiro nome, como nos lembretes. O nome da oferta cede espaço para ele caber.
  const sufixo = `: ${extrairPrimeiroNome(pessoa.dados.nome).slice(0, 60)}`
  const criada = await criarCobrancaAvulsaNoBanco(
    tx,
    contexto,
    {
      pagadorId,
      ofertaId: entrada.ofertaId,
      descricao: `${descricao.slice(0, LIMITE_DESCRICAO_COBRANCA_AVULSA - sufixo.length).trimEnd()}${sufixo}`,
      valorCentavos,
      vencimento: entrada.vencimento,
    },
    { agora, referencia: entrada.referencia },
  )
  return criada.ok ? { ok: true, dados: { cobrancaId: criada.dados.id, paga: false } } : criada
}

async function definirDevolucao(tx: TransacaoNodePg, espacoId: string, ids: string[], em: Date | null): Promise<void> {
  await tx
    .update(cobrancas)
    .set({ pendenciaProvedor: em ? 'devolucao' : null, pendenciaProvedorEm: em, desfechoDevolucao: null })
    .where(and(eq(cobrancas.espacoId, espacoId), inArray(cobrancas.id, ids)))
}

type CobrancaTravada = Pick<CobrancaDaReferencia, 'id' | 'valorTotalCentavos' | 'situacao'> & {
  pagadorId: string | null
  saldoDispensadoCentavos: number | null
}

async function somarRecebidoNoBanco(tx: TransacaoNodePg, espacoId: string, cobrancaId: string): Promise<number> {
  const [linha] = await tx
    .select({ total: sql<number>`coalesce(sum(${recebimentos.valorCentavos}), 0)::int` })
    .from(recebimentos)
    .where(and(eq(recebimentos.espacoId, espacoId), eq(recebimentos.cobrancaId, cobrancaId), isNull(recebimentos.desfeitoEm)))
  return linha!.total
}

// Muda o total por um item, como o desconto de acordo, para a soma dos itens continuar igual ao total.
async function ajustarSaldo(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  cobranca: CobrancaTravada,
  mudanca: { item: Pick<typeof cobrancaItens.$inferInsert, 'tipo' | 'descricao' | 'motivoAjuste' | 'valorCentavos'>; dispensado: number | null; evento: string },
): Promise<SituacaoCobranca> {
  const valorTotalCentavos = cobranca.valorTotalCentavos + mudanca.item.valorCentavos
  const situacao = calcularSituacaoCobranca(
    valorTotalCentavos,
    await somarRecebidoNoBanco(tx, contexto.espacoId, cobranca.id),
    false,
  )
  await tx.insert(cobrancaItens).values({ espacoId: contexto.espacoId, cobrancaId: cobranca.id, ...mudanca.item })
  await tx
    .update(cobrancas)
    .set({ valorTotalCentavos, situacao, pagadorId: cobranca.pagadorId, saldoDispensadoCentavos: mudanca.dispensado })
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, cobranca.id)))
  // Um lembrete já preparado traria o valor antigo.
  await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, { bloco: 'dinheiro', id: cobranca.id })
  await registrarEvento(tx, contexto, {
    tipo: mudanca.evento,
    pessoaId: cobranca.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: cobranca.id,
    dados: {
      cobrancaId: cobranca.id,
      pagadorId: cobranca.pagadorId,
      valorCentavos: Math.abs(mudanca.item.valorCentavos),
      situacaoAnterior: cobranca.situacao,
      situacaoNova: situacao,
    },
  })
  return situacao
}

// Quem pagou uma parte e cancelou não deve o resto: a cobrança passa a valer só o que foi recebido.
async function dispensarSaldo(tx: TransacaoNodePg, contexto: ContextoSessao, cobranca: CobrancaTravada): Promise<void> {
  const saldo = cobranca.valorTotalCentavos - (await somarRecebidoNoBanco(tx, contexto.espacoId, cobranca.id))
  await ajustarSaldo(tx, contexto, cobranca, {
    item: { tipo: 'ajuste', descricao: 'Restante dispensado no cancelamento', motivoAjuste: 'outro', valorCentavos: -saldo },
    dispensado: (cobranca.saldoDispensadoCentavos ?? 0) + saldo,
    evento: TIPOS_EVENTO_COBRANCA.saldoDispensado,
  })
}

// Voltou depois de pagar só uma parte: o restante é cobrado de novo, senão a parte paga valeria como a taxa inteira.
function retomarSaldo(tx: TransacaoNodePg, contexto: ContextoSessao, cobranca: CobrancaTravada): Promise<SituacaoCobranca> {
  return ajustarSaldo(tx, contexto, cobranca, {
    item: { tipo: 'avulsa', descricao: 'Restante da taxa', valorCentavos: cobranca.saldoDispensadoCentavos! },
    dispensado: null,
    evento: TIPOS_EVENTO_COBRANCA.saldoRetomado,
  })
}

/**
 * A referência deixou de valer: cancela o que não foi pago e mantém o que já recebeu dinheiro, sem cobrar o restante e
 * marcado para o dono decidir a devolução. Trava as cobranças antes de decidir, na mesma ordem do recebimento (cobrança, depois inscrição).
 */
export async function encerrarCobrancasDaReferenciaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  referencia: ReferenciaCobranca,
  opcoes: { agora?: Date } = {},
): Promise<{ devolucaoPendente: boolean }> {
  const agora = opcoes.agora ?? new Date()
  const linhas = await consultarCobrancasDaReferencia(tx, contexto.espacoId, referencia).for('update', { of: cobrancas })

  for (const linha of linhas.filter((item) => item.situacao === 'aberta')) {
    if (linha.pendenciaProvedor === 'devolucao') await definirDevolucao(tx, contexto.espacoId, [linha.id], null)
    const cancelada = await cancelarCobranca((_ctx, fn) => fn(tx), contexto, linha.id, { motivo: 'outro' }, { agora })
    if (!cancelada.ok) throw new Error('Cobrança da referência não pôde ser cancelada.')
  }

  // Estorno pendente já devolveu o dinheiro pelo provedor e tem aviso próprio. O que o dono já decidiu não volta a avisar.
  const comDinheiro = linhas.filter((item) => cobrancaVale(item) && item.situacao !== 'aberta')
  for (const linha of comDinheiro.filter((item) => item.situacao === 'parcial')) await dispensarSaldo(tx, contexto, linha)
  const aDecidir = comDinheiro.filter((item) => item.desfechoDevolucao === null)
  const semAviso = aDecidir.filter((item) => item.pendenciaProvedor === null).map((item) => item.id)
  if (semAviso.length > 0) await definirDevolucao(tx, contexto.espacoId, semAviso, agora)
  return { devolucaoPendente: aDecidir.length > 0 }
}
