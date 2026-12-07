import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import {
  ehDataIsoValida,
  resolverPrecoVigente,
  resolverProximoReajuste,
  type DescontoDto,
  type OfertaComPrecoDto,
  type OfertaDetalhadaDto,
  type PrecoOfertaDto,
} from '../../lib/dinheiro.ts'
import { obterMotivosDescontoPacote, obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarNomesLocaisNoBanco, obterLocalNoBanco } from '../agenda/index.ts'
import { espacos, registrarEvento } from '../nucleo/index.ts'
import {
  assinaturas,
  descontos,
  ofertas,
  precosOferta,
  type Desconto,
  type Oferta,
  type PrecoOferta,
} from './esquema.ts'
import {
  esquemaAtualizarDesconto,
  esquemaAtualizarOferta,
  esquemaCriarDesconto,
  esquemaCriarOferta,
  esquemaParametroIdDesconto,
  esquemaParametroIdOferta,
  esquemaRegistrarPrecoOferta,
  type EntradaAtualizarDesconto,
  type EntradaAtualizarOferta,
  type EntradaCriarDesconto,
  type EntradaCriarOferta,
  type EntradaRegistrarPrecoOferta,
} from './validacao.ts'

export type ExecutorTransacaoDinheiro = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export const TIPOS_EVENTO_OFERTA = {
  criada: 'dinheiro.oferta_criada',
  atualizada: 'dinheiro.oferta_atualizada',
  precoRegistrado: 'dinheiro.preco_oferta_registrado',
} as const

export const TIPOS_EVENTO_DESCONTO = {
  criado: 'dinheiro.desconto_criado',
  atualizado: 'dinheiro.desconto_atualizado',
} as const

export const LIMITE_LISTA_OFERTAS = 500
export const LIMITE_LISTA_DESCONTOS = 500

export type ResultadoServicoDinheiro<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 404 | 409
      code: 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

export interface ResultadoPrecoVigente {
  ofertaId: string
  dataReferencia: string
  precoVigente: PrecoOfertaDto | null
  proximoReajuste: PrecoOfertaDto | null
}

const COLUNAS_OFERTA = {
  id: ofertas.id,
  espacoId: ofertas.espacoId,
  nome: ofertas.nome,
  tipo: ofertas.tipo,
  periodicidade: ofertas.periodicidade,
  creditos: ofertas.creditos,
  validadeDias: ofertas.validadeDias,
  localId: ofertas.localId,
  idadeMin: ofertas.idadeMin,
  idadeMax: ofertas.idadeMax,
  ativa: ofertas.ativa,
  criadoEm: ofertas.criadoEm,
  atualizadoEm: ofertas.atualizadoEm,
} as const

const COLUNAS_PRECO_OFERTA = {
  id: precosOferta.id,
  espacoId: precosOferta.espacoId,
  ofertaId: precosOferta.ofertaId,
  valorCentavos: precosOferta.valorCentavos,
  valeDesde: precosOferta.valeDesde,
  criadoEm: precosOferta.criadoEm,
  atualizadoEm: precosOferta.atualizadoEm,
} as const

