import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm'
import {
  indicadorElegivel,
  type ContextoIndicador,
  type Indicador,
} from '../../indicadores/tipos.ts'
import { somarDiasIso } from '../../lib/dinheiro.ts'
import {
  resolverPeriodoIndicador,
  type PeriodoIndicador,
} from '../../lib/indicadores.ts'
import {
  calcularRitmoMeta,
  classificarTipoRitmoIndicador,
  indicadorAceitaMeta,
  LIMITE_MAX_PERCENTUAL_META,
  mensagemIndicadorForaDeMetas,
  mensagemPrazoFluxoMensal,
  type IndicadorDisponivelMetaDto,
  type MetaCalculadaDto,
  type RealizadoContraMetaDto,
  type RespostaMetasDto,
} from '../../lib/metas.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  criarTradutorDoEspaco,
  espacos,
  eventos,
  papelAtendeMinimo,
  registrarEvento,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import { metas, type Meta } from './esquema.ts'
import type { ExecutorTransacaoGestao, ResultadoServicoGestao } from './servico.ts'
import {
  esquemaAtualizarMeta,
  esquemaCriarMeta,
  esquemaParametroIdMeta,
  type DadosAtualizarMeta,
  type DadosCriarMeta,
} from './validacao.ts'

export const TIPOS_EVENTO_META = {
  criada: 'gestao.meta_criada',
  atualizada: 'gestao.meta_atualizada',
  encerrada: 'gestao.meta_encerrada',
} as const

export const LIMITE_LISTA_METAS = 100

export interface OpcoesListarMetas {
  indicadores: readonly Indicador[]
  incluirInativas?: boolean
  agora?: () => Date
}

export interface OpcoesMutacaoMeta {
  indicadores: readonly Indicador[]
  agora?: () => Date
}

export interface OpcoesRealizadoContraMetas {
  indicadores: readonly Indicador[]
  indicadorIds?: readonly string[]
  agora?: () => Date
}

export interface RespostaRealizadoContraMetasDto {
  hoje: string
  fuso: string
  itens: RealizadoContraMetaDto[]
}

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of issues) {
    const campo = problema.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(problema.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function serializarMomento(valor: Date | string): string {
  return valor instanceof Date ? valor.toISOString() : valor
}

function montarPeriodoParaDataReferencia(dataReferencia: string): PeriodoIndicador {
  const mes = dataReferencia.slice(0, 7)
  return {
    mes,
    inicio: `${mes}-01`,
    fim: dataReferencia,
    proximoMes: somarDiasIso(dataReferencia, 1),
    dataReferencia,
  }
}

function chaveCacheIndicador(indicadorId: string, periodo: PeriodoIndicador): string {
  return `${indicadorId}:${periodo.mes}:${periodo.inicio}:${periodo.fim}:${periodo.proximoMes}:${periodo.dataReferencia}`
}

async function carregarContextoEspaco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  agora: Date,
): Promise<
  | {
      ok: true
      contextoIndicador: ContextoIndicador
      periodoAtual: PeriodoIndicador
    }
  | {
      ok: false
      status: 404
      code: 'NOT_FOUND'
      message: string
    }
> {
  const agoraIso = agora.toISOString()
  const linhas = await tx
    .select({
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      dicionario: espacos.dicionario,
      blocosLigados: espacos.blocosLigados,
      hojeLocal: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, contexto.espacoId))
    .limit(1)

  const dados = linhas[0]
  if (!dados) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Espaço não encontrado.',
    }
  }

  const periodoResolvido = resolverPeriodoIndicador(undefined, dados.hojeLocal)
  if (!periodoResolvido.ok) {
    throw new Error('Não foi possível resolver o período atual do espaço.')
  }

  const t = criarTradutorDoEspaco({
    pacoteId: dados.pacoteId,
    dicionario: sanitizarTrocasDicionario(dados.dicionario),
  })

  return {
    ok: true,
    periodoAtual: periodoResolvido.periodo,
    contextoIndicador: {
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
      papel: contexto.papel,
      fuso: dados.fuso,
      dataHoje: dados.hojeLocal,
      agora,
      blocosLigados: dados.blocosLigados ?? [],
      t,
      tx,
    },
  }
}

