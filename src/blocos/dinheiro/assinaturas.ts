import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import {
  aplicarDesconto,
  ehDataIsoValida,
  resolverPrecoVigente,
  type AssinaturaDto,
  type AssinaturaFichaDto,
  type PagadorOpcaoFichaDto,
  type PlanoEPagamentoPessoaDto,
  type VinculoAssinaturasFichaDto,
} from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  espacos,
  listarEventosPorTiposNoBanco,
  registrarEvento,
  type CursorLinhaDoTempo,
} from '../nucleo/index.ts'
import {
  listarNomesPessoasNoBanco,
  listarOrganizacoesNoBanco,
  listarResponsaveisPessoaNoBanco,
  listarVinculosPessoaComContextoNoBanco,
  obterResponsavelFinanceiroNoBanco,
  obterVinculoNoBanco,
  organizacaoExisteNoBanco,
  pessoaExisteNoBanco,
  TIPOS_EVENTO_VINCULO,
} from '../pessoas/index.ts'
import {
  assinaturas,
  descontos,
  ofertas,
  precosOferta,
  type Assinatura,
  type PeriodicidadeOferta,
  type TipoOferta,
} from './esquema.ts'
import {
  gerarCobrancaAssinaturaCreditosNoBanco,
  obterSituacaoCobrancasMesPessoaNoBanco,
} from './cobrancas.ts'
import { listarPausasVigentesEFuturasPorAssinaturasNoBanco } from './ferias-pausas.ts'
import {
  obterHojeEFusoNoEspaco,
  type ExecutorTransacaoDinheiro,
  type ResultadoServicoDinheiro,
} from './servico.ts'
import {
  esquemaCriarAssinatura,
  esquemaEncerrarAssinatura,
  esquemaListarAssinaturasPessoaQuery,
  esquemaParametroIdAssinatura,
  esquemaParametroIdVinculoAssinatura,
  esquemaTrocarPlanoAssinatura,
  type EntradaCriarAssinatura,
  type EntradaEncerrarAssinatura,
  type EntradaTrocarPlanoAssinatura,
} from './validacao.ts'

export const TIPOS_EVENTO_ASSINATURA = {
  criada: 'dinheiro.assinatura_criada',
  encerrada: 'dinheiro.assinatura_encerrada',
} as const

export const MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO = 'Marque um responsável financeiro'
export const LIMITE_LISTA_ASSINATURAS = 1000
// Janela de 35 dias cobre eventual parada do agendador sem reler todo o histórico do espaço;
// o processamento é idempotente, então reler eventos recentes dentro da janela não altera nada.
export const JANELA_DIAS_EVENTOS_VINCULO = 35
const MS_POR_DIA = 24 * 60 * 60 * 1000
const LIMITE_HISTORICO_VINCULO = 100
const MAX_PAGINAS_EVENTOS_SINCRONIZACAO = 20
const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ResultadoTrocaPlanoAssinatura {
  assinaturaAnterior: AssinaturaDto
  assinaturaNova: AssinaturaDto
}

export interface ResumoSincronizacaoVinculosAssinaturas {
  eventosAvaliados: number
  assinaturasEncerradas: number
  assinaturasTransferidas: number
  truncado: boolean
}

export interface CursorAssinaturaACobrar {
  diaVencimento: number
  inicioEm: string
  id: string
}

