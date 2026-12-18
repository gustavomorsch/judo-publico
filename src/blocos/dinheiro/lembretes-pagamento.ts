import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { montarVariaveisModelo } from '../../lib/comunicacao.ts'
import {
  DIAS_ANTECEDENCIA_LEMBRETE_ANTES,
  DIAS_ATRASO_LEMBRETE_DEPOIS,
  ehDataIsoValida,
  formatarDataIsoBr,
  formatarMoedaCentavos,
  somarDiasIso,
  subtrairDiasIso,
  type ResumoLembretesPagamentoDto,
} from '../../lib/dinheiro.ts'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { prepararMensagemNoBanco } from '../comunicacao/index.ts'
import { espacos } from '../nucleo/index.ts'
import {
  listarContatosPessoasSistemaNoBanco,
  listarPessoasDosVinculosSistemaNoBanco,
} from '../pessoas/index.ts'
import { assinaturas, cobrancaItens, cobrancas } from './esquema.ts'

export const LIMITE_COBRANCAS_LEMBRETE_POR_EXECUCAO = 200
export const CHAVE_LEMBRETE_ANTES_PREFIXO = 'dinheiro.lembrete_antes'
export const CHAVE_LEMBRETE_DEPOIS_PREFIXO = 'dinheiro.lembrete_depois'

export type TipoLembretePagamento = 'lembrete_antes' | 'lembrete_depois'

export function chaveIdempotenciaLembreteCobranca(
  tipo: TipoLembretePagamento,
  cobrancaId: string,
  vencimento?: string,
): string {
  const prefixo =
    tipo === 'lembrete_antes' ? CHAVE_LEMBRETE_ANTES_PREFIXO : CHAVE_LEMBRETE_DEPOIS_PREFIXO
  return vencimento ? `${prefixo}:${cobrancaId}:${vencimento}` : `${prefixo}:${cobrancaId}`
}

function formatarListaNomesCurta(nomes: readonly string[]): string {
  if (nomes.length === 0) return ''
  if (nomes.length === 1) return nomes[0]!
  if (nomes.length === 2) return `${nomes[0]} e ${nomes[1]}`
  return `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`
}

async function lerConfiguracaoLembreteEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<{ hojeEspaco: string; blocosLigados: string[] }> {
  const linhas = await tx
    .select({
      hojeEspaco: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      blocosLigados: espacos.blocosLigados,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)

  const linha = linhas[0]
  if (!linha) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }
  return linha
}

function registrarAvisoSemTelefone(espacoId: string, cobrancaId: string, pagadorId: string): void {
  // Log estruturado sem dado pessoal (somente IDs).
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: 'LEMBRETE_PAGAMENTO_SEM_TELEFONE',
      espacoId,
      cobrancaId,
      pagadorId,
    }),
  )
}

function registrarAvisoErroPreparo(
  espacoId: string,
  cobrancaId: string,
  pagadorId: string,
  codigo: string,
): void {
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: `LEMBRETE_PAGAMENTO_${codigo}`,
      espacoId,
      cobrancaId,
      pagadorId,
    }),
  )
}

function registrarAvisoCorteExecucao(espacoId: string, resumo: ResumoLembretesPagamentoDto): void {
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: 'LEMBRETE_PAGAMENTO_LIMITE_EXECUCAO',
      espacoId,
      cobrancasAvaliadas: resumo.cobrancasAvaliadas,
      mensagensCriadas: resumo.mensagensCriadas,
    }),
  )
}

/**
 * Rotina diária de lembretes de pagamento (DIN.15), executada sob app_sistema na transação do espaço ativo.
 * Seleciona cobranças abertas e sem recebimento ativo (reaproveitando privado.cobranca_tem_recebimento,
 * que ignora recebimentos desfeitos) que vencem daqui a 3 dias (lembrete_antes) ou venceram há 1 dia
 * (lembrete_depois), e prepara mensagens do envio assistido (COM.2) com chave idempotente por cobrança e tipo.
 * Pagadores sem telefone são contabilizados apenas por ID e ignorados sem interromper a rotina.
 */
export async function prepararLembretesPagamentoDoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    agora?: Date
    dataReferencia?: string
    limite?: number
  } = {},
): Promise<ResumoLembretesPagamentoDto> {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) {
    throw new RangeError('Data de referência inválida para preparo de lembretes.')
  }

  const agora = opcoes.agora ?? new Date()
  const configEspaco = await lerConfiguracaoLembreteEspacoNoBanco(tx, espacoId, agora.toISOString())
  const dataReferencia = opcoes.dataReferencia ?? configEspaco.hojeEspaco
  const dataVencimentoAntes = somarDiasIso(dataReferencia, DIAS_ANTECEDENCIA_LEMBRETE_ANTES)
  const dataVencimentoDepois = subtrairDiasIso(dataReferencia, DIAS_ATRASO_LEMBRETE_DEPOIS)
  const limite = Math.max(Math.trunc(opcoes.limite ?? LIMITE_COBRANCAS_LEMBRETE_POR_EXECUCAO), 1)

  const resumo: ResumoLembretesPagamentoDto = {
    dataReferencia,
    dataVencimentoAntes,
    dataVencimentoDepois,
    cobrancasAvaliadas: 0,
    mensagensCriadas: 0,
    mensagensJaExistentes: 0,
    lembretesAntesCriados: 0,
    lembretesDepoisCriados: 0,
    ignoradasSemTelefone: 0,
    ignoradasSemTelefoneCobrancasIds: [],
    truncado: false,
  }

  // Defesa em profundidade: com o bloco dinheiro desligado no espaço, nada é preparado.
  if (!configEspaco.blocosLigados.includes('dinheiro')) {
    return resumo
  }

  const linhasBrutas = await tx
    .select({
      id: cobrancas.id,
      pagadorId: cobrancas.pagadorId,
      vencimento: cobrancas.vencimento,
      valorTotalCentavos: cobrancas.valorTotalCentavos,
      linkPagamento: cobrancas.linkPagamento,
    })
    .from(cobrancas)
    .where(
      and(
        eq(cobrancas.espacoId, espacoId),
        eq(cobrancas.situacao, 'aberta'),
        isNotNull(cobrancas.pagadorId),
        inArray(cobrancas.vencimento, [dataVencimentoAntes, dataVencimentoDepois]),
        sql`not privado.cobranca_tem_recebimento(${cobrancas.id})`,
      ),
    )
    .orderBy(asc(cobrancas.vencimento), asc(cobrancas.id))
    .limit(limite + 1)

  const truncado = linhasBrutas.length > limite
  const elegiveis = truncado ? linhasBrutas.slice(0, limite) : linhasBrutas
  resumo.truncado = truncado
  resumo.cobrancasAvaliadas = elegiveis.length

  if (elegiveis.length === 0) {
    return resumo
  }

  const cobrancasIds = elegiveis.map((c) => c.id)
  const pagadoresIds = [
    ...new Set(
      elegiveis
        .map((c) => c.pagadorId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  const [itens, contatosPagadores] = await Promise.all([
    tx
      .select({
        cobrancaId: cobrancaItens.cobrancaId,
        assinaturaId: cobrancaItens.assinaturaId,
      })
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, espacoId), inArray(cobrancaItens.cobrancaId, cobrancasIds)))
      .orderBy(asc(cobrancaItens.id)),
    listarContatosPessoasSistemaNoBanco(tx, pagadoresIds),
  ])

  const assinaturasIds = [
    ...new Set(
      itens
        .map((item) => item.assinaturaId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  const vinculoPorAssinatura = new Map<string, string>()
  let pessoasPorVinculo = new Map<string, { vinculoId: string; pessoaId: string; pessoaNome: string }>()
  if (assinaturasIds.length > 0) {
    const linhasAssinaturas = await tx
      .select({ id: assinaturas.id, vinculoId: assinaturas.vinculoId })
      .from(assinaturas)
      .where(and(eq(assinaturas.espacoId, espacoId), inArray(assinaturas.id, assinaturasIds)))

    const vinculosIds: string[] = []
    for (const assinatura of linhasAssinaturas) {
      vinculoPorAssinatura.set(assinatura.id, assinatura.vinculoId)
      vinculosIds.push(assinatura.vinculoId)
    }
    pessoasPorVinculo = await listarPessoasDosVinculosSistemaNoBanco(tx, vinculosIds)
  }

  const assinaturasPorCobranca = new Map<string, string[]>()
  for (const item of itens) {
    if (!item.assinaturaId) continue
    const lista = assinaturasPorCobranca.get(item.cobrancaId) ?? []
    lista.push(item.assinaturaId)
    assinaturasPorCobranca.set(item.cobrancaId, lista)
  }

  for (const cobranca of elegiveis) {
    if (!cobranca.pagadorId) continue
    const tipoLembrete: TipoLembretePagamento =
      cobranca.vencimento === dataVencimentoAntes ? 'lembrete_antes' : 'lembrete_depois'

    const clientesUnicos = new Map<string, string>()
    for (const assinaturaId of assinaturasPorCobranca.get(cobranca.id) ?? []) {
      const vinculoId = vinculoPorAssinatura.get(assinaturaId)
      if (!vinculoId) continue
      const pessoa = pessoasPorVinculo.get(vinculoId)
      if (!pessoa) continue
      if (!clientesUnicos.has(pessoa.pessoaId)) {
        clientesUnicos.set(pessoa.pessoaId, pessoa.pessoaNome)
      }
    }

    const nomesClientesOrdenados = [...clientesUnicos.values()]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
      .map((nome) => extrairPrimeiroNome(nome))

    const pagador = contatosPagadores.get(cobranca.pagadorId)
    const nomeClienteTexto =
      nomesClientesOrdenados.length > 0
        ? formatarListaNomesCurta(nomesClientesOrdenados)
        : pagador
          ? extrairPrimeiroNome(pagador.nome)
          : ''

    const resultado = await prepararMensagemNoBanco(
      tx,
      { espacoId },
      {
        pessoaId: cobranca.pagadorId,
        modelo: tipoLembrete,
        variaveis: montarVariaveisModelo({
          cliente: nomeClienteTexto || undefined,
          valor: formatarMoedaCentavos(cobranca.valorTotalCentavos),
          vencimento: formatarDataIsoBr(cobranca.vencimento),
          link: cobranca.linkPagamento?.trim() || undefined,
        }),
        origem: { bloco: 'dinheiro', id: cobranca.id },
        chave: chaveIdempotenciaLembreteCobranca(tipoLembrete, cobranca.id, cobranca.vencimento),
      },
      { agora: () => agora, modo: 'sistema' },
    )

    if (!resultado.ok) {
      if (resultado.code === 'SEM_TELEFONE') {
        resumo.ignoradasSemTelefone += 1
        resumo.ignoradasSemTelefoneCobrancasIds.push(cobranca.id)
        registrarAvisoSemTelefone(espacoId, cobranca.id, cobranca.pagadorId)
      } else {
        registrarAvisoErroPreparo(espacoId, cobranca.id, cobranca.pagadorId, resultado.code)
      }
      continue
    }

    if (resultado.dados.criada) {
      resumo.mensagensCriadas += 1
      if (tipoLembrete === 'lembrete_antes') {
        resumo.lembretesAntesCriados += 1
      } else {
        resumo.lembretesDepoisCriados += 1
      }
    } else {
      resumo.mensagensJaExistentes += 1
    }
  }

  if (resumo.truncado) {
    registrarAvisoCorteExecucao(espacoId, resumo)
  }

  return resumo
}