async function avaliarMetaNoCatalogo(params: {
  meta: Meta
  mapaIndicadores: ReadonlyMap<string, Indicador>
  cacheValoresAtuais: Map<string, number | null>
  contextoIndicador: ContextoIndicador
  periodoAtual: PeriodoIndicador
}): Promise<MetaCalculadaDto> {
  const { meta, mapaIndicadores, cacheValoresAtuais, contextoIndicador, periodoAtual } = params
  const indicador = mapaIndicadores.get(meta.indicadorId)

  if (!indicador) {
    return {
      id: meta.id,
      espacoId: meta.espacoId,
      indicadorId: meta.indicadorId,
      indicadorNome: meta.indicadorId,
      bloco: null,
      unidade: null,
      sentidoBom: null,
      tipoRitmo: null,
      inicio: meta.inicio,
      fim: meta.fim,
      valorInicial: meta.valorInicial,
      valorAtual: null,
      valorAlvo: meta.valorAlvo,
      faltam: null,
      ritmoNecessario: null,
      ritmoAtual: null,
      unidadeRitmo: null,
      periodosRestantes: 0,
      percentualConcluido: null,
      situacao: 'indisponivel',
      disponibilidade: 'fora_do_catalogo',
      semHistoricoNoPrazo: false,
      ativa: meta.ativa,
      criadoPor: meta.criadoPor,
      criadoEm: serializarMomento(meta.criadoEm),
      atualizadoEm: serializarMomento(meta.atualizadoEm),
    }
  }

  const nome = indicador.nome(contextoIndicador.t)
  const tipoRitmo = classificarTipoRitmoIndicador(indicador.id, indicador.unidade)

  if (!indicadorElegivel(indicador, contextoIndicador.papel, contextoIndicador.blocosLigados)) {
    return {
      id: meta.id,
      espacoId: meta.espacoId,
      indicadorId: meta.indicadorId,
      indicadorNome: nome,
      bloco: indicador.bloco,
      unidade: indicador.unidade,
      sentidoBom: indicador.sentidoBom,
      tipoRitmo,
      inicio: meta.inicio,
      fim: meta.fim,
      valorInicial: meta.valorInicial,
      valorAtual: null,
      valorAlvo: meta.valorAlvo,
      faltam: null,
      ritmoNecessario: null,
      ritmoAtual: null,
      unidadeRitmo: null,
      periodosRestantes: 0,
      percentualConcluido: null,
      situacao: 'indisponivel',
      disponibilidade: 'bloco_desligado',
      semHistoricoNoPrazo: false,
      ativa: meta.ativa,
      criadoPor: meta.criadoPor,
      criadoEm: serializarMomento(meta.criadoEm),
      atualizadoEm: serializarMomento(meta.atualizadoEm),
    }
  }

  // Após o prazo encerrado (hoje > fim), avalia o indicador na data fim da meta, com chave de cache por período.
  const periodoAvaliacao =
    contextoIndicador.dataHoje > meta.fim
      ? montarPeriodoParaDataReferencia(meta.fim)
      : periodoAtual
  const chaveCache = chaveCacheIndicador(indicador.id, periodoAvaliacao)

  let valorAtual: number | null
  if (cacheValoresAtuais.has(chaveCache)) {
    valorAtual = cacheValoresAtuais.get(chaveCache) ?? null
  } else {
    valorAtual = await indicador.calcular(contextoIndicador, periodoAvaliacao)
    cacheValoresAtuais.set(chaveCache, valorAtual)
  }

  const ritmo = calcularRitmoMeta({
    indicadorId: indicador.id,
    unidade: indicador.unidade,
    sentidoBom: indicador.sentidoBom,
    inicio: meta.inicio,
    fim: meta.fim,
    hoje: contextoIndicador.dataHoje,
    valorInicial: meta.valorInicial,
    valorAtual,
    valorAlvo: meta.valorAlvo,
  })

  return {
    id: meta.id,
    espacoId: meta.espacoId,
    indicadorId: meta.indicadorId,
    indicadorNome: nome,
    bloco: indicador.bloco,
    unidade: indicador.unidade,
    sentidoBom: indicador.sentidoBom,
    tipoRitmo: ritmo.tipoRitmo,
    inicio: meta.inicio,
    fim: meta.fim,
    valorInicial: meta.valorInicial,
    valorAtual,
    valorAlvo: meta.valorAlvo,
    faltam: ritmo.faltam,
    ritmoNecessario: ritmo.ritmoNecessario,
    ritmoAtual: ritmo.ritmoAtual,
    unidadeRitmo: ritmo.unidadeRitmo,
    periodosRestantes: ritmo.periodosRestantes,
    percentualConcluido: ritmo.percentualConcluido,
    situacao: ritmo.situacao,
    disponibilidade: 'disponivel',
    semHistoricoNoPrazo: ritmo.semHistoricoNoPrazo,
    ativa: meta.ativa,
    criadoPor: meta.criadoPor,
    criadoEm: serializarMomento(meta.criadoEm),
    atualizadoEm: serializarMomento(meta.atualizadoEm),
  }
}

