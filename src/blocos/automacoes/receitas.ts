import { and, eq, inArray, notExists, sql, type SQL } from 'drizzle-orm'
import { esquemaParametrosReceita, parametrosAtuaisReceita, type CampoParametroReceita } from '../../lib/receitas.ts'
import type { PreviaReceita } from '../../lib/aprovacoes.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  lerConfiguracaoEspacoNoBanco,
  listarEventosPorTiposNoBanco,
  obterEventoNoBanco,
  sanitizarCodigoErroTarefa,
  tarefas,
  type Evento,
  type ExecutorTarefa,
  type RotinaAgendada,
} from '../nucleo/index.ts'
import { formatarDiaLocalIso } from '../../lib/automacoes.ts'
import { conferirMudancaEnvioNoBanco, retomarEnvioRecusado } from '../comunicacao/index.ts'
import { execucoes, receitas, type ModoReceita, type Receita, type SituacaoExecucao } from './esquema.ts'

// Motor de receitas (AUT.2): o despachante transforma acontecimento em execução, e cada execução roda como
// tarefa própria da fila da FUN.8. Desenho e limites em docs/decisoes/2026-12-24-motor-de-receitas.md.

export const TIPO_TAREFA_DESPACHAR_RECEITAS = 'automacoes.despachar_receitas'
export const TIPO_TAREFA_EXECUTAR_RECEITA = 'automacoes.executar_receita'
export const LIMITE_EXECUCOES_POR_DESPACHO = 50
export const TIPO_TAREFA_EXPIRAR_APROVACAO = 'automacoes.expirar_aprovacao'

export interface ContextoReceita {
  tx: TransacaoNodePg
  espacoId: string
  fuso: string
  agora: Date
  parametros: Record<string, unknown>
}

export interface ContextoExecucaoReceita extends ContextoReceita {
  execucaoId: string
  sistema?: boolean
  previaAprovada?: PreviaDefinicaoReceita
  gatilhoId: string
  // Vazio quando o gatilho é horário; nesse caso o alvo é o gatilhoId.
  evento: Evento | null
}

export interface PreviaDefinicaoReceita extends PreviaReceita {
  destinatarioId: string
  // Somente para a revisão. Não sai na API nem é persistido.
  destino: string
}

export interface DefinicaoReceita {
  chave: string
  blocosNecessarios?: readonly BlocoId[]
  camposParametros?: readonly CampoParametroReceita[]
  gatilho:
    | { tipo: 'evento'; eventos: readonly string[] }
    // Uma execução por alvo e por dia, a partir da hora informada no fuso do espaço.
    | { tipo: 'horario'; hora: number; alvos: (ctx: ContextoReceita) => Promise<string[]> }
  // Avaliada na hora de agir. Devolve null para seguir, ou o código do motivo para ignorar.
  condicao?: (ctx: ContextoExecucaoReceita) => Promise<string | null> | string | null
  // Espera até a hora cheia informada, tantos dias depois do acontecimento, no fuso do espaço.
  espera?: { dias: number; hora: number }
  // Somente leitura. Usa os mesmos dados da ação, sem preparar nem persistir a mensagem.
  previa?: (ctx: ContextoExecucaoReceita) => Promise<PreviaDefinicaoReceita>
  // Só grava no banco, pela porta de outro bloco. Saída para fora é outra tarefa, com chave própria.
  // O retorno guarda apenas IDs e códigos.
  acao: (ctx: ContextoExecucaoReceita) => Promise<Record<string, string>>
}

export function validarParametros(definicao: DefinicaoReceita, parametros: Record<string, unknown>): Record<string, unknown> {
  if (!definicao.camposParametros) return parametros
  const validacao = esquemaParametrosReceita(definicao.camposParametros).safeParse(parametrosAtuaisReceita(definicao.camposParametros, parametros))
  if (!validacao.success) throw new ErroTarefaCodigo('PARAMETROS_RECEITA_INVALIDOS')
  return validacao.data
}