const COLUNAS_DESCONTO = {
  id: descontos.id,
  espacoId: descontos.espacoId,
  nome: descontos.nome,
  tipo: descontos.tipo,
  valor: descontos.valor,
  motivo: descontos.motivo,
  ativo: descontos.ativo,
  criadoEm: descontos.criadoEm,
  atualizadoEm: descontos.atualizadoEm,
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

function serializarPreco(preco: PrecoOferta): PrecoOfertaDto {
  return {
    id: preco.id,
    espacoId: preco.espacoId,
    ofertaId: preco.ofertaId,
    valorCentavos: preco.valorCentavos,
    valeDesde: preco.valeDesde,
    criadoEm: preco.criadoEm.toISOString(),
    atualizadoEm: preco.atualizadoEm.toISOString(),
  }
}

function montarOfertaComPreco(
  oferta: Oferta,
  precos: readonly PrecoOfertaDto[],
  dataReferencia: string,
  localNome: string | null,
  assinaturasAtivas: number,
): OfertaComPrecoDto {
  return {
    id: oferta.id,
    espacoId: oferta.espacoId,
    nome: oferta.nome,
    tipo: oferta.tipo,
    periodicidade: oferta.periodicidade,
    creditos: oferta.creditos,
    validadeDias: oferta.validadeDias,
    localId: oferta.localId,
    localNome,
    idadeMin: oferta.idadeMin,
    idadeMax: oferta.idadeMax,
    ativa: oferta.ativa,
    criadoEm: oferta.criadoEm.toISOString(),
    atualizadoEm: oferta.atualizadoEm.toISOString(),
    dataReferencia,
    precoVigente: resolverPrecoVigente(precos, dataReferencia),
    proximoReajuste: resolverProximoReajuste(precos, dataReferencia),
    assinaturasAtivas,
  }
}

// 1 única consulta agregada para contar assinaturas ativas por oferta no espaço (DIN.3 seção 2.3 / DIN.5).
// Considera ativas as assinaturas ainda não encerradas na data de referência (fim_em é exclusivo).
async function contarAssinaturasAtivasPorOfertaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  ofertaIds: readonly string[],
  dataReferencia: string,
): Promise<Map<string, number>> {
  const contagem = new Map<string, number>()
  if (ofertaIds.length === 0) return contagem

  const linhas = await tx
    .select({
      ofertaId: assinaturas.ofertaId,
      total: sql<number>`count(*)::int`,
    })
    .from(assinaturas)
    .where(
      and(
        eq(assinaturas.espacoId, espacoId),
        inArray(assinaturas.ofertaId, [...ofertaIds]),
        sql`(${assinaturas.fimEm} is null or ${assinaturas.fimEm} > ${dataReferencia}::date)`,
      ),
    )
    .groupBy(assinaturas.ofertaId)

  for (const linha of linhas) {
    contagem.set(linha.ofertaId, Number(linha.total ?? 0))
  }
  return contagem
}