export async function listarMetas(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: OpcoesListarMetas,
): Promise<ResultadoServicoGestao<RespostaMetasDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para visualizar metas.',
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))

  return executar(contexto, async (tx) => {
    const base = await carregarContextoEspaco(tx, contexto, agora)
    if (!base.ok) return base

    const filtroAtiva = opcoes.incluirInativas ? undefined : eq(metas.ativa, true)
    const linhasMetas = await tx
      .select()
      .from(metas)
      .where(and(eq(metas.espacoId, contexto.espacoId), filtroAtiva))
      .orderBy(desc(metas.ativa), asc(metas.fim), asc(metas.criadoEm), asc(metas.id))
      .limit(LIMITE_LISTA_METAS)

    const cacheValoresAtuais = new Map<string, number | null>()
    const metasCalculadas: MetaCalculadaDto[] = []
    const indicadoresComMetaAtiva = new Set<string>()

    for (const linha of linhasMetas) {
      if (linha.ativa) {
        indicadoresComMetaAtiva.add(linha.indicadorId)
      }
      metasCalculadas.push(
        await avaliarMetaNoCatalogo({
          meta: linha,
          mapaIndicadores,
          cacheValoresAtuais,
          contextoIndicador: base.contextoIndicador,
          periodoAtual: base.periodoAtual,
        }),
      )
    }

    const indicadoresDisponiveis: IndicadorDisponivelMetaDto[] = []
    for (const indicador of opcoes.indicadores) {
      if (!indicadorAceitaMeta(indicador.id)) {
        continue
      }
      if (
        !indicadorElegivel(
          indicador,
          base.contextoIndicador.papel,
          base.contextoIndicador.blocosLigados,
        )
      ) {
        continue
      }
      const chaveAtual = chaveCacheIndicador(indicador.id, base.periodoAtual)
      let valorAtual: number | null
      if (cacheValoresAtuais.has(chaveAtual)) {
        valorAtual = cacheValoresAtuais.get(chaveAtual) ?? null
      } else {
        valorAtual = await indicador.calcular(base.contextoIndicador, base.periodoAtual)
        cacheValoresAtuais.set(chaveAtual, valorAtual)
      }
      indicadoresDisponiveis.push({
        id: indicador.id,
        bloco: indicador.bloco,
        nome: indicador.nome(base.contextoIndicador.t),
        unidade: indicador.unidade,
        sentidoBom: indicador.sentidoBom,
        tipoRitmo: classificarTipoRitmoIndicador(indicador.id, indicador.unidade),
        valorAtual,
        temMetaAtiva: indicadoresComMetaAtiva.has(indicador.id),
      })
    }

    return {
      ok: true as const,
      dados: {
        hoje: base.contextoIndicador.dataHoje,
        fuso: base.contextoIndicador.fuso,
        metas: metasCalculadas,
        indicadoresDisponiveis,
      },
    }
  })
}

