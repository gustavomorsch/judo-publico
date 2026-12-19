import { eq, sql } from 'drizzle-orm'
import {
  indicadorElegivel,
  type ContextoIndicador,
  type Indicador,
} from '../../indicadores/tipos.ts'
import { adicionarMesesIso } from '../../lib/dinheiro.ts'
import {
  obterUltimoDiaMesIso,
  resolverPeriodoIndicador,
  type IndicadorCalculadoDto,
  type RespostaIndicadoresDto,
} from '../../lib/indicadores.ts'
import type { RespostaPainelFinanceiroDto } from '../../lib/painel-financeiro.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { obterPainelFinanceiroNoBanco } from '../dinheiro/index.ts'
import {
  criarTradutorDoEspaco,
  espacos,
  papelAtendeMinimo,
  sanitizarTrocasDicionario,
} from '../nucleo/index.ts'
import { esquemaConsultaIndicadoresQuery } from './validacao.ts'

export type ExecutorTransacaoGestao = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoGestao<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: string
      message: string
      details?: Record<string, string[]>
    }

export interface OpcoesCalcularIndicadores {
  periodo?: string
  indicadores: readonly Indicador[]
  agora?: () => Date
}

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of issues) {
    const campo = problema.path.map(String).join('.') || 'periodo'
    const lista = detalhes[campo] ?? []
    lista.push(problema.message)
    detalhes[campo] = lista
  }
  return detalhes
}

export async function calcularIndicadores(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: OpcoesCalcularIndicadores,
): Promise<ResultadoServicoGestao<RespostaIndicadoresDto>> {
  const validado = esquemaConsultaIndicadoresQuery.safeParse({
    periodo: opcoes.periodo,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Informe um período válido no formato AAAA-MM.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const agoraIso = agora.toISOString()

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

    const periodoResolvido = resolverPeriodoIndicador(validado.data.periodo, dadosEspaco.hojeLocal)
    if (!periodoResolvido.ok) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED',
        message: periodoResolvido.message,
      }
    }

    const t = criarTradutorDoEspaco({
      pacoteId: dadosEspaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(dadosEspaco.dicionario),
    })

    const blocosLigados = dadosEspaco.blocosLigados ?? []
    const elegiveis = opcoes.indicadores.filter((indicador) =>
      indicadorElegivel(indicador, contexto.papel, blocosLigados),
    )

    const contextoIndicador: ContextoIndicador = {
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
      papel: contexto.papel,
      fuso: dadosEspaco.fuso,
      dataHoje: dadosEspaco.hojeLocal,
      agora,
      blocosLigados,
      t,
      tx,
    }

    const calculados: IndicadorCalculadoDto[] = []
    for (const indicador of elegiveis) {
      const valor = await indicador.calcular(contextoIndicador, periodoResolvido.periodo)
      calculados.push({
        id: indicador.id,
        bloco: indicador.bloco,
        nome: indicador.nome(t),
        valor,
        unidade: indicador.unidade,
        sentidoBom: indicador.sentidoBom,
      })
    }

    return {
      ok: true as const,
      dados: {
        periodo: periodoResolvido.periodo.mes,
        inicio: periodoResolvido.periodo.inicio,
        fim: periodoResolvido.periodo.fim,
        dataReferencia: periodoResolvido.periodo.dataReferencia,
        fuso: dadosEspaco.fuso,
        indicadores: calculados,
      },
    }
  })
}

export interface OpcoesObterPainelFinanceiro {
  periodo?: string
  agora?: () => Date
}

export async function obterPainelFinanceiro(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: OpcoesObterPainelFinanceiro = {},
): Promise<ResultadoServicoGestao<RespostaPainelFinanceiroDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para acessar o painel financeiro.',
    }
  }

  const validado = esquemaConsultaIndicadoresQuery.safeParse({
    periodo: opcoes.periodo,
  })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Informe um período válido no formato AAAA-MM.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const agoraIso = agora.toISOString()

  return executar(contexto, async (tx) => {
    const linhasEspaco = await tx
      .select({
        fuso: espacos.fuso,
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

    const blocosLigados = dadosEspaco.blocosLigados ?? []
    if (!blocosLigados.includes('dinheiro')) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'BLOCK_DISABLED',
        message: 'O recurso financeiro não está ativado neste espaço.',
      }
    }

    const periodoResolvido = resolverPeriodoIndicador(validado.data.periodo, dadosEspaco.hojeLocal)
    if (!periodoResolvido.ok) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED',
        message: periodoResolvido.message,
      }
    }

    const periodoAtual = periodoResolvido.periodo
    const mesAnterior = adicionarMesesIso(periodoAtual.mes, -1)
    const janelaAnterior = {
      periodo: mesAnterior,
      inicio: `${mesAnterior}-01`,
      fim: obterUltimoDiaMesIso(mesAnterior),
      proximoMes: periodoAtual.inicio,
    }

    const painel = await obterPainelFinanceiroNoBanco(tx, contexto.espacoId, {
      atual: {
        periodo: periodoAtual.mes,
        inicio: periodoAtual.inicio,
        fim: periodoAtual.fim,
        proximoMes: periodoAtual.proximoMes,
      },
      anterior: janelaAnterior,
      fuso: dadosEspaco.fuso,
      hojeLocal: dadosEspaco.hojeLocal,
    })

    return {
      ok: true as const,
      dados: {
        periodo: periodoAtual.mes,
        mesAnterior,
        hoje: dadosEspaco.hojeLocal,
        fuso: dadosEspaco.fuso,
        atual: painel.atual,
        anterior: painel.anterior,
        despesasPorCategoria: painel.despesasPorCategoria,
      },
    }
  })
}
