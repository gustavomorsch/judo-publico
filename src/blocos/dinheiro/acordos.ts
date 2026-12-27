import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm'
import {
  calcularDiasAtrasoCobranca,
  calcularDiferencaDiasIso,
  calcularSaldoCobranca,
  calcularSituacaoCobranca,
  dividirValorEmParcelas,
  formatarMoedaCentavos,
  LIMITE_MAX_ITENS_POR_COBRANCA,
  obterDiaIsoNoFuso,
  ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA,
  type AcordoDto,
  type AcordoRecenteDto,
  type ClienteResumoCobrancaDto,
  type CobrancaAtrasoDto,
  type CobrancaDetalhadaDto,
  type CobrancaItemDto,
  type DetalhesAcordoParcelamento,
  type HistoricoAcordosCobrancaDto,
  type ListaAtrasosDto,
  type ParcelaAcordoDetalhe,
  type RecebimentoDto,
  type ResponsavelAtrasoDto,
  type ResultadoRegistrarAcordoDto,
} from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { descartarMensagensPreparadasPorOrigemNoBanco } from '../comunicacao/index.ts'
import { registrarEvento } from '../nucleo/index.ts'
import {
  listarNomesPessoasNoBanco,
  listarPessoasDosVinculosNoBanco,
} from '../pessoas/index.ts'
import {
  acordos,
  assinaturas,
  cobrancaItens,
  cobrancas,
  recebimentos,
  type Acordo,
  type Cobranca,
  type CobrancaItem,
  type Recebimento,
} from './esquema.ts'
import type { OuvinteCobranca } from './referencias.ts'
import {
  obterHojeEFusoNoEspaco,
  type ExecutorTransacaoDinheiro,
  type ResultadoServicoDinheiro,
} from './servico.ts'
import {
  esquemaParametroIdCobranca,
  esquemaRegistrarAcordo,
  type DadosRegistrarAcordo,
  type EntradaRegistrarAcordo,
} from './validacao.ts'

export const TIPOS_EVENTO_ACORDO = {
  registrado: 'dinheiro.acordo_registrado',
} as const

export const LIMITE_LISTA_ATRASOS = 500
export const LIMITE_ACORDOS_RECENTES = 30

export const MENSAGEM_PARCELAMENTO_COM_REFERENCIA =
  'A taxa de uma inscrição não pode ser parcelada. Combine outra data ou um desconto.'
export const MENSAGEM_PARCELAMENTO_COM_RECEBIMENTO =
  'Registre o acordo depois de desfazer o recebimento ou use nova data'

const CHAVE_PAGADOR_REMOVIDO = '__removido__'

const COLUNAS_COBRANCA = {
  id: cobrancas.id,
  espacoId: cobrancas.espacoId,
  pagadorId: cobrancas.pagadorId,
  vencimento: cobrancas.vencimento,
  valorTotalCentavos: cobrancas.valorTotalCentavos,
  situacao: cobrancas.situacao,
  estadoProvedor: cobrancas.estadoProvedor,
  idExterno: cobrancas.idExterno,
  linkPagamento: cobrancas.linkPagamento,
  pendenciaProvedor: cobrancas.pendenciaProvedor,
  pendenciaProvedorEm: cobrancas.pendenciaProvedorEm,
  motivoCancelamento: cobrancas.motivoCancelamento,
  desfechoDevolucao: cobrancas.desfechoDevolucao,
  saldoDispensadoCentavos: cobrancas.saldoDispensadoCentavos,
  criadoEm: cobrancas.criadoEm,
  atualizadoEm: cobrancas.atualizadoEm,
} as const

const COLUNAS_ITEM_COBRANCA = {
  id: cobrancaItens.id,
  espacoId: cobrancaItens.espacoId,
  cobrancaId: cobrancaItens.cobrancaId,
  assinaturaId: cobrancaItens.assinaturaId,
  tipo: cobrancaItens.tipo,
  descricao: cobrancaItens.descricao,
  competencia: cobrancaItens.competencia,
  motivoAjuste: cobrancaItens.motivoAjuste,
  ofertaId: cobrancaItens.ofertaId,
  referenciaTipo: cobrancaItens.referenciaTipo,
  referenciaId: cobrancaItens.referenciaId,
  valorCentavos: cobrancaItens.valorCentavos,
  criadoEm: cobrancaItens.criadoEm,
  atualizadoEm: cobrancaItens.atualizadoEm,
} as const