export async function obterHojeEFusoNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<{ hojeEspaco: string; fuso: string }> {
  const linhas = await tx
    .select({
      hojeEspaco: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      fuso: espacos.fuso,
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

export async function obterHojeNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<string> {
  const { hojeEspaco } = await obterHojeEFusoNoEspaco(tx, espacoId, agoraIso)
  return hojeEspaco
}

export async function listarOfertas(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { incluirInativas?: boolean; data?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<OfertaComPrecoDto[]>> {
  if (opcoes.data !== undefined && !ehDataIsoValida(opcoes.data)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe uma data válida no formato AAAA-MM-DD.',
      details: { data: ['Informe uma data válida no formato AAAA-MM-DD.'] },
    }
  }

  const incluirInativas = opcoes.incluirInativas === true
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  const dados = await executar(contexto, async (tx) => {
    const dataReferencia = opcoes.data ?? (await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso))
    const filtro = incluirInativas
      ? eq(ofertas.espacoId, contexto.espacoId)
      : and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.ativa, true))

    const listaOfertas = await tx
      .select(COLUNAS_OFERTA)
      .from(ofertas)
      .where(filtro)
      .orderBy(asc(ofertas.nome), asc(ofertas.id))
      .limit(LIMITE_LISTA_OFERTAS)

    if (listaOfertas.length === 0) return []

    const ofertaIds = listaOfertas.map((o) => o.id)
    const localIds = listaOfertas.map((o) => o.localId).filter((id): id is string => id !== null)

    const [listaPrecos, nomesLocais, contagemAssinaturas] = await Promise.all([
      tx
        .select(COLUNAS_PRECO_OFERTA)
        .from(precosOferta)
        .where(
          and(
            eq(precosOferta.espacoId, contexto.espacoId),
            inArray(precosOferta.ofertaId, ofertaIds),
          ),
        )
        .orderBy(desc(precosOferta.valeDesde), desc(precosOferta.id)),
      listarNomesLocaisNoBanco(tx, contexto.espacoId, localIds),
      contarAssinaturasAtivasPorOfertaNoBanco(tx, contexto.espacoId, ofertaIds, dataReferencia),
    ])

    const precosPorOferta = new Map<string, PrecoOfertaDto[]>()
    for (const preco of listaPrecos) {
      const lista = precosPorOferta.get(preco.ofertaId) ?? []
      lista.push(serializarPreco(preco))
      precosPorOferta.set(preco.ofertaId, lista)
    }

    return listaOfertas.map((oferta) =>
      montarOfertaComPreco(
        oferta,
        precosPorOferta.get(oferta.id) ?? [],
        dataReferencia,
        oferta.localId ? (nomesLocais.get(oferta.localId) ?? null) : null,
        contagemAssinaturas.get(oferta.id) ?? 0,
      ),
    )
  })

  return { ok: true, dados }
}

export async function obterOferta(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  idBruto: string,
  opcoes: { data?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<OfertaDetalhadaDto>> {
  const param = esquemaParametroIdOferta.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de oferta inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }
  if (opcoes.data !== undefined && !ehDataIsoValida(opcoes.data)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe uma data válida no formato AAAA-MM-DD.',
      details: { data: ['Informe uma data válida no formato AAAA-MM-DD.'] },
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  return executar(contexto, async (tx) => {
    const encontradas = await tx
      .select(COLUNAS_OFERTA)
      .from(ofertas)
      .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, param.data.id)))
      .limit(1)

    const oferta = encontradas[0]
    if (!oferta) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Oferta não encontrada neste espaço.',
      }
    }

    const dataReferencia = opcoes.data ?? (await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso))
    const [listaPrecos, local, contagemAssinaturas] = await Promise.all([
      tx
        .select(COLUNAS_PRECO_OFERTA)
        .from(precosOferta)
        .where(
          and(
            eq(precosOferta.espacoId, contexto.espacoId),
            eq(precosOferta.ofertaId, oferta.id),
          ),
        )
        .orderBy(desc(precosOferta.valeDesde), desc(precosOferta.id)),
      oferta.localId
        ? obterLocalNoBanco(tx, contexto.espacoId, oferta.localId)
        : Promise.resolve(null),
      contarAssinaturasAtivasPorOfertaNoBanco(tx, contexto.espacoId, [oferta.id], dataReferencia),
    ])

    const precosSerializados = listaPrecos.map(serializarPreco)
    return {
      ok: true as const,
      dados: {
        ...montarOfertaComPreco(
          oferta,
          precosSerializados,
          dataReferencia,
          local?.nome ?? null,
          contagemAssinaturas.get(oferta.id) ?? 0,
        ),
        precos: precosSerializados,
      },
    }
  })
}

export async function obterPrecoVigente(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  ofertaIdBruto: string,
  opcoes: { data?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ResultadoPrecoVigente>> {
  const resultado = await obterOferta(executar, contexto, ofertaIdBruto, opcoes)
  if (!resultado.ok) return resultado
  return {
    ok: true,
    dados: {
      ofertaId: resultado.dados.id,
      dataReferencia: resultado.dados.dataReferencia,
      precoVigente: resultado.dados.precoVigente,
      proximoReajuste: resultado.dados.proximoReajuste,
    },
  }
}

export async function criarOferta(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarOferta,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<OfertaDetalhadaDto>> {
  const validado = esquemaCriarOferta.safeParse(entrada)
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
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const hojeEspaco = await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso)

      let localNome: string | null = null
      if (dados.localId) {
        const local = await obterLocalNoBanco(tx, contexto.espacoId, dados.localId)
        if (!local) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Local não encontrado neste espaço.',
          }
        }
        if (!local.ativo) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: 'Não é possível vincular a um local inativo.',
          }
        }
        localNome = local.nome
      }

      const [ofertaCriada] = await tx
        .insert(ofertas)
        .values({
          espacoId: contexto.espacoId,
          nome: dados.nome,
          tipo: dados.tipo,
          periodicidade: dados.tipo === 'recorrente' ? (dados.periodicidade ?? null) : null,
          creditos: dados.tipo === 'creditos' ? (dados.creditos ?? null) : null,
          validadeDias: dados.tipo === 'creditos' ? (dados.validadeDias ?? null) : null,
          localId: dados.localId ?? null,
          idadeMin: dados.idadeMin ?? null,
          idadeMax: dados.idadeMax ?? null,
          ativa: true,
        })
        .returning(COLUNAS_OFERTA)

      const valeDesde = dados.valeDesde ?? hojeEspaco
      const [precoCriado] = await tx
        .insert(precosOferta)
        .values({
          espacoId: contexto.espacoId,
          ofertaId: ofertaCriada!.id,
          valorCentavos: dados.valorCentavos,
          valeDesde,
        })
        .returning(COLUNAS_PRECO_OFERTA)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_OFERTA.criada,
        pessoaId: null,
        alvoTipo: 'oferta',
        alvoId: ofertaCriada!.id,
        dados: {
          tipo: ofertaCriada!.tipo,
          periodicidade: ofertaCriada!.periodicidade,
          creditos: ofertaCriada!.creditos,
          validadeDias: ofertaCriada!.validadeDias,
          localId: ofertaCriada!.localId,
          valorCentavos: precoCriado!.valorCentavos,
          valeDesde: precoCriado!.valeDesde,
        },
      })

      const precosSerializados = [serializarPreco(precoCriado!)]
      return {
        ok: true as const,
        dados: {
          ...montarOfertaComPreco(ofertaCriada!, precosSerializados, hojeEspaco, localNome, 0),
          precos: precosSerializados,
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Local não encontrado neste espaço.',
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
    throw erro
  }
}