const PADRAO_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PADRAO_CODIGO = /^[A-Z][A-Z0-9_]{0,119}$/
const PADRAO_CHAVE_RESULTADO = /^[a-zA-Z][a-zA-Z0-9]{0,59}$/

function conferirResultado(resultado: Record<string, string>): Record<string, string> {
  for (const [chave, valor] of Object.entries(resultado)) {
    if (
      !PADRAO_CHAVE_RESULTADO.test(chave) ||
      typeof valor !== 'string' ||
      !(PADRAO_UUID.test(valor) || PADRAO_CODIGO.test(valor))
    ) {
      throw new ErroTarefaCodigo('RESULTADO_INVALIDO')
    }
  }
  return resultado
}

function calcularExecutarEm(base: SQL, espera: DefinicaoReceita['espera'], fuso: string): SQL {
  if (!espera) return base
  return sql`((((${base}) at time zone ${fuso})::date + ${espera.dias}::integer + make_time(${espera.hora}::integer, 0, 0)) at time zone ${fuso})`
}

interface GatilhoEncontrado {
  tipo: string
  id: string
  chave: string
  ocorridoEm: string
}

async function buscarEventosNovos(
  ctx: ContextoReceita,
  receita: Receita,
  tipos: readonly string[],
  limite: number,
): Promise<GatilhoEncontrado[]> {
  const { tx, espacoId } = ctx
  // ocorrido_em é gravado antes do commit: um evento pode aparecer depois de o cursor passar por ele.
  // Por isso a leitura volta 24 horas e descarta o que já tem execução.
  const { eventos: novos } = await listarEventosPorTiposNoBanco(tx, espacoId, tipos, {
    limite,
    filtro: (evento) => and(
      sql`${evento.ocorridoEm} >= (
        select greatest(r.ligada_em, r.cursor_em - interval '24 hours')
        from public.receitas r
        where r.espaco_id = ${espacoId}::uuid and r.id = ${receita.id}::uuid
      )`,
      // Evento anonimizado a pedido do titular não dispara nada.
      sql`${evento.alvoTipo} <> 'pedido_titular'`,
      notExists(
        tx.select({ um: sql`1` }).from(execucoes).where(and(
          eq(execucoes.espacoId, espacoId),
          eq(execucoes.receitaId, receita.id),
          sql`${execucoes.chaveIdempotencia} = 'evento:' || ${evento.id}::text`,
        )),
      ),
    ),
  })
  const ultimo = novos.at(-1)
  if (ultimo) {
    // O cursor vem dos eventos lidos, nunca do relógio do Worker, e não anda para trás.
    await tx.update(receitas)
      .set({ cursorEm: sql`greatest(${receitas.cursorEm}, ${ultimo.ocorridoEm}::timestamptz)` })
      .where(and(eq(receitas.espacoId, espacoId), eq(receitas.id, receita.id)))
  }
  return novos.map((evento) => ({
    tipo: evento.tipo,
    id: evento.id,
    chave: `evento:${evento.id}`,
    ocorridoEm: evento.ocorridoEm,
  }))
}

