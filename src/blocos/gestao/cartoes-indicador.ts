import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import {
  indicadorElegivel,
  type ContextoIndicador,
  type Indicador,
} from '../../indicadores/tipos.ts'
import { adicionarMesesIso, somarDiasIso } from '../../lib/dinheiro.ts'
import {
  resolverPeriodoIndicador,
  type PeriodoIndicador,
} from '../../lib/indicadores.ts'
import type {
  CartaoIndicadorDto,
  HistoricoCartaoIndicadorDto,
  IndicadorFalhaCartaoDto,
  MetaResumoCartaoIndicadorDto,
  RespostaCartoesIndicadorDto,
  RespostaListaToquesDemoDto,
  RespostaRegistrarToqueAcaoDto,
} from '../../lib/indicadores-explicados.ts'
import { calcularRitmoMeta } from '../../lib/metas.ts'
import {
  obterCartoesIndicadorPacote,
  obterPacote,
  type PainelCartoesIndicador,
} from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { obterEmAtrasoNoFimDoDiaNoBanco } from '../dinheiro/index.ts'
import {
  criarTradutorDoEspaco,
  espacos,
  papelAtendeMinimo,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import { metas, toquesAcao, type Meta } from './esquema.ts'
import type { ExecutorTransacaoGestao, ResultadoServicoGestao } from './servico.ts'
import {
  esquemaConsultaCartoesIndicadorQuery,
  esquemaRegistrarToqueAcao,
  type DadosRegistrarToqueAcao,
} from './validacao.ts'

export const LIMITE_LISTA_TOQUES_DEMO = 100

export interface OpcoesObterCartoesIndicadores {
  painel: string | undefined
  indicadores: readonly Indicador[]
  agora?: () => Date
  registrarFalhaIndicador?: (detalhe: {
    espacoId: string
    usuarioId: string
    indicadorId: string
    codigo: string
  }) => void
}

export interface OpcoesRegistrarToqueAcao {
  indicadores: readonly Indicador[]
}

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
  campoPadrao: string,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of issues) {
    const campo = problema.path.map(String).join('.') || campoPadrao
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

async function calcularMetaResumoCartao(params: {
  meta: Meta | undefined
  indicador: Indicador
  valorAtual: number | null
  contextoIndicador: ContextoIndicador
}): Promise<MetaResumoCartaoIndicadorDto | null> {
  const { meta, indicador, valorAtual, contextoIndicador } = params
  if (!meta) return null

  const valorAvaliacao =
    contextoIndicador.dataHoje > meta.fim
      ? await indicador.calcular(contextoIndicador, montarPeriodoParaDataReferencia(meta.fim))
      : valorAtual

  const ritmo = calcularRitmoMeta({
    indicadorId: indicador.id,
    unidade: indicador.unidade,
    sentidoBom: indicador.sentidoBom,
    inicio: meta.inicio,
    fim: meta.fim,
    hoje: contextoIndicador.dataHoje,
    valorInicial: meta.valorInicial,
    valorAtual: valorAvaliacao,
    valorAlvo: meta.valorAlvo,
  })

  return {
    metaId: meta.id,
    valorAlvo: meta.valorAlvo,
    fim: meta.fim,
    situacao: ritmo.situacao,
  }
}

// Calcula apenas os indicadores com cartão daquele painel no mês atual, isolando falhas por savepoint (GES.5).
export async function obterCartoesIndicadores(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: OpcoesObterCartoesIndicadores,
): Promise<ResultadoServicoGestao<RespostaCartoesIndicadorDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para acessar os indicadores explicados.',
    }
  }

  const validado = esquemaConsultaCartoesIndicadorQuery.safeParse({
    painel: opcoes.painel,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Informe um painel válido.',
      details: formatarErrosZod(validado.error.issues, 'painel'),
    }
  }

  const painel: PainelCartoesIndicador = validado.data.painel
  const agora = (opcoes.agora ?? (() => new Date()))()
  const agoraIso = agora.toISOString()
  const mapaIndicadores = new Map(opcoes.indicadores.map((item) => [item.id, item]))
  const registrarFalha =
    opcoes.registrarFalhaIndicador ??
    ((detalhe) => {
      console.error(JSON.stringify({ rota: '/api/painel/cartoes', ...detalhe }))
    })

  return executar(contexto, async (tx) => {
    const linhasEspaco = await tx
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

    const dadosEspaco = linhasEspaco[0]
    if (!dadosEspaco) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND',
        message: 'Espaço não encontrado.',
      }
    }

    const resolvidoAtual = resolverPeriodoIndicador(undefined, dadosEspaco.hojeLocal)
    if (!resolvidoAtual.ok) {
      throw new Error(resolvidoAtual.message)
    }
    const periodoAtual = resolvidoAtual.periodo
    const mesAnterior = adicionarMesesIso(periodoAtual.mes, -1)
    const resolvidoAnterior = resolverPeriodoIndicador(mesAnterior, dadosEspaco.hojeLocal)
    if (!resolvidoAnterior.ok) {
      throw new Error(resolvidoAnterior.message)
    }
    const periodoAnterior = resolvidoAnterior.periodo

    const t = criarTradutorDoEspaco({
      pacoteId: dadosEspaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
    })

    const blocosLigados = dadosEspaco.blocosLigados ?? []
    const pacote = obterPacote(dadosEspaco.pacoteId)
    const definicoesPainel = obterCartoesIndicadorPacote(pacote).filter(
      (cartao) => cartao.painel === painel,
    )

    const elegiveis = definicoesPainel.flatMap((definicao) => {
      const indicador = mapaIndicadores.get(definicao.indicadorId)
      if (!indicador) return []
      if (!indicadorElegivel(indicador, contexto.papel, blocosLigados)) return []
      return [{ definicao, indicador }]
    })

    const metasPorIndicador = new Map<string, Meta>()
    if (elegiveis.length > 0) {
      const linhasMetas = await tx
        .select()
        .from(metas)
        .where(
          and(
            eq(metas.espacoId, contexto.espacoId),
            eq(metas.ativa, true),
            inArray(
              metas.indicadorId,
              elegiveis.map((item) => item.indicador.id),
            ),
          ),
        )
      for (const linha of linhasMetas) {
        metasPorIndicador.set(linha.indicadorId, linha)
      }
    }

    const cartoes: CartaoIndicadorDto[] = []
    const indicadoresComFalha: IndicadorFalhaCartaoDto[] = []

    for (const { definicao, indicador } of elegiveis) {
      const titulo = definicao.titulo ? definicao.titulo(t) : indicador.nome(t)
      try {
        const calculado = await tx.transaction(async (subTx) => {
          const contextoIndicador: ContextoIndicador = {
            espacoId: contexto.espacoId,
            usuarioId: contexto.usuarioId,
            papel: contexto.papel,
            fuso: dadosEspaco.fuso,
            dataHoje: dadosEspaco.hojeLocal,
            agora,
            blocosLigados,
            t,
            tx: subTx as TransacaoNodePg,
          }

          const valorAtual = await indicador.calcular(contextoIndicador, periodoAtual)

          let anterior: HistoricoCartaoIndicadorDto
          if (indicador.id === 'dinheiro.em_atraso') {
            // Nunca chama dinheiro.em_atraso com o mês passado (ele usa a situação atual das cobranças).
            const historico = await obterEmAtrasoNoFimDoDiaNoBanco(
              subTx as TransacaoNodePg,
              contexto.espacoId,
              { dataReferencia: periodoAnterior.fim, fuso: dadosEspaco.fuso },
            )
            anterior = {
              mes: mesAnterior,
              valor: historico.confiavel ? historico.totalEmAtrasoCentavos : null,
              confiavel: historico.confiavel,
            }
          } else {
            const valorAnterior = await indicador.calcular(contextoIndicador, periodoAnterior)
            anterior = {
              mes: mesAnterior,
              valor: valorAnterior,
              confiavel: true,
            }
          }

          const metaResumo = await calcularMetaResumoCartao({
            meta: metasPorIndicador.get(indicador.id),
            indicador,
            valorAtual,
            contextoIndicador,
          })

          return { valorAtual, anterior, metaResumo }
        })

        cartoes.push({
          indicadorId: indicador.id,
          painel,
          titulo,
          unidade: indicador.unidade,
          sentidoBom: indicador.sentidoBom,
          valorAtual: calculado.valorAtual,
          meta: calculado.metaResumo,
          anterior: calculado.anterior,
          oQueE: definicao.oQueE(t),
          alavancas: definicao.alavancas.map((alavanca) => alavanca(t)),
          proximaAcao: {
            rotulo: definicao.proximaAcao.rotulo(t),
            destino: definicao.proximaAcao.destino,
          },
        })
      } catch (erro) {
        const codigo = extrairCodigoErroBanco(erro) ?? 'ERRO_DESCONHECIDO'
        registrarFalha({
          espacoId: contexto.espacoId,
          usuarioId: contexto.usuarioId,
          indicadorId: indicador.id,
          codigo,
        })
        indicadoresComFalha.push({ indicadorId: indicador.id, titulo })
      }
    }

    return {
      ok: true as const,
      dados: {
        painel,
        periodo: periodoAtual.mes,
        mesAnterior,
        hoje: dadosEspaco.hojeLocal,
        fuso: dadosEspaco.fuso,
        cartoes,
        indicadoresComFalha,
      },
    }
  })
}

