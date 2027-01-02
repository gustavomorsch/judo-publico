import { descreverFalhaWhatsapp } from '../../lib/whatsapp.ts'
import { and, eq, notLike, sql } from 'drizzle-orm'
import {
  esquemaFiltroRegistro, esquemaPeriodoAutomacoes, textoImpedimento, textoMotivoExecucao, textoSituacaoExecucao,
  type PeriodoAutomacoes, type RegistroAutomacoesDto, type SituacaoDestinatarioRegistro,
} from '../../lib/registro-automacoes.ts'
import { formatarDiaLocalIso } from '../../lib/automacoes.ts'
import { obterPacote } from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { conferirMudancaEnvioNoBanco, listarMensagensDoRegistroNoBanco } from '../comunicacao/index.ts'
import { criarTradutorDoEspaco, lerConfiguracaoEspacoNoBanco, listarMeusEspacosComContextoNoBanco, obterEventoNoBanco, papelAtendeMinimo } from '../nucleo/index.ts'
import { listarNomesPessoasNoBanco } from '../pessoas/index.ts'
import { execucoes, receitas } from './esquema.ts'
import { validarParametros, type DefinicaoReceita } from './receitas.ts'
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

// O cartão usa o mesmo conjunto do filtro. A paginação vem depois da classificação.
export function falhasAbertas(permiteTeste: boolean) {
  return sql`select * from privado.falhas_espaco() where true
    ${permiteTeste ? sql.empty() : sql`and chave not like 'teste.%'`}`
}

interface LinhaRegistro extends Record<string, unknown> {
  id: string
  chave: string
  situacao: string
  resultado: Record<string, string>
  data: string
  origem: string | null
  codigo: string | null
  versao: string | null
  impedimento: string | null
}

function descreverFalha(linha: LinhaRegistro) {
  if (linha.origem === 'envio' && linha.impedimento === 'ENVIO_INCERTO') return 'Falhou. O canal não confirmou o envio.'
  // Com motivo na execução, a falha mais recente é a do motor ao reprocessar, não a resposta do canal.
  if (linha.origem === 'envio' && linha.resultado.motivo) return `Falhou ao reprocessar. ${textoMotivoExecucao(linha.codigo ?? '')}`
  if (linha.origem === 'envio' && !linha.codigo) return 'Falhou. Não foi possível concluir o envio pelo WhatsApp.'
  if (linha.origem === 'envio') {
    if (linha.codigo === 'SEM_CONEXAO') return 'Falhou. Confira a conexão do WhatsApp deste espaço.'
    return `Falhou. ${descreverFalhaWhatsapp(linha.codigo)}`
  }
  const etapa = linha.origem === 'despacho' ? 'Falhou antes de criar a execução' : 'Falhou'
  return `${etapa}. ${textoMotivoExecucao(linha.codigo ?? '')}`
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
  const historico = sql`
    select ${execucoes.id} as id, ${receitas.chave} as chave,
      case when ${vencida} then 'cancelada' else ${execucoes.situacao} end as situacao,
      case when ${vencida} then '{"motivo":"SEM_APROVACAO"}'::jsonb else ${execucoes.resultado} end as resultado,
      ${momento} as data, null::text as origem, null::text as codigo, null::text as versao, null::text as impedimento
    from ${execucoes} join ${receitas} on ${receitas.id} = ${execucoes.receitaId} and ${receitas.espacoId} = ${execucoes.espacoId}
    where ${filtroPeriodo(contexto.espacoId, periodo, config.fuso, config.permiteTeste)}
      and not exists (select 1 from falhas f where f.id = ${execucoes.id})`
  const { rows: linhas } = await tx.execute<LinhaRegistro>(sql`
    with falhas as (${falhasAbertas(config.permiteTeste)}), registro as (
      select id, chave, 'falhou' as situacao, resultado, momento as data, origem, codigo, versao, impedimento
      from falhas where momento >= (${periodo.inicio}::date::timestamp at time zone ${config.fuso})
        and momento < ((${periodo.fim}::date + 1)::timestamp at time zone ${config.fuso})
      ${filtro.falhas ? sql.empty() : sql`union all ${historico}`}
    )
    select * from registro ${filtro.receita ? sql`where chave = ${filtro.receita}` : sql.empty()}
    order by data desc, id desc limit ${filtro.limite + 1} offset ${filtro.pagina * filtro.limite}`)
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
      if (linha.origem) resultado = descreverFalha(linha)
      else if (mensagem?.canal === 'api' && linha.situacao === 'executada') {
        resultado = mensagem.situacao === 'falhou' ? `Envio bloqueado. ${descreverFalhaWhatsapp(mensagem.falhaCodigo)}` :
          mensagem.situacao === 'na_fila' ? 'Mensagem na fila' : mensagem.situacao === 'enviando' ? 'Envio em andamento' :
            mensagem.situacao === 'lida' ? 'Mensagem lida' : mensagem.situacao === 'entregue' ? 'Mensagem entregue' : 'Mensagem enviada'
      }
      if (!linha.origem && linha.resultado.motivo) resultado += `. ${textoMotivoExecucao(linha.resultado.motivo)}`
      if (linha.situacao === 'agendada' && linha.resultado.retomarId) resultado = 'Reprocessamento agendado'
      const nome = pessoaId ? nomes.get(pessoaId) ?? null : null
      const temReferencia = Boolean(linha.resultado.mensagemId || linha.resultado.destinatarioId || linha.resultado.pessoaId)
      const dadosRemovidos = linha.resultado.motivo === 'DADOS_REMOVIDOS' ||
        (linha.situacao === 'executada' && Object.keys(linha.resultado).length === 0) ||
        (temReferencia && nome === null)
      const situacaoDestinatario: SituacaoDestinatarioRegistro = dadosRemovidos ? 'dados_removidos' : nome ? 'informado' : 'nao_informado'
      return {
        ...(linha.versao && !linha.impedimento && !dadosRemovidos ? { versaoFalha: linha.versao } : {}),
        ...(linha.origem && (linha.impedimento || dadosRemovidos)
          ? { impedimento: textoImpedimento(dadosRemovidos ? 'DADOS_REMOVIDOS' : linha.impedimento!) } : {}),
        id: linha.id, receita: config.catalogo.find((item) => item.chave === linha.chave)?.nome ?? 'Receita não disponível',
        destinatario: dadosRemovidos ? null : nome, situacaoDestinatario,
        data: new Date(linha.data).toISOString(), resultado,
      }
    }),
  } }
}