async function buscarAlvosDoHorario(
  ctx: ContextoReceita,
  receita: Receita,
  gatilho: Extract<DefinicaoReceita['gatilho'], { tipo: 'horario' }>,
  limite: number,
): Promise<GatilhoEncontrado[]> {
  const { tx, espacoId, fuso, agora } = ctx
  const { rows } = (await tx.execute(sql`
    select h.dia::text as dia,
      to_char(h.momento at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as momento
    from (
      select d.dia, (d.dia + make_time(${gatilho.hora}::integer, 0, 0)) at time zone ${fuso} as momento
      from (select (${agora.toISOString()}::timestamptz at time zone ${fuso})::date as dia) d
    ) h
    join public.receitas r on r.espaco_id = ${espacoId}::uuid and r.id = ${receita.id}::uuid
    where h.momento <= ${agora.toISOString()}::timestamptz and h.momento >= r.ligada_em
  `)) as unknown as { rows: Array<{ dia: string; momento: string }> }
  const hoje = rows[0]
  if (!hoje) return []

  const encontrados = [...new Set(await gatilho.alvos(ctx))].map((id) => ({
    tipo: 'horario',
    id,
    chave: `horario:${hoje.dia}:${id}`,
    ocorridoEm: hoje.momento,
  }))
  if (encontrados.length === 0) return []
  const existentes = await tx.select({ chave: execucoes.chaveIdempotencia }).from(execucoes).where(and(
    eq(execucoes.espacoId, espacoId),
    eq(execucoes.receitaId, receita.id),
    inArray(execucoes.chaveIdempotencia, encontrados.map((item) => item.chave)),
  ))
  const jaCriadas = new Set(existentes.map((item) => item.chave))
  return encontrados.filter((item) => !jaCriadas.has(item.chave)).slice(0, limite)
}

async function despacharReceita(
  ctx: ContextoReceita,
  receita: Receita,
  definicao: DefinicaoReceita,
  limite: number,
): Promise<number> {
  const { tx, espacoId, fuso, agora } = ctx
  const gatilhos = definicao.gatilho.tipo === 'evento'
    ? await buscarEventosNovos(ctx, receita, definicao.gatilho.eventos, limite)
    : await buscarAlvosDoHorario(ctx, receita, definicao.gatilho, limite)
  if (gatilhos.length === 0) return 0

  const novas = await tx.insert(execucoes).values(gatilhos.map((gatilho) => ({
    espacoId,
    receitaId: receita.id,
    gatilhoTipo: gatilho.tipo,
    gatilhoId: gatilho.id,
    chaveIdempotencia: gatilho.chave,
    executarEm: calcularExecutarEm(sql`${gatilho.ocorridoEm}::timestamptz`, definicao.espera, fuso),
    criadoEm: sql`clock_timestamp()`,
  }))).onConflictDoNothing({
    target: [execucoes.espacoId, execucoes.receitaId, execucoes.chaveIdempotencia],
  }).returning({ id: execucoes.id, executarEm: execucoes.executarEm })

  // Execução e tarefa nascem na mesma transação: uma queda não deixa execução sem quem a rode.
  for (const nova of novas) {
    await enfileirarTarefaNoBanco(tx, espacoId, {
      tipo: TIPO_TAREFA_EXECUTAR_RECEITA,
      chaveIdempotencia: `${TIPO_TAREFA_EXECUTAR_RECEITA}:${nova.id}`,
      // tarefas é legível pela equipe: só o ID da execução, que ela não lê.
      dados: { execucaoId: nova.id },
      // A fila atende primeiro o mais antigo: um evento passado não pode furar a vez dos outros espaços.
      proximaTentativaEm: nova.executarEm > agora ? nova.executarEm : agora,
    }, agora)
  }
  return novas.length
}

// A falha de uma receita vira uma tarefa só dela, com a chave dela. É essa tarefa que tenta de novo e que
// leva o erro ao registro das rotinas (AUT.1). Enquanto houver uma aberta, a falha de cada hora não cria outra.
async function enfileirarRepeticaoDaReceita(ctx: ContextoReceita, chave: string, erro: unknown): Promise<void> {
  const { tx, espacoId, agora } = ctx
  const [aberta] = await tx.select({ id: tarefas.id }).from(tarefas).where(and(
    eq(tarefas.espacoId, espacoId),
    eq(tarefas.tipo, TIPO_TAREFA_DESPACHAR_RECEITAS),
    inArray(tarefas.situacao, ['pendente', 'rodando', 'falhou']),
    sql`${tarefas.dados} ->> 'receita' = ${chave}`,
  )).limit(1)
  if (aberta) return
  await enfileirarTarefaNoBanco(tx, espacoId, {
    tipo: TIPO_TAREFA_DESPACHAR_RECEITAS,
    chaveIdempotencia: `${TIPO_TAREFA_DESPACHAR_RECEITAS}:${chave}:${agora.toISOString()}`,
    dados: { receita: chave, motivo: sanitizarCodigoErroTarefa(erro) },
  }, agora)
}