export async function criarMeta(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  entradaBruta: DadosCriarMeta | unknown,
  opcoes: OpcoesMutacaoMeta,
): Promise<ResultadoServicoGestao<MetaCalculadaDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para criar metas.',
    }
  }

  const validado = esquemaCriarMeta.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados da meta.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const dados = validado.data
  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))
  const indicador = mapaIndicadores.get(dados.indicadorId)
  if (!indicador) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Indicador não encontrado no catálogo.',
      details: { indicadorId: ['Indicador não encontrado no catálogo.'] },
    }
  }
  if (!indicadorAceitaMeta(indicador.id)) {
    const mensagem = mensagemIndicadorForaDeMetas()
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { indicadorId: [mensagem] },
    }
  }

  if (indicador.unidade === 'percentual' && dados.valorAlvo > LIMITE_MAX_PERCENTUAL_META) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Para indicadores percentuais, o alvo precisa ficar entre 0% e 100%.',
      details: { valorAlvo: ['Para indicadores percentuais, o alvo precisa ficar entre 0% e 100%.'] },
    }
  }

  const tipoRitmo = classificarTipoRitmoIndicador(indicador.id, indicador.unidade)
  const agora = (opcoes.agora ?? (() => new Date()))()

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoGestao<MetaCalculadaDto>> => {
      const base = await carregarContextoEspaco(tx, contexto, agora)
      if (!base.ok) return base

      if (
        !indicadorElegivel(
          indicador,
          base.contextoIndicador.papel,
          base.contextoIndicador.blocosLigados,
        )
      ) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'BLOCK_DISABLED',
          message: 'O indicador escolhido pertence a um bloco desativado neste espaço.',
        }
      }

      const hoje = base.contextoIndicador.dataHoje
      const inicio = dados.inicio ?? hoje
      if (dados.fim < inicio) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: 'O prazo final precisa ser igual ou posterior à data inicial.',
          details: { fim: ['O prazo final precisa ser igual ou posterior à data inicial.'] },
        }
      }
      if (dados.fim < hoje) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: 'O prazo final precisa ser igual ou posterior a hoje.',
          details: { fim: ['O prazo final precisa ser igual ou posterior a hoje.'] },
        }
      }
      if (tipoRitmo === 'fluxo_mensal' && dados.fim.slice(0, 7) !== inicio.slice(0, 7)) {
        const mensagemPrazo = mensagemPrazoFluxoMensal(indicador.nome(base.contextoIndicador.t))
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: mensagemPrazo,
          details: { fim: [mensagemPrazo] },
        }
      }

      const periodoInicial =
        inicio < hoje ? montarPeriodoParaDataReferencia(inicio) : base.periodoAtual
      const valorInicial = await indicador.calcular(base.contextoIndicador, periodoInicial)

      const [criada] = await tx
        .insert(metas)
        .values({
          espacoId: contexto.espacoId,
          indicadorId: indicador.id,
          inicio,
          fim: dados.fim,
          valorInicial,
          valorAlvo: dados.valorAlvo,
          ativa: true,
          criadoPor: contexto.usuarioId,
        })
        .returning()

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_META.criada,
        alvoTipo: 'meta',
        alvoId: criada!.id,
        dados: {
          indicadorId: criada!.indicadorId,
          inicio: criada!.inicio,
          fim: criada!.fim,
          valorInicial: criada!.valorInicial,
          valorAlvo: criada!.valorAlvo,
        },
      })

      const cacheValoresAtuais = new Map<string, number | null>()
      cacheValoresAtuais.set(chaveCacheIndicador(indicador.id, periodoInicial), valorInicial)

      const calculada = await avaliarMetaNoCatalogo({
        meta: criada!,
        mapaIndicadores,
        cacheValoresAtuais,
        contextoIndicador: base.contextoIndicador,
        periodoAtual: base.periodoAtual,
      })

      return { ok: true as const, dados: calculada }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe uma meta ativa para este indicador. Edite ou encerre a atual antes de criar outra.',
      }
    }
    throw erro
  }
}