// Registra o toque do dono na próxima ação de um cartão explicado (GES.5).
// A Rahz lê os cartões, mas seus toques não são gravados para não inflar a medida.
// Não grava em public.eventos: public.toques_acao já é o registro.
export async function registrarToqueAcao(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  entradaBruta: DadosRegistrarToqueAcao | unknown,
  opcoes: OpcoesRegistrarToqueAcao,
): Promise<ResultadoServicoGestao<RespostaRegistrarToqueAcaoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para registrar esta ação.',
    }
  }

  const validado = esquemaRegistrarToqueAcao.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Informe um indicador válido.',
      details: formatarErrosZod(validado.error.issues, 'indicadorId'),
    }
  }

  const { indicadorId } = validado.data
  const indicador = opcoes.indicadores.find((item) => item.id === indicadorId)
  if (!indicador) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Indicador não encontrado no catálogo.',
      details: { indicadorId: ['Indicador não encontrado no catálogo.'] },
    }
  }

  return executar(contexto, async (tx) => {
    const linhasEspaco = await tx
      .select({
        pacoteId: espacos.pacoteId,
        blocosLigados: espacos.blocosLigados,
      })
      .from(espacos)
      .where(eq(espacos.id, contexto.espacoId))
      .limit(1)

    const dadosEspaco = linhasEspaco[0]
    if (!dadosEspaco) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND',
        message: 'Espaço não encontrado.',
      }
    }

    const pacote = obterPacote(dadosEspaco.pacoteId)
    const temCartao = obterCartoesIndicadorPacote(pacote).some(
      (cartao) => cartao.indicadorId === indicadorId,
    )
    if (!temCartao) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED',
        message: 'Este indicador não possui cartão explicado.',
        details: { indicadorId: ['Este indicador não possui cartão explicado.'] },
      }
    }

    const blocosLigados = dadosEspaco.blocosLigados ?? []
    if (!indicadorElegivel(indicador, contexto.papel, blocosLigados)) {
      return {
        ok: false as const,
        status: 409 as const,
        code: 'BLOCK_DISABLED',
        message: 'Este indicador pertence a um recurso desativado neste espaço.',
      }
    }

    if (contexto.papel === 'rahz') {
      return {
        ok: true as const,
        dados: {
          registrado: false,
          id: null,
          indicadorId,
          tocadoEm: null,
        },
      }
    }

    const [criado] = await tx
      .insert(toquesAcao)
      .values({
        espacoId: contexto.espacoId,
        indicadorId,
        membroId: contexto.usuarioId,
      })
      .returning({
        id: toquesAcao.id,
        indicadorId: toquesAcao.indicadorId,
        tocadoEm: toquesAcao.tocadoEm,
      })

    return {
      ok: true as const,
      dados: {
        registrado: true,
        id: criado!.id,
        indicadorId: criado!.indicadorId,
        tocadoEm: serializarMomento(criado!.tocadoEm),
      },
    }
  })
}

export async function listarToquesAcaoDemo(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
): Promise<ResultadoServicoGestao<RespostaListaToquesDemoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para consultar os toques registrados.',
    }
  }

  return executar(contexto, async (tx) => {
    const linhas = await tx
      .select({
        id: toquesAcao.id,
        indicadorId: toquesAcao.indicadorId,
        membroId: toquesAcao.membroId,
        tocadoEm: toquesAcao.tocadoEm,
      })
      .from(toquesAcao)
      .where(eq(toquesAcao.espacoId, contexto.espacoId))
      .orderBy(desc(toquesAcao.tocadoEm), desc(toquesAcao.id))
      .limit(LIMITE_LISTA_TOQUES_DEMO)

    return {
      ok: true as const,
      dados: {
        toques: linhas.map((linha) => ({
          id: linha.id,
          indicadorId: linha.indicadorId,
          membroId: linha.membroId,
          tocadoEm: serializarMomento(linha.tocadoEm),
        })),
      },
    }
  })
}