export async function atualizarOferta(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaAtualizarOferta,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<OfertaDetalhadaDto>> {
  const param = esquemaParametroIdOferta.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de oferta inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarOferta.safeParse(entrada)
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
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const encontradas = await tx
        .select(COLUNAS_OFERTA)
        .from(ofertas)
        .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, param.data.id)))
        .limit(1)

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Oferta não encontrada neste espaço.',
        }
      }

      const idadeMinFinal = dados.idadeMin !== undefined ? dados.idadeMin : atual.idadeMin
      const idadeMaxFinal = dados.idadeMax !== undefined ? dados.idadeMax : atual.idadeMax
      if (idadeMinFinal !== null && idadeMaxFinal !== null && idadeMinFinal > idadeMaxFinal) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A idade máxima deve ser maior ou igual à idade mínima.',
        }
      }

      let localNomeFinal: string | null = null
      const trocouLocal = dados.localId !== undefined && dados.localId !== atual.localId
      if (trocouLocal) {
        if (dados.localId !== undefined && dados.localId !== null) {
          const novoLocal = await obterLocalNoBanco(tx, contexto.espacoId, dados.localId)
          if (!novoLocal) {
            return {
              ok: false as const,
              status: 404 as const,
              code: 'NOT_FOUND' as const,
              message: 'Local não encontrado neste espaço.',
            }
          }
          if (!novoLocal.ativo) {
            return {
              ok: false as const,
              status: 400 as const,
              code: 'VALIDATION_FAILED' as const,
              message: 'Não é possível vincular a um local inativo.',
            }
          }
          localNomeFinal = novoLocal.nome
        }
      } else if (atual.localId) {
        const localAtual = await obterLocalNoBanco(tx, contexto.espacoId, atual.localId)
        localNomeFinal = localAtual?.nome ?? null
      }

      const atualizacoes: Partial<typeof ofertas.$inferInsert> = {}
      const camposAlterados: string[] = []
      if (dados.nome !== undefined) {
        atualizacoes.nome = dados.nome
        camposAlterados.push('nome')
      }
      if (dados.localId !== undefined) {
        atualizacoes.localId = dados.localId
        camposAlterados.push('localId')
      }
      if (dados.idadeMin !== undefined) {
        atualizacoes.idadeMin = dados.idadeMin
        camposAlterados.push('idadeMin')
      }
      if (dados.idadeMax !== undefined) {
        atualizacoes.idadeMax = dados.idadeMax
        camposAlterados.push('idadeMax')
      }
      if (dados.ativa !== undefined) {
        atualizacoes.ativa = dados.ativa
        camposAlterados.push('ativa')
      }

      const [atualizada] = await tx
        .update(ofertas)
        .set(atualizacoes)
        .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, atual.id)))
        .returning(COLUNAS_OFERTA)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_OFERTA.atualizada,
        pessoaId: null,
        alvoTipo: 'oferta',
        alvoId: atualizada!.id,
        dados: {
          camposAlterados,
          ...(trocouLocal ? { localIdAnterior: atual.localId, localIdNovo: atualizada!.localId } : {}),
          ...(dados.ativa !== undefined ? { ativa: atualizada!.ativa } : {}),
        },
      })

      const hojeEspaco = await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso)
      const [listaPrecos, contagemAssinaturas] = await Promise.all([
        tx
          .select(COLUNAS_PRECO_OFERTA)
          .from(precosOferta)
          .where(
            and(
              eq(precosOferta.espacoId, contexto.espacoId),
              eq(precosOferta.ofertaId, atualizada!.id),
            ),
          )
          .orderBy(desc(precosOferta.valeDesde), desc(precosOferta.id)),
        contarAssinaturasAtivasPorOfertaNoBanco(tx, contexto.espacoId, [atualizada!.id], hojeEspaco),
      ])

      const precosSerializados = listaPrecos.map(serializarPreco)
      return {
        ok: true as const,
        dados: {
          ...montarOfertaComPreco(
            atualizada!,
            precosSerializados,
            hojeEspaco,
            localNomeFinal,
            contagemAssinaturas.get(atualizada!.id) ?? 0,
          ),
          precos: precosSerializados,
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Local não encontrado neste espaço.',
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
    throw erro
  }
}