async function expirarPendentesNoBanco(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<void> {
  // Também recupera pendências antigas sem tarefa de vencimento. Não adquire trava de receita depois daqui.
  await tx.execute(sql`update public.execucoes set situacao = 'cancelada', resultado = '{"motivo":"SEM_APROVACAO"}'::jsonb,
    concluida_em = aguardando_desde + interval '48 hours'
    where espaco_id = ${espacoId}::uuid and id in (
      select id from public.execucoes where espaco_id = ${espacoId}::uuid and situacao = 'aguardando_aprovacao'
        and aguardando_desde <= ${agora.toISOString()}::timestamptz - interval '48 hours'
      order by aguardando_desde, id limit 50 for update skip locked
    ) and situacao = 'aguardando_aprovacao'`)
}

export async function despacharReceitasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  definicoes: readonly DefinicaoReceita[],
  agora: Date,
  // Na repetição de uma receita só, o erro sobe para a tarefa dela falhar e ser tentada de novo.
  repeticao = false,
): Promise<{ criadas: number }> {
  if (definicoes.length === 0) { await expirarPendentesNoBanco(tx, espacoId, agora); return { criadas: 0 } }
  // A trava faz um segundo despachante esperar o primeiro; a UNIQUE continua sendo a garantia final.
  const ligadas = await tx.select().from(receitas).where(and(
    eq(receitas.espacoId, espacoId),
    eq(receitas.ligada, true),
    inArray(receitas.chave, definicoes.map((definicao) => definicao.chave)),
  )).orderBy(receitas.chave).for('update')
  if (ligadas.length === 0) { await expirarPendentesNoBanco(tx, espacoId, agora); return { criadas: 0 } }

  const { fuso, blocosLigados } = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  // O começo muda a cada hora para uma receita movimentada não deixar as outras sem vez.
  const inicio = Math.floor(agora.getTime() / 3_600_000) % ligadas.length
  let criadas = 0

  for (const receita of [...ligadas.slice(inicio), ...ligadas.slice(0, inicio)]) {
    const restante = LIMITE_EXECUCOES_POR_DESPACHO - criadas
    if (restante <= 0) break
    const definicao = definicoes.find((item) => item.chave === receita.chave)!
    if (definicao.blocosNecessarios?.some((bloco) => !blocosLigados.includes(bloco))) continue
    const ctx: ContextoReceita = { tx, espacoId, fuso, agora, parametros: receita.parametros }
    // Cada receita no seu savepoint: o erro de uma, inclusive de SQL, não desfaz nem impede as outras.
    await tx.execute(sql`savepoint despacho_receita`)
    try {
      ctx.parametros = validarParametros(definicao, receita.parametros)
      criadas += await despacharReceita(ctx, receita, definicao, restante)
      await tx.execute(sql`release savepoint despacho_receita`)
    } catch (erro) {
      await tx.execute(sql`rollback to savepoint despacho_receita`)
      await tx.execute(sql`release savepoint despacho_receita`)
      if (repeticao) throw erro
      await enfileirarRepeticaoDaReceita(ctx, receita.chave, erro)
    }
  }
  await expirarPendentesNoBanco(tx, espacoId, agora)
  return { criadas }
}

