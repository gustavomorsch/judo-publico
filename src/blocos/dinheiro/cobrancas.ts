import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import {
  adicionarMesesCompetenciaIso,
  calcularDiasAtrasoCobranca,
  calcularSaldoCobranca,
  calcularSituacaoCobranca,
  formatarMoedaCentavos,
  LIMITE_MAX_ITENS_POR_COBRANCA,
  LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS,
  montarDescricaoItemCobranca,
  obterCompetenciaIso,
  obterDiaIsoNoFuso,
  obterMesIso,
  resolverSugestaoOfertaAvulsa,
  somarDiasIso,
  type ClienteResumoCobrancaDto,
  type CobrancaDetalhadaDto,
  type CobrancaItemDto,
  type CobrancaMesDto,
  type FiltroCobrancaMes,
  type ListaCobrancasMesDto,
  type OrigemRecebimento,
  type RecebimentoDto,
  type ResumoEmAbertoCobrancasDto,
  type SituacaoCobranca,
  type SituacaoCobrancasMesPessoaDto,
  type SituacaoMesPessoa,
  type SugestaoOfertaAvulsa,
} from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { descartarMensagensPreparadasPorOrigemNoBanco } from '../comunicacao/index.ts'
import { registrarEvento } from '../nucleo/index.ts'
import {
  listarIdsVinculosPessoaNoBanco,
  listarNomesPessoasNoBanco,
  listarPessoasDosVinculosNoBanco,
  pessoaExisteNoBanco,
} from '../pessoas/index.ts'
import type { OuvinteCobranca, ReferenciaCobranca } from './referencias.ts'
import {
  assinaturas,
  cobrancaItens,
  cobrancas,
  ofertas,
  recebimentos,
  type Cobranca,
  type CobrancaItem,
  type Recebimento,
} from './esquema.ts'
import {
  obterHojeEFusoNoEspaco,
  obterHojeNoEspaco,
  obterOferta,
  obterPrecoVigente,
  type ExecutorTransacaoDinheiro,
  type ResultadoServicoDinheiro,
} from './servico.ts'
import {
  esquemaCancelarCobranca,
  esquemaConsultaEmAbertoCobrancasQuery,
  esquemaCriarCobranca,
  esquemaCriarCobrancaAvulsa,
  esquemaListarCobrancasMesQuery,
  esquemaListarCobrancasQuery,
  esquemaParametroDesfazerRecebimento,
  esquemaParametroIdCobranca,
  esquemaRegistrarRecebimento,
  esquemaSituacaoMesPessoa,
  type DadosCriarCobranca,
  type DadosCriarCobrancaAvulsa,
  type DadosRegistrarRecebimento,
  type EntradaCancelarCobranca,
  type EntradaCriarCobranca,
  type EntradaCriarCobrancaAvulsa,
  type EntradaRegistrarRecebimento,
} from './validacao.ts'

export const TIPOS_EVENTO_COBRANCA = {
  criada: 'dinheiro.cobranca_criada',
  gerada: 'dinheiro.cobranca_gerada',
  recebimentoRegistrado: 'dinheiro.recebimento_registrado',
  pagamentoRecebido: 'dinheiro.pagamento_recebido',
  estornoPendente: 'dinheiro.estorno_pendente',
  pagamentoDivergente: 'dinheiro.pagamento_divergente',
  pendenciaProvedorConferida: 'dinheiro.pendencia_provedor_conferida',
  recebimentoDesfeito: 'dinheiro.recebimento_desfeito',
  cancelada: 'dinheiro.cobranca_cancelada',
  saldoDispensado: 'dinheiro.saldo_dispensado',
  saldoRetomado: 'dinheiro.saldo_retomado',
} as const

export const CHAVE_TRAVA_GERACAO_COBRANCAS = 'dinheiro.gerar_cobrancas'

export const LIMITE_LISTA_COBRANCAS = 500
export const LIMITE_LISTA_COBRANCAS_MES = 500

export interface ResultadoRegistrarRecebimento {
  recebimento: RecebimentoDto
  cobranca: CobrancaDetalhadaDto
}

export type ResultadoDesfazerRecebimento = ResultadoRegistrarRecebimento

export interface ResultadoListarCobrancas {
  dataReferencia: string
  cobrancas: CobrancaDetalhadaDto[]
  resumoEmAberto: ResumoEmAbertoCobrancasDto
}

export const COLUNAS_COBRANCA = {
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

export const COLUNAS_ITEM_COBRANCA = {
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

export const COLUNAS_RECEBIMENTO = {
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
    idExterno: recebimento.idExterno,
    registradoPor: recebimento.registradoPor,
    desfeitoEm: recebimento.desfeitoEm ? recebimento.desfeitoEm.toISOString() : null,
    desfeitoPor: recebimento.desfeitoPor,
    podeDesfazer,
    criadoEm: recebimento.criadoEm.toISOString(),
    atualizadoEm: recebimento.atualizadoEm.toISOString(),
  }
}

function somarRecebimentosAtivos(listaRecebimentos: readonly Recebimento[]): number {
  return listaRecebimentos.reduce(
    (soma, r) => (r.desfeitoEm === null ? soma + r.valorCentavos : soma),
    0,
  )
}

export function montarCobrancaDetalhada(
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
    pendenciaProvedor: cobranca.pendenciaProvedor,
    pendenciaProvedorEm: cobranca.pendenciaProvedorEm ? cobranca.pendenciaProvedorEm.toISOString() : null,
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

function mapearErroBancoCobranca(erro: unknown): ResultadoServicoDinheiro<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  if (codigo === '23505') {
    const constraint =
      erro && typeof erro === 'object' && 'constraint' in erro && typeof erro.constraint === 'string'
        ? erro.constraint
        : erro &&
            typeof erro === 'object' &&
            'cause' in erro &&
            erro.cause &&
            typeof erro.cause === 'object' &&
            'constraint' in erro.cause &&
            typeof erro.cause.constraint === 'string'
          ? erro.cause.constraint
          : null
    if (constraint === 'cobranca_itens_espaco_assinatura_competencia_uidx') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe um item de cobrança para esta assinatura nesta competência.',
      }
    }
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Já existe uma cobrança com este identificador externo.',
    }
  }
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
      message: 'Verifique os dados informados.',
    }
  }
  return null
}

function primeiroDiaDoMes(dataIso: string): string {
  return `${dataIso.slice(0, 7)}-01`
}

export interface ItemCobrancaGeradoEntrada {
  assinaturaId: string
  descricao: string
  competencia: string
  valorCentavos: number
}

export interface ResultadoPersistenciaGrupoCobranca {
  cobrancaId: string | null
  cobrancasCriadas: number
  cobrancasAtualizadas: number
  itensCriados: number
  itensJaExistentes: number
}

export async function adquirirTravaGeracaoCobrancasEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(${CHAVE_TRAVA_GERACAO_COBRANCAS}), pg_catalog.hashtext(${espacoId}))`,
  )
}

async function buscarCobrancaElegivelParaAgruparNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pagadorId: string,
  vencimento: string,
  modo: 'sistema' | 'usuario',
): Promise<Cobranca | null> {
  const semRecebimento =
    modo === 'sistema'
      ? sql`not privado.cobranca_tem_recebimento(${cobrancas.id})`
      : sql`not exists (
          select 1
          from public.recebimentos r
          where r.espaco_id = ${espacoId}::uuid
            and r.cobranca_id = ${cobrancas.id}
            and r.desfeito_em is null
        )`

  const semAcordo =
    modo === 'sistema'
      ? sql`not privado.cobranca_tem_acordo(${cobrancas.id})`
      : sql`not exists (
          select 1
          from public.acordos a
          where a.espaco_id = ${espacoId}::uuid
            and a.cobranca_id = ${cobrancas.id}
        )`

  const somenteItensRegulares = sql`not exists (
    select 1
    from public.cobranca_itens ci
    where ci.espaco_id = ${espacoId}::uuid
      and ci.cobranca_id = ${cobrancas.id}
      and ci.tipo <> 'regular'
  )`

  const encontradas = await tx
    .select(COLUNAS_COBRANCA)
    .from(cobrancas)
    .where(
      and(
        eq(cobrancas.espacoId, espacoId),
        eq(cobrancas.pagadorId, pagadorId),
        eq(cobrancas.vencimento, vencimento),
        eq(cobrancas.situacao, 'aberta'),
        isNull(cobrancas.estadoProvedor),
        semRecebimento,
        semAcordo,
        somenteItensRegulares,
      ),
    )
    .orderBy(asc(cobrancas.criadoEm), asc(cobrancas.id))
    .for('update')
    .limit(1)

  return encontradas[0] ?? null
}

function dividirLotesPorLimites(
  itens: readonly ItemCobrancaGeradoEntrada[],
): ItemCobrancaGeradoEntrada[][] {
  const lotes: ItemCobrancaGeradoEntrada[][] = []
  let atual: ItemCobrancaGeradoEntrada[] = []
  let somaAtual = 0

  for (const item of itens) {
    const estouraQuantidade = atual.length >= LIMITE_MAX_ITENS_POR_COBRANCA
    const estouraValor = somaAtual + item.valorCentavos > LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS
    if (atual.length > 0 && (estouraQuantidade || estouraValor)) {
      lotes.push(atual)
      atual = []
      somaAtual = 0
    }
    atual.push(item)
    somaAtual += item.valorCentavos
  }
  if (atual.length > 0) {
    lotes.push(atual)
  }
  return lotes
}

export async function persistirGrupoItensCobrancaNoBanco(
  tx: TransacaoNodePg,
  params: {
    espacoId: string
    pagadorId: string
    vencimento: string
    itens: readonly ItemCobrancaGeradoEntrada[]
    modo: 'sistema' | 'usuario'
    origem: 'rotina_diaria' | 'assinatura_creditos'
    contextoEvento: ContextoSessao | { espacoId: string }
  },
): Promise<ResultadoPersistenciaGrupoCobranca> {
  const acumulado: ResultadoPersistenciaGrupoCobranca = {
    cobrancaId: null,
    cobrancasCriadas: 0,
    cobrancasAtualizadas: 0,
    itensCriados: 0,
    itensJaExistentes: 0,
  }
  if (params.itens.length === 0) return acumulado

  const lotes = dividirLotesPorLimites(params.itens)

  for (const lote of lotes) {
    const somaLote = lote.reduce((soma, item) => soma + item.valorCentavos, 0)
    const existente = await buscarCobrancaElegivelParaAgruparNoBanco(
      tx,
      params.espacoId,
      params.pagadorId,
      params.vencimento,
      params.modo,
    )

    let podeAgruparNaExistente = false
    if (existente) {
      const contagem = await tx.execute<{ total: number }>(sql`
        select count(*)::int as total
        from public.cobranca_itens i
        where i.espaco_id = ${params.espacoId}::uuid
          and i.cobranca_id = ${existente.id}::uuid
      `)
      const qtdAtual = Number(contagem.rows[0]?.total ?? 0)
      if (
        qtdAtual + lote.length <= LIMITE_MAX_ITENS_POR_COBRANCA &&
        existente.valorTotalCentavos + somaLote <= LIMITE_MAX_VALOR_TOTAL_COBRANCA_CENTAVOS
      ) {
        podeAgruparNaExistente = true
      }
    }

    if (existente && podeAgruparNaExistente) {
      const inseridos = await tx
        .insert(cobrancaItens)
        .values(
          lote.map((item) => ({
            espacoId: params.espacoId,
            cobrancaId: existente.id,
            assinaturaId: item.assinaturaId,
            descricao: item.descricao,
            competencia: item.competencia,
            valorCentavos: item.valorCentavos,
          })),
        )
        .onConflictDoNothing()
        .returning(COLUNAS_ITEM_COBRANCA)

      acumulado.itensJaExistentes += lote.length - inseridos.length
      if (inseridos.length === 0) continue

      const somaInserida = inseridos.reduce((soma, item) => soma + item.valorCentavos, 0)
      const novoTotal = existente.valorTotalCentavos + somaInserida

      await tx
        .update(cobrancas)
        .set({ valorTotalCentavos: novoTotal })
        .where(and(eq(cobrancas.espacoId, params.espacoId), eq(cobrancas.id, existente.id)))

      await registrarEvento(tx, params.contextoEvento, {
        tipo: TIPOS_EVENTO_COBRANCA.gerada,
        pessoaId: params.pagadorId,
        alvoTipo: 'cobranca',
        alvoId: existente.id,
        dados: {
          cobrancaId: existente.id,
          pagadorId: params.pagadorId,
          vencimento: params.vencimento,
          valorTotalCentavos: novoTotal,
          valorAdicionadoCentavos: somaInserida,
          agrupadaEmExistente: true,
          origem: params.origem,
          itens: inseridos.map((item) => ({
            itemId: item.id,
            assinaturaId: item.assinaturaId,
            competencia: item.competencia,
            valorCentavos: item.valorCentavos,
          })),
        },
      })

      acumulado.cobrancaId = existente.id
      acumulado.cobrancasAtualizadas += 1
      acumulado.itensCriados += inseridos.length
      continue
    }

    await tx.execute(sql`savepoint criar_cobranca_gerada`)
    const [criada] = await tx
      .insert(cobrancas)
      .values({
        espacoId: params.espacoId,
        pagadorId: params.pagadorId,
        vencimento: params.vencimento,
        valorTotalCentavos: somaLote,
        situacao: 'aberta',
        estadoProvedor: null,
        idExterno: null,
        linkPagamento: null,
        motivoCancelamento: null,
      })
      .returning(COLUNAS_COBRANCA)

    const inseridos = await tx
      .insert(cobrancaItens)
      .values(
        lote.map((item) => ({
          espacoId: params.espacoId,
          cobrancaId: criada!.id,
          assinaturaId: item.assinaturaId,
          descricao: item.descricao,
          competencia: item.competencia,
          valorCentavos: item.valorCentavos,
        })),
      )
      .onConflictDoNothing()
      .returning(COLUNAS_ITEM_COBRANCA)

    acumulado.itensJaExistentes += lote.length - inseridos.length
    if (inseridos.length === 0) {
      await tx.execute(sql`rollback to savepoint criar_cobranca_gerada`)
      await tx.execute(sql`release savepoint criar_cobranca_gerada`)
      continue
    }

    const somaInserida = inseridos.reduce((soma, item) => soma + item.valorCentavos, 0)
    if (somaInserida !== somaLote) {
      await tx
        .update(cobrancas)
        .set({ valorTotalCentavos: somaInserida })
        .where(and(eq(cobrancas.espacoId, params.espacoId), eq(cobrancas.id, criada!.id)))
    }
    await tx.execute(sql`release savepoint criar_cobranca_gerada`)

    await registrarEvento(tx, params.contextoEvento, {
      tipo: TIPOS_EVENTO_COBRANCA.gerada,
      pessoaId: params.pagadorId,
      alvoTipo: 'cobranca',
      alvoId: criada!.id,
      dados: {
        cobrancaId: criada!.id,
        pagadorId: params.pagadorId,
        vencimento: params.vencimento,
        valorTotalCentavos: somaInserida,
        valorAdicionadoCentavos: somaInserida,
        agrupadaEmExistente: false,
        origem: params.origem,
        itens: inseridos.map((item) => ({
          itemId: item.id,
          assinaturaId: item.assinaturaId,
          competencia: item.competencia,
          valorCentavos: item.valorCentavos,
        })),
      },
    })

    acumulado.cobrancaId = criada!.id
    acumulado.cobrancasCriadas += 1
    acumulado.itensCriados += inseridos.length
  }

  return acumulado
}

export async function gerarCobrancaAssinaturaCreditosNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  params: {
    assinaturaId: string
    pagadorId: string | null
    recebedor: 'espaco' | 'organizacao'
    valorCombinadoCentavos: number
    inicioEm: string
    ofertaNome: string
  },
): Promise<ResultadoPersistenciaGrupoCobranca | null> {
  if (
    params.recebedor !== 'espaco' ||
    !params.pagadorId ||
    params.valorCombinadoCentavos <= 0
  ) {
    return null
  }

  await adquirirTravaGeracaoCobrancasEspaco(tx, contexto.espacoId)

  const competencia = obterCompetenciaIso(params.inicioEm)
  const descricao = montarDescricaoItemCobranca(params.ofertaNome, competencia)

  return persistirGrupoItensCobrancaNoBanco(tx, {
    espacoId: contexto.espacoId,
    pagadorId: params.pagadorId,
    vencimento: params.inicioEm,
    itens: [
      {
        assinaturaId: params.assinaturaId,
        descricao,
        competencia,
        valorCentavos: params.valorCombinadoCentavos,
      },
    ],
    modo: 'usuario',
    origem: 'assinatura_creditos',
    contextoEvento: contexto,
  })
}

export async function criarCobrancaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dados: DadosCriarCobranca,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const [{ hojeEspaco, fuso }, pagadorExiste] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso),
    pessoaExisteNoBanco(tx, contexto.espacoId, dados.pagadorId),
  ])

  if (!pagadorExiste) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pagador não encontrado neste espaço.',
    }
  }

  const assinaturasIds = [
    ...new Set(
      dados.itens
        .map((item) => item.assinaturaId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  if (assinaturasIds.length > 0) {
    const encontradas = await tx
      .select({
        id: assinaturas.id,
        pagadorId: assinaturas.pagadorId,
      })
      .from(assinaturas)
      .where(and(eq(assinaturas.espacoId, contexto.espacoId), inArray(assinaturas.id, assinaturasIds)))

    const mapaAssinaturas = new Map(encontradas.map((a) => [a.id, a]))
    for (let indice = 0; indice < dados.itens.length; indice += 1) {
      const item = dados.itens[indice]!
      if (!item.assinaturaId) continue
      const assinatura = mapaAssinaturas.get(item.assinaturaId)
      if (!assinatura) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Assinatura não encontrada neste espaço.',
        }
      }
      if (assinatura.pagadorId !== dados.pagadorId) {
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: 'A assinatura do item pertence a outro pagador.',
          details: {
            [`itens.${indice}.assinaturaId`]: ['A assinatura do item pertence a outro pagador.'],
          },
        }
      }
    }
  }

  const valorTotalCentavos = dados.itens.reduce((soma, item) => soma + item.valorCentavos, 0)

  const [criada] = await tx
    .insert(cobrancas)
    .values({
      espacoId: contexto.espacoId,
      pagadorId: dados.pagadorId,
      vencimento: dados.vencimento,
      valorTotalCentavos,
      situacao: 'aberta',
      estadoProvedor: null,
      idExterno: null,
      linkPagamento: null,
      motivoCancelamento: null,
    })
    .returning(COLUNAS_COBRANCA)

  const itensInseridos = await tx
    .insert(cobrancaItens)
    .values(
      dados.itens.map((item) => ({
        espacoId: contexto.espacoId,
        cobrancaId: criada!.id,
        assinaturaId: item.assinaturaId ?? null,
        descricao: item.descricao,
        competencia: item.competencia ?? primeiroDiaDoMes(dados.vencimento),
        valorCentavos: item.valorCentavos,
      })),
    )
    .returning(COLUNAS_ITEM_COBRANCA)

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_COBRANCA.criada,
    pessoaId: criada!.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: criada!.id,
    dados: {
      cobrancaId: criada!.id,
      pagadorId: criada!.pagadorId,
      vencimento: criada!.vencimento,
      valorTotalCentavos: criada!.valorTotalCentavos,
      situacao: criada!.situacao,
      quantidadeItens: itensInseridos.length,
      assinaturasIds,
    },
  })

  return {
    ok: true,
    dados: montarCobrancaDetalhada(criada!, itensInseridos, [], hojeEspaco, fuso),
  }
}

export async function criarCobranca(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarCobranca,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const validado = esquemaCriarCobranca.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, (tx) => criarCobrancaNoBanco(tx, contexto, validado.data, opcoes))
  } catch (erro) {
    const mapeado = mapearErroBancoCobranca(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function obterSugestaoOfertaAvulsa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  ofertaId: string,
  opcoes: { vencimento?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<SugestaoOfertaAvulsa>> {
  const resultadoOferta = await obterOferta(executar, contexto, ofertaId, {
    data: opcoes.vencimento,
    agora: opcoes.agora,
  })
  if (!resultadoOferta.ok) return resultadoOferta

  const oferta = resultadoOferta.dados
  if (oferta.tipo !== 'avulsa') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A oferta escolhida não é do tipo avulsa.',
      details: { ofertaId: ['A oferta escolhida não é do tipo avulsa.'] },
    }
  }
  if (!oferta.ativa) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A oferta escolhida está inativa.',
      details: { ofertaId: ['A oferta escolhida está inativa.'] },
    }
  }

  const precoResultado = await obterPrecoVigente(executar, contexto, oferta.id, {
    data: opcoes.vencimento ?? oferta.dataReferencia,
    agora: opcoes.agora,
  })
  if (!precoResultado.ok) return precoResultado

  const sugestao = resolverSugestaoOfertaAvulsa(
    {
      id: oferta.id,
      nome: oferta.nome,
      precoVigente: precoResultado.dados.precoVigente,
    },
    precoResultado.dados.dataReferencia,
  )

  return { ok: true, dados: sugestao }
}

export async function criarCobrancaAvulsaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dados: DadosCriarCobrancaAvulsa,
  opcoes: { agora?: Date; referencia?: ReferenciaCobranca } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const [{ hojeEspaco, fuso }, pagadorExiste] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso),
    pessoaExisteNoBanco(tx, contexto.espacoId, dados.pagadorId),
  ])

  if (!pagadorExiste) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pagador não encontrado neste espaço.',
    }
  }

  const ofertaId = dados.ofertaId ?? null
  if (ofertaId) {
    const encontradas = await tx
      .select({
        id: ofertas.id,
        tipo: ofertas.tipo,
        ativa: ofertas.ativa,
      })
      .from(ofertas)
      .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, ofertaId)))
      .limit(1)

    const oferta = encontradas[0]
    if (!oferta) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Selecione uma oferta avulsa ativa deste espaço.',
        details: { ofertaId: ['Selecione uma oferta avulsa ativa deste espaço.'] },
      }
    }
    if (oferta.tipo !== 'avulsa') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'A oferta escolhida não é do tipo avulsa.',
        details: { ofertaId: ['A oferta escolhida não é do tipo avulsa.'] },
      }
    }
    if (!oferta.ativa) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'A oferta escolhida está inativa.',
        details: { ofertaId: ['A oferta escolhida está inativa.'] },
      }
    }
  }

  const [criada] = await tx
    .insert(cobrancas)
    .values({
      espacoId: contexto.espacoId,
      pagadorId: dados.pagadorId,
      vencimento: dados.vencimento,
      valorTotalCentavos: dados.valorCentavos,
      situacao: 'aberta',
      estadoProvedor: null,
      idExterno: null,
      linkPagamento: null,
      motivoCancelamento: null,
    })
    .returning(COLUNAS_COBRANCA)

  const [itemInserido] = await tx
    .insert(cobrancaItens)
    .values({
      espacoId: contexto.espacoId,
      cobrancaId: criada!.id,
      assinaturaId: null,
      tipo: 'avulsa',
      descricao: dados.descricao,
      competencia: null,
      motivoAjuste: null,
      ofertaId,
      referenciaTipo: opcoes.referencia?.tipo ?? null,
      referenciaId: opcoes.referencia?.id ?? null,
      valorCentavos: dados.valorCentavos,
    })
    .returning(COLUNAS_ITEM_COBRANCA)

  // Evento sem texto livre (nunca inclui descricao nem nome pessoal).
  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_COBRANCA.criada,
    pessoaId: criada!.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: criada!.id,
    dados: {
      cobrancaId: criada!.id,
      pagadorId: criada!.pagadorId,
      vencimento: criada!.vencimento,
      valorTotalCentavos: criada!.valorTotalCentavos,
      situacao: criada!.situacao,
      tipo: 'avulsa',
      ofertaId,
      quantidadeItens: 1,
    },
  })

  return {
    ok: true,
    dados: montarCobrancaDetalhada(criada!, [itemInserido!], [], hojeEspaco, fuso),
  }
}

export async function criarCobrancaAvulsa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarCobrancaAvulsa,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
  const validado = esquemaCriarCobrancaAvulsa.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, (tx) =>
      criarCobrancaAvulsaNoBanco(tx, contexto, validado.data, opcoes),
    )
  } catch (erro) {
    const mapeado = mapearErroBancoCobranca(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function registrarRecebimentoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  cobrancaId: string,
  dados: DadosRegistrarRecebimento,
  opcoes: {
    agora?: Date
    origem?: OrigemRecebimento
  } = {},
): Promise<ResultadoServicoDinheiro<ResultadoRegistrarRecebimento>> {
  const agora = opcoes.agora ?? new Date()
  const origem: OrigemRecebimento = opcoes.origem ?? 'manual'
  const registradoPor = origem === 'manual' ? contexto.usuarioId : null

  // Trava a linha da cobrança para serializar recebimentos concorrentes e impedir que a soma passe do total.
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
  if (atual.situacao === 'cancelada') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível registrar recebimento em uma cobrança cancelada.',
    }
  }
  if (atual.situacao === 'paga') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta cobrança já está paga.',
    }
  }

  const [{ hojeEspaco, fuso }, recebimentosExistentes, itensCobranca] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, contexto.espacoId, agora.toISOString()),
    tx
      .select(COLUNAS_RECEBIMENTO)
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, contexto.espacoId), eq(recebimentos.cobrancaId, atual.id)))
      .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
    tx
      .select(COLUNAS_ITEM_COBRANCA)
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), eq(cobrancaItens.cobrancaId, atual.id)))
      .orderBy(asc(cobrancaItens.id)),
  ])

  const totalRecebidoAtual = somarRecebimentosAtivos(recebimentosExistentes)
  const saldoAtual = Math.max(0, atual.valorTotalCentavos - totalRecebidoAtual)

  if (saldoAtual <= 0) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta cobrança já está paga.',
    }
  }

  if (dados.valorCentavos > saldoAtual) {
    const mensagem = `O valor passa do que falta pagar: ${formatarMoedaCentavos(saldoAtual)}`
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { valorCentavos: [mensagem] },
    }
  }

  const recebidoEmData = dados.recebidoEm ? new Date(dados.recebidoEm) : agora

  const [recebimentoCriado] = await tx
    .insert(recebimentos)
    .values({
      espacoId: contexto.espacoId,
      cobrancaId: atual.id,
      recebidoEm: recebidoEmData,
      valorCentavos: dados.valorCentavos,
      taxaCentavos: dados.taxaCentavos,
      forma: dados.forma,
      origem,
      registradoPor,
    })
    .returning(COLUNAS_RECEBIMENTO)

  const novoTotalRecebido = totalRecebidoAtual + dados.valorCentavos
  const novaSituacao = calcularSituacaoCobranca(atual.valorTotalCentavos, novoTotalRecebido, false)

  const [cobrancaAtualizada] = await tx
    .update(cobrancas)
    .set({ situacao: novaSituacao })
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
    .returning(COLUNAS_COBRANCA)

  await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, {
    bloco: 'dinheiro',
    id: atual.id,
  })

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_COBRANCA.recebimentoRegistrado,
    pessoaId: atual.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: atual.id,
    dados: {
      recebimentoId: recebimentoCriado!.id,
      cobrancaId: atual.id,
      pagadorId: atual.pagadorId,
      valorCentavos: recebimentoCriado!.valorCentavos,
      taxaCentavos: recebimentoCriado!.taxaCentavos,
      forma: recebimentoCriado!.forma,
      origem: recebimentoCriado!.origem,
      situacaoAnterior: atual.situacao,
      situacaoNova: novaSituacao,
      saldoCentavos: atual.valorTotalCentavos - novoTotalRecebido,
    },
  })

  const todosRecebimentos = [...recebimentosExistentes, recebimentoCriado!].sort(
    (a, b) => a.recebidoEm.getTime() - b.recebidoEm.getTime() || a.id.localeCompare(b.id),
  )

  return {
    ok: true,
    dados: {
      recebimento: serializarRecebimento(recebimentoCriado!, hojeEspaco, fuso),
      cobranca: montarCobrancaDetalhada(cobrancaAtualizada!, itensCobranca, todosRecebimentos, hojeEspaco, fuso),
    },
  }
}

export async function desfazerRecebimentoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  cobrancaId: string,
  recebimentoId: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ResultadoDesfazerRecebimento>> {
  const agora = opcoes.agora ?? new Date()

  // Trava a cobrança para serializar com novos recebimentos ou outro desfazer concorrente.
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
  if (atual.situacao === 'cancelada') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Não é possível desfazer recebimento de uma cobrança cancelada.',
    }
  }
  if (atual.desfechoDevolucao === 'devolvida') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Este valor já foi registrado como devolvido.',
    }
  }

  const [{ hojeEspaco, fuso }, recebimentosExistentes, itensCobranca] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, contexto.espacoId, agora.toISOString()),
    tx
      .select(COLUNAS_RECEBIMENTO)
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, contexto.espacoId), eq(recebimentos.cobrancaId, atual.id)))
      .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
    tx
      .select(COLUNAS_ITEM_COBRANCA)
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), eq(cobrancaItens.cobrancaId, atual.id)))
      .orderBy(asc(cobrancaItens.id)),
  ])

  const alvo = recebimentosExistentes.find((r) => r.id === recebimentoId)
  if (!alvo) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Recebimento não encontrado nesta cobrança.',
    }
  }
  if (alvo.desfeitoEm !== null) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Este recebimento já foi desfeito.',
    }
  }
  if (alvo.origem !== 'manual') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Só é possível desfazer recebimentos manuais.',
    }
  }
  if (obterDiaIsoNoFuso(alvo.criadoEm, fuso) !== hojeEspaco) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Só é possível desfazer recebimentos registrados hoje.',
    }
  }

  const [desfeito] = await tx
    .update(recebimentos)
    .set({
      desfeitoEm: agora,
      desfeitoPor: contexto.usuarioId,
    })
    .where(
      and(
        eq(recebimentos.espacoId, contexto.espacoId),
        eq(recebimentos.cobrancaId, atual.id),
        eq(recebimentos.id, alvo.id),
        isNull(recebimentos.desfeitoEm),
      ),
    )
    .returning(COLUNAS_RECEBIMENTO)

  if (!desfeito) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Este recebimento já foi desfeito.',
    }
  }

  const recebimentosAtualizados = recebimentosExistentes.map((r) => (r.id === desfeito.id ? desfeito : r))
  const novoTotalRecebido = somarRecebimentosAtivos(recebimentosAtualizados)
  const novaSituacao = calcularSituacaoCobranca(atual.valorTotalCentavos, novoTotalRecebido, false)

  const [cobrancaAtualizada] = await tx
    .update(cobrancas)
    .set({ situacao: novaSituacao })
    .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
    .returning(COLUNAS_COBRANCA)

  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_COBRANCA.recebimentoDesfeito,
    pessoaId: atual.pagadorId,
    alvoTipo: 'cobranca',
    alvoId: atual.id,
    dados: {
      recebimentoId: desfeito.id,
      cobrancaId: atual.id,
      pagadorId: atual.pagadorId,
      valorCentavos: desfeito.valorCentavos,
      forma: desfeito.forma,
      origem: desfeito.origem,
      situacaoAnterior: atual.situacao,
      situacaoNova: novaSituacao,
      saldoCentavos: atual.valorTotalCentavos - novoTotalRecebido,
    },
  })

  return {
    ok: true,
    dados: {
      recebimento: serializarRecebimento(desfeito, hojeEspaco, fuso),
      cobranca: montarCobrancaDetalhada(
        cobrancaAtualizada!,
        itensCobranca,
        recebimentosAtualizados,
        hojeEspaco,
        fuso,
      ),
    },
  }
}

export async function desfazerRecebimento(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  recebimentoIdBruto: string,
  opcoes: { agora?: Date; ouvinte?: OuvinteCobranca } = {},
): Promise<ResultadoServicoDinheiro<ResultadoDesfazerRecebimento>> {
  const param = esquemaParametroDesfazerRecebimento.safeParse({
    id: cobrancaIdBruto,
    recebimentoId: recebimentoIdBruto,
  })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: param.error.issues[0]?.message || 'Identificador inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  try {
    return await executar(contexto, async (tx) => {
      const resultado = await desfazerRecebimentoNoBanco(tx, contexto, param.data.id, param.data.recebimentoId, opcoes)
      if (!resultado.ok || !opcoes.ouvinte) return resultado
      await opcoes.ouvinte.aoDesfazerRecebimento(tx, contexto, param.data.id)
      // O ouvinte pode ter cancelado a cobrança: devolve a situação que ficou gravada.
      const atual = await obterCobranca((_ctx, fn) => fn(tx), contexto, param.data.id, opcoes)
      return atual.ok ? { ok: true as const, dados: { ...resultado.dados, cobranca: atual.dados } } : atual
    })
  } catch (erro) {
    const mapeado = mapearErroBancoCobranca(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function registrarRecebimento(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  entrada: EntradaRegistrarRecebimento,
  opcoes: { agora?: Date; ouvinte?: OuvinteCobranca } = {},
): Promise<ResultadoServicoDinheiro<ResultadoRegistrarRecebimento>> {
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

  const validado = esquemaRegistrarRecebimento.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, async (tx) => {
      const resultado = await registrarRecebimentoNoBanco(tx, contexto, param.data.id, validado.data, {
        agora: opcoes.agora,
        origem: 'manual',
      })
      if (resultado.ok && resultado.dados.cobranca.situacao === 'paga') {
        await opcoes.ouvinte?.aoPagar(tx, contexto, param.data.id)
      }
      return resultado
    })
  } catch (erro) {
    const mapeado = mapearErroBancoCobranca(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function cancelarCobranca(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  entrada: EntradaCancelarCobranca,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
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

  const validado = esquemaCancelarCobranca.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Selecione um motivo de cancelamento válido.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const encontradas = await tx
        .select(COLUNAS_COBRANCA)
        .from(cobrancas)
        .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, param.data.id)))
        .for('update')
        .limit(1)

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Cobrança não encontrada neste espaço.',
        }
      }
      if (atual.situacao === 'cancelada') {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta cobrança já está cancelada.',
        }
      }
      if (atual.situacao === 'paga') {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível cancelar uma cobrança já paga.',
        }
      }

      const [{ hojeEspaco, fuso }, recebimentosExistentes, itensCobranca] = await Promise.all([
        obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso),
        tx
          .select(COLUNAS_RECEBIMENTO)
          .from(recebimentos)
          .where(and(eq(recebimentos.espacoId, contexto.espacoId), eq(recebimentos.cobrancaId, atual.id))),
        tx
          .select(COLUNAS_ITEM_COBRANCA)
          .from(cobrancaItens)
          .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), eq(cobrancaItens.cobrancaId, atual.id)))
          .orderBy(asc(cobrancaItens.id)),
      ])

      const recebimentosAtivos = recebimentosExistentes.filter((r) => r.desfeitoEm === null)
      if (atual.situacao === 'parcial' || recebimentosAtivos.length > 0) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível cancelar uma cobrança que já possui recebimento.',
        }
      }

      const [cancelada] = await tx
        .update(cobrancas)
        .set({
          situacao: 'cancelada',
          motivoCancelamento: validado.data.motivo,
        })
        .where(and(eq(cobrancas.espacoId, contexto.espacoId), eq(cobrancas.id, atual.id)))
        .returning(COLUNAS_COBRANCA)

      await descartarMensagensPreparadasPorOrigemNoBanco(tx, contexto, {
        bloco: 'dinheiro',
        id: atual.id,
      })

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_COBRANCA.cancelada,
        pessoaId: atual.pagadorId,
        alvoTipo: 'cobranca',
        alvoId: atual.id,
        dados: {
          cobrancaId: atual.id,
          pagadorId: atual.pagadorId,
          valorTotalCentavos: atual.valorTotalCentavos,
          situacaoAnterior: atual.situacao,
          situacaoNova: 'cancelada',
          motivo: validado.data.motivo,
        },
      })

      return {
        ok: true as const,
        dados: montarCobrancaDetalhada(cancelada!, itensCobranca, recebimentosExistentes, hojeEspaco, fuso),
      }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoCobranca(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function obterCobranca(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  cobrancaIdBruto: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<CobrancaDetalhadaDto>> {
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

    const [itensCobranca, recebimentosCobranca] = await Promise.all([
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
      ok: true as const,
      dados: montarCobrancaDetalhada(atual, itensCobranca, recebimentosCobranca, hojeEspaco, fuso),
    }
  })
}

function cteRecebidosAtivosPorCobrancaSql(espacoId: string) {
  return sql`
    select r.cobranca_id, coalesce(sum(r.valor_centavos), 0)::bigint as recebido
    from public.recebimentos r
    where r.espaco_id = ${espacoId}::uuid
      and r.desfeito_em is null
    group by r.cobranca_id
  `
}

function condicaoCobrancaSaldoAbertoSql(espacoId: string) {
  return sql`c.espaco_id = ${espacoId}::uuid
    and c.situacao in ('aberta', 'parcial')
    and c.valor_total_centavos > coalesce(r.recebido, 0)`
}

function condicaoCobrancaVencidaSql(dataReferencia: string) {
  return sql`c.vencimento < ${dataReferencia}::date`
}

export async function obterTotalEmAbertoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { pagadorId?: string | null; agora?: Date; dataReferencia?: string } = {},
): Promise<ResumoEmAbertoCobrancasDto> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const hojeEspaco = opcoes.dataReferencia ?? (await obterHojeNoEspaco(tx, espacoId, agoraIso))
  const pagadorId = opcoes.pagadorId ?? null

  const filtroPagador = pagadorId ? sql`and c.pagador_id = ${pagadorId}::uuid` : sql``
  const filtroVencida = condicaoCobrancaVencidaSql(hojeEspaco)

  const resultado = await tx.execute<{
    quantidade_em_aberto: number
    total_em_aberto: string
    quantidade_em_atraso: number
    total_em_atraso: string
  }>(sql`
    with recebidos as (
      ${cteRecebidosAtivosPorCobrancaSql(espacoId)}
    )
    select
      count(*)::int as quantidade_em_aberto,
      coalesce(sum(greatest(c.valor_total_centavos - coalesce(r.recebido, 0), 0)), 0)::text as total_em_aberto,
      count(*) filter (where ${filtroVencida})::int as quantidade_em_atraso,
      coalesce(
        sum(greatest(c.valor_total_centavos - coalesce(r.recebido, 0), 0))
          filter (where ${filtroVencida}),
        0
      )::text as total_em_atraso
    from public.cobrancas c
    left join recebidos r on r.cobranca_id = c.id
    where ${condicaoCobrancaSaldoAbertoSql(espacoId)}
      ${filtroPagador}
  `)

  const linha = resultado.rows[0]
  return {
    dataReferencia: hojeEspaco,
    pagadorId,
    quantidadeEmAberto: Number(linha?.quantidade_em_aberto ?? 0),
    totalEmAbertoCentavos: Number(linha?.total_em_aberto ?? 0),
    quantidadeEmAtraso: Number(linha?.quantidade_em_atraso ?? 0),
    totalEmAtrasoCentavos: Number(linha?.total_em_atraso ?? 0),
  }
}

export async function obterTotalEmAberto(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { pagadorId?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ResumoEmAbertoCobrancasDto>> {
  const validado = esquemaConsultaEmAbertoCobrancasQuery.safeParse({
    pagadorId: opcoes.pagadorId,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os filtros informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const resumo = await executar(contexto, (tx) =>
    obterTotalEmAbertoNoBanco(tx, contexto.espacoId, {
      pagadorId: validado.data.pagadorId ?? null,
      agora: opcoes.agora,
    }),
  )
  return { ok: true, dados: resumo }
}

export async function listarCobrancas(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: {
    pagadorId?: string
    situacao?: SituacaoCobranca
    somenteEmAtraso?: boolean
    agora?: Date
  } = {},
): Promise<ResultadoServicoDinheiro<ResultadoListarCobrancas>> {
  const validado = esquemaListarCobrancasQuery.safeParse({
    pagadorId: opcoes.pagadorId,
    situacao: opcoes.situacao,
    somenteEmAtraso:
      opcoes.somenteEmAtraso === undefined ? undefined : opcoes.somenteEmAtraso ? 'true' : 'false',
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os filtros informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const filtros = validado.data

  const dados = await executar(contexto, async (tx) => {
    const { hojeEspaco, fuso } = await obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso)

    const condicoes = [eq(cobrancas.espacoId, contexto.espacoId)]
    if (filtros.pagadorId) {
      condicoes.push(eq(cobrancas.pagadorId, filtros.pagadorId))
    }
    if (filtros.situacao) {
      condicoes.push(eq(cobrancas.situacao, filtros.situacao))
    }
    if (filtros.somenteEmAtraso) {
      condicoes.push(inArray(cobrancas.situacao, ['aberta', 'parcial']))
      condicoes.push(lt(cobrancas.vencimento, hojeEspaco))
    }

    const [listaCobrancas, resumoEmAberto] = await Promise.all([
      tx
        .select(COLUNAS_COBRANCA)
        .from(cobrancas)
        .where(and(...condicoes))
        .orderBy(desc(cobrancas.vencimento), desc(cobrancas.id))
        .limit(LIMITE_LISTA_COBRANCAS),
      obterTotalEmAbertoNoBanco(tx, contexto.espacoId, {
        pagadorId: filtros.pagadorId ?? null,
        dataReferencia: hojeEspaco,
      }),
    ])

    if (listaCobrancas.length === 0) {
      return {
        dataReferencia: hojeEspaco,
        cobrancas: [],
        resumoEmAberto,
      }
    }

    const ids = listaCobrancas.map((c) => c.id)
    const [listaItens, listaRecebimentos] = await Promise.all([
      tx
        .select(COLUNAS_ITEM_COBRANCA)
        .from(cobrancaItens)
        .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), inArray(cobrancaItens.cobrancaId, ids)))
        .orderBy(asc(cobrancaItens.id)),
      tx
        .select(COLUNAS_RECEBIMENTO)
        .from(recebimentos)
        .where(and(eq(recebimentos.espacoId, contexto.espacoId), inArray(recebimentos.cobrancaId, ids)))
        .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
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

    const detalhadas = listaCobrancas
      .map((cobranca) =>
        montarCobrancaDetalhada(
          cobranca,
          itensPorCobranca.get(cobranca.id) ?? [],
          recebimentosPorCobranca.get(cobranca.id) ?? [],
          hojeEspaco,
          fuso,
        ),
      )
      .filter((c) => (!filtros.somenteEmAtraso ? true : c.emAtraso))

    return {
      dataReferencia: hojeEspaco,
      cobrancas: detalhadas,
      resumoEmAberto,
    }
  })

  return { ok: true, dados }
}

// Lista cobranças do mês (por vencimento no mês, excluindo canceladas) com resumo do topo
// e resolução em lote de pagadores e clientes vinculados (sem N+1).
export async function listarCobrancasMes(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: {
    mes?: string
    filtro?: FiltroCobrancaMes
    agora?: Date
  } = {},
): Promise<ResultadoServicoDinheiro<ListaCobrancasMesDto>> {
  const validado = esquemaListarCobrancasMesQuery.safeParse({
    mes: opcoes.mes,
    filtro: opcoes.filtro,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os filtros informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const filtro: FiltroCobrancaMes = validado.data.filtro ?? 'todos'

  const dados = await executar(contexto, async (tx) => {
    const { hojeEspaco, fuso } = await obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso)
    const mes = validado.data.mes ?? obterMesIso(hojeEspaco)
    const inicioMes = `${mes}-01`
    const proximoMes = adicionarMesesCompetenciaIso(inicioMes, 1)

    const condicoesLista = [
      eq(cobrancas.espacoId, contexto.espacoId),
      gte(cobrancas.vencimento, inicioMes),
      lt(cobrancas.vencimento, proximoMes),
    ]
    if (filtro === 'em_aberto') {
      condicoesLista.push(inArray(cobrancas.situacao, ['aberta', 'parcial']))
    } else if (filtro === 'pagos') {
      condicoesLista.push(eq(cobrancas.situacao, 'paga'))
    } else {
      condicoesLista.push(ne(cobrancas.situacao, 'cancelada'))
    }

    const [resumoResultado, linhasBrutas] = await Promise.all([
      tx.execute<{
        quantidade_total: number
        quantidade_em_aberto: number
        quantidade_pagas: number
        previsto_centavos: string
        recebido_centavos: string
      }>(sql`
        with cobrancas_mes as (
          select c.id, c.valor_total_centavos, c.situacao
          from public.cobrancas c
          where c.espaco_id = ${contexto.espacoId}::uuid
            and c.situacao <> 'cancelada'
            and c.vencimento >= ${inicioMes}::date
            and c.vencimento < ${proximoMes}::date
        ),
        recebidos_mes as (
          select r.cobranca_id, coalesce(sum(r.valor_centavos), 0)::bigint as recebido
          from public.recebimentos r
          join cobrancas_mes cm on cm.id = r.cobranca_id
          where r.espaco_id = ${contexto.espacoId}::uuid
            and r.desfeito_em is null
          group by r.cobranca_id
        )
        select
          count(*)::int as quantidade_total,
          count(*) filter (where cm.situacao in ('aberta', 'parcial'))::int as quantidade_em_aberto,
          count(*) filter (where cm.situacao = 'paga')::int as quantidade_pagas,
          coalesce(sum(cm.valor_total_centavos), 0)::text as previsto_centavos,
          coalesce(sum(coalesce(rm.recebido, 0)), 0)::text as recebido_centavos
        from cobrancas_mes cm
        left join recebidos_mes rm on rm.cobranca_id = cm.id
      `),
      tx
        .select(COLUNAS_COBRANCA)
        .from(cobrancas)
        .where(and(...condicoesLista))
        .orderBy(
          sql`case when ${cobrancas.situacao} in ('aberta', 'parcial') then 0 else 1 end asc`,
          asc(cobrancas.vencimento),
          asc(cobrancas.id),
        )
        .limit(LIMITE_LISTA_COBRANCAS_MES + 1),
    ])

    const linhaResumo = resumoResultado.rows[0]
    const previstoCentavos = Number(linhaResumo?.previsto_centavos ?? 0)
    const recebidoCentavos = Number(linhaResumo?.recebido_centavos ?? 0)
    const resumo = {
      mes,
      previstoCentavos,
      recebidoCentavos,
      emAbertoCentavos: Math.max(0, previstoCentavos - recebidoCentavos),
      quantidadeTotal: Number(linhaResumo?.quantidade_total ?? 0),
      quantidadeEmAberto: Number(linhaResumo?.quantidade_em_aberto ?? 0),
      quantidadePagas: Number(linhaResumo?.quantidade_pagas ?? 0),
    }

    const truncado = linhasBrutas.length > LIMITE_LISTA_COBRANCAS_MES
    const listaCobrancas = truncado ? linhasBrutas.slice(0, LIMITE_LISTA_COBRANCAS_MES) : linhasBrutas

    if (listaCobrancas.length === 0) {
      return {
        mes,
        filtro,
        dataReferencia: hojeEspaco,
        fuso,
        resumo,
        cobrancas: [],
        limite: LIMITE_LISTA_COBRANCAS_MES,
        truncado: false,
      }
    }

    const ids = listaCobrancas.map((c) => c.id)
    const pagadoresIds = [
      ...new Set(
        listaCobrancas
          .map((c) => c.pagadorId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]

    const [listaItens, listaRecebimentos, nomesPagadores] = await Promise.all([
      tx
        .select(COLUNAS_ITEM_COBRANCA)
        .from(cobrancaItens)
        .where(and(eq(cobrancaItens.espacoId, contexto.espacoId), inArray(cobrancaItens.cobrancaId, ids)))
        .orderBy(asc(cobrancaItens.id)),
      tx
        .select(COLUNAS_RECEBIMENTO)
        .from(recebimentos)
        .where(and(eq(recebimentos.espacoId, contexto.espacoId), inArray(recebimentos.cobrancaId, ids)))
        .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
      listarNomesPessoasNoBanco(tx, contexto.espacoId, pagadoresIds),
    ])

    const assinaturasIds = [
      ...new Set(
        listaItens
          .map((i) => i.assinaturaId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]

    const vinculoPorAssinatura = new Map<string, string>()
    let pessoasPorVinculo = new Map<string, { vinculoId: string; pessoaId: string; pessoaNome: string }>()
    if (assinaturasIds.length > 0) {
      const linhasAssinaturas = await tx
        .select({ id: assinaturas.id, vinculoId: assinaturas.vinculoId })
        .from(assinaturas)
        .where(and(eq(assinaturas.espacoId, contexto.espacoId), inArray(assinaturas.id, assinaturasIds)))

      const vinculosIds: string[] = []
      for (const a of linhasAssinaturas) {
        vinculoPorAssinatura.set(a.id, a.vinculoId)
        vinculosIds.push(a.vinculoId)
      }
      pessoasPorVinculo = await listarPessoasDosVinculosNoBanco(tx, contexto.espacoId, vinculosIds)
    }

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

    const cobrancasMes: CobrancaMesDto[] = listaCobrancas.map((cobranca) => {
      const itens = itensPorCobranca.get(cobranca.id) ?? []
      const recs = recebimentosPorCobranca.get(cobranca.id) ?? []
      const detalhada = montarCobrancaDetalhada(cobranca, itens, recs, hojeEspaco, fuso)

      const clientesMapa = new Map<string, ClienteResumoCobrancaDto>()
      for (const item of itens) {
        if (!item.assinaturaId) continue
        const vinculoId = vinculoPorAssinatura.get(item.assinaturaId)
        if (!vinculoId) continue
        const pessoa = pessoasPorVinculo.get(vinculoId)
        if (!pessoa) continue
        if (!clientesMapa.has(pessoa.pessoaId)) {
          clientesMapa.set(pessoa.pessoaId, { id: pessoa.pessoaId, nome: pessoa.pessoaNome })
        }
      }
      const clientes = [...clientesMapa.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

      return {
        ...detalhada,
        pagadorNome: cobranca.pagadorId ? (nomesPagadores.get(cobranca.pagadorId) ?? null) : null,
        clientes,
      }
    })

    return {
      mes,
      filtro,
      dataReferencia: hojeEspaco,
      fuso,
      resumo,
      cobrancas: cobrancasMes,
      limite: LIMITE_LISTA_COBRANCAS_MES,
      truncado,
    }
  })

  return { ok: true, dados }
}

// Leitura da situação das cobranças do mês por pessoa (como cliente pelas assinaturas ou como pagador),
// exportada pelo bloco dinheiro para a seção "Plano e pagamento" da ficha (DIN.5).
export async function obterSituacaoCobrancasMesPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  opcoes: { mes?: string; agora?: Date } = {},
): Promise<SituacaoCobrancasMesPessoaDto> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const [{ hojeEspaco, fuso }, vinculosIds] = await Promise.all([
    obterHojeEFusoNoEspaco(tx, espacoId, agoraIso),
    listarIdsVinculosPessoaNoBanco(tx, espacoId, pessoaId),
  ])
  const mes = opcoes.mes ?? obterMesIso(hojeEspaco)
  const inicioMes = `${mes}-01`
  const proximoMes = adicionarMesesCompetenciaIso(inicioMes, 1)

  let cobrancasIdsPorAssinatura: string[] = []
  if (vinculosIds.length > 0) {
    const assinaturasPessoa = await tx
      .select({ id: assinaturas.id })
      .from(assinaturas)
      .where(and(eq(assinaturas.espacoId, espacoId), inArray(assinaturas.vinculoId, vinculosIds)))
    const assinaturasIds = assinaturasPessoa.map((a) => a.id)
    if (assinaturasIds.length > 0) {
      const itensPessoa = await tx
        .select({ cobrancaId: cobrancaItens.cobrancaId })
        .from(cobrancaItens)
        .where(and(eq(cobrancaItens.espacoId, espacoId), inArray(cobrancaItens.assinaturaId, assinaturasIds)))
      cobrancasIdsPorAssinatura = [...new Set(itensPessoa.map((i) => i.cobrancaId))]
    }
  }

  const filtroPessoa =
    cobrancasIdsPorAssinatura.length > 0
      ? or(eq(cobrancas.pagadorId, pessoaId), inArray(cobrancas.id, cobrancasIdsPorAssinatura))
      : eq(cobrancas.pagadorId, pessoaId)

  const listaCobrancas = await tx
    .select(COLUNAS_COBRANCA)
    .from(cobrancas)
    .where(
      and(
        eq(cobrancas.espacoId, espacoId),
        ne(cobrancas.situacao, 'cancelada'),
        gte(cobrancas.vencimento, inicioMes),
        lt(cobrancas.vencimento, proximoMes),
        filtroPessoa,
      ),
    )
    .orderBy(asc(cobrancas.vencimento), asc(cobrancas.id))
    .limit(LIMITE_LISTA_COBRANCAS_MES)

  if (listaCobrancas.length === 0) {
    return {
      mes,
      pessoaId,
      dataReferencia: hojeEspaco,
      situacaoMes: 'sem_cobranca',
      previstoCentavos: 0,
      recebidoCentavos: 0,
      emAbertoCentavos: 0,
      maiorDiasAtraso: 0,
      cobrancas: [],
    }
  }

  const ids = listaCobrancas.map((c) => c.id)
  const [listaItens, listaRecebimentos] = await Promise.all([
    tx
      .select(COLUNAS_ITEM_COBRANCA)
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, espacoId), inArray(cobrancaItens.cobrancaId, ids)))
      .orderBy(asc(cobrancaItens.id)),
    tx
      .select(COLUNAS_RECEBIMENTO)
      .from(recebimentos)
      .where(and(eq(recebimentos.espacoId, espacoId), inArray(recebimentos.cobrancaId, ids)))
      .orderBy(asc(recebimentos.recebidoEm), asc(recebimentos.id)),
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

  const detalhadas = listaCobrancas.map((c) =>
    montarCobrancaDetalhada(
      c,
      itensPorCobranca.get(c.id) ?? [],
      recebimentosPorCobranca.get(c.id) ?? [],
      hojeEspaco,
      fuso,
    ),
  )

  const previstoCentavos = detalhadas.reduce((soma, c) => soma + c.valorTotalCentavos, 0)
  const recebidoCentavos = detalhadas.reduce((soma, c) => soma + c.valorRecebidoCentavos, 0)
  const emAbertoCentavos = Math.max(0, previstoCentavos - recebidoCentavos)
  const maiorDiasAtraso = detalhadas.reduce((max, c) => Math.max(max, c.diasAtraso), 0)

  let situacaoMes: SituacaoMesPessoa
  if (emAbertoCentavos === 0) {
    situacaoMes = 'pago'
  } else if (maiorDiasAtraso > 0) {
    situacaoMes = 'em_atraso'
  } else if (recebidoCentavos > 0) {
    situacaoMes = 'parcial'
  } else {
    situacaoMes = 'em_aberto'
  }

  return {
    mes,
    pessoaId,
    dataReferencia: hojeEspaco,
    situacaoMes,
    previstoCentavos,
    recebidoCentavos,
    emAbertoCentavos,
    maiorDiasAtraso,
    cobrancas: detalhadas,
  }
}

export async function obterSituacaoCobrancasMesPessoa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  opcoes: { mes?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<SituacaoCobrancasMesPessoaDto>> {
  const validado = esquemaSituacaoMesPessoa.safeParse({
    pessoaId: pessoaIdBruto,
    mes: opcoes.mes,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os filtros informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const dados = await executar(contexto, (tx) =>
    obterSituacaoCobrancasMesPessoaNoBanco(tx, contexto.espacoId, validado.data.pessoaId, {
      mes: validado.data.mes,
      agora: opcoes.agora,
    }),
  )
  return { ok: true, dados }
}

export interface ReferenciasEmAtrasoBanco {
  pagadoresIds: string[]
  vinculosIds: string[]
}

export interface ContagemPagosAteVencimentoBanco {
  total: number
  pagasNoPrazo: number
}

export type MotivoIndisponivelEmAtrasoHistorico =
  | 'cancelamento_sem_data'
  | 'acordo_posterior'
  | 'valor_alterado_posterior'
  | 'pendencia_ou_devolucao'

export interface EmAtrasoHistoricoNoDiaBanco {
  dataReferencia: string
  confiavel: boolean
  totalEmAtrasoCentavos: number | null
  motivoIndisponivel: MotivoIndisponivelEmAtrasoHistorico | null
}

// Reconstitui o total em atraso no fim de um dia passado (GES.5):
// cobranças já vencidas naquele dia (vencimento no corte < dataReferencia), menos recebimentos ativos
// (desfeito_em IS NULL) até o fim daquele dia no fuso do espaço.
// Acordos posteriores ao corte (nova_data, desconto e parcelamento) são reconstruídos pelo primeiro acordo
// de cada tipo em acordos.detalhes. Cancelamentos, saldo dispensado, devolução e pendência do provedor com
// atualizado_em anterior ao corte não invalidam o mês nem os meses seguintes; apenas alterações posteriores
// sem reconstrução confiável retornam confiavel: false ("sem histórico").
export async function obterEmAtrasoNoFimDoDiaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { dataReferencia: string; fuso: string },
): Promise<EmAtrasoHistoricoNoDiaBanco> {
  const { dataReferencia, fuso } = opcoes
  const diaSeguinte = somarDiasIso(dataReferencia, 1)

  const resultado = await tx.execute<{
    tem_cancelamento_sem_data: boolean
    tem_acordo_posterior: boolean
    tem_valor_alterado_posterior: boolean
    tem_pendencia_ou_devolucao: boolean
    total_em_atraso: string
  }>(sql`
    with corte as (
      select (${diaSeguinte}::timestamp at time zone ${fuso}) as limite_ts
    ),
    primeiro_nova_data_pos as (
      select distinct on (a.cobranca_id)
        a.cobranca_id,
        case
          when (a.detalhes ->> 'vencimentoOriginal') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          then (a.detalhes ->> 'vencimentoOriginal')::date
          else null
        end as vencimento_original,
        not coalesce((a.detalhes ->> 'vencimentoOriginal') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', false) as detalhe_invalido
      from public.acordos a
      cross join corte
      where a.espaco_id = ${espacoId}::uuid
        and a.tipo = 'nova_data'
        and a.criado_em >= corte.limite_ts
      order by a.cobranca_id, a.criado_em asc, a.id asc
    ),
    primeiro_desconto_pos as (
      select distinct on (a.cobranca_id)
        a.cobranca_id,
        case
          when (a.detalhes ->> 'valorTotalAnteriorCentavos') ~ '^[0-9]+$'
          then (a.detalhes ->> 'valorTotalAnteriorCentavos')::bigint
          else null
        end as valor_total_anterior_centavos,
        not coalesce((a.detalhes ->> 'valorTotalAnteriorCentavos') ~ '^[0-9]+$', false) as detalhe_invalido
      from public.acordos a
      cross join corte
      where a.espaco_id = ${espacoId}::uuid
        and a.tipo = 'desconto'
        and a.criado_em >= corte.limite_ts
      order by a.cobranca_id, a.criado_em asc, a.id asc
    ),
    itens_desconto_pos as (
      select distinct (a.detalhes ->> 'itemAjusteId')::uuid as item_id
      from public.acordos a
      cross join corte
      where a.espaco_id = ${espacoId}::uuid
        and a.tipo = 'desconto'
        and a.criado_em >= corte.limite_ts
        and (a.detalhes ->> 'itemAjusteId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    ),
    parcelamentos_por_cobranca as (
      select
        a.cobranca_id,
        bool_or(a.criado_em < corte.limite_ts) as tem_parcelamento_antes,
        bool_or(a.criado_em >= corte.limite_ts) as tem_parcelamento_pos
      from public.acordos a
      cross join corte
      where a.espaco_id = ${espacoId}::uuid
        and a.tipo = 'parcelamento'
      group by a.cobranca_id
    ),
    parcelas_de_parcelamento_pos as (
      select distinct (elem ->> 'cobrancaId')::uuid as cobranca_id
      from public.acordos a
      cross join corte
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(a.detalhes -> 'parcelas') = 'array' then a.detalhes -> 'parcelas'
          else '[]'::jsonb
        end
      ) as elem
      where a.espaco_id = ${espacoId}::uuid
        and a.tipo = 'parcelamento'
        and a.criado_em >= corte.limite_ts
        and (elem ->> 'cobrancaId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    ),
    cobrancas_ate_dia as (
      select
        c.id,
        c.valor_total_centavos,
        coalesce(pdp.valor_total_anterior_centavos, c.valor_total_centavos)::bigint as valor_total_no_corte,
        coalesce(pnd.vencimento_original, c.vencimento) as vencimento_no_corte,
        c.situacao,
        c.motivo_cancelamento,
        c.saldo_dispensado_centavos,
        c.desfecho_devolucao,
        c.pendencia_provedor,
        c.pendencia_provedor_em,
        c.criado_em,
        c.atualizado_em,
        coalesce(pnd.detalhe_invalido, false) as nova_data_invalida,
        coalesce(pdp.detalhe_invalido, false) as desconto_invalido,
        coalesce(pc.tem_parcelamento_antes, false) as tem_parcelamento_antes,
        coalesce(pc.tem_parcelamento_pos, false) as tem_parcelamento_pos,
        (
          c.situacao <> 'cancelada'
          or (
            c.situacao = 'cancelada'
            and c.motivo_cancelamento = 'acordo'
            and coalesce(pc.tem_parcelamento_pos, false)
            and not coalesce(pc.tem_parcelamento_antes, false)
          )
        ) as ativa_no_corte
      from public.cobrancas c
      left join primeiro_nova_data_pos pnd on pnd.cobranca_id = c.id
      left join primeiro_desconto_pos pdp on pdp.cobranca_id = c.id
      left join parcelamentos_por_cobranca pc on pc.cobranca_id = c.id
      where c.espaco_id = ${espacoId}::uuid
        and coalesce(pnd.vencimento_original, c.vencimento) < ${dataReferencia}::date
        and not exists (
          select 1
          from parcelas_de_parcelamento_pos pp
          where pp.cobranca_id = c.id
        )
    ),
    soma_itens as (
      select
        ci.cobranca_id,
        count(*)::int as qtd_itens,
        coalesce(sum(ci.valor_centavos), 0)::bigint as soma_valor,
        bool_or(
          ci.criado_em >= corte.limite_ts
          and (
            ci.tipo = 'ajuste'
            or ci.criado_em > c.criado_em + interval '1 second'
          )
          and not exists (
            select 1
            from itens_desconto_pos idp
            where idp.item_id = ci.id
          )
        ) as item_posterior
      from public.cobranca_itens ci
      inner join cobrancas_ate_dia c on c.id = ci.cobranca_id
      cross join corte
      where ci.espaco_id = ${espacoId}::uuid
      group by ci.cobranca_id
    ),
    recebidos_ate_dia as (
      select
        r.cobranca_id,
        coalesce(sum(r.valor_centavos), 0)::bigint as recebido
      from public.recebimentos r
      inner join cobrancas_ate_dia c on c.id = r.cobranca_id
      cross join corte
      where r.espaco_id = ${espacoId}::uuid
        and r.desfeito_em is null
        and r.recebido_em < corte.limite_ts
      group by r.cobranca_id
    ),
    flags as (
      select
        exists (
          select 1
          from cobrancas_ate_dia c
          cross join corte
          where c.situacao = 'cancelada'
            and not (
              c.motivo_cancelamento = 'acordo'
              and (c.tem_parcelamento_antes or c.tem_parcelamento_pos)
            )
            and c.atualizado_em >= corte.limite_ts
        ) as tem_cancelamento_sem_data,
        (
          exists (
            select 1
            from primeiro_nova_data_pos pnd
            where pnd.detalhe_invalido
          )
          or exists (
            select 1
            from cobrancas_ate_dia c
            where c.ativa_no_corte
              and (c.nova_data_invalida or c.desconto_invalido)
          )
        ) as tem_acordo_posterior,
        exists (
          select 1
          from cobrancas_ate_dia c
          cross join corte
          left join soma_itens si on si.cobranca_id = c.id
          where c.ativa_no_corte
            and (
              (c.saldo_dispensado_centavos is not null and c.atualizado_em >= corte.limite_ts)
              or coalesce(si.item_posterior, false)
              or (coalesce(si.qtd_itens, 0) > 0 and si.soma_valor <> c.valor_total_centavos)
            )
        ) as tem_valor_alterado_posterior,
        exists (
          select 1
          from cobrancas_ate_dia c
          cross join corte
          where c.ativa_no_corte
            and (
              (c.desfecho_devolucao = 'devolvida' and c.atualizado_em >= corte.limite_ts)
              or (
                c.pendencia_provedor is not null
                and (
                  c.atualizado_em >= corte.limite_ts
                  or (c.pendencia_provedor_em is not null and c.pendencia_provedor_em >= corte.limite_ts)
                )
              )
            )
        ) as tem_pendencia_ou_devolucao
    )
    select
      f.tem_cancelamento_sem_data,
      f.tem_acordo_posterior,
      f.tem_valor_alterado_posterior,
      f.tem_pendencia_ou_devolucao,
      coalesce(
        (
          select sum(greatest(c.valor_total_no_corte - coalesce(r.recebido, 0), 0))
          from cobrancas_ate_dia c
          left join recebidos_ate_dia r on r.cobranca_id = c.id
          where c.ativa_no_corte
        ),
        0
      )::text as total_em_atraso
    from flags f
  `)

  const linha = resultado.rows[0]
  if (linha?.tem_cancelamento_sem_data) {
    return {
      dataReferencia,
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'cancelamento_sem_data',
    }
  }
  if (linha?.tem_acordo_posterior) {
    return {
      dataReferencia,
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'acordo_posterior',
    }
  }
  if (linha?.tem_valor_alterado_posterior) {
    return {
      dataReferencia,
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'valor_alterado_posterior',
    }
  }
  if (linha?.tem_pendencia_ou_devolucao) {
    return {
      dataReferencia,
      confiavel: false,
      totalEmAtrasoCentavos: null,
      motivoIndisponivel: 'pendencia_ou_devolucao',
    }
  }

  return {
    dataReferencia,
    confiavel: true,
    totalEmAtrasoCentavos: Number(linha?.total_em_atraso ?? 0),
    motivoIndisponivel: null,
  }
}

// Soma recebimentos ativos (desfeito_em IS NULL) no intervalo [inicio, proximoMes) no fuso do espaço (PR-07 caixa).
export async function obterRecebidoNoMesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  inicio: string,
  proximoMes: string,
  fuso: string,
): Promise<number> {
  const resultado = await tx.execute<{ recebido_centavos: string }>(sql`
    select coalesce(sum(r.valor_centavos), 0)::text as recebido_centavos
    from public.recebimentos r
    where r.espaco_id = ${espacoId}::uuid
      and r.desfeito_em is null
      and r.recebido_em >= (${inicio}::timestamp at time zone ${fuso})
      and r.recebido_em < (${proximoMes}::timestamp at time zone ${fuso})
  `)
  return Number(resultado.rows[0]?.recebido_centavos ?? 0)
}

// Conta cobranças do mês já vencidas até dataReferencia (ou já quitadas até o vencimento) e quantas foram pagas no prazo.
export async function obterContagemPagosAteVencimentoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  inicio: string,
  proximoMes: string,
  dataReferencia: string,
  fuso: string,
): Promise<ContagemPagosAteVencimentoBanco> {
  const resultado = await tx.execute<{
    total: number
    pagas_no_prazo: number
  }>(sql`
    with cobrancas_mes as (
      select c.id, c.vencimento, c.situacao
      from public.cobrancas c
      where c.espaco_id = ${espacoId}::uuid
        and c.situacao <> 'cancelada'
        and c.vencimento >= ${inicio}::date
        and c.vencimento < ${proximoMes}::date
    ),
    quitacao as (
      select
        r.cobranca_id,
        max((r.recebido_em at time zone ${fuso})::date) as quitado_em_local
      from public.recebimentos r
      inner join cobrancas_mes cm on cm.id = r.cobranca_id
      where r.espaco_id = ${espacoId}::uuid
        and r.desfeito_em is null
      group by r.cobranca_id
    )
    select
      count(*) filter (
        where cm.vencimento <= ${dataReferencia}::date
           or (
             cm.situacao = 'paga'
             and q.quitado_em_local is not null
             and q.quitado_em_local <= cm.vencimento
             and q.quitado_em_local <= ${dataReferencia}::date
           )
      )::int as total,
      count(*) filter (
        where cm.situacao = 'paga'
          and q.quitado_em_local is not null
          and q.quitado_em_local <= cm.vencimento
          and q.quitado_em_local <= ${dataReferencia}::date
      )::int as pagas_no_prazo
    from cobrancas_mes cm
    left join quitacao q on q.cobranca_id = cm.id
  `)
  const linha = resultado.rows[0]
  return {
    total: Number(linha?.total ?? 0),
    pagasNoPrazo: Number(linha?.pagas_no_prazo ?? 0),
  }
}

// Reaproveita a regra de atraso da DIN.9 (incluindo acordos) e devolve apenas IDs de pagadores e vínculos em atraso.
export async function obterReferenciasEmAtrasoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataReferencia: string,
): Promise<ReferenciasEmAtrasoBanco> {
  const resultado = await tx.execute<{
    pagadores_ids: unknown
    vinculos_ids: unknown
  }>(sql`
    with recebidos as (
      ${cteRecebidosAtivosPorCobrancaSql(espacoId)}
    ),
    cobrancas_atraso as (
      select c.id, c.espaco_id, c.pagador_id
      from public.cobrancas c
      left join recebidos r on r.cobranca_id = c.id
      where ${condicaoCobrancaSaldoAbertoSql(espacoId)}
        and ${condicaoCobrancaVencidaSql(dataReferencia)}
    ),
    vinculos_diretos as (
      select distinct a.vinculo_id
      from cobrancas_atraso ca
      inner join public.cobranca_itens ci
        on ci.espaco_id = ca.espaco_id
       and ci.cobranca_id = ca.id
       and ci.assinatura_id is not null
      inner join public.assinaturas a
        on a.espaco_id = ci.espaco_id
       and a.id = ci.assinatura_id
    ),
    vinculos_parcelamento as (
      select distinct a.vinculo_id
      from cobrancas_atraso ca
      inner join public.acordos ac
        on ac.espaco_id = ca.espaco_id
       and ac.tipo = 'parcelamento'
       and ac.detalhes -> 'parcelas' @> jsonb_build_array(jsonb_build_object('cobrancaId', ca.id::text))
      inner join public.cobranca_itens ci
        on ci.espaco_id = ac.espaco_id
       and ci.cobranca_id = ac.cobranca_id
       and ci.assinatura_id is not null
      inner join public.assinaturas a
        on a.espaco_id = ci.espaco_id
       and a.id = ci.assinatura_id
    ),
    todos_vinculos as (
      select vinculo_id from vinculos_diretos
      union
      select vinculo_id from vinculos_parcelamento
    )
    select
      coalesce(
        (select jsonb_agg(distinct ca.pagador_id::text) from cobrancas_atraso ca where ca.pagador_id is not null),
        '[]'::jsonb
      ) as pagadores_ids,
      coalesce(
        (select jsonb_agg(tv.vinculo_id::text) from todos_vinculos tv),
        '[]'::jsonb
      ) as vinculos_ids
  `)

  const linha = resultado.rows[0]
  const pagadoresIds = Array.isArray(linha?.pagadores_ids)
    ? (linha.pagadores_ids as string[])
    : []
  const vinculosIds = Array.isArray(linha?.vinculos_ids)
    ? (linha.vinculos_ids as string[])
    : []

  return { pagadoresIds, vinculosIds }
}
