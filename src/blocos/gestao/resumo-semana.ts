import { eq, sql } from 'drizzle-orm'
import { indicadorElegivel, type ContextoIndicador, type Indicador } from '../../indicadores/tipos.ts'
import { obterDiaIsoNoFuso, somarDiasIso } from '../../lib/dinheiro.ts'
import type { PeriodoIndicador } from '../../lib/indicadores.ts'
import {
  interpretarSemana,
  NUMEROS_DA_SEMANA,
  obterSemanaAnterior,
  obterSemanaDaData,
  type MetaSemanaDto,
  type NumeroSemanaDto,
  type RespostaResumoSemanaDto,
  type SecaoResumoDto,
  type SemanaIso,
} from '../../lib/resumo-semana.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { calcularRespostasEm24hNoBanco } from '../atendimento/index.ts'
import { contarEnviosDoSistemaNoBanco } from '../comunicacao/index.ts'
import { obterEmAtrasoNoFimDoDiaNoBanco } from '../dinheiro/index.ts'
import { criarTradutorDoEspaco, espacos, papelAtendeMinimo, sanitizarTrocasDicionario } from '../nucleo/index.ts'
import { consultarRiscosAltosNoBanco, obterUltimoCalculoRiscosNoBanco } from '../retencao/index.ts'
import { obterMetasNoFimDoDiaNoBanco } from './metas.ts'
import type { ExecutorTransacaoGestao, ResultadoServicoGestao } from './servico.ts'

export const SEMANA_MAIS_RECENTE = 'ultima'

const EM_ATRASO = 'dinheiro.em_atraso'
const EM_DIA = 'gestao.clientes_ativos_em_dia'
const EM_RISCO = 'retencao.em_risco'
const PAGOS_NO_PRAZO = 'dinheiro.pagos_ate_vencimento'
const RESPOSTAS_24H = 'atendimento.respostas_em_24h'
// Sem valor, estes não estão vazios: o sistema não guarda como estavam naquele dia.
const SEM_HISTORICO = new Set<string>([EM_ATRASO, EM_DIA, EM_RISCO, PAGOS_NO_PRAZO])

// Estes indicadores do catálogo olham a situação de hoje. Aqui eles respondem pelo dia pedido ou não respondem.
function catalogoNoDia(indicadores: readonly Indicador[], hoje: string, agora: Date): readonly Indicador[] {
  return indicadores.map((indicador) => {
    if (indicador.id === EM_ATRASO) {
      return {
        ...indicador,
        calcular: async ({ tx, espacoId, fuso }: ContextoIndicador, { dataReferencia }: PeriodoIndicador) =>
          (await obterEmAtrasoNoFimDoDiaNoBanco(tx, espacoId, { dataReferencia, fuso })).totalEmAtrasoCentavos,
      }
    }
    if (indicador.id === RESPOSTAS_24H) {
      return {
        ...indicador,
        // Usa a hora real também na meta: quem escreveu no domingo tem 24 horas para ser respondido.
        calcular: (contexto: ContextoIndicador, periodo: PeriodoIndicador) =>
          calcularRespostasEm24hNoBanco({ ...contexto, agora }, periodo, { congelar: true }),
      }
    }
    // Cancelamento e acordo mudam a situação e o vencimento da cobrança, que só guarda os atuais.
    if (indicador.id === EM_DIA || indicador.id === PAGOS_NO_PRAZO) {
      return {
        ...indicador,
        calcular: async (contexto: ContextoIndicador, periodo: PeriodoIndicador) =>
          periodo.dataReferencia === hoje ? indicador.calcular(contexto, periodo) : null,
      }
    }
    return indicador
  })
}

// O risco só tem o retrato mais recente. Ele vale para a semana em que foi calculado e, até sair o resumo seguinte,
// para a anterior, sempre com a data ao lado.
async function lerRisco(
  contexto: ContextoIndicador,
  semana: SemanaIso,
): Promise<{ valor: number | null; calculadoEm: string | null } | null> {
  const { tx, espacoId, agora, fuso } = contexto
  const riscos = await consultarRiscosAltosNoBanco(tx, contexto, 1)
  if (!riscos) return null
  const calculo = await obterUltimoCalculoRiscosNoBanco(tx, espacoId, agora)
  const dia = calculo && obterDiaIsoNoFuso(calculo.calculadoEm, fuso)
  if (!dia || dia < semana.inicio || dia > somarDiasIso(semana.fim, 7)) return { valor: null, calculadoEm: null }
  return { valor: riscos.total, calculadoEm: calculo.calculadoEm }
}

