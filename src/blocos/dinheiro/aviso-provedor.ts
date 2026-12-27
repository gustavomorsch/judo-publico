import { and, asc, eq, isNull } from 'drizzle-orm'
import {
  avancarEstadoProvedor,
  calcularSituacaoCobranca,
  LIMITE_ID_EXTERNO_COBRANCA,
  LIMITE_ID_EXTERNO_RECEBIMENTO,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  LIMITE_MIN_TAXA_CENTAVOS,
  LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS,
  mapearFormaPagamentoProvedor,
  type CobrancaDetalhadaDto,
  type DesfechoDevolucao,
  type EstadoProvedorCobranca,
  type PendenciaProvedorCobranca,
  type SituacaoCobranca,
} from '../../lib/dinheiro.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { ErroTarefaCodigo, registrarEvento } from '../nucleo/index.ts'
import {
  COLUNAS_COBRANCA,
  COLUNAS_ITEM_COBRANCA,
  COLUNAS_RECEBIMENTO,
  montarCobrancaDetalhada,
  TIPOS_EVENTO_COBRANCA,
} from './cobrancas.ts'
import { cobrancaItens, cobrancas, recebimentos } from './esquema.ts'
import {
  obterHojeEFusoNoEspaco,
  type ExecutorTransacaoDinheiro,
  type ResultadoServicoDinheiro,
} from './servico.ts'
import { esquemaParametroIdCobranca } from './validacao.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type EstadoAvisoPagamentoProvedor =
  | 'criada'
  | 'confirmada'
  | 'recebida'
  | 'cancelada'
  | 'vencida'
  | 'estornada'

export type FormaAvisoPagamentoProvedor = 'pix' | 'boleto' | 'cartao' | 'outro'

export interface EntradaAvisoPagamentoProvedor {
  espacoId: string
  idEventoExterno: string
  idExterno: string
  idPagamentoExterno?: string | null
  estado: EstadoAvisoPagamentoProvedor
  valorRecebidoCentavos: number | null
  taxaCentavos: number
  data: Date
  forma?: FormaAvisoPagamentoProvedor
}

export type ResultadoProcessarAvisoPagamento =
  | { acao: 'cobranca_nao_encontrada' }
  | { acao: 'estado_atualizado'; cobrancaId: string; estadoProvedor: EstadoProvedorCobranca }
  | { acao: 'estado_mantido'; cobrancaId: string; estadoProvedor: EstadoProvedorCobranca | null }
  | { acao: 'estado_ignorado'; cobrancaId: string; estadoProvedor: EstadoProvedorCobranca | null }
  | {
      acao: 'pagamento_recebido'
      cobrancaId: string
      recebimentoId: string
      situacao: SituacaoCobranca
      estadoProvedor: 'recebida'
    }
  | {
      acao: 'pagamento_ja_registrado'
      cobrancaId: string
      recebimentoId: string
      situacao: SituacaoCobranca
      estadoProvedor: EstadoProvedorCobranca | null
    }
  | {
      acao: 'pagamento_divergente'
      cobrancaId: string
      situacao: SituacaoCobranca
      estadoProvedor: 'recebida'
    }
  | {
      acao: 'estorno_pendente'
      cobrancaId: string
      pendenciaProvedor: 'estorno'
    }
  | {
      acao: 'pendencia_ja_registrada'
      cobrancaId: string
      pendenciaProvedor: PendenciaProvedorCobranca
    }

function registrarLogAvisoPagamento(
  codigo: string,
  ids: { espacoId: string; cobrancaId?: string; idExterno?: string },
): void {
  // Log estruturado sem dado pessoal (somente códigos fechados e IDs).
  const registro: Record<string, string> = {
    rota: 'webhook',
    codigo,
    espacoId: ids.espacoId,
  }
  if (ids.cobrancaId) registro.cobrancaId = ids.cobrancaId
  if (ids.idExterno) registro.idExterno = ids.idExterno
  console.warn(JSON.stringify(registro))
}

/**
 * Processa um aviso normalizado de qualquer provedor de pagamento dentro de uma transação app_sistema
 * (já isolada por espaco_id via RLS). Um adaptador real na INT.2 precisa apenas traduzir o payload
 * do provedor para EntradaAvisoPagamentoProvedor (AvisoPagamentoTraduzido).
 */