export async function registrarPrecoOferta(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  ofertaIdBruto: string,
  entrada: EntradaRegistrarPrecoOferta,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<{ preco: PrecoOfertaDto; oferta: OfertaDetalhadaDto }>> {
  const param = esquemaParametroIdOferta.safeParse({ id: ofertaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de oferta inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaRegistrarPrecoOferta.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()

  try {
    return await executar(contexto, async (tx) => {
      const [encontradas, hojeEspaco] = await Promise.all([
        tx
          .select(COLUNAS_OFERTA)
          .from(ofertas)
          .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, param.data.id)))
          .limit(1),
        obterHojeNoEspaco(tx, contexto.espacoId, agoraIso),
      ])

      const oferta = encontradas[0]
      if (!oferta) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Oferta não encontrada neste espaço.',
        }
      }

      if (validado.data.valeDesde < hojeEspaco) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data do reajuste não pode ser anterior a hoje.',
          details: {
            valeDesde: ['A data do reajuste não pode ser anterior a hoje.'],
          },
        }
      }

      const [precoCriado] = await tx
        .insert(precosOferta)
        .values({
          espacoId: contexto.espacoId,
          ofertaId: oferta.id,
          valorCentavos: validado.data.valorCentavos,
          valeDesde: validado.data.valeDesde,
        })
        .returning(COLUNAS_PRECO_OFERTA)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_OFERTA.precoRegistrado,
        pessoaId: null,
        alvoTipo: 'oferta',
        alvoId: oferta.id,
        dados: {
          precoId: precoCriado!.id,
          valorCentavos: precoCriado!.valorCentavos,
          valeDesde: precoCriado!.valeDesde,
        },
      })

      const [listaPrecos, local, contagemAssinaturas] = await Promise.all([
        tx
          .select(COLUNAS_PRECO_OFERTA)
          .from(precosOferta)
          .where(
            and(
              eq(precosOferta.espacoId, contexto.espacoId),
              eq(precosOferta.ofertaId, oferta.id),
            ),
          )
          .orderBy(desc(precosOferta.valeDesde), desc(precosOferta.id)),
        oferta.localId
          ? obterLocalNoBanco(tx, contexto.espacoId, oferta.localId)
          : Promise.resolve(null),
        contarAssinaturasAtivasPorOfertaNoBanco(tx, contexto.espacoId, [oferta.id], hojeEspaco),
      ])

      const precoSerializado = serializarPreco(precoCriado!)
      const precosSerializados = listaPrecos.map(serializarPreco)

      return {
        ok: true as const,
        dados: {
          preco: precoSerializado,
          oferta: {
            ...montarOfertaComPreco(
              oferta,
              precosSerializados,
              hojeEspaco,
              local?.nome ?? null,
              contagemAssinaturas.get(oferta.id) ?? 0,
            ),
            precos: precosSerializados,
          },
        },
      }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe um preço cadastrado para esta data.',
      }
    }
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Oferta não encontrada neste espaço.',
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
    throw erro
  }
}