export async function atualizarMeta(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  idBruto: string,
  entradaBruta: DadosAtualizarMeta | unknown,
  opcoes: OpcoesMutacaoMeta,
): Promise<ResultadoServicoGestao<MetaCalculadaDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para editar metas.',
    }
  }

  const param = esquemaParametroIdMeta.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de meta inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarMeta.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const dados = validado.data
  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))
  const agora = (opcoes.agora ?? (() => new Date()))()

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoGestao<MetaCalculadaDto>> => {
      const base = await carregarContextoEspaco(tx, contexto, agora)
      if (!base.ok) return base

      const encontradas = await tx
        .select()
        .from(metas)
        .where(and(eq(metas.espacoId, contexto.espacoId), eq(metas.id, param.data.id)))
        .limit(1)

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND',
          message: 'Meta não encontrada neste espaço.',
        }
      }

      const indicador = mapaIndicadores.get(atual.indicadorId)
      if (
        dados.valorAlvo !== undefined &&
        indicador?.unidade === 'percentual' &&
        dados.valorAlvo > LIMITE_MAX_PERCENTUAL_META
      ) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: 'Para indicadores percentuais, o alvo precisa ficar entre 0% e 100%.',
          details: { valorAlvo: ['Para indicadores percentuais, o alvo precisa ficar entre 0% e 100%.'] },
        }
      }

      const novoFim = dados.fim ?? atual.fim
      if (novoFim < atual.inicio) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: 'O prazo final precisa ser igual ou posterior à data inicial da meta.',
          details: { fim: ['O prazo final precisa ser igual ou posterior à data inicial da meta.'] },
        }
      }

      if (
        dados.fim !== undefined &&
        indicador &&
        classificarTipoRitmoIndicador(indicador.id, indicador.unidade) === 'fluxo_mensal' &&
        novoFim.slice(0, 7) !== atual.inicio.slice(0, 7)
      ) {
        const mensagemPrazo = mensagemPrazoFluxoMensal(indicador.nome(base.contextoIndicador.t))
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED',
          message: mensagemPrazo,
          details: { fim: [mensagemPrazo] },
        }
      }

      const novoValorAlvo = dados.valorAlvo ?? atual.valorAlvo
      const novaAtiva = dados.ativa ?? atual.ativa

      const [atualizada] = await tx
        .update(metas)
        .set({
          valorAlvo: novoValorAlvo,
          fim: novoFim,
          ativa: novaAtiva,
        })
        .where(and(eq(metas.espacoId, contexto.espacoId), eq(metas.id, atual.id)))
        .returning()

      const tipoEvento =
        atual.ativa && !novaAtiva ? TIPOS_EVENTO_META.encerrada : TIPOS_EVENTO_META.atualizada
      await registrarEvento(tx, contexto, {
        tipo: tipoEvento,
        alvoTipo: 'meta',
        alvoId: atualizada!.id,
        dados: {
          indicadorId: atualizada!.indicadorId,
          valorAlvoAnterior: atual.valorAlvo,
          valorAlvoNovo: atualizada!.valorAlvo,
          fimAnterior: atual.fim,
          fimNovo: atualizada!.fim,
          ativaAnterior: atual.ativa,
          ativaNova: atualizada!.ativa,
        },
      })

      const calculada = await avaliarMetaNoCatalogo({
        meta: atualizada!,
        mapaIndicadores,
        cacheValoresAtuais: new Map<string, number | null>(),
        contextoIndicador: base.contextoIndicador,
        periodoAtual: base.periodoAtual,
      })

      return { ok: true as const, dados: calculada }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe uma meta ativa para este indicador.',
      }
    }
    throw erro
  }
}

// Reaproveitável por painéis (GES.3), cartões explicados (GES.5) e resumo da semana (GES.6)
// dentro de uma transação já aberta.
export async function obterRealizadoContraMetasNoBanco(
  contextoIndicador: ContextoIndicador,
  periodoAtual: PeriodoIndicador,
  opcoes: {
    indicadores: readonly Indicador[]
    indicadorIds?: readonly string[]
  },
): Promise<RealizadoContraMetaDto[]> {
  if (opcoes.indicadorIds && opcoes.indicadorIds.length === 0) {
    return []
  }

  const filtroIndicadores = opcoes.indicadorIds
    ? inArray(metas.indicadorId, [...opcoes.indicadorIds])
    : undefined

  const linhas = await contextoIndicador.tx
    .select()
    .from(metas)
    .where(and(eq(metas.espacoId, contextoIndicador.espacoId), eq(metas.ativa, true), filtroIndicadores))
    .orderBy(asc(metas.fim), asc(metas.criadoEm), asc(metas.id))
    .limit(LIMITE_LISTA_METAS)

  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))
  const cacheValoresAtuais = new Map<string, number | null>()
  const itens: RealizadoContraMetaDto[] = []

  for (const linha of linhas) {
    const avaliada = await avaliarMetaNoCatalogo({
      meta: linha,
      mapaIndicadores,
      cacheValoresAtuais,
      contextoIndicador,
      periodoAtual,
    })
    itens.push({
      metaId: avaliada.id,
      indicadorId: avaliada.indicadorId,
      indicadorNome: avaliada.indicadorNome,
      unidade: avaliada.unidade,
      sentidoBom: avaliada.sentidoBom,
      tipoRitmo: avaliada.tipoRitmo,
      inicio: avaliada.inicio,
      fim: avaliada.fim,
      valorInicial: avaliada.valorInicial,
      valorAtual: avaliada.valorAtual,
      valorAlvo: avaliada.valorAlvo,
      faltam: avaliada.faltam,
      ritmoNecessario: avaliada.ritmoNecessario,
      ritmoAtual: avaliada.ritmoAtual,
      unidadeRitmo: avaliada.unidadeRitmo,
      percentualConcluido: avaliada.percentualConcluido,
      situacao: avaliada.situacao,
      disponibilidade: avaliada.disponibilidade,
      semHistoricoNoPrazo: avaliada.semHistoricoNoPrazo,
    })
  }

  return itens
}