const COLUNAS_ASSINATURA = {
  id: assinaturas.id,
  espacoId: assinaturas.espacoId,
  vinculoId: assinaturas.vinculoId,
  ofertaId: assinaturas.ofertaId,
  descontoId: assinaturas.descontoId,
  valorCombinadoCentavos: assinaturas.valorCombinadoCentavos,
  pagadorId: assinaturas.pagadorId,
  recebedor: assinaturas.recebedor,
  organizacaoRecebedoraId: assinaturas.organizacaoRecebedoraId,
  diaVencimento: assinaturas.diaVencimento,
  creditosSaldo: assinaturas.creditosSaldo,
  inicioEm: assinaturas.inicioEm,
  fimEm: assinaturas.fimEm,
  assinaturaAnteriorId: assinaturas.assinaturaAnteriorId,
  origemCriacao: assinaturas.origemCriacao,
  cicloInicioEm: assinaturas.cicloInicioEm,
  criadoEm: assinaturas.criadoEm,
  atualizadoEm: assinaturas.atualizadoEm,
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

function serializarAssinatura(assinatura: Assinatura): AssinaturaDto {
  return {
    id: assinatura.id,
    espacoId: assinatura.espacoId,
    vinculoId: assinatura.vinculoId,
    ofertaId: assinatura.ofertaId,
    descontoId: assinatura.descontoId,
    valorCombinadoCentavos: assinatura.valorCombinadoCentavos,
    pagadorId: assinatura.pagadorId,
    recebedor: assinatura.recebedor,
    organizacaoRecebedoraId: assinatura.organizacaoRecebedoraId,
    diaVencimento: assinatura.diaVencimento,
    creditosSaldo: assinatura.creditosSaldo,
    inicioEm: assinatura.inicioEm,
    fimEm: assinatura.fimEm,
    assinaturaAnteriorId: assinatura.assinaturaAnteriorId,
    origemCriacao: assinatura.origemCriacao,
    cicloInicioEm: assinatura.cicloInicioEm,
    criadoEm: assinatura.criadoEm.toISOString(),
    atualizadoEm: assinatura.atualizadoEm.toISOString(),
  }
}

async function obterHojeNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<string> {
  const linhas = await tx
    .select({
      hojeEspaco: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)
  const hoje = linhas[0]?.hojeEspaco
  if (!hoje) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }
  return hoje
}

async function resolverCondicoesOfertaEDesconto(
  tx: TransacaoNodePg,
  espacoId: string,
  ofertaId: string,
  descontoId: string | null,
  dataReferencia: string,
): Promise<
  ResultadoServicoDinheiro<{
    valorCombinadoCentavos: number
    creditosSaldo: number | null
    ofertaNome: string
    ofertaTipo: TipoOferta
    ofertaPeriodicidade: PeriodicidadeOferta | null
  }>
> {
  const ofertasEncontradas = await tx
    .select({
      id: ofertas.id,
      nome: ofertas.nome,
      tipo: ofertas.tipo,
      periodicidade: ofertas.periodicidade,
      creditos: ofertas.creditos,
      ativa: ofertas.ativa,
    })
    .from(ofertas)
    .where(and(eq(ofertas.espacoId, espacoId), eq(ofertas.id, ofertaId)))
    .limit(1)

  const oferta = ofertasEncontradas[0]
  if (!oferta) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Oferta não encontrada neste espaço.',
    }
  }
  if (!oferta.ativa) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Não é possível usar uma oferta desativada em assinatura nova.',
      details: { ofertaId: ['Não é possível usar uma oferta desativada em assinatura nova.'] },
    }
  }

  const precos = await tx
    .select({
      valorCentavos: precosOferta.valorCentavos,
      valeDesde: precosOferta.valeDesde,
    })
    .from(precosOferta)
    .where(and(eq(precosOferta.espacoId, espacoId), eq(precosOferta.ofertaId, oferta.id)))
    .orderBy(desc(precosOferta.valeDesde), desc(precosOferta.id))

  const precoVigente = resolverPrecoVigente(precos, dataReferencia)
  if (!precoVigente) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A oferta não possui preço vigente na data informada.',
      details: { inicioEm: ['A oferta não possui preço vigente na data informada.'] },
    }
  }

  let valorCombinadoCentavos = precoVigente.valorCentavos
  if (descontoId !== null) {
    const descontosEncontrados = await tx
      .select({
        id: descontos.id,
        tipo: descontos.tipo,
        valor: descontos.valor,
        ativo: descontos.ativo,
      })
      .from(descontos)
      .where(and(eq(descontos.espacoId, espacoId), eq(descontos.id, descontoId)))
      .limit(1)

    const desconto = descontosEncontrados[0]
    if (!desconto) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Desconto não encontrado neste espaço.',
      }
    }
    if (!desconto.ativo) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Não é possível usar um desconto desativado em assinatura nova.',
        details: { descontoId: ['Não é possível usar um desconto desativado em assinatura nova.'] },
      }
    }
    valorCombinadoCentavos = aplicarDesconto(precoVigente.valorCentavos, {
      tipo: desconto.tipo,
      valor: desconto.valor,
    })
  }

  const creditosSaldo = oferta.tipo === 'creditos' ? oferta.creditos : null
  return {
    ok: true,
    dados: {
      valorCombinadoCentavos,
      creditosSaldo,
      ofertaNome: oferta.nome,
      ofertaTipo: oferta.tipo,
      ofertaPeriodicidade: oferta.periodicidade,
    },
  }
}