export async function executarReceitaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  execucaoId: string,
  definicoes: readonly DefinicaoReceita[],
  agora: Date,
): Promise<void> {
  // Mesma ordem de travas da decisão e do desligamento, para não formar ciclo.
  const [referencia] = await tx.select({ receitaId: execucoes.receitaId }).from(execucoes)
    .where(and(eq(execucoes.espacoId, espacoId), eq(execucoes.id, execucaoId)))
  if (!referencia) return
  const [receita] = await tx.select().from(receitas)
    .where(and(eq(receitas.espacoId, espacoId), eq(receitas.id, referencia.receitaId))).for('update')
  const daExecucao = and(eq(execucoes.espacoId, espacoId), eq(execucoes.id, execucaoId))
  const [execucao] = await tx.select().from(execucoes).where(daExecucao).for('update')
  // Apagada a pedido do titular, ou já concluída por outra tentativa.
  if (!execucao || execucao.situacao !== 'agendada') return

  const concluir = async (situacao: SituacaoExecucao, resultado: Record<string, string>) => {
    await tx.update(execucoes).set({
      situacao,
      resultado: conferirResultado(resultado),
      concluidaEm: situacao === 'aguardando_aprovacao' ? null : agora,
      ...(situacao === 'aguardando_aprovacao' ? {
        aguardandoDesde: execucao.aguardandoDesde ?? agora, aprovacaoId: null, previaAprovada: null,
      } : {}),
    }).where(daExecucao)
  }

  // Desligar cancela o que estava agendado, mesmo que a receita seja religada antes da hora.
  if (!receita?.ligada || !receita.ligadaEm || execucao.criadoEm < receita.ligadaEm) {
    return concluir('cancelada', { motivo: 'RECEITA_DESLIGADA' })
  }
  const definicao = definicoes.find((item) => item.chave === receita.chave)
  if (!definicao) throw new ErroTarefaCodigo('RECEITA_DESCONHECIDA')

  let evento: Evento | null = null
  if (execucao.gatilhoTipo !== 'horario') {
    evento = await obterEventoNoBanco(tx, espacoId, execucao.gatilhoId)
    if (!evento || evento.alvoTipo === 'pedido_titular') {
      return concluir('ignorada', { motivo: 'DADOS_REMOVIDOS' })
    }
  }

  const { fuso, blocosLigados } = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  if (definicao.blocosNecessarios?.some((bloco) => !blocosLigados.includes(bloco))) {
    return concluir('ignorada', { motivo: 'BLOCO_DESLIGADO' })
  }
  const ctx: ContextoExecucaoReceita = {
    tx, espacoId, fuso, agora, parametros: validarParametros(definicao, receita.parametros),
    execucaoId, gatilhoId: execucao.gatilhoId, evento, sistema: true,
  }
  const retomada = execucao.resultado.motivo === 'REPROCESSANDO' || Boolean(execucao.resultado.retomarId)
  if (retomada && execucao.aprovacaoId && execucao.aguardandoDesde &&
    execucao.aguardandoDesde.getTime() + 48 * 3_600_000 <= agora.getTime()) {
    return concluir('cancelada', { motivo: 'SEM_APROVACAO' })
  }
  if (retomada && definicao.gatilho.tipo === 'horario' &&
    (!execucao.chaveIdempotencia.startsWith(`horario:${formatarDiaLocalIso(agora, fuso)}:`) ||
      !(await definicao.gatilho.alvos(ctx)).includes(execucao.gatilhoId))) {
    return concluir('ignorada', { motivo: 'NAO_ELEGIVEL' })
  }
  const motivo = (await definicao.condicao?.(ctx)) ?? null
  if (motivo !== null) return concluir('ignorada', { motivo })
  const esperarAprovacao = async (motivo?: string) => {
    const desde = execucao.aguardandoDesde ?? agora
    if (desde.getTime() + 48 * 3_600_000 <= agora.getTime()) {
      return concluir('cancelada', { motivo: 'SEM_APROVACAO' })
    }
    await concluir('aguardando_aprovacao', motivo ? { motivo } : {})
    await enfileirarTarefaNoBanco(tx, espacoId, {
      tipo: TIPO_TAREFA_EXPIRAR_APROVACAO,
      chaveIdempotencia: `${TIPO_TAREFA_EXPIRAR_APROVACAO}:${execucaoId}`,
      dados: { execucaoId }, proximaTentativaEm: new Date(desde.getTime() + 48 * 3_600_000),
    }, agora)
  }
  const mensagemId = execucao.resultado.retomarId
  const pedeAprovacao = receita.modo !== 'automatico' || Boolean(execucao.aguardandoDesde)
  const previa = execucao.aprovacaoId || (mensagemId && pedeAprovacao) ? await definicao.previa?.(ctx) : undefined
  // Contato ou texto diferente da mensagem recusada não sai: a execução volta a ser falha, com o motivo.
  const encerrarRetomada = (motivo: string) =>
    concluir(['CONTATO_ALTERADO', 'TEXTO_ALTERADO'].includes(motivo) ? 'falhou' : 'ignorada', { motivo })
  if (mensagemId) {
    const mudanca = await conferirMudancaEnvioNoBanco(tx, espacoId, mensagemId, { sistema: true, previa })
    if (mudanca) return encerrarRetomada(mudanca)
  }
  if (execucao.aprovacaoId) {
    // Aprovação autoriza somente a prévia vista. Alterações exigem nova decisão, mesmo em automático.
    if (!previa || await revisaoPreviaReceita(definicao, ctx, receita, previa) !== execucao.previaAprovada) {
      return esperarAprovacao('PREVIA_ALTERADA')
    }
    ctx.previaAprovada = previa
  } else if (pedeAprovacao) {
    return esperarAprovacao()
  }
  if (mensagemId) {
    const bloqueio = await retomarEnvioRecusado(tx, espacoId, mensagemId, agora, ctx.previaAprovada)
    if (bloqueio) return encerrarRetomada(bloqueio)
    return concluir('executada', { mensagemId })
  }
  try {
    const resultado = await tx.transaction((subTx) => definicao.acao({ ...ctx, tx: subTx }))
    await concluir('executada', resultado)
  } catch (erro) {
    // A porta de preparação também confere o texto e o destino efetivamente preparados.
    if (ctx.previaAprovada && sanitizarCodigoErroTarefa(erro) === 'PREVIA_ALTERADA') return esperarAprovacao('PREVIA_ALTERADA')
    throw erro
  }
}