// Resumo de uma semana (GES.6), calculado na sessão de quem abre a página. Cada bloco faz a sua conta; aqui só se junta.
export async function obterResumoSemana(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  codigo: string,
  opcoes: { indicadores: readonly Indicador[]; agora?: () => Date },
): Promise<ResultadoServicoGestao<RespostaResumoSemanaDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para acessar o resumo da semana.',
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const { espacoId, usuarioId } = contexto

  return executar(contexto, async (tx) => {
    const [espaco] = await tx
      .select({
        fuso: espacos.fuso,
        pacoteId: espacos.pacoteId,
        dicionario: espacos.dicionario,
        blocosLigados: espacos.blocosLigados,
        hoje: sql<string>`to_char((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
        criadoNoDia: sql<string>`to_char((${espacos.criadoEm} at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      })
      .from(espacos)
      .where(eq(espacos.id, espacoId))
      .limit(1)
    if (!espaco) {
      return { ok: false as const, status: 404 as const, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
    }

    const { fuso, hoje } = espaco
    const semana = codigo === SEMANA_MAIS_RECENTE ? obterSemanaAnterior(hoje) : interpretarSemana(codigo)
    if (!semana || semana.inicio > hoje) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED',
        message: semana ? 'Essa semana ainda não começou.' : 'Essa semana não existe. Use o formato AAAA-Snn, como 2026-S47.',
      }
    }

    const emAndamento = hoje <= semana.fim
    const referencia = emAndamento ? hoje : semana.fim
    const diaSeguinte = somarDiasIso(referencia, 1)
    const { rows } = await tx.execute<{ fim_do_dia: string | Date }>(
      sql`select (${diaSeguinte}::timestamp at time zone ${fuso}) as fim_do_dia`,
    )
    const limite = new Date(Math.min(new Date(rows[0]!.fim_do_dia).getTime(), agora.getTime()))

    const indicadores = catalogoNoDia(opcoes.indicadores, hoje, agora)
    const contextoBase = {
      espacoId,
      usuarioId,
      papel: contexto.papel,
      fuso,
      blocosLigados: espaco.blocosLigados as BlocoId[],
      t: criarTradutorDoEspaco({
        pacoteId: espaco.pacoteId,
        dicionario: sanitizarTrocasDicionario(espaco.dicionario),
      }),
    }
    const periodo: PeriodoIndicador = {
      mes: referencia.slice(0, 7),
      inicio: semana.inicio,
      fim: referencia,
      proximoMes: diaSeguinte,
      dataReferencia: referencia,
    }

    // Cada parte roda no seu savepoint: a que falha aparece como erro e não derruba as outras.
    async function isolar<T>(parte: string, fn: (subTx: TransacaoNodePg) => Promise<T>): Promise<{ dados: T } | null> {
      try {
        return { dados: await tx.transaction((subTx) => fn(subTx as TransacaoNodePg)) }
      } catch (erro) {
        console.error(
          JSON.stringify({ rota: '/api/resumo/semana', parte, espacoId, usuarioId, codigo: extrairCodigoErroBanco(erro) }),
        )
        return null
      }
    }

    const numeros: NumeroSemanaDto[] = []
    for (const id of NUMEROS_DA_SEMANA) {
      const indicador = indicadores.find((item) => item.id === id)
      if (!indicador || !indicadorElegivel(indicador, contexto.papel, espaco.blocosLigados)) continue
      // A frequência depende dos horários da agenda, como no painel (GES.3).
      if (id === 'presenca.frequencia_media' && !espaco.blocosLigados.includes('agenda')) continue

      const lido = await isolar(id, async (subTx) => {
        const contextoIndicador: ContextoIndicador = { ...contextoBase, tx: subTx, agora, dataHoje: hoje }
        if (id === EM_RISCO) return lerRisco(contextoIndicador, semana)
        return { valor: await indicador.calcular(contextoIndicador, periodo), calculadoEm: null }
      })
      // O pacote do espaço não usa sinais de risco.
      if (lido && !lido.dados) continue
      const valor = lido?.dados?.valor ?? null
      numeros.push({
        indicadorId: id,
        nome: indicador.nome(contextoBase.t),
        unidade: indicador.unidade,
        estado: !lido ? 'erro' : valor !== null ? 'ok' : SEM_HISTORICO.has(id) ? 'sem_historico' : 'sem_dados',
        valor,
        calculadoEm: lido?.dados?.calculadoEm ?? null,
      })
    }

    const metas = await isolar('metas', (subTx) =>
      obterMetasNoFimDoDiaNoBanco(
        { ...contextoBase, tx: subTx, agora: limite, dataHoje: referencia },
        { indicadores, limite },
      ))
    const sistema = await isolar('sistema', (subTx) =>
      contarEnviosDoSistemaNoBanco(subTx, espacoId, { inicio: semana.inicio, fim: semana.fim, fuso }))

    const secao = <T,>(lida: { dados: T[] } | null): SecaoResumoDto<T> =>
      lida ? { estado: 'ok', itens: lida.dados } : { estado: 'erro' }
    const proxima = obterSemanaDaData(somarDiasIso(semana.inicio, 7))

    return {
      ok: true as const,
      dados: {
        semana: semana.codigo,
        inicio: semana.inicio,
        fim: semana.fim,
        referencia,
        emAndamento,
        fuso,
        anterior: obterSemanaAnterior(semana.inicio).codigo,
        proxima: proxima.inicio > hoje ? null : proxima.codigo,
        espacoCriadoDepois: espaco.criadoNoDia > semana.fim,
        numeros,
        metas: secao(metas && {
          dados: metas.dados.map((meta): MetaSemanaDto => ({
            metaId: meta.id,
            indicadorNome: meta.indicadorNome,
            unidade: meta.unidade,
            sentidoBom: meta.sentidoBom,
            tipoRitmo: meta.tipoRitmo,
            inicio: meta.inicio,
            fim: meta.fim,
            valorAtual: meta.valorAtual,
            valorAlvo: meta.valorAlvo,
            faltam: meta.faltam,
            ritmoNecessario: meta.ritmoNecessario,
            ritmoAtual: meta.ritmoAtual,
            unidadeRitmo: meta.unidadeRitmo,
            periodosRestantes: meta.periodosRestantes,
            situacao: meta.situacao,
            disponibilidade: meta.disponibilidade,
            // O catálogo desta página nunca responde com o valor de hoje no lugar do prazo.
            semHistoricoNoPrazo: false,
            semHistorico:
              meta.disponibilidade === 'disponivel' && meta.valorAtual === null && SEM_HISTORICO.has(meta.indicadorId),
          })),
        }),
        sistema: secao(sistema),
      },
    }
  })
}