const COLUNAS_RECEBIMENTO = {
  id: recebimentos.id,
  espacoId: recebimentos.espacoId,
  cobrancaId: recebimentos.cobrancaId,
  recebidoEm: recebimentos.recebidoEm,
  valorCentavos: recebimentos.valorCentavos,
  taxaCentavos: recebimentos.taxaCentavos,
  forma: recebimentos.forma,
  origem: recebimentos.origem,
  idExterno: recebimentos.idExterno,
  registradoPor: recebimentos.registradoPor,
  desfeitoEm: recebimentos.desfeitoEm,
  desfeitoPor: recebimentos.desfeitoPor,
  criadoEm: recebimentos.criadoEm,
  atualizadoEm: recebimentos.atualizadoEm,
} as const

const COLUNAS_ACORDO = {
  id: acordos.id,
  espacoId: acordos.espacoId,
  cobrancaId: acordos.cobrancaId,
  pagadorId: acordos.pagadorId,
  tipo: acordos.tipo,
  detalhes: acordos.detalhes,
  criadoPor: acordos.criadoPor,
  criadoEm: acordos.criadoEm,
  atualizadoEm: acordos.atualizadoEm,
} as const

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function serializarItem(item: CobrancaItem): CobrancaItemDto {
  return {
    id: item.id,
    espacoId: item.espacoId,
    cobrancaId: item.cobrancaId,
    assinaturaId: item.assinaturaId,
    tipo: item.tipo,
    descricao: item.descricao,
    competencia: item.competencia,
    motivoAjuste: item.motivoAjuste,
    ofertaId: item.ofertaId,
    referenciaTipo: item.referenciaTipo,
    referenciaId: item.referenciaId,
    valorCentavos: item.valorCentavos,
    criadoEm: item.criadoEm.toISOString(),
    atualizadoEm: item.atualizadoEm.toISOString(),
  }
}

function serializarRecebimento(
  recebimento: Recebimento,
  hojeEspaco: string,
  fuso: string,
): RecebimentoDto {
  const podeDesfazer =
    recebimento.origem === 'manual' &&
    recebimento.desfeitoEm === null &&
    obterDiaIsoNoFuso(recebimento.criadoEm, fuso) === hojeEspaco

  return {
    id: recebimento.id,
    espacoId: recebimento.espacoId,
    cobrancaId: recebimento.cobrancaId,
    recebidoEm: recebimento.recebidoEm.toISOString(),
    valorCentavos: recebimento.valorCentavos,
    taxaCentavos: recebimento.taxaCentavos,
    forma: recebimento.forma,
    origem: recebimento.origem,
    registradoPor: recebimento.registradoPor,
    desfeitoEm: recebimento.desfeitoEm ? recebimento.desfeitoEm.toISOString() : null,
    desfeitoPor: recebimento.desfeitoPor,
    podeDesfazer,
    criadoEm: recebimento.criadoEm.toISOString(),
    atualizadoEm: recebimento.atualizadoEm.toISOString(),
  }
}

function serializarAcordo(acordo: Acordo): AcordoDto {
  return {
    id: acordo.id,
    espacoId: acordo.espacoId,
    cobrancaId: acordo.cobrancaId,
    pagadorId: acordo.pagadorId,
    tipo: acordo.tipo,
    detalhes: acordo.detalhes,
    criadoPor: acordo.criadoPor,
    criadoEm: acordo.criadoEm.toISOString(),
    atualizadoEm: acordo.atualizadoEm.toISOString(),
  }
}

function somarRecebimentosAtivos(lista: readonly Recebimento[]): number {
  return lista.reduce((soma, r) => (r.desfeitoEm === null ? soma + r.valorCentavos : soma), 0)
}

function montarCobrancaDetalhada(
  cobranca: Cobranca,
  itens: readonly CobrancaItem[],
  listaRecebimentos: readonly Recebimento[],
  hojeEspaco: string,
  fuso: string,
): CobrancaDetalhadaDto {
  const valorRecebidoCentavos = somarRecebimentosAtivos(listaRecebimentos)
  const saldoCentavos = calcularSaldoCobranca(
    cobranca.valorTotalCentavos,
    valorRecebidoCentavos,
    cobranca.situacao,
  )
  const diasAtraso = calcularDiasAtrasoCobranca({
    vencimento: cobranca.vencimento,
    hoje: hojeEspaco,
    saldoCentavos,
    situacao: cobranca.situacao,
  })
  return {
    id: cobranca.id,
    espacoId: cobranca.espacoId,
    pagadorId: cobranca.pagadorId,
    vencimento: cobranca.vencimento,
    valorTotalCentavos: cobranca.valorTotalCentavos,
    situacao: cobranca.situacao,
    estadoProvedor: cobranca.estadoProvedor,
    idExterno: cobranca.idExterno,
    linkPagamento: cobranca.linkPagamento,
    motivoCancelamento: cobranca.motivoCancelamento,
    valorRecebidoCentavos,
    saldoCentavos,
    diasAtraso,
    emAtraso: diasAtraso > 0,
    dataReferencia: hojeEspaco,
    criadoEm: cobranca.criadoEm.toISOString(),
    atualizadoEm: cobranca.atualizadoEm.toISOString(),
    itens: itens.map(serializarItem),
    recebimentos: listaRecebimentos.map((r) => serializarRecebimento(r, hojeEspaco, fuso)),
  }
}

