import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm'
import {
  type PausaDto,
  type PausaResumoEspacoDto,
  type RegraPeriodoDto,
} from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { locais } from '../agenda/index.ts'
import { espacos, registrarEvento } from '../nucleo/index.ts'
import { listarContextoVinculosNoBanco, obterVinculoNoBanco } from '../pessoas/index.ts'
import {
  assinaturas,
  ofertas,
  pausas,
  regrasPeriodo,
  type Pausa,
  type RegraPeriodo,
} from './esquema.ts'
import type { ExecutorTransacaoDinheiro, ResultadoServicoDinheiro } from './servico.ts'
import {
  esquemaAtualizarPausa,
  esquemaAtualizarRegraPeriodo,
  esquemaCriarPausa,
  esquemaCriarRegraPeriodo,
  esquemaParametroIdAssinatura,
  esquemaParametroIdPausa,
  esquemaParametroIdRegraPeriodo,
  type EntradaAtualizarPausa,
  type EntradaAtualizarRegraPeriodo,
  type EntradaCriarPausa,
  type EntradaCriarRegraPeriodo,
} from './validacao.ts'

export const LIMITE_LISTA_REGRAS_PERIODO = 200
export const LIMITE_LISTA_PAUSAS = 200

export const CHAVE_TRAVA_REGRAS_PERIODO = 'dinheiro.regras_periodo'
export const CHAVE_TRAVA_PAUSAS = 'dinheiro.pausas'

export const TIPOS_EVENTO_REGRA_PERIODO = {
  criada: 'dinheiro.regra_periodo_criada',
  atualizada: 'dinheiro.regra_periodo_atualizada',
  encerrada: 'dinheiro.regra_periodo_encerrada',
} as const

export const TIPOS_EVENTO_PAUSA = {
  criada: 'dinheiro.pausa_criada',
  atualizada: 'dinheiro.pausa_atualizada',
  encerrada: 'dinheiro.pausa_encerrada',
} as const

const COLUNAS_REGRA_PERIODO = {
  id: regrasPeriodo.id,
  espacoId: regrasPeriodo.espacoId,
  nome: regrasPeriodo.nome,
  inicio: regrasPeriodo.inicio,
  fim: regrasPeriodo.fim,
  regra: regrasPeriodo.regra,
  percentual: regrasPeriodo.percentual,
  localId: regrasPeriodo.localId,
  ativa: regrasPeriodo.ativa,
  criadoEm: regrasPeriodo.criadoEm,
  atualizadoEm: regrasPeriodo.atualizadoEm,
}

const COLUNAS_PAUSA = {
  id: pausas.id,
  espacoId: pausas.espacoId,
  assinaturaId: pausas.assinaturaId,
  inicio: pausas.inicio,
  fim: pausas.fim,
  motivo: pausas.motivo,
  ativa: pausas.ativa,
  criadoEm: pausas.criadoEm,
  atualizadoEm: pausas.atualizadoEm,
}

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