// Recusa no clique o que não vai sair. Se a mudança vier depois, o motor confere de novo e devolve a falha.
async function mudancaNoCliqueNoBanco(
  tx: TransacaoNodePg, contexto: ContextoSessao, alvo: { id: string; versao: string }, definicoes: readonly DefinicaoReceita[],
): Promise<string | null> {
  const { espacoId } = contexto
  const { rows } = await tx.execute<{ mensagem_id: string }>(sql`select mensagem_id from privado.falhas_espaco()
    where id = ${alvo.id}::uuid and versao = ${alvo.versao} and origem = 'envio' and impedimento is null`)
  const mensagemId = rows[0]?.mensagem_id
  if (!mensagemId) return null
  const [linha] = await tx.select({ execucao: execucoes, receita: receitas }).from(execucoes)
    .innerJoin(receitas, and(eq(receitas.espacoId, execucoes.espacoId), eq(receitas.id, execucoes.receitaId)))
    .where(and(eq(execucoes.espacoId, espacoId), eq(execucoes.id, alvo.id)))
  if (!linha) return null
  const { execucao, receita } = linha
  const definicao = definicoes.find((item) => item.chave === receita.chave)
  const pedeAprovacao = Boolean(execucao.aprovacaoId || execucao.aguardandoDesde) || receita.modo !== 'automatico'
  // Sem prévia disponível agora, a conferência do texto fica para o motor.
  const previa = pedeAprovacao && definicao?.previa ? await tx.transaction(async (subTx) => {
    const evento = execucao.gatilhoTipo === 'horario' ? null : await obterEventoNoBanco(subTx, espacoId, execucao.gatilhoId)
    const { fuso } = await lerConfiguracaoEspacoNoBanco(subTx, espacoId)
    return definicao.previa!({ tx: subTx, espacoId, fuso, agora: new Date(), parametros: validarParametros(definicao, receita.parametros),
      execucaoId: execucao.id, gatilhoId: execucao.gatilhoId, evento })
  }).catch(() => undefined) : undefined
  return conferirMudancaEnvioNoBanco(tx, espacoId, mensagemId, { sistema: false, previa })
}

export async function reprocessarFalhaNoBanco(
  tx: TransacaoNodePg, contexto: ContextoSessao, alvo: { id: string; versao: string }, definicoes: readonly DefinicaoReceita[],
): Promise<string> {
  const mudanca = await mudancaNoCliqueNoBanco(tx, contexto, alvo, definicoes)
  if (mudanca) return mudanca
  const { rows } = await tx.execute<{ resposta: string }>(
    sql`select privado.reprocessar_automacao(${alvo.id}::uuid, ${alvo.versao}) as resposta`)
  return rows[0]?.resposta ?? 'INDISPONIVEL'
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