function mapearErroBancoAcordo(erro: unknown): ResultadoServicoDinheiro<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  if (codigo === '23503') {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Referência não encontrada neste espaço.',
    }
  }
  if (codigo === '23514') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados para o acordo.',
    }
  }
  return null
}

// Lista responsáveis em atraso (uma linha por pagador, do maior atraso para o menor),
// com cobranças em atraso, crianças vinculadas resolvidas em lote (sem N+1) e acordos recentes.
export async function listarAtrasos(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ListaAtrasosDto>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  const dados = await executar(contexto, async (tx) => {
    const { hojeEspaco, fuso } = await obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso)

    const [linhasBrutas, listaAcordosRecentes] = await Promise.all([
      tx
        .select(COLUNAS_COBRANCA)
        .from(cobrancas)
        .where(
          and(
            eq(cobrancas.espacoId, contexto.espacoId),
            inArray(cobrancas.situacao, ['aberta', 'parcial']),
            lt(cobrancas.vencimento, hojeEspaco),
          ),
        )
        .orderBy(asc(cobrancas.vencimento), asc(cobrancas.id))
        .limit(LIMITE_LISTA_ATRASOS + 1),
      tx
        .select(COLUNAS_ACORDO)
        .from(acordos)
        .where(eq(acordos.espacoId, contexto.espacoId))
        .orderBy(desc(acordos.criadoEm), desc(acordos.id))
        .limit(LIMITE_ACORDOS_RECENTES),
    ])

    const truncado = linhasBrutas.length > LIMITE_LISTA_ATRASOS
    const cobrancasAtrasoBrutas = truncado
      ? linhasBrutas.slice(0, LIMITE_LISTA_ATRASOS)
      : linhasBrutas

    const cobrancasAtrasoIds = new Set(cobrancasAtrasoBrutas.map((c) => c.id))
    const cobrancasRecentesFaltantesIds = [
      ...new Set(
        listaAcordosRecentes
          .map((a) => a.cobrancaId)
          .filter((id) => !cobrancasAtrasoIds.has(id)),
      ),
    ]

    const cobrancasRecentesExtras =
      cobrancasRecentesFaltantesIds.length > 0
        ? await tx
            .select(COLUNAS_COBRANCA)
            .from(cobrancas)
            .where(
              and(
                eq(cobrancas.espacoId, contexto.espacoId),
                inArray(cobrancas.id, cobrancasRecentesFaltantesIds),
              ),
            )
        : []

    const todasCobrancas = [...cobrancasAtrasoBrutas, ...cobrancasRecentesExtras]
    const mapaCobrancas = new Map(todasCobrancas.map((c) => [c.id, c]))
    const todasCobrancasIds = todasCobrancas.map((c) => c.id)

    const pagadoresIds = [
      ...new Set(
        [
          ...todasCobrancas.map((c) => c.pagadorId),
          ...listaAcordosRecentes.map((a) => a.pagadorId),
        ].filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]

    const [listaItens, listaRecebimentos, listaAcordosAtraso, nomesPagadores] = await Promise.all([
      todasCobrancasIds.length > 0
        ? tx
            .select(COLUNAS_ITEM_COBRANCA)
            .from(cobrancaItens)
            .where(
              and(
                eq(cobrancaItens.espacoId, contexto.espacoId),
                inArray(cobrancaItens.cobrancaId, todasCobrancasIds),
              ),
            )
            .orderBy(asc(cobrancaItens.id))
        : Promise.resolve([]),
      todasCobrancasIds.length > 0
        ? tx
            .select(COLUNAS_RECEBIMENTO)
            .from(recebimentos)
            .where(
              and(
                eq(recebimentos.espacoId, contexto.espacoId),
                inArray(recebimentos.cobrancaId, todasCobrancasIds),
              ),
            )
            .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id))
        : Promise.resolve([]),
      cobrancasAtrasoBrutas.length > 0
        ? tx
            .select(COLUNAS_ACORDO)
            .from(acordos)
            .where(
              and(
                eq(acordos.espacoId, contexto.espacoId),
                inArray(
                  acordos.cobrancaId,
                  cobrancasAtrasoBrutas.map((c) => c.id),
                ),
              ),
            )
            .orderBy(asc(acordos.criadoEm), asc(acordos.id))
        : Promise.resolve([]),
      listarNomesPessoasNoBanco(tx, contexto.espacoId, pagadoresIds),
    ])

    const itensPorCobranca = new Map<string, CobrancaItem[]>()
    for (const item of listaItens) {
      const lista = itensPorCobranca.get(item.cobrancaId) ?? []
      lista.push(item)
      itensPorCobranca.set(item.cobrancaId, lista)
    }

    const recebimentosPorCobranca = new Map<string, Recebimento[]>()
    for (const rec of listaRecebimentos) {
      const lista = recebimentosPorCobranca.get(rec.cobrancaId) ?? []
      lista.push(rec)
      recebimentosPorCobranca.set(rec.cobrancaId, lista)
    }

    const acordosPorCobranca = new Map<string, AcordoDto[]>()
    for (const acordo of listaAcordosAtraso) {
      const lista = acordosPorCobranca.get(acordo.cobrancaId) ?? []
      lista.push(serializarAcordo(acordo))
      acordosPorCobranca.set(acordo.cobrancaId, lista)
    }

    // Resolve clientes (crianças) das cobranças em atraso em lote, sem N+1.
    const assinaturasIds = [
      ...new Set(
        cobrancasAtrasoBrutas.flatMap((c) =>
          (itensPorCobranca.get(c.id) ?? [])
            .map((i) => i.assinaturaId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      ),
    ]

    const vinculoPorAssinatura = new Map<string, string>()
    let pessoasPorVinculo = new Map<
      string,
      { vinculoId: string; pessoaId: string; pessoaNome: string }
    >()
    if (assinaturasIds.length > 0) {
      const linhasAssinaturas = await tx
        .select({ id: assinaturas.id, vinculoId: assinaturas.vinculoId })
        .from(assinaturas)
        .where(
          and(eq(assinaturas.espacoId, contexto.espacoId), inArray(assinaturas.id, assinaturasIds)),
        )

      const vinculosIds: string[] = []
      for (const a of linhasAssinaturas) {
        vinculoPorAssinatura.set(a.id, a.vinculoId)
        vinculosIds.push(a.vinculoId)
      }
      pessoasPorVinculo = await listarPessoasDosVinculosNoBanco(tx, contexto.espacoId, vinculosIds)
    }

    const gruposPagadores = new Map<
      string,
      {
        pagadorId: string | null
        pagadorNome: string | null
        totalEmAtrasoCentavos: number
        vencimentoMaisAntigo: string
        clientesMapa: Map<string, ClienteResumoCobrancaDto>
        cobrancas: CobrancaAtrasoDto[]
      }
    >()

    let totalEmAtrasoGeral = 0
    let quantidadeCobrancasEmAtraso = 0

    for (const cobranca of cobrancasAtrasoBrutas) {
      const itens = itensPorCobranca.get(cobranca.id) ?? []
      const recs = recebimentosPorCobranca.get(cobranca.id) ?? []
      const detalhada = montarCobrancaDetalhada(cobranca, itens, recs, hojeEspaco, fuso)
      if (!detalhada.emAtraso || detalhada.saldoCentavos <= 0) {
        continue
      }

      totalEmAtrasoGeral += detalhada.saldoCentavos
      quantidadeCobrancasEmAtraso += 1

      const chave = cobranca.pagadorId ?? CHAVE_PAGADOR_REMOVIDO
      let grupo = gruposPagadores.get(chave)
      if (!grupo) {
        grupo = {
          pagadorId: cobranca.pagadorId,
          pagadorNome: cobranca.pagadorId ? (nomesPagadores.get(cobranca.pagadorId) ?? null) : null,
          totalEmAtrasoCentavos: 0,
          vencimentoMaisAntigo: cobranca.vencimento,
          clientesMapa: new Map(),
          cobrancas: [],
        }
        gruposPagadores.set(chave, grupo)
      }

      grupo.totalEmAtrasoCentavos += detalhada.saldoCentavos
      if (cobranca.vencimento < grupo.vencimentoMaisAntigo) {
        grupo.vencimentoMaisAntigo = cobranca.vencimento
      }

      for (const item of itens) {
        if (!item.assinaturaId) continue
        const vinculoId = vinculoPorAssinatura.get(item.assinaturaId)
        if (!vinculoId) continue
        const pessoa = pessoasPorVinculo.get(vinculoId)
        if (!pessoa) continue
        if (!grupo.clientesMapa.has(pessoa.pessoaId)) {
          grupo.clientesMapa.set(pessoa.pessoaId, {
            id: pessoa.pessoaId,
            nome: pessoa.pessoaNome,
          })
        }
      }

      grupo.cobrancas.push({
        ...detalhada,
        acordos: acordosPorCobranca.get(cobranca.id) ?? [],
      })
    }

    const responsaveis: ResponsavelAtrasoDto[] = [...gruposPagadores.values()]
      .map((grupo) => ({
        pagadorId: grupo.pagadorId,
        pagadorNome: grupo.pagadorNome,
        totalEmAtrasoCentavos: grupo.totalEmAtrasoCentavos,
        diasAtrasoMaisAntigo: calcularDiferencaDiasIso(grupo.vencimentoMaisAntigo, hojeEspaco),
        vencimentoMaisAntigo: grupo.vencimentoMaisAntigo,
        quantidadeCobrancas: grupo.cobrancas.length,
        clientes: [...grupo.clientesMapa.values()].sort((a, b) =>
          a.nome.localeCompare(b.nome, 'pt-BR'),
        ),
        cobrancas: grupo.cobrancas,
      }))
      .sort(
        (a, b) =>
          b.diasAtrasoMaisAntigo - a.diasAtrasoMaisAntigo ||
          b.totalEmAtrasoCentavos - a.totalEmAtrasoCentavos ||
          (a.pagadorNome ?? '\uffff').localeCompare(b.pagadorNome ?? '\uffff', 'pt-BR') ||
          (a.pagadorId ?? '').localeCompare(b.pagadorId ?? ''),
      )

    const acordosRecentes: AcordoRecenteDto[] = []
    for (const acordo of listaAcordosRecentes) {
      const cobranca = mapaCobrancas.get(acordo.cobrancaId)
      if (!cobranca) continue
      const detalhada = montarCobrancaDetalhada(
        cobranca,
        itensPorCobranca.get(cobranca.id) ?? [],
        recebimentosPorCobranca.get(cobranca.id) ?? [],
        hojeEspaco,
        fuso,
      )
      const pagadorIdEfetivo = acordo.pagadorId ?? cobranca.pagadorId
      acordosRecentes.push({
        acordo: serializarAcordo(acordo),
        pagadorNome: pagadorIdEfetivo ? (nomesPagadores.get(pagadorIdEfetivo) ?? null) : null,
        cobranca: detalhada,
      })
    }

    return {
      dataReferencia: hojeEspaco,
      fuso,
      resumo: {
        quantidadeResponsaveis: responsaveis.length,
        quantidadeCobrancas: quantidadeCobrancasEmAtraso,
        totalEmAtrasoCentavos: totalEmAtrasoGeral,
      },
      responsaveis,
      acordosRecentes,
      limite: LIMITE_LISTA_ATRASOS,
      truncado,
    }
  })

  return { ok: true, dados }
}