async function obterHojeNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<string> {
  const res = await tx
    .select({
      hoje: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)
  return res[0]?.hoje ?? agoraIso.slice(0, 10)
}

function serializarRegraPeriodo(
  linha: RegraPeriodo,
  localNome: string | null,
): RegraPeriodoDto {
  return {
    id: linha.id,
    espacoId: linha.espacoId,
    nome: linha.nome,
    inicio: linha.inicio,
    fim: linha.fim,
    regra: linha.regra,
    percentual: linha.percentual,
    localId: linha.localId,
    localNome,
    ativa: linha.ativa,
    criadoEm: linha.criadoEm.toISOString(),
    atualizadoEm: linha.atualizadoEm.toISOString(),
  }
}

export function serializarPausa(linha: Pausa): PausaDto {
  return {
    id: linha.id,
    espacoId: linha.espacoId,
    assinaturaId: linha.assinaturaId,
    inicio: linha.inicio,
    fim: linha.fim,
    motivo: linha.motivo,
    ativa: linha.ativa,
    criadoEm: linha.criadoEm.toISOString(),
    atualizadoEm: linha.atualizadoEm.toISOString(),
  }
}

async function adquirirTravaEspaco(
  tx: TransacaoNodePg,
  chave: string,
  espacoId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(${chave}), pg_catalog.hashtext(${espacoId}))`,
  )
}

function mapearErroBancoFeriasPausas(
  erro: unknown,
): ResultadoServicoDinheiro<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  if (codigo === '23514') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Os dados informados não atendem às regras do período.',
    }
  }
  if (codigo === '23503') {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Registro vinculado não encontrado neste espaço.',
    }
  }
  return null
}

// Consulta em lote as regras de período ativas do espaço que intersectam [dataMin, dataMax].
// Usada pela rotina dinheiro.gerar_cobrancas sob app_sistema (sem N+1).
export async function listarRegrasPeriodoAtivasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataMin: string,
  dataMax: string,
): Promise<RegraPeriodo[]> {
  return tx
    .select(COLUNAS_REGRA_PERIODO)
    .from(regrasPeriodo)
    .where(
      and(
        eq(regrasPeriodo.espacoId, espacoId),
        eq(regrasPeriodo.ativa, true),
        lte(regrasPeriodo.inicio, dataMax),
        gte(regrasPeriodo.fim, dataMin),
      ),
    )
    .orderBy(asc(regrasPeriodo.inicio), asc(regrasPeriodo.id))
}

// Consulta em lote as pausas ativas de uma lista de assinaturas que intersectam [dataMin, dataMax].
// Usada pela rotina dinheiro.gerar_cobrancas sob app_sistema (sem N+1).
export async function listarPausasAtivasAssinaturasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  assinaturasIds: readonly string[],
  dataMin: string,
  dataMax: string,
): Promise<Map<string, Pausa[]>> {
  const mapa = new Map<string, Pausa[]>()
  const unicos = [...new Set(assinaturasIds.filter((id) => id.length > 0))]
  if (unicos.length === 0) return mapa

  const linhas = await tx
    .select(COLUNAS_PAUSA)
    .from(pausas)
    .where(
      and(
        eq(pausas.espacoId, espacoId),
        eq(pausas.ativa, true),
        inArray(pausas.assinaturaId, unicos),
        lte(pausas.inicio, dataMax),
        gte(pausas.fim, dataMin),
      ),
    )
    .orderBy(asc(pausas.inicio), asc(pausas.id))

  for (const linha of linhas) {
    if (!linha.assinaturaId) continue
    const lista = mapa.get(linha.assinaturaId) ?? []
    lista.push(linha)
    mapa.set(linha.assinaturaId, lista)
  }
  return mapa
}

// Consulta em lote as pausas vigentes ou futuras (ativa = true e fim >= hojeEspaco) para a ficha (DIN.11).
export async function listarPausasVigentesEFuturasPorAssinaturasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  assinaturasIds: readonly string[],
  hojeEspaco: string,
): Promise<Map<string, PausaDto[]>> {
  const mapa = new Map<string, PausaDto[]>()
  const unicos = [...new Set(assinaturasIds.filter((id) => id.length > 0))]
  if (unicos.length === 0) return mapa

  const linhas = await tx
    .select(COLUNAS_PAUSA)
    .from(pausas)
    .where(
      and(
        eq(pausas.espacoId, espacoId),
        eq(pausas.ativa, true),
        inArray(pausas.assinaturaId, unicos),
        gte(pausas.fim, hojeEspaco),
      ),
    )
    .orderBy(asc(pausas.inicio), asc(pausas.id))

  for (const linha of linhas) {
    if (!linha.assinaturaId) continue
    const lista = mapa.get(linha.assinaturaId) ?? []
    lista.push(serializarPausa(linha))
    mapa.set(linha.assinaturaId, lista)
  }
  return mapa
}

export async function listarRegrasPeriodo(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { incluirInativas?: boolean; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<RegraPeriodoDto[]>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const dados = await executar(contexto, async (tx) => {
    const hojeEspaco = await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso)
    const condicoes = [eq(regrasPeriodo.espacoId, contexto.espacoId)]
    if (!opcoes.incluirInativas) {
      condicoes.push(eq(regrasPeriodo.ativa, true))
      condicoes.push(gte(regrasPeriodo.fim, hojeEspaco))
    }

    const linhas = await tx
      .select({
        ...COLUNAS_REGRA_PERIODO,
        localNome: locais.nome,
      })
      .from(regrasPeriodo)
      .leftJoin(
        locais,
        and(eq(locais.espacoId, regrasPeriodo.espacoId), eq(locais.id, regrasPeriodo.localId)),
      )
      .where(and(...condicoes))
      .orderBy(
        desc(regrasPeriodo.ativa),
        asc(regrasPeriodo.inicio),
        asc(regrasPeriodo.fim),
        asc(regrasPeriodo.id),
      )
      .limit(LIMITE_LISTA_REGRAS_PERIODO)

    return linhas.map((l) => serializarRegraPeriodo(l, l.localNome ?? null))
  })

  return { ok: true, dados }
}

export async function criarRegraPeriodo(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarRegraPeriodo,
): Promise<ResultadoServicoDinheiro<RegraPeriodoDto>> {
  const validado = esquemaCriarRegraPeriodo.safeParse(entrada)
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

  try {
    return await executar(contexto, async (tx) => {
      await adquirirTravaEspaco(tx, CHAVE_TRAVA_REGRAS_PERIODO, contexto.espacoId)

      const localIdNormalizado = dados.localId ?? null
      let localNome: string | null = null
      if (localIdNormalizado !== null) {
        const encontrados = await tx
          .select({ id: locais.id, nome: locais.nome })
          .from(locais)
          .where(and(eq(locais.espacoId, contexto.espacoId), eq(locais.id, localIdNormalizado)))
          .limit(1)
        const local = encontrados[0]
        if (!local) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Local não encontrado neste espaço.',
          }
        }
        localNome = local.nome
      }

      const filtroAlcance =
        localIdNormalizado === null
          ? isNull(regrasPeriodo.localId)
          : eq(regrasPeriodo.localId, localIdNormalizado)

      const sobrepostas = await tx
        .select({ id: regrasPeriodo.id })
        .from(regrasPeriodo)
        .where(
          and(
            eq(regrasPeriodo.espacoId, contexto.espacoId),
            eq(regrasPeriodo.ativa, true),
            filtroAlcance,
            lte(regrasPeriodo.inicio, dados.fim),
            gte(regrasPeriodo.fim, dados.inicio),
          ),
        )
        .limit(1)

      if (sobrepostas.length > 0) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message:
            localIdNormalizado === null
              ? 'Já existe uma regra geral ativa que se sobrepõe a este período.'
              : 'Já existe uma regra ativa para este local que se sobrepõe a este período.',
        }
      }

      const [criada] = await tx
        .insert(regrasPeriodo)
        .values({
          espacoId: contexto.espacoId,
          nome: dados.nome,
          inicio: dados.inicio,
          fim: dados.fim,
          regra: dados.regra,
          percentual: dados.regra === 'desconto' ? dados.percentual : null,
          localId: localIdNormalizado,
          ativa: true,
        })
        .returning(COLUNAS_REGRA_PERIODO)

      // Evento sem texto livre (nunca inclui o nome da regra).
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_REGRA_PERIODO.criada,
        pessoaId: null,
        alvoTipo: 'regra_periodo',
        alvoId: criada!.id,
        dados: {
          inicio: criada!.inicio,
          fim: criada!.fim,
          regra: criada!.regra,
          percentual: criada!.percentual,
          localId: criada!.localId,
        },
      })

      return { ok: true as const, dados: serializarRegraPeriodo(criada!, localNome) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoFeriasPausas(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function atualizarRegraPeriodo(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  regraIdBruto: string,
  entrada: EntradaAtualizarRegraPeriodo,
): Promise<ResultadoServicoDinheiro<RegraPeriodoDto>> {
  const param = esquemaParametroIdRegraPeriodo.safeParse({ id: regraIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de regra de período inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarRegraPeriodo.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const patch = validado.data

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoDinheiro<RegraPeriodoDto>> => {
      await adquirirTravaEspaco(tx, CHAVE_TRAVA_REGRAS_PERIODO, contexto.espacoId)

      const encontradas = await tx
        .select(COLUNAS_REGRA_PERIODO)
        .from(regrasPeriodo)
        .where(
          and(
            eq(regrasPeriodo.espacoId, contexto.espacoId),
            eq(regrasPeriodo.id, param.data.id),
          ),
        )
        .limit(1)

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Regra de período não encontrada neste espaço.',
        }
      }

      const nomeFinal = patch.nome ?? atual.nome
      const inicioFinal = patch.inicio ?? atual.inicio
      const fimFinal = patch.fim ?? atual.fim
      const regraFinal = patch.regra ?? atual.regra
      const localIdFinal = patch.localId !== undefined ? patch.localId : atual.localId
      const ativaFinal = patch.ativa !== undefined ? patch.ativa : atual.ativa

      let percentualFinal: number | null
      if (regraFinal === 'desconto') {
        percentualFinal = patch.percentual !== undefined ? patch.percentual : atual.percentual
      } else {
        if (patch.percentual !== undefined && patch.percentual !== null) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: 'Percentual só pode ser informado quando a regra for desconto.',
            details: {
              percentual: ['Percentual só pode ser informado quando a regra for desconto.'],
            },
          }
        }
        percentualFinal = null
      }

      if (fimFinal < inicioFinal) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data final não pode ser anterior à data de início.',
          details: { fim: ['A data final não pode ser anterior à data de início.'] },
        }
      }

      if (regraFinal === 'desconto' && percentualFinal === null) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'Informe o percentual de desconto (entre 1 e 99).',
          details: { percentual: ['Informe o percentual de desconto (entre 1 e 99).'] },
        }
      }

      let localNome: string | null = null
      if (localIdFinal !== null) {
        const encontradosLocais = await tx
          .select({ id: locais.id, nome: locais.nome })
          .from(locais)
          .where(and(eq(locais.espacoId, contexto.espacoId), eq(locais.id, localIdFinal)))
          .limit(1)
        const local = encontradosLocais[0]
        if (!local) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Local não encontrado neste espaço.',
          }
        }
        localNome = local.nome
      }

      if (ativaFinal) {
        const filtroAlcance =
          localIdFinal === null
            ? isNull(regrasPeriodo.localId)
            : eq(regrasPeriodo.localId, localIdFinal)

        const sobrepostas = await tx
          .select({ id: regrasPeriodo.id })
          .from(regrasPeriodo)
          .where(
            and(
              eq(regrasPeriodo.espacoId, contexto.espacoId),
              eq(regrasPeriodo.ativa, true),
              ne(regrasPeriodo.id, atual.id),
              filtroAlcance,
              lte(regrasPeriodo.inicio, fimFinal),
              gte(regrasPeriodo.fim, inicioFinal),
            ),
          )
          .limit(1)

        if (sobrepostas.length > 0) {
          return {
            ok: false as const,
            status: 409 as const,
            code: 'CONFLICT' as const,
            message:
              localIdFinal === null
                ? 'Já existe uma regra geral ativa que se sobrepõe a este período.'
                : 'Já existe uma regra ativa para este local que se sobrepõe a este período.',
          }
        }
      }

      const [atualizada] = await tx
        .update(regrasPeriodo)
        .set({
          nome: nomeFinal,
          inicio: inicioFinal,
          fim: fimFinal,
          regra: regraFinal,
          percentual: percentualFinal,
          localId: localIdFinal,
          ativa: ativaFinal,
        })
        .where(and(eq(regrasPeriodo.espacoId, contexto.espacoId), eq(regrasPeriodo.id, atual.id)))
        .returning(COLUNAS_REGRA_PERIODO)

      const tipoEvento =
        atual.ativa && !atualizada!.ativa
          ? TIPOS_EVENTO_REGRA_PERIODO.encerrada
          : TIPOS_EVENTO_REGRA_PERIODO.atualizada

      // Evento sem texto livre (nunca inclui o nome da regra).
      await registrarEvento(tx, contexto, {
        tipo: tipoEvento,
        pessoaId: null,
        alvoTipo: 'regra_periodo',
        alvoId: atualizada!.id,
        dados: {
          inicio: atualizada!.inicio,
          fim: atualizada!.fim,
          regra: atualizada!.regra,
          percentual: atualizada!.percentual,
          localId: atualizada!.localId,
          ativa: atualizada!.ativa,
        },
      })

      return { ok: true as const, dados: serializarRegraPeriodo(atualizada!, localNome) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoFeriasPausas(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function listarPausasEspaco(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { incluirEncerradas?: boolean; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<PausaResumoEspacoDto[]>> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  const dados = await executar(contexto, async (tx) => {
    const hojeEspaco = await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso)
    const condicoes = [
      eq(pausas.espacoId, contexto.espacoId),
      isNotNull(pausas.assinaturaId),
    ]
    if (!opcoes.incluirEncerradas) {
      condicoes.push(eq(pausas.ativa, true))
      condicoes.push(gte(pausas.fim, hojeEspaco))
    }

    const linhas = await tx
      .select({
        ...COLUNAS_PAUSA,
        vinculoId: assinaturas.vinculoId,
        ofertaNome: ofertas.nome,
      })
      .from(pausas)
      .leftJoin(
        assinaturas,
        and(eq(assinaturas.espacoId, pausas.espacoId), eq(assinaturas.id, pausas.assinaturaId)),
      )
      .leftJoin(
        ofertas,
        and(eq(ofertas.espacoId, assinaturas.espacoId), eq(ofertas.id, assinaturas.ofertaId)),
      )
      .where(and(...condicoes))
      .orderBy(desc(pausas.ativa), asc(pausas.inicio), asc(pausas.fim), asc(pausas.id))
      .limit(LIMITE_LISTA_PAUSAS)

    const vinculosIds = linhas
      .map((l) => l.vinculoId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    const contextosVinculo = await listarContextoVinculosNoBanco(tx, contexto.espacoId, vinculosIds)

    return linhas.map((l): PausaResumoEspacoDto => {
      const ctxVinculo = l.vinculoId ? contextosVinculo.get(l.vinculoId) : undefined
      return {
        ...serializarPausa(l),
        pessoaId: ctxVinculo?.pessoaId ?? null,
        pessoaNome: ctxVinculo?.pessoaNome ?? null,
        ofertaNome: l.ofertaNome ?? null,
        grupoNome: ctxVinculo?.grupoNome ?? null,
        localNome: ctxVinculo?.localNome ?? null,
      }
    })
  })

  return { ok: true, dados }
}

export async function listarPausasAssinatura(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  assinaturaIdBruto: string,
): Promise<ResultadoServicoDinheiro<PausaDto[]>> {
  const param = esquemaParametroIdAssinatura.safeParse({ id: assinaturaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de assinatura inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  return executar(contexto, async (tx) => {
    const encontradas = await tx
      .select({ id: assinaturas.id })
      .from(assinaturas)
      .where(
        and(
          eq(assinaturas.espacoId, contexto.espacoId),
          eq(assinaturas.id, param.data.id),
        ),
      )
      .limit(1)

    if (encontradas.length === 0) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Assinatura não encontrada neste espaço.',
      }
    }

    const linhas = await tx
      .select(COLUNAS_PAUSA)
      .from(pausas)
      .where(
        and(
          eq(pausas.espacoId, contexto.espacoId),
          eq(pausas.assinaturaId, param.data.id),
        ),
      )
      .orderBy(desc(pausas.ativa), desc(pausas.inicio), desc(pausas.id))
      .limit(LIMITE_LISTA_PAUSAS)

    return { ok: true as const, dados: linhas.map(serializarPausa) }
  })
}

export async function criarPausa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  assinaturaIdBruto: string,
  entrada: EntradaCriarPausa,
): Promise<ResultadoServicoDinheiro<PausaDto>> {
  const param = esquemaParametroIdAssinatura.safeParse({ id: assinaturaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de assinatura inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaCriarPausa.safeParse(entrada)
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

  try {
    return await executar(contexto, async (tx) => {
      await adquirirTravaEspaco(tx, CHAVE_TRAVA_PAUSAS, contexto.espacoId)

      const encontradas = await tx
        .select({
          id: assinaturas.id,
          vinculoId: assinaturas.vinculoId,
          fimEm: assinaturas.fimEm,
          ofertaTipo: ofertas.tipo,
        })
        .from(assinaturas)
        .innerJoin(
          ofertas,
          and(eq(ofertas.espacoId, assinaturas.espacoId), eq(ofertas.id, assinaturas.ofertaId)),
        )
        .where(
          and(
            eq(assinaturas.espacoId, contexto.espacoId),
            eq(assinaturas.id, param.data.id),
          ),
        )
        .limit(1)

      const assinatura = encontradas[0]
      if (!assinatura) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Assinatura não encontrada neste espaço.',
        }
      }

      if (assinatura.fimEm !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível pausar uma assinatura já encerrada.',
        }
      }

      if (assinatura.ofertaTipo !== 'recorrente') {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'Apenas ofertas recorrentes podem ser pausadas.',
        }
      }

      const sobrepostas = await tx
        .select({ id: pausas.id })
        .from(pausas)
        .where(
          and(
            eq(pausas.espacoId, contexto.espacoId),
            eq(pausas.assinaturaId, assinatura.id),
            eq(pausas.ativa, true),
            lte(pausas.inicio, dados.fim),
            gte(pausas.fim, dados.inicio),
          ),
        )
        .limit(1)

      if (sobrepostas.length > 0) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Já existe uma pausa ativa para esta assinatura neste período.',
        }
      }

      const vinculo = await obterVinculoNoBanco(tx, contexto.espacoId, assinatura.vinculoId)

      const [criada] = await tx
        .insert(pausas)
        .values({
          espacoId: contexto.espacoId,
          assinaturaId: assinatura.id,
          inicio: dados.inicio,
          fim: dados.fim,
          motivo: dados.motivo,
          ativa: true,
        })
        .returning(COLUNAS_PAUSA)

      // Evento sem motivo (pode ser dado de saúde como 'lesao').
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_PAUSA.criada,
        pessoaId: vinculo?.pessoaId ?? null,
        alvoTipo: 'pausa',
        alvoId: criada!.id,
        dados: {
          assinaturaId: criada!.assinaturaId,
          inicio: criada!.inicio,
          fim: criada!.fim,
        },
      })

      return { ok: true as const, dados: serializarPausa(criada!) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoFeriasPausas(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function atualizarPausa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  pausaIdBruto: string,
  entrada: EntradaAtualizarPausa,
): Promise<ResultadoServicoDinheiro<PausaDto>> {
  const param = esquemaParametroIdPausa.safeParse({ id: pausaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pausa inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarPausa.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const patch = validado.data

  try {
    return await executar(contexto, async (tx) => {
      await adquirirTravaEspaco(tx, CHAVE_TRAVA_PAUSAS, contexto.espacoId)

      const encontradas = await tx
        .select(COLUNAS_PAUSA)
        .from(pausas)
        .where(and(eq(pausas.espacoId, contexto.espacoId), eq(pausas.id, param.data.id)))
        .limit(1)

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Pausa não encontrada neste espaço.',
        }
      }

      if (atual.assinaturaId === null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta pausa já está encerrada.',
        }
      }

      const fimFinal = patch.fim ?? atual.fim
      const ativaFinal = patch.ativa !== undefined ? patch.ativa : atual.ativa

      if (fimFinal < atual.inicio) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data final não pode ser anterior à data de início.',
          details: { fim: ['A data final não pode ser anterior à data de início.'] },
        }
      }

      if (ativaFinal) {
        const sobrepostas = await tx
          .select({ id: pausas.id })
          .from(pausas)
          .where(
            and(
              eq(pausas.espacoId, contexto.espacoId),
              eq(pausas.assinaturaId, atual.assinaturaId),
              eq(pausas.ativa, true),
              ne(pausas.id, atual.id),
              lte(pausas.inicio, fimFinal),
              gte(pausas.fim, atual.inicio),
            ),
          )
          .limit(1)

        if (sobrepostas.length > 0) {
          return {
            ok: false as const,
            status: 409 as const,
            code: 'CONFLICT' as const,
            message: 'Já existe uma pausa ativa para esta assinatura neste período.',
          }
        }
      }

      const [assinatura] = await tx
        .select({ vinculoId: assinaturas.vinculoId })
        .from(assinaturas)
        .where(
          and(
            eq(assinaturas.espacoId, contexto.espacoId),
            eq(assinaturas.id, atual.assinaturaId),
          ),
        )
        .limit(1)

      const vinculo = assinatura
        ? await obterVinculoNoBanco(tx, contexto.espacoId, assinatura.vinculoId)
        : null

      const [atualizada] = await tx
        .update(pausas)
        .set({ fim: fimFinal, ativa: ativaFinal })
        .where(and(eq(pausas.espacoId, contexto.espacoId), eq(pausas.id, atual.id)))
        .returning(COLUNAS_PAUSA)

      const tipoEvento =
        atual.ativa && !atualizada!.ativa
          ? TIPOS_EVENTO_PAUSA.encerrada
          : TIPOS_EVENTO_PAUSA.atualizada

      // Evento sem motivo (pode ser dado de saúde).
      await registrarEvento(tx, contexto, {
        tipo: tipoEvento,
        pessoaId: vinculo?.pessoaId ?? null,
        alvoTipo: 'pausa',
        alvoId: atualizada!.id,
        dados: {
          assinaturaId: atualizada!.assinaturaId,
          inicio: atualizada!.inicio,
          fim: atualizada!.fim,
          ativa: atualizada!.ativa,
        },
      })

      return { ok: true as const, dados: serializarPausa(atualizada!) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoFeriasPausas(erro)
    if (mapeado) return mapeado
    throw erro
  }
}