// Metas como estavam no fim de contextoIndicador.dataHoje, avaliadas naquele dia (GES.6). `limite` é o fim do dia.
// Meta criada ou começada depois fica de fora. A que foi editada ou encerrada depois volta ao que era, pelo primeiro
// evento gravado a partir de `limite`, para o resumo de uma semana passada não mudar.
export async function obterMetasNoFimDoDiaNoBanco(
  contextoIndicador: ContextoIndicador,
  opcoes: { indicadores: readonly Indicador[]; limite: Date },
): Promise<MetaCalculadaDto[]> {
  const { tx, espacoId, dataHoje } = contextoIndicador
  const { limite } = opcoes
  const linhas = await tx
    .select()
    .from(metas)
    .where(
      and(
        eq(metas.espacoId, espacoId),
        lt(metas.criadoEm, limite),
        lte(metas.inicio, dataHoje),
        or(eq(metas.ativa, true), gte(metas.atualizadoEm, limite)),
      ),
    )
    .orderBy(asc(metas.criadoEm), asc(metas.id))
    .limit(LIMITE_LISTA_METAS)

  const alteradas = linhas.filter((meta) => meta.atualizadoEm >= limite).map((meta) => meta.id)
  const antes = new Map<string, Partial<Pick<Meta, 'valorAlvo' | 'fim' | 'ativa'>>>()
  if (alteradas.length > 0) {
    const mudancas = await tx
      .selectDistinctOn([eventos.alvoId], { metaId: eventos.alvoId, dados: eventos.dados })
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, espacoId),
          inArray(eventos.tipo, [TIPOS_EVENTO_META.atualizada, TIPOS_EVENTO_META.encerrada]),
          inArray(eventos.alvoId, alteradas),
          gte(eventos.ocorridoEm, limite.toISOString()),
        ),
      )
      .orderBy(eventos.alvoId, asc(eventos.ocorridoEm), asc(eventos.id))
    for (const { metaId, dados } of mudancas) {
      // Formato gravado por atualizarMeta.
      const { valorAlvoAnterior, fimAnterior, ativaAnterior } = dados as {
        valorAlvoAnterior: number
        fimAnterior: string
        ativaAnterior: boolean
      }
      antes.set(metaId, { valorAlvo: valorAlvoAnterior, fim: fimAnterior, ativa: ativaAnterior })
    }
  }

  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))
  const cacheValoresAtuais = new Map<string, number | null>()
  const calculadas: MetaCalculadaDto[] = []
  const noDia = linhas
    .map((linha): Meta => ({ ...linha, ...antes.get(linha.id) }))
    .filter((meta) => meta.ativa)
    // Ordena pelo prazo que valia no dia, para a lista também não mudar.
    .sort((a, b) => a.fim.localeCompare(b.fim))
  for (const meta of noDia) {
    calculadas.push(
      await avaliarMetaNoCatalogo({
        meta,
        mapaIndicadores,
        cacheValoresAtuais,
        contextoIndicador,
        periodoAtual: montarPeriodoParaDataReferencia(dataHoje),
      }),
    )
  }
  return calculadas
}

// Serviço público do Critério 3 (GES.3) e futuros consumidores (GES.5, GES.6):
// devolve o realizado contra a meta de cada indicador ativo do espaço, restrito ao dono.
export async function obterRealizadoContraMetas(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: OpcoesRealizadoContraMetas,
): Promise<ResultadoServicoGestao<RespostaRealizadoContraMetasDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para consultar metas.',
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()

  return executar(contexto, async (tx) => {
    const base = await carregarContextoEspaco(tx, contexto, agora)
    if (!base.ok) return base

    const itens = await obterRealizadoContraMetasNoBanco(
      base.contextoIndicador,
      base.periodoAtual,
      {
        indicadores: opcoes.indicadores,
        indicadorIds: opcoes.indicadorIds,
      },
    )

    return {
      ok: true as const,
      dados: {
        hoje: base.contextoIndicador.dataHoje,
        fuso: base.contextoIndicador.fuso,
        itens,
      },
    }
  })
}