export const rotinaDespacharReceitas: RotinaAgendada = {
  nome: TIPO_TAREFA_DESPACHAR_RECEITAS,
  bloco: 'nucleo',
  quando: 'hora',
  criarTarefas: (ctx) => [{
    tipo: TIPO_TAREFA_DESPACHAR_RECEITAS,
    chaveIdempotencia: `${TIPO_TAREFA_DESPACHAR_RECEITAS}:${ctx.dataLocal}T${ctx.horaLocalTexto}`,
  }],
}

export const ROTINAS_AUTOMACOES: ReadonlyArray<RotinaAgendada> = [rotinaDespacharReceitas]

export function criarExecutoresReceitas(
  definicoes: readonly DefinicaoReceita[],
): Readonly<Record<string, ExecutorTarefa>> {
  return {
    [TIPO_TAREFA_DESPACHAR_RECEITAS]: async ({ tx, tarefa, agora }) => {
      const chave = tarefa.dados.receita
      await (typeof chave === 'string'
        ? despacharReceitasNoBanco(tx, tarefa.espacoId, definicoes.filter((item) => item.chave === chave), agora, true)
        : despacharReceitasNoBanco(tx, tarefa.espacoId, definicoes, agora))
    },
    [TIPO_TAREFA_EXPIRAR_APROVACAO]: async ({ tx, tarefa, agora }) => {
      const id = tarefa.dados.execucaoId
      if (typeof id !== 'string' || !PADRAO_UUID.test(id)) throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
      await tx.update(execucoes).set({ situacao: 'cancelada', resultado: { motivo: 'SEM_APROVACAO' }, concluidaEm: sql`${execucoes.aguardandoDesde} + interval '48 hours'` })
        .where(and(eq(execucoes.espacoId, tarefa.espacoId), eq(execucoes.id, id), eq(execucoes.situacao, 'aguardando_aprovacao'),
          sql`${execucoes.aguardandoDesde} <= ${agora.toISOString()}::timestamptz - interval '48 hours'`))
    },
    [TIPO_TAREFA_EXECUTAR_RECEITA]: async ({ tx, tarefa, agora }) => {
      const execucaoId = tarefa.dados.execucaoId
      if (typeof execucaoId !== 'string' || !PADRAO_UUID.test(execucaoId)) {
        throw new ErroTarefaCodigo('DADOS_TAREFA_INVALIDOS')
      }
      await executarReceitaNoBanco(tx, tarefa.espacoId, execucaoId, definicoes, agora)
    },
  }
}

