import { and, asc, eq, inArray } from 'drizzle-orm'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import {
  formatarDataIsoBr,
  LIMITE_DESCRICAO_COBRANCA_AVULSA,
  type PendenciaProvedorCobranca,
  type SituacaoCobranca,
  type TipoReferenciaItemCobranca,
} from '../../lib/dinheiro.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { idade, obter as obterPessoa, obterResponsavelFinanceiroNoBanco } from '../pessoas/index.ts'
import { MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO } from './assinaturas.ts'
import { cancelarCobranca, criarCobrancaAvulsaNoBanco, obterSugestaoOfertaAvulsa } from './cobrancas.ts'
import { cobrancaItens, cobrancas } from './esquema.ts'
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
}

const MAIORIDADE = 18

function consultarCobrancasDaReferencia(tx: TransacaoNodePg, espacoId: string, referencia: ReferenciaCobranca) {
  return tx
    .select({
      id: cobrancas.id,
      vencimento: cobrancas.vencimento,
      valorTotalCentavos: cobrancas.valorTotalCentavos,
      situacao: cobrancas.situacao,
      pendenciaProvedor: cobrancas.pendenciaProvedor,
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
 * Garante uma única cobrança valendo para a referência. Se já houver uma (aberta, parcial ou paga sem estorno),
 * ela é aproveitada e a devolução deixa de estar em aberto. Em caso de recusa, quem chama desfaz a transação.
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
  const valendo = existentes.find((item) => item.situacao !== 'cancelada' && item.pendenciaProvedor !== 'estorno')
  if (valendo) {
    if (valendo.pendenciaProvedor === 'devolucao') await definirDevolucao(tx, contexto.espacoId, [valendo.id], null)
    return { ok: true, dados: { cobrancaId: valendo.id, paga: valendo.situacao === 'paga' } }
  }

  const pessoa = await obterPessoa(naTransacao, contexto, entrada.pessoaId)
  if (!pessoa.ok) return { ok: false, status: 404, code: 'NOT_FOUND', message: pessoa.message }
  const pagadorId = await resolverPagador(tx, contexto, pessoa.dados, agora)
  if (!pagadorId) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
      details: { pagadorId: [MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO] },
    }
  }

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
    .set({ pendenciaProvedor: em ? 'devolucao' : null, pendenciaProvedorEm: em })
    .where(and(eq(cobrancas.espacoId, espacoId), inArray(cobrancas.id, ids)))
}

/**
 * A referência deixou de valer: cancela o que não foi pago e mantém o que já recebeu dinheiro, marcado para o dono
 * decidir a devolução. Trava as cobranças antes de decidir, na mesma ordem do recebimento (cobrança, depois inscrição).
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

  // Estorno pendente já devolveu o dinheiro pelo provedor e tem aviso próprio.
  const comDinheiro = linhas.filter(
    (item) => (item.situacao === 'paga' || item.situacao === 'parcial') && item.pendenciaProvedor !== 'estorno',
  )
  const semAviso = comDinheiro.filter((item) => item.pendenciaProvedor === null).map((item) => item.id)
  if (semAviso.length > 0) await definirDevolucao(tx, contexto.espacoId, semAviso, agora)
  return { devolucaoPendente: comDinheiro.length > 0 }
}