export async function obterHistoricoAcordosCobranca(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<HistoricoAcordosCobrancaDto>> {
  const param = esquemaParametroIdCobranca.safeParse({ id: cobrancaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de cobrança inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  return executar(contexto, async (tx) => {
    const [{ hojeEspaco, fuso }, encontradas] = await Promise.all([
      obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso),
      tx
        .select(COLUNAS_COBRANCA)
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, param.data.id)))
        .limit(1),
    ])

    const atual = encontradas[0]
    if (!atual) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Cobrança não encontrada neste espaço.',
      }
    }

    const [itensCobranca, recebimentosCobranca, acordosCobranca, nomesPagadores] = await Promise.all([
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
      tx
        .select(COLUNAS_ACORDO)
        .from(acordos)
        .where(and(eq(acordos.espacoId, contexto.espacoId), eq(acordos.cobrancaId, atual.id)))
        .orderBy(asc(acordos.criadoEm), asc(acordos.id)),
      atual.pagadorId
        ? listarNomesPessoasNoBanco(tx, contexto.espacoId, [atual.pagadorId])
        : Promise.resolve(new Map<string, string>()),
    ])

    const parcelasIds = [
      ...new Set(
        acordosCobranca.flatMap((ac) => {
          if (ac.tipo !== 'parcelamento') return []
          const detalhes = ac.detalhes as DetalhesAcordoParcelamento
          return Array.isArray(detalhes.parcelas)
            ? detalhes.parcelas.map((p) => p.cobrancaId).filter(Boolean)
            : []
        }),
      ),
    ]

    let parcelasDetalhadas: CobrancaDetalhadaDto[] = []
    if (parcelasIds.length > 0) {
      const [cobrancasParcelas, itensParcelas, recsParcelas] = await Promise.all([
        tx
          .select(COLUNAS_COBRANCA)
          .from(cobrancas)
          .where(and(eq(cobrancas.espacoId, contexto.espacoId), inArray(cobrancas.id, parcelasIds)))
          .orderBy(asc(cobrancas.vencimento), asc(cobrancas.id)),
        tx
          .select(COLUNAS_ITEM_COBRANCA)
          .from(cobrancaItens)
          .where(
            and(
              eq(cobrancaItens.espacoId, contexto.espacoId),
              inArray(cobrancaItens.cobrancaId, parcelasIds),
            ),
          )
          .orderBy(asc(cobrancaItens.id)),
        tx
          .select(COLUNAS_RECEBIMENTO)
          .from(recebimentos)
          .where(
            and(
              eq(recebimentos.espacoId, contexto.espacoId),
              inArray(recebimentos.cobrancaId, parcelasIds),
            ),
          )
          .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
      ])

      const itensMapa = new Map<string, CobrancaItem[]>()
      for (const item of itensParcelas) {
        const lista = itensMapa.get(item.cobrancaId) ?? []
        lista.push(item)
        itensMapa.set(item.cobrancaId, lista)
      }

      const recsMapa = new Map<string, Recebimento[]>()
      for (const rec of recsParcelas) {
        const lista = recsMapa.get(rec.cobrancaId) ?? []
        lista.push(rec)
        recsMapa.set(rec.cobrancaId, lista)
      }

      parcelasDetalhadas = cobrancasParcelas.map((p) =>
        montarCobrancaDetalhada(
          p,
          itensMapa.get(p.id) ?? [],
          recsMapa.get(p.id) ?? [],
          hojeEspaco,
          fuso,
        ),
      )
    }

    return {
      ok: true as const,
      dados: {
        dataReferencia: hojeEspaco,
        fuso,
        cobranca: montarCobrancaDetalhada(
          atual,
          itensCobranca,
          recebimentosCobranca,
          hojeEspaco,
          fuso,
        ),
        pagadorNome: atual.pagadorId ? (nomesPagadores.get(atual.pagadorId) ?? null) : null,
        acordos: acordosCobranca.map(serializarAcordo),
        parcelas: parcelasDetalhadas,
      },
    }
  })
}

