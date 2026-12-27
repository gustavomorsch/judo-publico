import { and, eq } from 'drizzle-orm'
import { PENDENCIAS_INSCRICAO, type PendenciaInscricao } from '../../lib/eventos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  encerrarCobrancasDaReferenciaNoBanco,
  listarCobrancasDaReferenciaNoBanco,
  listarReferenciasDaCobrancaNoBanco,
  referenciaEmDia,
  type OuvinteCobranca,
  type ReferenciaCobranca,
} from '../dinheiro/index.ts'
import { registrarEvento } from '../nucleo/index.ts'
import { inscricoes } from './esquema.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'

// A ligação entre a inscrição e a cobrança da taxa (DIN.18). O gatilho da confirmação procura por este tipo.
export const TIPO_REFERENCIA_INSCRICAO = 'inscricao_evento'
export const referenciaDaInscricao = (id: string): ReferenciaCobranca => ({ tipo: TIPO_REFERENCIA_INSCRICAO, id })

// O gatilho privado.conferir_confirmacao_inscricao recusa a confirmação: ou o evento foi cancelado, ou o DETAIL diz o que falta.
export function lerRecusaDaConfirmacao(erro: unknown): PendenciaInscricao[] | 'evento_cancelado' | null {
  for (let atual = erro, i = 0; typeof atual === 'object' && atual !== null && i < 4; i++) {
    const { constraint, detail, cause } = atual as { constraint?: unknown; detail?: unknown; cause?: unknown }
    if (constraint === 'inscricoes_evento_nao_cancelado') return 'evento_cancelado'
    if (constraint === 'inscricoes_confirmacao_em_dia') {
      const faltas = String(detail ?? '').split(',')
      return PENDENCIAS_INSCRICAO.filter((item) => faltas.includes(item))
    }
    atual = cause
  }
  return null
}

// Muda a situação e registra no histórico, só com IDs. Devolve false se a inscrição não estava na situação esperada.
async function mudarSituacao(
  tx: TransacaoNodePg,
  espacoId: string,
  id: string,
  mudanca: { de: 'inscrito' | 'confirmado'; para: 'inscrito' | 'confirmado'; tipo: string },
): Promise<boolean> {
  const [linha] = await tx
    .update(inscricoes)
    .set({ situacao: mudanca.para })
    .where(and(eq(inscricoes.espacoId, espacoId), eq(inscricoes.id, id), eq(inscricoes.situacao, mudanca.de)))
    .returning({ id: inscricoes.id, eventoId: inscricoes.eventoId, pessoaId: inscricoes.pessoaId })
  if (!linha) return false
  await registrarEvento(tx, { espacoId }, {
    tipo: mudanca.tipo,
    pessoaId: linha.pessoaId,
    alvoTipo: 'inscricao',
    alvoId: linha.id,
    dados: { eventoId: linha.eventoId },
  })
  return true
}

// Taxa paga confirma a inscrição. Se falta a autorização ou o evento foi cancelado, o pagamento vale e a inscrição segue "inscrito":
// o savepoint desfaz só a tentativa. Roda também como app_sistema, na baixa automática.
export async function confirmarInscricaoPagaNoBanco(tx: TransacaoNodePg, espacoId: string, id: string): Promise<void> {
  try {
    await tx.transaction((sub) =>
      mudarSituacao(sub, espacoId, id, { de: 'inscrito', para: 'confirmado', tipo: TIPOS_EVENTO_EVENTOS.confirmado }),
    )
  } catch (erro) {
    if (!lerRecusaDaConfirmacao(erro)) throw erro
  }
}

async function desfazerConfirmacao(tx: TransacaoNodePg, contexto: ContextoSessao, id: string): Promise<void> {
  const { espacoId } = contexto
  const cobrancas = await listarCobrancasDaReferenciaNoBanco(tx, espacoId, referenciaDaInscricao(id))
  if (referenciaEmDia(cobrancas)) return
  const desfeita = await mudarSituacao(tx, espacoId, id, {
    de: 'confirmado',
    para: 'inscrito',
    tipo: TIPOS_EVENTO_EVENTOS.confirmacaoDesfeita,
  })
  if (desfeita) return
  const [inscricao] = await tx
    .select({ situacao: inscricoes.situacao })
    .from(inscricoes)
    .where(and(eq(inscricoes.espacoId, espacoId), eq(inscricoes.id, id)))
  // Inscrição já cancelada: sem o recebimento, a cobrança que voltou a ficar em aberto não deve ser cobrada.
  if (inscricao?.situacao === 'cancelado') await encerrarCobrancasDaReferenciaNoBanco(tx, contexto, referenciaDaInscricao(id))
}

export const OUVINTE_COBRANCA_EVENTOS: OuvinteCobranca = {
  async aoPagar(tx, { espacoId }, cobrancaId) {
    const ids = await listarReferenciasDaCobrancaNoBanco(tx, espacoId, cobrancaId, TIPO_REFERENCIA_INSCRICAO)
    for (const id of ids) await confirmarInscricaoPagaNoBanco(tx, espacoId, id)
  },
  async aoDesfazerRecebimento(tx, contexto, cobrancaId) {
    const ids = await listarReferenciasDaCobrancaNoBanco(tx, contexto.espacoId, cobrancaId, TIPO_REFERENCIA_INSCRICAO)
    for (const id of ids) await desfazerConfirmacao(tx, contexto, id)
  },
}