function serializarDesconto(desconto: Desconto): DescontoDto {
  return {
    id: desconto.id,
    espacoId: desconto.espacoId,
    nome: desconto.nome,
    tipo: desconto.tipo,
    valor: desconto.valor,
    motivo: desconto.motivo,
    ativo: desconto.ativo,
    criadoEm: desconto.criadoEm.toISOString(),
    atualizadoEm: desconto.atualizadoEm.toISOString(),
  }
}

export async function listarDescontos(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { incluirInativos?: boolean } = {},
): Promise<ResultadoServicoDinheiro<DescontoDto[]>> {
  const incluirInativos = opcoes.incluirInativos === true

  const dados = await executar(contexto, async (tx) => {
    const filtro = incluirInativos
      ? eq(descontos.espacoId, contexto.espacoId)
      : and(eq(descontos.espacoId, contexto.espacoId), eq(descontos.ativo, true))

    const lista = await tx
      .select(COLUNAS_DESCONTO)
      .from(descontos)
      .where(filtro)
      .orderBy(desc(descontos.ativo), asc(descontos.nome), asc(descontos.id))
      .limit(LIMITE_LISTA_DESCONTOS)

    return lista.map(serializarDesconto)
  })

  return { ok: true, dados }
}

export async function criarDesconto(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarDesconto,
): Promise<ResultadoServicoDinheiro<DescontoDto>> {
  const validado = esquemaCriarDesconto.safeParse(entrada)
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
      const espacoLinhas = await tx
        .select({ pacoteId: espacos.pacoteId })
        .from(espacos)
        .where(eq(espacos.id, contexto.espacoId))
        .limit(1)
      const pacote = obterPacote(espacoLinhas[0]?.pacoteId)
      const motivosPermitidos = obterMotivosDescontoPacote(pacote)
      if (!motivosPermitidos.includes(dados.motivo)) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'Motivo não permitido pelo pacote deste espaço.',
          details: { motivo: ['Motivo não permitido pelo pacote deste espaço.'] },
        }
      }

      const [criado] = await tx
        .insert(descontos)
        .values({
          espacoId: contexto.espacoId,
          nome: dados.nome,
          tipo: dados.tipo,
          valor: dados.valor,
          motivo: dados.motivo,
          ativo: true,
        })
        .returning(COLUNAS_DESCONTO)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_DESCONTO.criado,
        pessoaId: null,
        alvoTipo: 'desconto',
        alvoId: criado!.id,
        dados: {
          tipo: criado!.tipo,
          valor: criado!.valor,
          motivo: criado!.motivo,
        },
      })

      return { ok: true as const, dados: serializarDesconto(criado!) }
    })
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

export async function atualizarDesconto(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaAtualizarDesconto,
): Promise<ResultadoServicoDinheiro<DescontoDto>> {
  const param = esquemaParametroIdDesconto.safeParse({ id: idBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de desconto inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const validado = esquemaAtualizarDesconto.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  return executar(contexto, async (tx) => {
    const [atualizado] = await tx
      .update(descontos)
      .set({ ativo: validado.data.ativo })
      .where(and(eq(descontos.espacoId, contexto.espacoId), eq(descontos.id, param.data.id)))
      .returning(COLUNAS_DESCONTO)

    if (!atualizado) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Desconto não encontrado neste espaço.',
      }
    }

    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_DESCONTO.atualizado,
      pessoaId: null,
      alvoTipo: 'desconto',
      alvoId: atualizado.id,
      dados: {
        camposAlterados: ['ativo'],
        ativo: atualizado.ativo,
      },
    })

    return { ok: true as const, dados: serializarDesconto(atualizado) }
  })
}