export async function registrarAcordoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  cobrancaId: string,
  dados: DadosRegistrarAcordo,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ResultadoRegistrarAcordoDto>> {
  const agora = opcoes.agora ?? new Date()

  // Trava a cobrança para serializar acordos, recebimentos e cancelamentos concorrentes.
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
  if (atual.estadoProvedor !== null) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível registrar acordo em cobrança enviada ao provedor de pagamento.',
    }
  }
  if (atual.situacao === 'paga') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível registrar acordo em uma cobrança já paga.',
    }
  }
  if (atual.situacao === 'cancelada') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível registrar acordo em uma cobrança cancelada.',
    }
  }

  const [{ hojeEspaco, fuso }, itensExistentes, recebimentosExistentes] = await Promise.all([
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

  const totalRecebidoAtivo = somarRecebimentosAtivos(recebimentosExistentes)

  if (dados.tipo === 'nova_data') {
    if (dados.vencimentoNovo < hojeEspaco) {
      const mensagem = 'A nova data deve ser hoje ou posterior.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { vencimentoNovo: [mensagem] },
      }
    }
    if (dados.vencimentoNovo === atual.vencimento) {
      const mensagem = 'Informe uma data diferente do vencimento atual.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { vencimentoNovo: [mensagem] },
      }
    }

    const [cobrancaAtualizada] = await tx
      .update(cobrancas)
      .set({ vencimento: dados.vencimentoNovo })
      .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
      .returning(COLUNAS_COBRANCA)

    await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, {
      bloco: 'dinheiro',
      id: atual.id,
    })

    const detalhesNovaData = {
      vencimentoOriginal: atual.vencimento,
      vencimentoNovo: dados.vencimentoNovo,
    }

    const [acordoCriado] = await tx
      .insert(acordos)
      .values({
        espacoId: contexto.espacoId,
        cobrancaId: atual.id,
        pagadorId: atual.pagadorId,
        tipo: 'nova_data',
        detalhes: detalhesNovaData,
        criadoPor: contexto.usuarioId,
      })
      .returning(COLUNAS_ACORDO)

    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_ACORDO.registrado,
      pessoaId: atual.pagadorId,
      alvoTipo: 'cobranca',
      alvoId: atual.id,
      dados: {
        acordoId: acordoCriado!.id,
        cobrancaId: atual.id,
        pagadorId: atual.pagadorId,
        tipo: 'nova_data',
        vencimentoOriginal: atual.vencimento,
        vencimentoNovo: dados.vencimentoNovo,
      },
    })

    return {
      ok: true,
      dados: {
        acordo: serializarAcordo(acordoCriado!),
        cobranca: montarCobrancaDetalhada(
          cobrancaAtualizada!,
          itensExistentes,
          recebimentosExistentes,
          hojeEspaco,
          fuso,
        ),
        parcelas: [],
      },
    }
  }

  if (dados.tipo === 'desconto') {
    if (itensExistentes.length >= LIMITE_MAX_ITENS_POR_COBRANCA) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Esta cobrança atingiu o limite máximo de itens.',
      }
    }

    const novoTotal = atual.valorTotalCentavos - dados.valorCentavos
    if (novoTotal < 1) {
      const mensagem = 'O desconto não pode deixar o total da cobrança abaixo de R$ 0,01.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { valorCentavos: [mensagem] },
      }
    }
    if (novoTotal < totalRecebidoAtivo) {
      const mensagem = `O desconto não pode deixar o total abaixo do valor já recebido (${formatarMoedaCentavos(totalRecebidoAtivo)}).`
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { valorCentavos: [mensagem] },
      }
    }

    const novaSituacao = calcularSituacaoCobranca(novoTotal, totalRecebidoAtivo, false)
    const descricaoAjuste = `Desconto de acordo (${ROTULOS_MOTIVO_AJUSTE_ITEM_COBRANCA[dados.motivo]})`

    const [itemAjusteCriado] = await tx
      .insert(cobrancaItens)
      .values({
        espacoId: contexto.espacoId,
        cobrancaId: atual.id,
        assinaturaId: null,
        tipo: 'ajuste',
        descricao: descricaoAjuste,
        competencia: null,
        motivoAjuste: dados.motivo,
        valorCentavos: -dados.valorCentavos,
      })
      .returning(COLUNAS_ITEM_COBRANCA)

    const [cobrancaAtualizada] = await tx
      .update(cobrancas)
      .set({
        valorTotalCentavos: novoTotal,
        situacao: novaSituacao,
      })
      .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
      .returning(COLUNAS_COBRANCA)

    await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, {
      bloco: 'dinheiro',
      id: atual.id,
    })

    const detalhesDesconto = {
      itemAjusteId: itemAjusteCriado!.id,
      valorDescontoCentavos: dados.valorCentavos,
      motivo: dados.motivo,
      valorTotalAnteriorCentavos: atual.valorTotalCentavos,
      valorTotalNovoCentavos: novoTotal,
    }

    const [acordoCriado] = await tx
      .insert(acordos)
      .values({
        espacoId: contexto.espacoId,
        cobrancaId: atual.id,
        pagadorId: atual.pagadorId,
        tipo: 'desconto',
        detalhes: detalhesDesconto,
        criadoPor: contexto.usuarioId,
      })
      .returning(COLUNAS_ACORDO)

    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_ACORDO.registrado,
      pessoaId: atual.pagadorId,
      alvoTipo: 'cobranca',
      alvoId: atual.id,
      dados: {
        acordoId: acordoCriado!.id,
        cobrancaId: atual.id,
        pagadorId: atual.pagadorId,
        tipo: 'desconto',
        itemAjusteId: itemAjusteCriado!.id,
        valorDescontoCentavos: dados.valorCentavos,
        motivo: dados.motivo,
        valorTotalAnteriorCentavos: atual.valorTotalCentavos,
        valorTotalNovoCentavos: novoTotal,
        situacaoAnterior: atual.situacao,
        situacaoNova: novaSituacao,
      },
    })

    const todosItens = [...itensExistentes, itemAjusteCriado!]
    return {
      ok: true,
      dados: {
        acordo: serializarAcordo(acordoCriado!),
        cobranca: montarCobrancaDetalhada(
          cobrancaAtualizada!,
          todosItens,
          recebimentosExistentes,
          hojeEspaco,
          fuso,
        ),
        parcelas: [],
      },
    }
  }

  // Tipo: parcelamento
  // As parcelas seriam cobranças novas, sem a ligação que confirma a inscrição quando a taxa é paga (DIN.18).
  if (itensExistentes.some((item) => item.referenciaId !== null)) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: MENSAGEM_PARCELAMENTO_COM_REFERENCIA,
    }
  }
  if (atual.situacao === 'parcial' || totalRecebidoAtivo > 0) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: MENSAGEM_PARCELAMENTO_COM_RECEBIMENTO,
    }
  }
  if (!atual.pagadorId) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível parcelar uma cobrança sem responsável vinculado.',
    }
  }

  const quantidadeParcelas = dados.vencimentos.length
  if (dados.vencimentos[0]! < hojeEspaco) {
    const mensagem = 'A primeira parcela deve vencer hoje ou depois.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { vencimentos: [mensagem] },
    }
  }

  if (Math.floor(atual.valorTotalCentavos / quantidadeParcelas) < 1) {
    const mensagem = 'O saldo é muito baixo para dividir nesta quantidade de parcelas.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { vencimentos: [mensagem] },
    }
  }

  const valoresParcelas = dividirValorEmParcelas(atual.valorTotalCentavos, quantidadeParcelas)

  const [cobrancaCancelada] = await tx
    .update(cobrancas)
    .set({
      situacao: 'cancelada',
      motivoCancelamento: 'acordo',
    })
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
    .returning(COLUNAS_COBRANCA)

  await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, {
    bloco: 'dinheiro',
    id: atual.id,
  })

  const cobrancasParcelasCriadas = await tx
    .insert(cobrancas)
    .values(
      valoresParcelas.map((valorCentavos, indice) => ({
        espacoId: contexto.espacoId,
        pagadorId: atual.pagadorId,
        vencimento: dados.vencimentos[indice]!,
        valorTotalCentavos: valorCentavos,
        situacao: 'aberta' as const,
        estadoProvedor: null,
        idExterno: null,
        linkPagamento: null,
        motivoCancelamento: null,
      })),
    )
    .returning(COLUNAS_COBRANCA)

  const itensParcelasCriados = await tx
    .insert(cobrancaItens)
    .values(
      cobrancasParcelasCriadas.map((parcela, indice) => ({
        espacoId: contexto.espacoId,
        cobrancaId: parcela.id,
        assinaturaId: null,
        tipo: 'parcela' as const,
        descricao: `Parcela ${indice + 1}/${quantidadeParcelas} de acordo`,
        competencia: null,
        motivoAjuste: null,
        valorCentavos: parcela.valorTotalCentavos,
      })),
    )
    .returning(COLUNAS_ITEM_COBRANCA)

  const itemPorParcelaId = new Map(itensParcelasCriados.map((item) => [item.cobrancaId, item]))
  const parcelasResumo: ParcelaAcordoDetalhe[] = cobrancasParcelasCriadas.map((parcela, indice) => ({
    cobrancaId: parcela.id,
    numero: indice + 1,
    vencimento: parcela.vencimento,
    valorCentavos: parcela.valorTotalCentavos,
  }))

  const detalhesParcelamento: DetalhesAcordoParcelamento = {
    cobrancaOriginalId: atual.id,
    valorOriginalCentavos: atual.valorTotalCentavos,
    quantidadeParcelas,
    parcelas: parcelasResumo,
  }

  const [acordoCriado] = await tx
    .insert(acordos)
    .values({
      espacoId: contexto.espacoId,
      cobrancaId: atual.id,
      pagadorId: atual.pagadorId,
      tipo: 'parcelamento',
      detalhes: detalhesParcelamento,
      criadoPor: contexto.usuarioId,
    })
    .returning(COLUNAS_ACORDO)

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_ACORDO.registrado,
    pessoaId: atual.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: atual.id,
    dados: {
      acordoId: acordoCriado!.id,
      cobrancaOriginalId: atual.id,
      pagadorId: atual.pagadorId,
      tipo: 'parcelamento',
      valorOriginalCentavos: atual.valorTotalCentavos,
      quantidadeParcelas,
      parcelasIds: parcelasResumo.map((p) => p.cobrancaId),
      situacaoAnterior: atual.situacao,
      situacaoNova: 'cancelada',
      motivoCancelamento: 'acordo',
    },
  })

  const parcelasDetalhadas = cobrancasParcelasCriadas.map((parcela) =>
    montarCobrancaDetalhada(
      parcela,
      itemPorParcelaId.has(parcela.id) ? [itemPorParcelaId.get(parcela.id)!] : [],
      [],
      hojeEspaco,
      fuso,
    ),
  )

  return {
    ok: true,
    dados: {
      acordo: serializarAcordo(acordoCriado!),
      cobranca: montarCobrancaDetalhada(
        cobrancaCancelada!,
        itensExistentes,
        recebimentosExistentes,
        hojeEspaco,
        fuso,
      ),
      parcelas: parcelasDetalhadas,
    },
  }
}

export async function registrarAcordo(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  entrada: EntradaRegistrarAcordo,
  opcoes: { agora?: Date; ouvinte?: OuvinteCobranca } = {},
): Promise<ResultadoServicoDinheiro<ResultadoRegistrarAcordoDto>> {
  const param = esquemaParametroIdCobranca.safeParse({ id: cobrancaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de cobrança inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaRegistrarAcordo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados para o acordo.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, async (tx) => {
      const resultado = await registrarAcordoNoBanco(tx, contexto, param.data.id, validado.data, opcoes)
      // Desconto que iguala o total ao que já foi recebido também quita a cobrança.
      if (resultado.ok && resultado.dados.cobranca.situacao === 'paga') {
        await opcoes.ouvinte?.aoPagar(tx, contexto, param.data.id)
      }
      return resultado
    })
  } catch (erro) {
    const mapeado = mapearErroBancoAcordo(erro)
    if (mapeado) return mapeado
    throw erro
  }
}