export async function processarAvisoPagamentoProvedorNoBanco(
  tx: TransacaoNodePg,
  entrada: EntradaAvisoPagamentoProvedor,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoProcessarAvisoPagamento> {
  const espacoId = entrada.espacoId.trim()
  const idExterno = entrada.idExterno.trim()
  const agora = opcoes.agora ?? new Date()

  if (
    !PADRAO_UUID.test(espacoId) ||
    idExterno.length < 1 ||
    idExterno.length > LIMITE_ID_EXTERNO_COBRANCA ||
    Number.isNaN(entrada.data.getTime())
  ) {
    throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')
  }

  if (
    !Number.isSafeInteger(entrada.taxaCentavos) ||
    entrada.taxaCentavos < LIMITE_MIN_TAXA_CENTAVOS ||
    entrada.taxaCentavos > LIMITE_MAX_VALOR_CENTAVOS
  ) {
    throw new ErroTarefaCodigo('AVISO_VALOR_INVALIDO')
  }

  // Trava a cobrança no espaço ativo (app_sistema possui SELECT e UPDATE sob RLS por espaco_id).
  const encontradas = await tx
    .select(COLUNAS_COBRANCA)
    .from(cobrancas)
    .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.idExterno, idExterno)))
    .for('update')
    .limit(1)

  const atual = encontradas[0]
  if (!atual) {
    registrarLogAvisoPagamento('COBRANCA_NAO_ENCONTRADA', { espacoId, idExterno })
    return { acao: 'cobranca_nao_encontrada' }
  }

  if (entrada.estado === 'criada' || entrada.estado === 'confirmada') {
    const proximoEstado = avancarEstadoProvedor(atual.estadoProvedor, entrada.estado)
    if (proximoEstado === atual.estadoProvedor) {
      return { acao: 'estado_mantido', cobrancaId: atual.id, estadoProvedor: atual.estadoProvedor }
    }

    await tx
      .update(cobrancas)
      .set({ estadoProvedor: proximoEstado })
      .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.id, atual.id)))

    return { acao: 'estado_atualizado', cobrancaId: atual.id, estadoProvedor: proximoEstado }
  }

  if (entrada.estado === 'estornada') {
    // Estorno fica fora da baixa automática: marca pendência para o dono conferir sem alterar recebimentos nem situação.
    if (atual.pendenciaProvedor === 'estorno') {
      return { acao: 'pendencia_ja_registrada', cobrancaId: atual.id, pendenciaProvedor: 'estorno' }
    }

    await tx
      .update(cobrancas)
      .set({
        pendenciaProvedor: 'estorno',
        pendenciaProvedorEm: agora,
      })
      .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.id, atual.id)))

    await registrarEvento(tx, { espacoId }, {
      tipo: TIPOS_EVENTO_COBRANCA.estornoPendente,
      pessoaId: atual.pagadorId,
      alvoTipo: 'cobranca',
      alvoId: atual.id,
      dados: {
        cobrancaId: atual.id,
        pagadorId: atual.pagadorId,
        situacao: atual.situacao,
        estadoProvedor: atual.estadoProvedor,
        valorCentavos: entrada.valorRecebidoCentavos,
        taxaCentavos: entrada.taxaCentavos,
      },
    })

    registrarLogAvisoPagamento('ESTORNO_PENDENTE_CONFERENCIA', { espacoId, cobrancaId: atual.id })
    return { acao: 'estorno_pendente', cobrancaId: atual.id, pendenciaProvedor: 'estorno' }
  }

  if (entrada.estado === 'cancelada' || entrada.estado === 'vencida') {
    registrarLogAvisoPagamento('AVISO_ESTADO_IGNORADO', { espacoId, cobrancaId: atual.id })
    return { acao: 'estado_ignorado', cobrancaId: atual.id, estadoProvedor: atual.estadoProvedor }
  }

  // Estado 'recebida': valida valor e aplica idempotência pelo id externo do pagamento.
  if (
    entrada.valorRecebidoCentavos === null ||
    !Number.isSafeInteger(entrada.valorRecebidoCentavos) ||
    entrada.valorRecebidoCentavos < LIMITE_MIN_VALOR_RECEBIMENTO_CENTAVOS ||
    entrada.valorRecebidoCentavos > LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS
  ) {
    throw new ErroTarefaCodigo('AVISO_VALOR_INVALIDO')
  }

  const idPagamentoExterno = (entrada.idPagamentoExterno?.trim() || idExterno).trim()
  if (idPagamentoExterno.length < 1 || idPagamentoExterno.length > LIMITE_ID_EXTERNO_RECEBIMENTO) {
    throw new ErroTarefaCodigo('AVISO_CORPO_INVALIDO')
  }

  const existentesPorIdExterno = await tx
    .select({ id: recebimentos.id })
    .from(recebimentos)
    .where(and(eq(recebimentos.espacoId, espacoId), eq(recebimentos.idExterno, idPagamentoExterno)))
    .limit(1)

  const jaRegistrado = existentesPorIdExterno[0]
  if (jaRegistrado) {
    const estadoFinal = avancarEstadoProvedor(atual.estadoProvedor, 'recebida')
    if (estadoFinal !== atual.estadoProvedor) {
      await tx
        .update(cobrancas)
        .set({ estadoProvedor: estadoFinal })
        .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.id, atual.id)))
    }
    return {
      acao: 'pagamento_ja_registrado',
      cobrancaId: atual.id,
      recebimentoId: jaRegistrado.id,
      situacao: atual.situacao,
      estadoProvedor: estadoFinal,
    }
  }

  const recebimentosAtivos = await tx
    .select({ valorCentavos: recebimentos.valorCentavos })
    .from(recebimentos)
    .where(
      and(
        eq(recebimentos.espacoId, espacoId),
        eq(recebimentos.cobrancaId, atual.id),
        isNull(recebimentos.desfeitoEm),
      ),
    )

  const totalRecebidoAtual = recebimentosAtivos.reduce((soma, r) => soma + r.valorCentavos, 0)
  const saldoAtual = Math.max(0, atual.valorTotalCentavos - totalRecebidoAtual)

  if (
    atual.situacao === 'cancelada' ||
    atual.situacao === 'paga' ||
    entrada.valorRecebidoCentavos > saldoAtual
  ) {
    const estadoFinal = avancarEstadoProvedor(atual.estadoProvedor, 'recebida')
    const precisaRegistrarPendencia = atual.pendenciaProvedor !== 'pagamento_divergente'

    await tx
      .update(cobrancas)
      .set({
        estadoProvedor: estadoFinal,
        ...(precisaRegistrarPendencia
          ? {
              pendenciaProvedor: 'pagamento_divergente' as const,
              pendenciaProvedorEm: agora,
            }
          : {}),
      })
      .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.id, atual.id)))

    if (precisaRegistrarPendencia) {
      await registrarEvento(tx, { espacoId }, {
        tipo: TIPOS_EVENTO_COBRANCA.pagamentoDivergente,
        pessoaId: atual.pagadorId,
        alvoTipo: 'cobranca',
        alvoId: atual.id,
        dados: {
          cobrancaId: atual.id,
          pagadorId: atual.pagadorId,
          situacao: atual.situacao,
          valorCentavos: entrada.valorRecebidoCentavos,
          taxaCentavos: entrada.taxaCentavos,
          saldoCentavos: saldoAtual,
        },
      })
    }

    registrarLogAvisoPagamento('PAGAMENTO_DIVERGENTE', { espacoId, cobrancaId: atual.id })
    return {
      acao: 'pagamento_divergente',
      cobrancaId: atual.id,
      situacao: atual.situacao,
      estadoProvedor: 'recebida',
    }
  }

  const forma = mapearFormaPagamentoProvedor(entrada.forma)
  const inseridos = await tx
    .insert(recebimentos)
    .values({
      espacoId,
      cobrancaId: atual.id,
      recebidoEm: entrada.data,
      valorCentavos: entrada.valorRecebidoCentavos,
      taxaCentavos: entrada.taxaCentavos,
      forma,
      origem: 'provedor',
      idExterno: idPagamentoExterno,
      registradoPor: null,
    })
    .onConflictDoNothing()
    .returning({ id: recebimentos.id })

  const recebimentoCriado = inseridos[0]
  if (!recebimentoCriado) {
    const existenteConcorrente = await tx
      .select({ id: recebimentos.id })
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, espacoId), eq(recebimentos.idExterno, idPagamentoExterno)))
      .limit(1)
    return {
      acao: 'pagamento_ja_registrado',
      cobrancaId: atual.id,
      recebimentoId: existenteConcorrente[0]?.id ?? '',
      situacao: atual.situacao,
      estadoProvedor: atual.estadoProvedor,
    }
  }

  const novoTotalRecebido = totalRecebidoAtual + entrada.valorRecebidoCentavos
  const novaSituacao = calcularSituacaoCobranca(atual.valorTotalCentavos, novoTotalRecebido, false)
  const estadoProvedorNovo = avancarEstadoProvedor(atual.estadoProvedor, 'recebida')

  await tx
    .update(cobrancas)
    .set({
      situacao: novaSituacao,
      estadoProvedor: estadoProvedorNovo,
    })
    .where(and(eq(cobrancas.espacoId, espacoId), eq(cobrancas.id, atual.id)))

  await registrarEvento(tx, { espacoId }, {
    tipo: TIPOS_EVENTO_COBRANCA.pagamentoRecebido,
    pessoaId: atual.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: atual.id,
    dados: {
      recebimentoId: recebimentoCriado.id,
      cobrancaId: atual.id,
      pagadorId: atual.pagadorId,
      valorCentavos: entrada.valorRecebidoCentavos,
      taxaCentavos: entrada.taxaCentavos,
      forma,
      origem: 'provedor',
      situacaoAnterior: atual.situacao,
      situacaoNova: novaSituacao,
      estadoProvedorAnterior: atual.estadoProvedor,
      estadoProvedorNovo,
      saldoCentavos: Math.max(0, atual.valorTotalCentavos - novoTotalRecebido),
    },
  })

  return {
    acao: 'pagamento_recebido',
    cobrancaId: atual.id,
    recebimentoId: recebimentoCriado.id,
    situacao: novaSituacao,
    estadoProvedor: 'recebida',
  }
}

export async function conferirPendenciaProvedorNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  cobrancaId: string,
  opcoes: { agora?: Date; desfecho?: DesfechoDevolucao } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const agora = opcoes.agora ?? new Date()

  // Dono tem UPDATE em cobrancas; FOR UPDATE serializa a conferência com novos avisos.
  const encontradas = await tx
    .select(COLUNAS_COBRANCA)
    .from(cobrancas)
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, cobrancaId)))
    .for('update')
    .limit(1)

  const atual = encontradas[0]
  if (!atual) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Cobrança não encontrada neste espaço.',
    }
  }

  if (atual.pendenciaProvedor === null) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta cobrança não possui pendência do provedor para conferir.',
    }
  }

  const motivoAnterior = atual.pendenciaProvedor
  // A devolução só se encerra dizendo o que foi feito do dinheiro: quem recebeu de volta paga de novo se voltar (EVT.2).
  if (motivoAnterior === 'devolucao' && !opcoes.desfecho) {
    const mensagem = 'Informe se você devolveu ou ficou com o valor.'
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: mensagem, details: { desfecho: [mensagem] } }
  }
  if (motivoAnterior !== 'devolucao' && opcoes.desfecho) {
    return { ok: false, status: 409, code: 'CONFLICT', message: 'O aviso desta cobrança mudou. Atualize e confira de novo.' }
  }

  const [atualizada] = await tx
    .update(cobrancas)
    .set({
      pendenciaProvedor: null,
      pendenciaProvedorEm: null,
      ...(opcoes.desfecho ? { desfechoDevolucao: opcoes.desfecho } : {}),
    })
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
    .returning(COLUNAS_COBRANCA)

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_COBRANCA.pendenciaProvedorConferida,
    pessoaId: atual.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: atual.id,
    dados: {
      cobrancaId: atual.id,
      pagadorId: atual.pagadorId,
      motivoAnterior,
      ...(opcoes.desfecho ? { desfecho: opcoes.desfecho } : {}),
    },
  })

  const [{ hojeEspaco, fuso }, itensCobranca, listaRecebimentos] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, contexto.espacoId, agora.toISOString()),
    tx
      .select(COLUNAS_ITEM_COBRANCA)
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), eq(cobrancaItens.cobrancaId, atual.id)))
      .orderBy(asc(cobrancaItens.id)),
    tx
      .select(COLUNAS_RECEBIMENTO)
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, contexto.espacoId), eq(recebimentos.cobrancaId, atual.id)))
      .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
  ])

  return {
    ok: true,
    dados: montarCobrancaDetalhada(atualizada!, itensCobranca, listaRecebimentos, hojeEspaco, fuso),
  }
}

export async function conferirPendenciaProvedor(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  opcoes: { agora?: Date; desfecho?: DesfechoDevolucao } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const idValidado = esquemaParametroIdCobranca.safeParse({ id: cobrancaIdBruto })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: idValidado.error.issues[0]?.message || 'Identificador de cobrança inválido.',
    }
  }
  return executar(contexto, (tx) =>
    conferirPendenciaProvedorNoBanco(tx, contexto, idValidado.data.id, opcoes),
  )
}