// Liga, desliga ou ajusta uma receita do espaço ativo. A RLS só deixa dono e rahz gravarem.
export async function definirReceitaNoBanco(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  entrada: { chave: string; ligada: boolean; modo: ModoReceita },
): Promise<Receita> {
  const { chave, ligada, modo } = entrada
  const [receita] = await tx.insert(receitas)
    .values({ espacoId: contexto.espacoId, chave, ligada, modo })
    .onConflictDoUpdate({ target: [receitas.espacoId, receitas.chave], set: { ligada, modo } })
    .returning()
  return receita!
}

// A revisão não persiste conteúdo pessoal. Inclui os ajustes, destinatário e texto atuais.
export async function revisaoPreviaReceita(
  definicao: DefinicaoReceita, ctx: ContextoExecucaoReceita, receita: Receita, previa?: PreviaDefinicaoReceita,
): Promise<string> {
  const atual = previa ?? await definicao.previa!(ctx)
  const bytes = new TextEncoder().encode(JSON.stringify({
    destinatario: atual.destinatario, texto: atual.texto, destinatarioId: atual.destinatarioId, destino: atual.destino,
    parametros: ctx.parametros, atualizadaEm: receita.atualizadoEm.toISOString(),
  }))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Resolve o ID da pessoa do evento gatilho de cada execução (somente eventos não anonimizados).
export async function listarPessoasAlvoExecucoesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  execucoesIds: readonly string[],
): Promise<Map<string, string>> {
  const unicos = [...new Set(execucoesIds.filter((id) => PADRAO_UUID.test(id)))]
  const mapa = new Map<string, string>()
  if (unicos.length === 0) return mapa

  const listaIds = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const { rows } = await tx.execute<{ execucao_id: string; pessoa_id: string }>(sql`
    select
      ex.id::text as execucao_id,
      ev.pessoa_id::text as pessoa_id
    from public.execucoes ex
    inner join public.eventos ev
      on ev.espaco_id = ex.espaco_id
     and ev.id = ex.gatilho_id
    where ex.espaco_id = ${espacoId}::uuid
      and ex.id = any(array[${listaIds}])
      and ev.pessoa_id is not null
      and ev.alvo_tipo <> 'pedido_titular'
  `)

  for (const linha of rows) {
    mapa.set(linha.execucao_id, linha.pessoa_id)
  }
  return mapa
}

// Lista os IDs de execuções ligadas a uma pessoa como cliente alvo (usado na exportação LGPD).
export async function listarIdsExecucoesDaPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<string[]> {
  if (!PADRAO_UUID.test(pessoaId)) return []
  const { rows } = await tx.execute<{ id: string }>(sql`
    select ex.id::text as id
    from public.execucoes ex
    where ex.espaco_id = ${espacoId}::uuid
      and ex.resultado ->> 'clienteId' = ${pessoaId}
  `)
  return rows.map((linha) => linha.id)
}
