import { and, desc, eq, notLike, sql } from 'drizzle-orm'
import {
  esquemaFiltroRegistro, esquemaPeriodoAutomacoes, textoMotivoExecucao, textoSituacaoExecucao,
  type PeriodoAutomacoes, type RegistroAutomacoesDto, type SituacaoDestinatarioRegistro,
} from '../../lib/registro-automacoes.ts'
import { formatarDiaLocalIso } from '../../lib/automacoes.ts'
import { obterPacote } from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarMensagensDoRegistroNoBanco } from '../comunicacao/index.ts'
import { criarTradutorDoEspaco, lerConfiguracaoEspacoNoBanco, listarMeusEspacosComContextoNoBanco, papelAtendeMinimo } from '../nucleo/index.ts'
import { listarNomesPessoasNoBanco } from '../pessoas/index.ts'
import { execucoes, receitas } from './esquema.ts'
import type { ExecutorTransacaoAutomacoes, ResultadoServicoAutomacoes } from './servico.ts'

const proibido = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Você não tem acesso ao registro de automações.' } as const
const periodoInvalido = { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Confira os filtros. Informe um período de até 366 dias.' } as const
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const idValido = (id: string | undefined): id is string => typeof id === 'string' && UUID.test(id)
// O prazo vale mesmo se o agendador ainda não conseguiu materializar o cancelamento.
const vencida = sql<boolean>`${execucoes.situacao} = 'aguardando_aprovacao' and ${execucoes.aguardandoDesde} <= clock_timestamp() - interval '48 hours'`
const momento = sql<Date>`case when ${vencida} then ${execucoes.aguardandoDesde} + interval '48 hours' else coalesce(${execucoes.concluidaEm}, ${execucoes.criadoEm}) end`

async function configuracaoRegistro(tx: TransacaoNodePg, contexto: ContextoSessao, ambiente?: string) {
  const espaco = (await listarMeusEspacosComContextoNoBanco(tx)).find((item) => item.id === contexto.espacoId)
  if (!espaco) return null
  const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
  const t = criarTradutorDoEspaco(espaco)
  const catalogo = (obterPacote(espaco.pacoteId ?? '')?.receitas ?? [])
    .map((item) => ({ chave: item.chave, nome: item.nome(t) }))
  const permiteTeste = ambiente === 'teste' || ambiente === 'desenvolvimento'
  if (permiteTeste) catalogo.push({ chave: 'teste.evento_prepara_mensagem', nome: 'Teste de preparação de mensagem' })
  return { fuso, catalogo, permiteTeste }
}

function filtroPeriodo(espacoId: string, periodo: PeriodoAutomacoes, fuso: string, permiteTeste: boolean) {
  return and(
    eq(execucoes.espacoId, espacoId), eq(receitas.espacoId, espacoId),
    permiteTeste ? undefined : notLike(receitas.chave, 'teste.%'),
    sql`${momento} >= (${periodo.inicio}::date::timestamp at time zone ${fuso})`,
    sql`${momento} < ((${periodo.fim}::date + 1)::timestamp at time zone ${fuso})`,
  )
}

export async function listarRegistroNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  entrada: unknown,
  opcoes: { ambiente?: string; agora?: Date } = {},
): Promise<ResultadoServicoAutomacoes<RegistroAutomacoesDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  const validacao = esquemaFiltroRegistro.safeParse(entrada)
  if (!validacao.success) return periodoInvalido
  const config = await configuracaoRegistro(tx, contexto, opcoes.ambiente)
  if (!config) return proibido
  const filtro = validacao.data
  const fimPadrao = formatarDiaLocalIso(opcoes.agora ?? new Date(), config.fuso)
  const inicioPadrao = new Date(Date.parse(fimPadrao) - 29 * 86_400_000).toISOString().slice(0, 10)
  const periodo = { inicio: filtro.inicio ?? inicioPadrao, fim: filtro.fim ?? fimPadrao }
  const linhas = await tx.select({
    id: execucoes.id, chave: receitas.chave,
    situacao: sql<string>`case when ${vencida} then 'cancelada' else ${execucoes.situacao} end`,
    resultado: sql<Record<string, string>>`case when ${vencida} then '{"motivo":"SEM_APROVACAO"}'::jsonb else ${execucoes.resultado} end`, data: momento,
  }).from(execucoes).innerJoin(receitas, and(eq(receitas.id, execucoes.receitaId), eq(receitas.espacoId, execucoes.espacoId)))
    .where(and(filtroPeriodo(contexto.espacoId, periodo, config.fuso, config.permiteTeste),
      filtro.receita ? eq(receitas.chave, filtro.receita) : undefined))
    .orderBy(desc(momento), desc(execucoes.id)).limit(filtro.limite + 1).offset(filtro.pagina * filtro.limite)
  const pagina = linhas.slice(0, filtro.limite)
  const mensagens = new Map((await listarMensagensDoRegistroNoBanco(tx, contexto.espacoId,
    pagina.map((linha) => linha.resultado.mensagemId).filter(idValido))).map((item) => [item.id, item]))
  const pessoaDaLinha = (resultado: Record<string, string>) => resultado.mensagemId
    ? mensagens.get(resultado.mensagemId)?.pessoaId
    : resultado.destinatarioId ?? resultado.pessoaId
  const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId,
    pagina.map((linha) => pessoaDaLinha(linha.resultado)).filter(idValido))
  return { ok: true, dados: {
    fuso: config.fuso, periodo, receitas: config.catalogo, pagina: filtro.pagina,
    proximaPagina: filtro.pagina < 10_000 && linhas.length > filtro.limite ? filtro.pagina + 1 : null,
    execucoes: pagina.map((linha) => {
      const pessoaId = pessoaDaLinha(linha.resultado)
      const mensagem = mensagens.get(linha.resultado.mensagemId ?? '')
      let resultado = textoSituacaoExecucao(linha.situacao)
      if (linha.situacao === 'executada' && mensagem) {
        resultado = mensagem.situacao === 'preparada' ? 'Mensagem preparada' :
          mensagem.situacao === 'descartada' ? 'Mensagem descartada' :
            mensagem.situacao === 'enviada' && mensagem.canal === 'whatsapp_assistido'
              ? 'Mensagem enviada, conforme confirmação do dono' : 'Resultado da mensagem não disponível'
      }
      if (linha.resultado.motivo) resultado += `. ${textoMotivoExecucao(linha.resultado.motivo)}`
      const nome = pessoaId ? nomes.get(pessoaId) ?? null : null
      const temReferencia = Boolean(linha.resultado.mensagemId || linha.resultado.destinatarioId || linha.resultado.pessoaId)
      const dadosRemovidos = linha.resultado.motivo === 'DADOS_REMOVIDOS' ||
        (linha.situacao === 'executada' && Object.keys(linha.resultado).length === 0) ||
        (temReferencia && nome === null)
      const situacaoDestinatario: SituacaoDestinatarioRegistro = dadosRemovidos ? 'dados_removidos' : nome ? 'informado' : 'nao_informado'
      return {
        id: linha.id, receita: config.catalogo.find((item) => item.chave === linha.chave)?.nome ?? 'Receita não disponível',
        destinatario: dadosRemovidos ? null : nome, situacaoDestinatario,
        data: new Date(linha.data).toISOString(), resultado,
      }
    }),
  } }
}