function mapearErroBancoAssinatura(erro: unknown): ResultadoServicoDinheiro<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  if (codigo === '23505') {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Este vínculo já possui uma assinatura aberta.',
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

export async function criarAssinatura(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  entrada: EntradaCriarAssinatura,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<AssinaturaDto>> {
  const validado = esquemaCriarAssinatura.safeParse(entrada)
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
      const [hojeEspaco, vinculo] = await Promise.all([
        obterHojeNoEspaco(tx, contexto.espacoId, agoraIso),
        obterVinculoNoBanco(tx, contexto.espacoId, dados.vinculoId),
      ])

      if (!vinculo) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Vínculo não encontrado neste espaço.',
        }
      }
      if (vinculo.fimEm !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível criar assinatura para um vínculo encerrado.',
        }
      }

      const inicioEm = dados.inicioEm ?? hojeEspaco
      const condicoes = await resolverCondicoesOfertaEDesconto(
        tx,
        contexto.espacoId,
        dados.ofertaId,
        dados.descontoId ?? null,
        inicioEm,
      )
      if (!condicoes.ok) return condicoes

      let pagadorIdFinal: string
      if (dados.pagadorId) {
        const existe = await pessoaExisteNoBanco(tx, contexto.espacoId, dados.pagadorId)
        if (!existe) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Pagador não encontrado neste espaço.',
          }
        }
        pagadorIdFinal = dados.pagadorId
      } else {
        const responsavelFinanceiroId = await obterResponsavelFinanceiroNoBanco(
          tx,
          contexto.espacoId,
          vinculo.pessoaId,
        )
        if (!responsavelFinanceiroId) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
            details: { pagadorId: [MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO] },
          }
        }
        pagadorIdFinal = responsavelFinanceiroId
      }

      const organizacaoRecebedoraId =
        dados.recebedor === 'organizacao' ? (dados.organizacaoRecebedoraId ?? null) : null
      if (organizacaoRecebedoraId) {
        const orgExiste = await organizacaoExisteNoBanco(
          tx,
          contexto.espacoId,
          organizacaoRecebedoraId,
        )
        if (!orgExiste) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Organização recebedora não encontrada neste espaço.',
          }
        }
      }

      const [criada] = await tx
        .insert(assinaturas)
        .values({
          espacoId: contexto.espacoId,
          vinculoId: vinculo.id,
          ofertaId: dados.ofertaId,
          descontoId: dados.descontoId ?? null,
          valorCombinadoCentavos: condicoes.dados.valorCombinadoCentavos,
          pagadorId: pagadorIdFinal,
          recebedor: dados.recebedor,
          organizacaoRecebedoraId,
          diaVencimento: dados.diaVencimento,
          creditosSaldo: condicoes.dados.creditosSaldo,
          inicioEm,
          fimEm: null,
          assinaturaAnteriorId: null,
          origemCriacao: 'nova',
          cicloInicioEm: inicioEm,
        })
        .returning(COLUNAS_ASSINATURA)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ASSINATURA.criada,
        pessoaId: vinculo.pessoaId,
        alvoTipo: 'assinatura',
        alvoId: criada!.id,
        dados: {
          vinculoId: criada!.vinculoId,
          ofertaId: criada!.ofertaId,
          descontoId: criada!.descontoId,
          valorCombinadoCentavos: criada!.valorCombinadoCentavos,
          pagadorId: criada!.pagadorId,
          recebedor: criada!.recebedor,
          organizacaoRecebedoraId: criada!.organizacaoRecebedoraId,
          diaVencimento: criada!.diaVencimento,
          creditosSaldo: criada!.creditosSaldo,
          inicioEm: criada!.inicioEm,
        },
      })

      // Pacote de créditos gera cobrança única no dia em que a assinatura é criada (DIN.7, CA5).
      if (condicoes.dados.ofertaTipo === 'creditos') {
        await gerarCobrancaAssinaturaCreditosNoBanco(tx, contexto, {
          assinaturaId: criada!.id,
          pagadorId: criada!.pagadorId,
          recebedor: criada!.recebedor,
          valorCombinadoCentavos: criada!.valorCombinadoCentavos,
          inicioEm: criada!.inicioEm,
          ofertaNome: condicoes.dados.ofertaNome,
        })
      }

      return { ok: true as const, dados: serializarAssinatura(criada!) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoAssinatura(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function trocarPlanoAssinatura(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  assinaturaIdBruto: string,
  entrada: EntradaTrocarPlanoAssinatura,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<ResultadoTrocaPlanoAssinatura>> {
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

  const validado = esquemaTrocarPlanoAssinatura.safeParse(entrada)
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
      const [hojeEspaco, encontradas] = await Promise.all([
        obterHojeNoEspaco(tx, contexto.espacoId, agoraIso),
        tx
          .select(COLUNAS_ASSINATURA)
          .from(assinaturas)
          .where(and(eq(assinaturas.espacoId, contexto.espacoId), eq(assinaturas.id, param.data.id)))
          .limit(1),
      ])

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Assinatura não encontrada neste espaço.',
        }
      }
      if (atual.fimEm !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta assinatura já está encerrada.',
        }
      }

      const dataTroca = dados.data ?? hojeEspaco
      if (dataTroca < atual.inicioEm) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data da troca não pode ser anterior ao início da assinatura atual.',
          details: { data: ['A data da troca não pode ser anterior ao início da assinatura atual.'] },
        }
      }

      const vinculo = await obterVinculoNoBanco(tx, contexto.espacoId, atual.vinculoId)
      if (!vinculo || vinculo.fimEm !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Não é possível trocar assinatura de um vínculo encerrado.',
        }
      }

      const recebedorFinal = dados.recebedor ?? atual.recebedor
      let organizacaoRecebedoraFinal: string | null
      if (recebedorFinal === 'espaco') {
        if (dados.organizacaoRecebedoraId) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: 'Organização recebedora só pode ser informada quando o recebedor é uma organização.',
            details: {
              organizacaoRecebedoraId: [
                'Organização recebedora só pode ser informada quando o recebedor é uma organização.',
              ],
            },
          }
        }
        organizacaoRecebedoraFinal = null
      } else {
        organizacaoRecebedoraFinal =
          dados.organizacaoRecebedoraId !== undefined
            ? dados.organizacaoRecebedoraId
            : atual.organizacaoRecebedoraId
        if (!organizacaoRecebedoraFinal) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: 'Informe a organização recebedora.',
            details: { organizacaoRecebedoraId: ['Informe a organização recebedora.'] },
          }
        }
        const orgExiste = await organizacaoExisteNoBanco(
          tx,
          contexto.espacoId,
          organizacaoRecebedoraFinal,
        )
        if (!orgExiste) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Organização recebedora não encontrada neste espaço.',
          }
        }
      }

      let pagadorIdFinal: string
      if (dados.pagadorId === undefined && atual.pagadorId) {
        pagadorIdFinal = atual.pagadorId
      } else if (dados.pagadorId === null || dados.pagadorId === undefined) {
        const responsavelId = await obterResponsavelFinanceiroNoBanco(
          tx,
          contexto.espacoId,
          vinculo.pessoaId,
        )
        if (!responsavelId) {
          return {
            ok: false as const,
            status: 400 as const,
            code: 'VALIDATION_FAILED' as const,
            message: MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
            details: { pagadorId: [MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO] },
          }
        }
        pagadorIdFinal = responsavelId
      } else {
        const existe = await pessoaExisteNoBanco(tx, contexto.espacoId, dados.pagadorId)
        if (!existe) {
          return {
            ok: false as const,
            status: 404 as const,
            code: 'NOT_FOUND' as const,
            message: 'Pagador não encontrado neste espaço.',
          }
        }
        pagadorIdFinal = dados.pagadorId
      }

      const descontoIdFinal = dados.descontoId ?? null
      const [condicoes, ofertasAnteriores] = await Promise.all([
        resolverCondicoesOfertaEDesconto(
          tx,
          contexto.espacoId,
          dados.ofertaId,
          descontoIdFinal,
          dataTroca,
        ),
        tx
          .select({ tipo: ofertas.tipo, periodicidade: ofertas.periodicidade })
          .from(ofertas)
          .where(and(eq(ofertas.espacoId, contexto.espacoId), eq(ofertas.id, atual.ofertaId)))
          .limit(1),
      ])
      if (!condicoes.ok) return condicoes

      const ofertaAnterior = ofertasAnteriores[0]
      const preservaCiclo =
        ofertaAnterior?.tipo === 'recorrente' &&
        condicoes.dados.ofertaTipo === 'recorrente' &&
        ofertaAnterior.periodicidade !== null &&
        ofertaAnterior.periodicidade === condicoes.dados.ofertaPeriodicidade
      const cicloInicioEm = preservaCiclo ? (atual.cicloInicioEm ?? atual.inicioEm) : dataTroca

      const [encerrada] = await tx
        .update(assinaturas)
        .set({ fimEm: dataTroca })
        .where(
          and(
            eq(assinaturas.espacoId, contexto.espacoId),
            eq(assinaturas.id, atual.id),
            isNull(assinaturas.fimEm),
          ),
        )
        .returning(COLUNAS_ASSINATURA)

      if (!encerrada) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta assinatura já está encerrada.',
        }
      }

      const [nova] = await tx
        .insert(assinaturas)
        .values({
          espacoId: contexto.espacoId,
          vinculoId: atual.vinculoId,
          ofertaId: dados.ofertaId,
          descontoId: descontoIdFinal,
          valorCombinadoCentavos: condicoes.dados.valorCombinadoCentavos,
          pagadorId: pagadorIdFinal,
          recebedor: recebedorFinal,
          organizacaoRecebedoraId: organizacaoRecebedoraFinal,
          diaVencimento: dados.diaVencimento ?? atual.diaVencimento,
          creditosSaldo: condicoes.dados.creditosSaldo,
          inicioEm: dataTroca,
          fimEm: null,
          assinaturaAnteriorId: encerrada.id,
          origemCriacao: 'troca_oferta',
          cicloInicioEm,
        })
        .returning(COLUNAS_ASSINATURA)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ASSINATURA.encerrada,
        pessoaId: vinculo.pessoaId,
        alvoTipo: 'assinatura',
        alvoId: encerrada.id,
        dados: {
          vinculoId: encerrada.vinculoId,
          fimEm: encerrada.fimEm,
          origem: 'troca_de_oferta',
          assinaturaNovaId: nova!.id,
        },
      })

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ASSINATURA.criada,
        pessoaId: vinculo.pessoaId,
        alvoTipo: 'assinatura',
        alvoId: nova!.id,
        dados: {
          vinculoId: nova!.vinculoId,
          ofertaId: nova!.ofertaId,
          descontoId: nova!.descontoId,
          valorCombinadoCentavos: nova!.valorCombinadoCentavos,
          pagadorId: nova!.pagadorId,
          recebedor: nova!.recebedor,
          organizacaoRecebedoraId: nova!.organizacaoRecebedoraId,
          diaVencimento: nova!.diaVencimento,
          creditosSaldo: nova!.creditosSaldo,
          inicioEm: nova!.inicioEm,
          origem: 'troca_de_oferta',
          assinaturaAnteriorId: encerrada.id,
        },
      })

      if (condicoes.dados.ofertaTipo === 'creditos') {
        await gerarCobrancaAssinaturaCreditosNoBanco(tx, contexto, {
          assinaturaId: nova!.id,
          pagadorId: nova!.pagadorId,
          recebedor: nova!.recebedor,
          valorCombinadoCentavos: nova!.valorCombinadoCentavos,
          inicioEm: nova!.inicioEm,
          ofertaNome: condicoes.dados.ofertaNome,
        })
      }

      return {
        ok: true as const,
        dados: {
          assinaturaAnterior: serializarAssinatura(encerrada),
          assinaturaNova: serializarAssinatura(nova!),
        },
      }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoAssinatura(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function encerrarAssinatura(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  assinaturaIdBruto: string,
  entrada: EntradaEncerrarAssinatura = {},
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<AssinaturaDto>> {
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

  const validado = esquemaEncerrarAssinatura.safeParse(entrada)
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
      const [hojeEspaco, encontradas] = await Promise.all([
        obterHojeNoEspaco(tx, contexto.espacoId, agoraIso),
        tx
          .select(COLUNAS_ASSINATURA)
          .from(assinaturas)
          .where(and(eq(assinaturas.espacoId, contexto.espacoId), eq(assinaturas.id, param.data.id)))
          .limit(1),
      ])

      const atual = encontradas[0]
      if (!atual) {
        return {
          ok: false as const,
          status: 404 as const,
          code: 'NOT_FOUND' as const,
          message: 'Assinatura não encontrada neste espaço.',
        }
      }
      if (atual.fimEm !== null) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta assinatura já está encerrada.',
        }
      }

      const fimEmFinal = validado.data.fimEm ?? hojeEspaco
      if (fimEmFinal < atual.inicioEm) {
        return {
          ok: false as const,
          status: 400 as const,
          code: 'VALIDATION_FAILED' as const,
          message: 'A data de encerramento não pode ser anterior ao início da assinatura.',
          details: { fimEm: ['A data de encerramento não pode ser anterior ao início da assinatura.'] },
        }
      }

      const vinculo = await obterVinculoNoBanco(tx, contexto.espacoId, atual.vinculoId)

      const [encerrada] = await tx
        .update(assinaturas)
        .set({ fimEm: fimEmFinal })
        .where(
          and(
            eq(assinaturas.espacoId, contexto.espacoId),
            eq(assinaturas.id, atual.id),
            isNull(assinaturas.fimEm),
          ),
        )
        .returning(COLUNAS_ASSINATURA)

      if (!encerrada) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'CONFLICT' as const,
          message: 'Esta assinatura já está encerrada.',
        }
      }

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ASSINATURA.encerrada,
        pessoaId: vinculo?.pessoaId ?? null,
        alvoTipo: 'assinatura',
        alvoId: encerrada.id,
        dados: {
          vinculoId: encerrada.vinculoId,
          fimEm: encerrada.fimEm,
          origem: 'manual',
        },
      })

      return { ok: true as const, dados: serializarAssinatura(encerrada) }
    })
  } catch (erro) {
    const mapeado = mapearErroBancoAssinatura(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function listarAssinaturasVinculo(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  vinculoIdBruto: string,
): Promise<ResultadoServicoDinheiro<AssinaturaDto[]>> {
  const param = esquemaParametroIdVinculoAssinatura.safeParse({ vinculoId: vinculoIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de vínculo inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const dados = await executar(contexto, async (tx) => {
    const linhas = await tx
      .select(COLUNAS_ASSINATURA)
      .from(assinaturas)
      .where(
        and(
          eq(assinaturas.espacoId, contexto.espacoId),
          eq(assinaturas.vinculoId, param.data.vinculoId),
        ),
      )
      .orderBy(desc(assinaturas.inicioEm), desc(assinaturas.criadoEm), desc(assinaturas.id))
      .limit(LIMITE_HISTORICO_VINCULO)

    return linhas.map(serializarAssinatura)
  })

  return { ok: true, dados }
}

// Consulta consolidada para a seção "Plano e pagamento" da ficha (DIN.5):
// por vínculo da pessoa, devolve a assinatura vigente, o histórico de encerradas,
// os pagadores elegíveis (responsáveis + a própria pessoa) e a situação das cobranças do mês (DIN.8),
// tudo sem N+1 e respeitando a fronteira com o bloco pessoas pelo index.ts.
export async function obterPlanoEPagamentoPessoa(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<PlanoEPagamentoPessoaDto>> {
  const param = esquemaListarAssinaturasPessoaQuery.safeParse({ pessoaId: pessoaIdBruto })
  if (!param.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(param.error.issues),
    }
  }

  const agora = opcoes.agora ?? new Date()
  const agoraIso = agora.toISOString()
  const pessoaId = param.data.pessoaId

  return executar(contexto, async (tx) => {
    const { hojeEspaco, fuso } = await obterHojeEFusoNoEspaco(tx, contexto.espacoId, agoraIso)

    const [dadosVinculos, responsaveis, situacaoMes] = await Promise.all([
      listarVinculosPessoaComContextoNoBanco(tx, contexto.espacoId, pessoaId, hojeEspaco),
      listarResponsaveisPessoaNoBanco(tx, contexto.espacoId, pessoaId),
      obterSituacaoCobrancasMesPessoaNoBanco(tx, contexto.espacoId, pessoaId, { agora }),
    ])

    if (!dadosVinculos) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Pessoa não encontrada neste espaço.',
      }
    }

    const responsavelFinanceiro = responsaveis.find((r) => r.financeiro) ?? null
    const pagadores: PagadorOpcaoFichaDto[] = responsaveis.map((r) => ({
      id: r.pessoaId,
      nome: r.nome,
      tipo: r.tipo,
      financeiro: r.financeiro,
      ehPropriaPessoa: false,
    }))
    if (!pagadores.some((p) => p.id === dadosVinculos.pessoaId)) {
      pagadores.push({
        id: dadosVinculos.pessoaId,
        nome: dadosVinculos.pessoaNome,
        tipo: null,
        financeiro: false,
        ehPropriaPessoa: true,
      })
    }

    const vinculosIds = dadosVinculos.vinculos.map((v) => v.id)
    const assinaturasPorVinculo = new Map<string, AssinaturaFichaDto[]>()

    if (vinculosIds.length > 0) {
      const linhasAssinaturas = await tx
        .select({
          ...COLUNAS_ASSINATURA,
          ofertaNome: ofertas.nome,
          ofertaTipo: ofertas.tipo,
          ofertaPeriodicidade: ofertas.periodicidade,
          descontoNome: descontos.nome,
          descontoMotivo: descontos.motivo,
        })
        .from(assinaturas)
        .innerJoin(
          ofertas,
          and(eq(ofertas.espacoId, assinaturas.espacoId), eq(ofertas.id, assinaturas.ofertaId)),
        )
        .leftJoin(
          descontos,
          and(eq(descontos.espacoId, assinaturas.espacoId), eq(descontos.id, assinaturas.descontoId)),
        )
        .where(
          and(
            eq(assinaturas.espacoId, contexto.espacoId),
            inArray(assinaturas.vinculoId, vinculosIds),
          ),
        )
        .orderBy(
          sql`(${assinaturas.fimEm} is null) desc`,
          desc(assinaturas.inicioEm),
          desc(assinaturas.criadoEm),
          desc(assinaturas.id),
        )
        .limit(LIMITE_LISTA_ASSINATURAS)

      const pagadoresIds = [
        ...new Set(
          linhasAssinaturas
            .map((a) => a.pagadorId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      ]
      const precisaOrganizacoes = linhasAssinaturas.some((a) => a.organizacaoRecebedoraId !== null)

      const assinaturasIds = linhasAssinaturas.map((a) => a.id)
      const [nomesPagadores, listaOrganizacoes, pausasPorAssinatura] = await Promise.all([
        listarNomesPessoasNoBanco(tx, contexto.espacoId, pagadoresIds),
        precisaOrganizacoes
          ? listarOrganizacoesNoBanco(tx, contexto.espacoId)
          : Promise.resolve([]),
        listarPausasVigentesEFuturasPorAssinaturasNoBanco(
          tx,
          contexto.espacoId,
          assinaturasIds,
          hojeEspaco,
        ),
      ])

      const nomesOrganizacoes = new Map(listaOrganizacoes.map((org) => [org.id, org.nome]))

      for (const linha of linhasAssinaturas) {
        const dto: AssinaturaFichaDto = {
          ...serializarAssinatura(linha),
          ofertaNome: linha.ofertaNome,
          ofertaTipo: linha.ofertaTipo,
          ofertaPeriodicidade: linha.ofertaPeriodicidade,
          descontoNome: linha.descontoNome ?? null,
          descontoMotivo: linha.descontoMotivo ?? null,
          pagadorNome: linha.pagadorId ? (nomesPagadores.get(linha.pagadorId) ?? null) : null,
          organizacaoRecebedoraNome: linha.organizacaoRecebedoraId
            ? (nomesOrganizacoes.get(linha.organizacaoRecebedoraId) ?? null)
            : null,
          pausas: pausasPorAssinatura.get(linha.id) ?? [],
        }
        const lista = assinaturasPorVinculo.get(linha.vinculoId) ?? []
        lista.push(dto)
        assinaturasPorVinculo.set(linha.vinculoId, lista)
      }
    }

    const vinculosDto: VinculoAssinaturasFichaDto[] = []
    for (const v of dadosVinculos.vinculos) {
      const lista = assinaturasPorVinculo.get(v.id) ?? []
      if (!v.ativo && lista.length === 0) continue
      const vigente = lista.find((a) => a.fimEm === null) ?? null
      const historico = lista.filter((a) => a.fimEm !== null)
      vinculosDto.push({
        vinculoId: v.id,
        grupoId: v.grupoId,
        grupoNome: v.grupoNome,
        localId: v.localId,
        localNome: v.localNome,
        inicioEm: v.inicioEm,
        fimEm: v.fimEm,
        ativo: v.ativo,
        vigente,
        historico,
      })
    }

    return {
      ok: true as const,
      dados: {
        pessoaId: dadosVinculos.pessoaId,
        pessoaNome: dadosVinculos.pessoaNome,
        dataReferencia: hojeEspaco,
        fuso,
        responsavelFinanceiroId: responsavelFinanceiro?.pessoaId ?? null,
        pagadores,
        vinculos: vinculosDto,
        situacaoMes,
      },
    }
  })
}

export interface FiltroPularAssinaturasJaCobradas {
  mesAtual: string
  mesProximo: string
  diaMaximoProximoMes: number
  pausarGeralMesAtual?: boolean
  pausarGeralMesProximo?: boolean
}

function sqlVencimentoCompetenciaAssinatura(competenciaIso: string) {
  return sql`(
    case
      when date_trunc('month', coalesce(${assinaturas.cicloInicioEm}, ${assinaturas.inicioEm}))::date = ${competenciaIso}::date
        and coalesce(${assinaturas.cicloInicioEm}, ${assinaturas.inicioEm}) > (${competenciaIso}::date + (${assinaturas.diaVencimento} - 1))
      then coalesce(${assinaturas.cicloInicioEm}, ${assinaturas.inicioEm})
      else (${competenciaIso}::date + (${assinaturas.diaVencimento} - 1))
    end
  )`
}

function sqlCompetenciaCobertaPorItemOuPausa(competenciaIso: string, pausarGeralMes: boolean) {
  const vencimentoSql = sqlVencimentoCompetenciaAssinatura(competenciaIso)
  const ofertaRecorrenteSql = sql`exists (
    select 1
    from public.ofertas o
    where o.espaco_id = ${assinaturas.espacoId}
      and o.id = ${assinaturas.ofertaId}
      and o.tipo = 'recorrente'
  )`
  const pausaIndividualSql = sql`exists (
    select 1
    from public.pausas pa
    where pa.espaco_id = ${assinaturas.espacoId}
      and pa.assinatura_id = ${assinaturas.id}
      and pa.ativa
      and pa.inicio <= ${vencimentoSql}
      and pa.fim >= ${vencimentoSql}
  )`
  const cobertaPorPausaSql = pausarGeralMes
    ? ofertaRecorrenteSql
    : sql`(${ofertaRecorrenteSql} and ${pausaIndividualSql})`

  return sql`(
    exists (
      select 1
      from public.cobranca_itens ci
      where ci.espaco_id = ${assinaturas.espacoId}
        and ci.assinatura_id = ${assinaturas.id}
        and ci.competencia = ${competenciaIso}::date
    )
    or ${cobertaPorPausaSql}
  )`
}

// Consulta somente leitura para geração de cobranças (DIN.7):
// devolve apenas assinaturas com recebedor = 'espaco' vigentes na data de referência (fim_em exclusivo).
// Quando pularJaCobradas é informado, ignora assinaturas que já possuem item próprio nas competências
// da janela atual (mesAtual e, quando dentro da janela, mesProximo), evitando que espaços grandes
// fiquem presos nas primeiras páginas reavaliando assinaturas já cobradas.
export async function listarAssinaturasACobrarNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataReferencia: string,
  opcoes: {
    limite?: number
    depois?: CursorAssinaturaACobrar
    pularJaCobradas?: FiltroPularAssinaturasJaCobradas
  } = {},
): Promise<AssinaturaDto[]> {
  const limite = Math.min(Math.max(Math.trunc(opcoes.limite ?? LIMITE_LISTA_ASSINATURAS), 1), LIMITE_LISTA_ASSINATURAS)
  const condicoes = [
    eq(assinaturas.espacoId, espacoId),
    eq(assinaturas.recebedor, 'espaco'),
    lte(assinaturas.inicioEm, dataReferencia),
    or(isNull(assinaturas.fimEm), gt(assinaturas.fimEm, dataReferencia)),
  ]
  if (opcoes.depois) {
    condicoes.push(
      sql`(${assinaturas.diaVencimento}, ${assinaturas.inicioEm}, ${assinaturas.id}) > (${opcoes.depois.diaVencimento}::smallint, ${opcoes.depois.inicioEm}::date, ${opcoes.depois.id}::uuid)`,
    )
  }
  if (opcoes.pularJaCobradas) {
    const {
      mesAtual,
      mesProximo,
      diaMaximoProximoMes,
      pausarGeralMesAtual = false,
      pausarGeralMesProximo = false,
    } = opcoes.pularJaCobradas
    const atualCoberto = sqlCompetenciaCobertaPorItemOuPausa(mesAtual, pausarGeralMesAtual)
    const proximoCoberto = sqlCompetenciaCobertaPorItemOuPausa(mesProximo, pausarGeralMesProximo)
    condicoes.push(
      sql`not (
        ${atualCoberto}
        and (
          ${assinaturas.diaVencimento} > ${diaMaximoProximoMes}::smallint
          or ${proximoCoberto}
        )
      )`,
    )
  }

  const linhas = await tx
    .select(COLUNAS_ASSINATURA)
    .from(assinaturas)
    .where(and(...condicoes))
    .orderBy(asc(assinaturas.diaVencimento), asc(assinaturas.inicioEm), asc(assinaturas.id))
    .limit(limite)

  return linhas.map(serializarAssinatura)
}

export async function listarAssinaturasACobrar(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: { dataReferencia?: string; agora?: Date } = {},
): Promise<ResultadoServicoDinheiro<{ dataReferencia: string; assinaturas: AssinaturaDto[] }>> {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe uma data válida no formato AAAA-MM-DD.',
      details: { data: ['Informe uma data válida no formato AAAA-MM-DD.'] },
    }
  }

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const dados = await executar(contexto, async (tx) => {
    const dataReferencia =
      opcoes.dataReferencia ?? (await obterHojeNoEspaco(tx, contexto.espacoId, agoraIso))
    const lista = await listarAssinaturasACobrarNoBanco(tx, contexto.espacoId, dataReferencia)
    return { dataReferencia, assinaturas: lista }
  })

  return { ok: true, dados }
}

// Executada sob app_sistema dentro da transação do espaço ativo pela rotina do agendador (DIN.4).
// Lê eventos pessoas.vinculo_encerrado e pessoas.grupo_trocado dentro da janela de 35 dias em ordem
// cronológica e sincroniza assinaturas de forma idempotente, sem reescrever já encerradas e sem
// recalcular preço na troca de grupo.
export async function sincronizarAssinaturasPorEventosVinculoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { agora?: Date; maxPaginas?: number; limitePorPagina?: number } = {},
): Promise<ResumoSincronizacaoVinculosAssinaturas> {
  const resumo: ResumoSincronizacaoVinculosAssinaturas = {
    eventosAvaliados: 0,
    assinaturasEncerradas: 0,
    assinaturasTransferidas: 0,
    truncado: false,
  }

  const agora = opcoes.agora ?? new Date()
  const desde = new Date(agora.getTime() - JANELA_DIAS_EVENTOS_VINCULO * MS_POR_DIA)
  const maxPaginas = Math.max(Math.trunc(opcoes.maxPaginas ?? MAX_PAGINAS_EVENTOS_SINCRONIZACAO), 1)
  const tipos = [TIPOS_EVENTO_VINCULO.encerrado, TIPOS_EVENTO_VINCULO.grupoTrocado] as const
  let cursor: CursorLinhaDoTempo | undefined

  for (let pagina = 0; pagina < maxPaginas; pagina += 1) {
    const lote = await listarEventosPorTiposNoBanco(tx, espacoId, tipos, {
      desde,
      depois: cursor,
      limite: opcoes.limitePorPagina,
    })
    if (lote.eventos.length === 0) break

    for (const evento of lote.eventos) {
      resumo.eventosAvaliados += 1
      if (evento.alvoTipo !== 'vinculo') continue

      if (evento.tipo === TIPOS_EVENTO_VINCULO.encerrado) {
        const fimEmBruto = evento.dados?.fimEm
        if (typeof fimEmBruto !== 'string' || !ehDataIsoValida(fimEmBruto)) continue

        const abertas = await tx
          .select(COLUNAS_ASSINATURA)
          .from(assinaturas)
          .where(
            and(
              eq(assinaturas.espacoId, espacoId),
              eq(assinaturas.vinculoId, evento.alvoId),
              isNull(assinaturas.fimEm),
            ),
          )
          .limit(1)

        const aberta = abertas[0]
        if (!aberta) continue

        // Mantém fim_em >= inicio_em mesmo se o vínculo tiver sido encerrado antes do início futuro da assinatura.
        const fimEmEfetivo = fimEmBruto >= aberta.inicioEm ? fimEmBruto : aberta.inicioEm
        const atualizadas = await tx
          .update(assinaturas)
          .set({ fimEm: fimEmEfetivo })
          .where(
            and(
              eq(assinaturas.espacoId, espacoId),
              eq(assinaturas.id, aberta.id),
              isNull(assinaturas.fimEm),
            ),
          )
          .returning({ id: assinaturas.id })

        if (atualizadas.length > 0) {
          resumo.assinaturasEncerradas += 1
          await registrarEvento(tx, { espacoId }, {
            tipo: TIPOS_EVENTO_ASSINATURA.encerrada,
            pessoaId: evento.pessoaId,
            alvoTipo: 'assinatura',
            alvoId: aberta.id,
            dados: {
              vinculoId: aberta.vinculoId,
              fimEm: fimEmEfetivo,
              origem: 'vinculo_encerrado',
              eventoOrigemId: evento.id,
            },
          })
        }
      } else if (evento.tipo === TIPOS_EVENTO_VINCULO.grupoTrocado) {
        const vinculoNovoId = evento.dados?.vinculoNovoId
        const dataTroca = evento.dados?.data
        if (
          typeof vinculoNovoId !== 'string' ||
          !PADRAO_UUID.test(vinculoNovoId) ||
          typeof dataTroca !== 'string' ||
          !ehDataIsoValida(dataTroca)
        ) {
          continue
        }

        const abertas = await tx
          .select(COLUNAS_ASSINATURA)
          .from(assinaturas)
          .where(
            and(
              eq(assinaturas.espacoId, espacoId),
              eq(assinaturas.vinculoId, evento.alvoId),
              isNull(assinaturas.fimEm),
            ),
          )
          .limit(1)

        const anterior = abertas[0]
        if (!anterior) continue

        const dataEfetiva = dataTroca >= anterior.inicioEm ? dataTroca : anterior.inicioEm
        const encerradas = await tx
          .update(assinaturas)
          .set({ fimEm: dataEfetiva })
          .where(
            and(
              eq(assinaturas.espacoId, espacoId),
              eq(assinaturas.id, anterior.id),
              isNull(assinaturas.fimEm),
            ),
          )
          .returning({ id: assinaturas.id })

        if (encerradas.length === 0) continue

        // Confere se o vínculo novo já tem assinatura registrada para não duplicar.
        const existentesNoNovo = await tx
          .select({ id: assinaturas.id })
          .from(assinaturas)
          .where(and(eq(assinaturas.espacoId, espacoId), eq(assinaturas.vinculoId, vinculoNovoId)))
          .limit(1)

        if (existentesNoNovo.length === 0) {
          const [nova] = await tx
            .insert(assinaturas)
            .values({
              espacoId,
              vinculoId: vinculoNovoId,
              ofertaId: anterior.ofertaId,
              descontoId: anterior.descontoId,
              valorCombinadoCentavos: anterior.valorCombinadoCentavos,
              pagadorId: anterior.pagadorId,
              recebedor: anterior.recebedor,
              organizacaoRecebedoraId: anterior.organizacaoRecebedoraId,
              diaVencimento: anterior.diaVencimento,
              creditosSaldo: anterior.creditosSaldo,
              inicioEm: dataEfetiva,
              fimEm: null,
              assinaturaAnteriorId: anterior.id,
              origemCriacao: 'troca_grupo',
              cicloInicioEm: anterior.cicloInicioEm ?? anterior.inicioEm,
            })
            .returning(COLUNAS_ASSINATURA)

          resumo.assinaturasTransferidas += 1

          await registrarEvento(tx, { espacoId }, {
            tipo: TIPOS_EVENTO_ASSINATURA.encerrada,
            pessoaId: evento.pessoaId,
            alvoTipo: 'assinatura',
            alvoId: anterior.id,
            dados: {
              vinculoId: anterior.vinculoId,
              vinculoNovoId,
              fimEm: dataEfetiva,
              origem: 'grupo_trocado',
              assinaturaNovaId: nova!.id,
              eventoOrigemId: evento.id,
            },
          })

          await registrarEvento(tx, { espacoId }, {
            tipo: TIPOS_EVENTO_ASSINATURA.criada,
            pessoaId: evento.pessoaId,
            alvoTipo: 'assinatura',
            alvoId: nova!.id,
            dados: {
              vinculoId: nova!.vinculoId,
              ofertaId: nova!.ofertaId,
              descontoId: nova!.descontoId,
              valorCombinadoCentavos: nova!.valorCombinadoCentavos,
              pagadorId: nova!.pagadorId,
              recebedor: nova!.recebedor,
              organizacaoRecebedoraId: nova!.organizacaoRecebedoraId,
              diaVencimento: nova!.diaVencimento,
              creditosSaldo: nova!.creditosSaldo,
              inicioEm: nova!.inicioEm,
              origem: 'grupo_trocado',
              assinaturaAnteriorId: anterior.id,
              eventoOrigemId: evento.id,
            },
          })
        } else {
          resumo.assinaturasEncerradas += 1
          await registrarEvento(tx, { espacoId }, {
            tipo: TIPOS_EVENTO_ASSINATURA.encerrada,
            pessoaId: evento.pessoaId,
            alvoTipo: 'assinatura',
            alvoId: anterior.id,
            dados: {
              vinculoId: anterior.vinculoId,
              vinculoNovoId,
              fimEm: dataEfetiva,
              origem: 'grupo_trocado',
              assinaturaNovaId: null,
              eventoOrigemId: evento.id,
            },
          })
        }
      }
    }

    if (!lote.proximoCursor) break
    if (pagina === maxPaginas - 1) {
      resumo.truncado = true
      // Aviso de operação sem dado pessoal (padrão do agendador): apenas espacoId e contagem.
      console.warn(
        JSON.stringify({
          rota: 'agendador',
          codigo: 'SINCRONIZACAO_ASSINATURAS_LIMITE_PAGINAS',
          espacoId,
          eventosAvaliados: resumo.eventosAvaliados,
        }),
      )
      break
    }
    cursor = lote.proximoCursor
  }

  return resumo
}