export async function resumoDoPeriodoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  periodo: PeriodoAutomacoes,
  opcoes: { ambiente?: string } = {},
) {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  const validacao = esquemaPeriodoAutomacoes.safeParse(periodo)
  if (!validacao.success) return periodoInvalido
  const config = await configuracaoRegistro(tx, contexto, opcoes.ambiente)
  if (!config) return proibido
  const contagens = await tx.select({ tipo: receitas.chave, realizadas: sql<number>`count(*)::integer` })
    .from(execucoes).innerJoin(receitas, and(eq(receitas.id, execucoes.receitaId), eq(receitas.espacoId, execucoes.espacoId)))
    .where(and(filtroPeriodo(contexto.espacoId, validacao.data, config.fuso, config.permiteTeste), eq(execucoes.situacao, 'executada')))
    .groupBy(receitas.chave).orderBy(receitas.chave)
  return { ok: true, dados: {
    periodo: validacao.data, fuso: config.fuso,
    realizadas: contagens.reduce((total, item) => total + item.realizadas, 0),
    porTipo: contagens.map((item) => ({ ...item, nome: config.catalogo.find((receita) => receita.chave === item.tipo)?.nome ?? 'Receita não disponível' })),
  } } as const
}

// A porta pública recebe o executor de transação de usuário, como os demais serviços de leitura.
export function resumoDoPeriodo(
  executarTransacao: ExecutorTransacaoAutomacoes,
  contexto: ContextoSessao,
  periodo: PeriodoAutomacoes,
  opcoes: { ambiente?: string } = {},
) {
  return executarTransacao(contexto, (tx) => resumoDoPeriodoNoBanco(tx, contexto, periodo, opcoes))
}
