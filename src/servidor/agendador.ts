import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import {
  enfileirarTarefaNoBanco,
  ErroTarefaCodigo,
  sanitizarCodigoErroTarefa,
  tarefas,
  type AcaoAposCommit,
  type ContextoMomentoLocal,
  type DefinicaoTarefaNova,
  type ExecutorTarefa,
  type RotinaAgendada,
  type Tarefa,
} from '../blocos/nucleo/index.ts'
import { criarExecutoresReceitas } from '../blocos/automacoes/index.ts'
import { criarExecutoresEnvioApi } from '../blocos/comunicacao/index.ts'
import { criarExecutoresResumoSemana } from '../blocos/gestao/index.ts'
import { abrirEnvioWhatsappNoBanco, criarExecutoresWhatsapp } from '../blocos/integracoes/index.ts'
import { receitasDoAmbiente } from '../receitas/index.ts'
import { EXECUTORES_PRODUCAO, ROTINAS_PRODUCAO } from '../rotinas/index.ts'
import { comBanco, type AmbienteBanco, type FabricaClienteBanco } from './banco.ts'
import type { Bindings } from './bindings.ts'
import { criarCanalEmailResumoSemana } from './canal-resumo-semana.ts'
import type { FetchEmail } from './email.ts'
import {
  executarMonitoramentoConsumoNoBanco,
  type ResumoMonitoramentoConsumo,
} from './monitoramento-consumo.ts'
import { executarResumoFalhasRotinasNoBanco } from './resumo-falhas-rotinas.ts'
import type { ResumoEnvioFalhasRotinasDto } from '../lib/automacoes.ts'
import type { ContextoErroWorker } from './sentry-worker.ts'
import {
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  type BancoTransacionavel,
  type ExecutorSql,
  type TransacaoNodePg,
} from './transacao.ts'
import { EXECUTORES_WEBHOOKS_PADRAO } from './webhooks.ts'

const EXECUTORES_PADRAO: Readonly<Record<string, ExecutorTarefa>> = {
  ...EXECUTORES_PRODUCAO,
  ...EXECUTORES_WEBHOOKS_PADRAO,
}

export const CRON_HORARIO = '0 10-23,0-1 * * *'
export const CRON_DIARIO = '0 9 * * *'
export const LIMITE_TAREFAS_POR_RODADA = 50
export const HORA_INICIO_JANELA = 7
export const HORA_FIM_JANELA = 22
export const EXPIRACAO_RODANDO_MINUTOS = 15
export const MAX_TENTATIVAS_TAREFA = 4

export const ATRASOS_NOVA_TENTATIVA_MS = [
  5 * 60 * 1000,
  30 * 60 * 1000,
  2 * 60 * 60 * 1000,
] as const

export type GatilhoAgendador = 'hora' | 'diaria'

export interface ResumoRodadaAgendador {
  gatilho: GatilhoAgendador
  espacosAvaliados: number
  espacosComErro: number
  tarefasCriadas: number
  tarefasProcessadas: number
  feitas: number
  falharam: number
  desistiram: number
  avisosLimpos: number
  monitoramentoConsumo?: ResumoMonitoramentoConsumo
  resumoFalhasRotinas?: ResumoEnvioFalhasRotinasDto
}

export interface ResultadoProcessarTarefaAgora {
  processada: boolean
  situacao?: 'feita' | 'falhou' | 'desistiu'
}

export type ReportarErroAgendador = (erro: unknown, contexto: ContextoErroWorker) => void

export interface OpcoesRodadaAgendador {
  gatilho: GatilhoAgendador
  agora?: Date
  // Relógio vivo da saída: o instante do cron não acompanha uma rodada demorada.
  agoraEnvio?: () => Date
  limite?: number
  expiracaoRodandoMinutos?: number
  rotinas?: ReadonlyArray<RotinaAgendada>
  executores?: Readonly<Record<string, ExecutorTarefa>>
  env?: Bindings
  fetchCloudflare?: FetchEmail
  fetchEmail?: FetchEmail
  reportarErro?: ReportarErroAgendador
}

const formatadoresPorFuso = new Map<string, Intl.DateTimeFormat>()

function obterFormatadorFuso(fuso: string): Intl.DateTimeFormat {
  const existente = formatadoresPorFuso.get(fuso)
  if (existente) return existente

  let criado: Intl.DateTimeFormat
  try {
    criado = new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
  } catch {
    throw new ErroTarefaCodigo('FUSO_INVALIDO')
  }
  formatadoresPorFuso.set(fuso, criado)
  return criado
}

export function resolverMomentoLocal(
  espacoId: string,
  fuso: string,
  agora: Date,
): ContextoMomentoLocal {
  const formatador = obterFormatadorFuso(fuso)
  const partes = formatador.formatToParts(agora)
  const mapa = new Map(partes.map((p) => [p.type, p.value]))

  const ano = mapa.get('year') ?? ''
  const mes = mapa.get('month') ?? ''
  const dia = mapa.get('day') ?? ''
  const horaBruta = mapa.get('hour') ?? ''
  const diaSemanaLocal = mapa.get('weekday') ?? ''

  const horaNum = Number(horaBruta)
  const diaNum = Number(dia)
  if (!ano || !mes || !dia || Number.isNaN(horaNum) || Number.isNaN(diaNum)) {
    throw new ErroTarefaCodigo('FUSO_INVALIDO')
  }

  // Alguns motores retornam "24" em edge cases; normalizar para 00..23 garante consistência.
  const horaLocal = horaNum === 24 ? 0 : horaNum
  const horaLocalTexto = String(horaLocal).padStart(2, '0')

  return {
    espacoId,
    fuso,
    agora,
    dataLocal: `${ano}-${mes}-${dia}`,
    horaLocal,
    horaLocalTexto,
    diaSemanaLocal,
    diaMesLocal: diaNum,
  }
}

export function estaNaJanelaHoraria(horaLocal: number): boolean {
  return horaLocal >= HORA_INICIO_JANELA && horaLocal <= HORA_FIM_JANELA
}

export function rotinaDeveRodarNoMomento(
  rotina: RotinaAgendada,
  gatilho: GatilhoAgendador,
  momento: ContextoMomentoLocal,
): boolean {
  if (gatilho === 'hora') {
    return rotina.quando === 'hora' && estaNaJanelaHoraria(momento.horaLocal)
  }
  if (rotina.quando === 'diaria') return true
  if (rotina.quando === 'segunda') return momento.diaSemanaLocal === 'Mon'
  if (rotina.quando === 'dia1') return momento.diaMesLocal === 1
  return false
}

export function calcularResultadoFalha(tentativasAtuais: number, agora: Date): {
  situacao: 'falhou' | 'desistiu'
  tentativas: number
  proximaTentativaEm: Date
  concluidaEm: Date | null
} {
  const novasTentativas = tentativasAtuais + 1
  if (novasTentativas >= MAX_TENTATIVAS_TAREFA) {
    return {
      situacao: 'desistiu',
      tentativas: novasTentativas,
      proximaTentativaEm: agora,
      concluidaEm: agora,
    }
  }
  const atrasoMs = ATRASOS_NOVA_TENTATIVA_MS[novasTentativas - 1] ?? ATRASOS_NOVA_TENTATIVA_MS[ATRASOS_NOVA_TAREFA_INDEX]
  return {
    situacao: 'falhou',
    tentativas: novasTentativas,
    proximaTentativaEm: new Date(agora.getTime() + atrasoMs),
    concluidaEm: null,
  }
}

const ATRASOS_NOVA_TAREFA_INDEX = ATRASOS_NOVA_TENTATIVA_MS.length - 1

function registrarErroAgendador(
  codigo: string,
  contexto: { espacoId?: string; tarefaId?: string; tipo?: string },
): void {
  const registro: Record<string, string> = { rota: 'agendador', codigo }
  if (contexto.espacoId) registro.espacoId = contexto.espacoId
  if (contexto.tarefaId) registro.tarefaId = contexto.tarefaId
  if (contexto.tipo) registro.tipo = contexto.tipo
  console.error(JSON.stringify(registro))
}

const CODIGOS_ERRO_ESPERADOS_AGENDADOR = new Set(['FUSO_INVALIDO'])

async function marcarTarefaFeita(tx: TransacaoNodePg, tarefa: Tarefa, agora: Date): Promise<void> {
  await tx
    .update(tarefas)
    .set({
      situacao: 'feita',
      iniciadaEm: null,
      ultimoErro: null,
      concluidaEm: agora,
    })
    .where(and(eq(tarefas.espacoId, tarefa.espacoId), eq(tarefas.id, tarefa.id), eq(tarefas.situacao, 'rodando')))
}

async function gravarFalhaTarefa(
  tx: TransacaoNodePg,
  tarefa: Tarefa,
  erro: unknown,
  agora: Date,
  reportarErro?: ReportarErroAgendador,
  gatilho?: GatilhoAgendador,
): Promise<'falhou' | 'desistiu'> {
  const codigoErro = sanitizarCodigoErroTarefa(erro)
  const falha = calcularResultadoFalha(tarefa.tentativas, agora)

  await tx
    .update(tarefas)
    .set({
      situacao: falha.situacao,
      tentativas: falha.tentativas,
      proximaTentativaEm: falha.proximaTentativaEm,
      iniciadaEm: null,
      ultimoErro: codigoErro,
      concluidaEm: falha.concluidaEm,
    })
    .where(and(eq(tarefas.espacoId, tarefa.espacoId), eq(tarefas.id, tarefa.id)))

  registrarErroAgendador(codigoErro, {
    espacoId: tarefa.espacoId,
    tarefaId: tarefa.id,
    tipo: tarefa.tipo,
  })

  // Reporta falhas inesperadas na 1a ocorrência ou na desistência definitiva, sem inundar retentativas intermediárias.
  const ehInesperada = !(erro instanceof ErroTarefaCodigo) || codigoErro === 'EXECUTOR_NAO_ENCONTRADO'
  if (
    reportarErro &&
    !CODIGOS_ERRO_ESPERADOS_AGENDADOR.has(codigoErro) &&
    (falha.situacao === 'desistiu' || (ehInesperada && falha.tentativas === 1))
  ) {
    reportarErro(erro, {
      origem: 'agendador',
      codigo: codigoErro,
      espacoId: tarefa.espacoId,
      tarefaId: tarefa.id,
      tipoTarefa: tarefa.tipo,
      gatilho,
    })
  }

  return falha.situacao
}

interface TarefaAguardandoChamada {
  tarefa: Tarefa
  chamar: AcaoAposCommit
}

// Fora de qualquer transação aberta. ErroTarefaCodigo quer dizer que a chamada pode ser repetida e segue as novas
// tentativas da FUN.8 (GES.6). Qualquer outra falha deixa a tarefa rodando: a recuperação a devolve ao executor, que
// já encontra a tentativa gravada.
async function concluirAposChamada<Tx extends ExecutorSql>(
  db: BancoTransacionavel<Tx>,
  { tarefa, chamar }: TarefaAguardandoChamada,
  agora: Date,
  reportarErro?: ReportarErroAgendador,
  gatilho?: GatilhoAgendador,
): Promise<'feita' | 'falhou' | 'desistiu'> {
  let gravarResultado: Awaited<ReturnType<AcaoAposCommit>>
  try {
    gravarResultado = await chamar()
  } catch (erro) {
    if (!(erro instanceof ErroTarefaCodigo)) throw erro
    return comTransacaoSistemaNoBanco(db, tarefa.espacoId, (tx) =>
      gravarFalhaTarefa(tx as unknown as TransacaoNodePg, tarefa, erro, agora, reportarErro, gatilho),
    )
  }
  await comTransacaoSistemaNoBanco(db, tarefa.espacoId, async (tx) => {
    const txPg = tx as unknown as TransacaoNodePg
    await gravarResultado(txPg)
    await marcarTarefaFeita(txPg, tarefa, agora)
  })
  return 'feita'
}

async function executarTarefaNaTransacao(
  tx: TransacaoNodePg,
  tarefa: Tarefa,
  agora: Date,
  executores: Readonly<Record<string, ExecutorTarefa>>,
  reportarErro?: ReportarErroAgendador,
  gatilho?: GatilhoAgendador,
  origemUrl?: string,
): Promise<'feita' | 'falhou' | 'desistiu' | TarefaAguardandoChamada> {
  const executor = executores[tarefa.tipo]
  await tx.execute(sql`savepoint execucao_tarefa`)
  try {
    if (!executor) {
      throw new ErroTarefaCodigo('EXECUTOR_NAO_ENCONTRADO')
    }
    const chamar = await executor({ tx, tarefa, agora, origemUrl })
    await tx.execute(sql`release savepoint execucao_tarefa`)
    if (chamar) return { tarefa, chamar }

    await marcarTarefaFeita(tx, tarefa, agora)

    return 'feita'
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint execucao_tarefa`)
    await tx.execute(sql`release savepoint execucao_tarefa`)

    return gravarFalhaTarefa(tx, tarefa, erro, agora, reportarErro, gatilho)
  }
}

export async function executarRodadaAgendadorNoBanco<Tx extends ExecutorSql>(
  db: BancoTransacionavel<Tx>,
  opcoes: OpcoesRodadaAgendador,
): Promise<ResumoRodadaAgendador> {
  const agora = opcoes.agora ?? new Date()
  const limite = Math.min(Math.max(Math.trunc(opcoes.limite ?? LIMITE_TAREFAS_POR_RODADA), 1), LIMITE_TAREFAS_POR_RODADA)
  const expiracaoMin = Math.max(Math.trunc(opcoes.expiracaoRodandoMinutos ?? EXPIRACAO_RODANDO_MINUTOS), 1)
  const rotinas = opcoes.rotinas ?? ROTINAS_PRODUCAO
  // As receitas de teste só existem em desenvolvimento e teste (AUT.2).
  const executores = opcoes.executores ?? {
    ...EXECUTORES_PADRAO,
    ...criarExecutoresReceitas(receitasDoAmbiente(opcoes.env?.AMBIENTE)),
    // Precisam da chave de cifra do ambiente, por isso não entram em EXECUTORES_PADRAO (COM.3).
    ...criarExecutoresWhatsapp({ chaveCifra: opcoes.env?.CONEXOES_CHAVE_CIFRA }),
    ...criarExecutoresEnvioApi({
      agora: opcoes.agoraEnvio ?? (() => new Date()),
      abrirEnvio: (tx, espacoId) =>
        abrirEnvioWhatsappNoBanco(tx, espacoId, { chaveCifra: opcoes.env?.CONEXOES_CHAVE_CIFRA }),
    }),
    ...criarExecutoresResumoSemana({ canal: criarCanalEmailResumoSemana(opcoes.env, opcoes.fetchEmail) }),
  }

  const resumo: ResumoRodadaAgendador = {
    gatilho: opcoes.gatilho,
    espacosAvaliados: 0,
    espacosComErro: 0,
    tarefasCriadas: 0,
    tarefasProcessadas: 0,
    feitas: 0,
    falharam: 0,
    desistiram: 0,
    avisosLimpos: 0,
  }

  // 0. No disparo diário, apaga o corpo bruto de avisos de webhook recebidos há 30 dias ou mais (FUN.9).
  if (opcoes.gatilho === 'diaria') {
    try {
      resumo.avisosLimpos = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
        const res = (await tx.execute(
          sql`select privado.limpar_corpos_avisos_antigos(${agora.toISOString()}::timestamptz) as total`,
        )) as { rows: Array<{ total: number }> }
        return Number(res.rows[0]?.total ?? 0)
      })
    } catch (erro) {
      const codigo = sanitizarCodigoErroTarefa(erro)
      registrarErroAgendador(codigo, {})
      opcoes.reportarErro?.(erro, { origem: 'agendador', codigo, gatilho: opcoes.gatilho })
    }
  }

  // 0b. No disparo horário, confere o consumo diário UTC da conta Cloudflare (FUN.11), mesmo sem espaços.
  if (
    opcoes.gatilho === 'hora' &&
    opcoes.env?.CLOUDFLARE_ACCOUNT_ID?.trim() &&
    opcoes.env?.CLOUDFLARE_ANALYTICS_TOKEN?.trim()
  ) {
    try {
      resumo.monitoramentoConsumo = await executarMonitoramentoConsumoNoBanco(db, {
        env: opcoes.env,
        agora,
        fetchCloudflare: opcoes.fetchCloudflare,
        fetchEmail: opcoes.fetchEmail,
        reportarErro: opcoes.reportarErro,
      })
    } catch (erro) {
      const codigo = sanitizarCodigoErroTarefa(erro)
      registrarErroAgendador(codigo, {})
      opcoes.reportarErro?.(erro, { origem: 'monitoramento', codigo, gatilho: opcoes.gatilho })
    }
  }

  // 1. Lista id, fuso e blocos ligados dos espaços via função estreita em privado.
  const espacosLista = await comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
    const res = (await tx.execute(
      sql`select id::text as id, fuso, blocos_ligados from privado.listar_espacos_agendador_com_blocos()`,
    )) as { rows: Array<{ id: string; fuso: string; blocos_ligados: string[] | null }> }
    return res.rows
  })

  // 2. Avalia e cria tarefas por espaço isoladamente: falha em um espaço nunca interrompe os demais.
  for (const espaco of espacosLista) {
    resumo.espacosAvaliados += 1
    try {
      const momento = resolverMomentoLocal(espaco.id, espaco.fuso, agora)
      const blocosLigados = espaco.blocos_ligados ?? []
      const rotinasAtivas = rotinas.filter(
        (r) =>
          rotinaDeveRodarNoMomento(r, opcoes.gatilho, momento) &&
          (!r.bloco || r.bloco === 'nucleo' || blocosLigados.includes(r.bloco)),
      )
      if (rotinasAtivas.length === 0) continue

      const novas: DefinicaoTarefaNova[] = []
      for (const rotina of rotinasAtivas) {
        const geradas = await rotina.criarTarefas(momento)
        for (const item of geradas) {
          novas.push(item)
        }
      }
      if (novas.length === 0) continue

      const criadasNoEspaco = await comTransacaoSistemaNoBanco(db, espaco.id, async (tx) => {
        let total = 0
        for (const definicao of novas) {
          const resultado = await enfileirarTarefaNoBanco(
            tx as unknown as TransacaoNodePg,
            espaco.id,
            definicao,
            agora,
          )
          if (resultado.criada) {
            total += 1
          }
        }
        return total
      })
      resumo.tarefasCriadas += criadasNoEspaco
    } catch (erro) {
      resumo.espacosComErro += 1
      const codigo = sanitizarCodigoErroTarefa(erro)
      registrarErroAgendador(codigo, { espacoId: espaco.id })
      if (!CODIGOS_ERRO_ESPERADOS_AGENDADOR.has(codigo)) {
        opcoes.reportarErro?.(erro, {
          origem: 'agendador',
          codigo,
          espacoId: espaco.id,
          gatilho: opcoes.gatilho,
        })
      }
    }
  }

  // 3. Recupera presas em rodando e reserva atomicamente até 50 tarefas vencidas (FOR UPDATE SKIP LOCKED).
  const reservar = (quantidade: number) => comTransacaoSistemaSemEspacoNoBanco(db, async (tx) => {
    const res = (await tx.execute(
      sql`
        select id::text as id, espaco_id::text as espaco_id
        from privado.reservar_tarefas_pendentes(
          ${agora.toISOString()}::timestamptz,
          ${quantidade}::integer,
          pg_catalog.make_interval(mins => ${expiracaoMin}::integer)
        )
      `,
    )) as { rows: Array<{ id: string; espaco_id: string }> }
    return res.rows
  })

  // Uma tarefa pode criar outra já vencida (o despachante de receitas, AUT.2). A segunda reserva usa só o que
  // sobrou do limite da rodada, para a ação não esperar mais uma hora.
  async function* reservarDaRodada() {
    const primeiras = await reservar(limite)
    yield* primeiras
    const restante = limite - primeiras.length
    if (primeiras.length > 0 && restante > 0) yield* await reservar(restante)
  }

  // 4. Processa cada tarefa reservada na sua própria transação sob RLS do espaço dela.
  for await (const item of reservarDaRodada()) {
    try {
      const execucao = await comTransacaoSistemaNoBanco(db, item.espaco_id, async (tx) => {
        const txPg = tx as unknown as TransacaoNodePg
        const encontradas = await txPg
          .select()
          .from(tarefas)
          .where(
            and(
              eq(tarefas.espacoId, item.espaco_id),
              eq(tarefas.id, item.id),
              eq(tarefas.situacao, 'rodando'),
            ),
          )
          .limit(1)

        const tarefa = encontradas[0]
        if (!tarefa) return null

        return executarTarefaNaTransacao(
          txPg,
          tarefa,
          agora,
          executores,
          opcoes.reportarErro,
          opcoes.gatilho,
          opcoes.env?.APP_URL,
        )
      })

      if (!execucao) continue
      const desfecho = typeof execucao === 'string'
        ? execucao
        : await concluirAposChamada(db, execucao, agora, opcoes.reportarErro, opcoes.gatilho)
      resumo.tarefasProcessadas += 1
      if (desfecho === 'feita') resumo.feitas += 1
      else if (desfecho === 'falhou') resumo.falharam += 1
      else resumo.desistiram += 1
    } catch (erro) {
      const codigo = sanitizarCodigoErroTarefa(erro)
      registrarErroAgendador(codigo, {
        espacoId: item.espaco_id,
        tarefaId: item.id,
      })
      opcoes.reportarErro?.(erro, {
        origem: 'agendador',
        codigo,
        espacoId: item.espaco_id,
        tarefaId: item.id,
        gatilho: opcoes.gatilho,
      })
    }
  }

  // Em produção, fecha às 20h de Brasília. As duas rodadas restantes retomam o alerta se o envio falhar.
  const horaOperacao = Number(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(agora))
  // 5. Envia o resumo diário de tarefas que chegaram a "desistiu" para a Rahz (AUT.1), uma vez por dia.
  if (
    (opcoes.env?.AMBIENTE !== 'producao' || horaOperacao >= 20) &&
    opcoes.env?.RESEND_API_KEY?.trim() &&
    opcoes.env?.EMAIL_REMETENTE?.trim() &&
    opcoes.env?.EMAIL_ALERTAS_OPERACAO?.trim()
  ) {
    try {
      resumo.resumoFalhasRotinas = await executarResumoFalhasRotinasNoBanco(db, {
        env: opcoes.env,
        agora,
        fetchEmail: opcoes.fetchEmail,
        simulacao: opcoes.env.AMBIENTE !== 'producao',
        reportarErro: opcoes.reportarErro,
      })
    } catch (erro) {
      const codigo = sanitizarCodigoErroTarefa(erro)
      registrarErroAgendador(codigo, {})
      opcoes.reportarErro?.(erro, { origem: 'agendador', codigo, gatilho: opcoes.gatilho })
    }
  }

  return resumo
}

// Função para processar uma tarefa recém-criada na hora (ex.: em waitUntil na FUN.9); o cron é a rede de segurança.
export async function processarTarefaAgoraNoBanco<Tx extends ExecutorSql>(
  db: BancoTransacionavel<Tx>,
  alvo: { id: string; espacoId: string },
  opcoes?: {
    agora?: Date
    executores?: Readonly<Record<string, ExecutorTarefa>>
    origemUrl?: string
  },
): Promise<ResultadoProcessarTarefaAgora> {
  const agora = opcoes?.agora ?? new Date()
  const executores = opcoes?.executores ?? EXECUTORES_PADRAO

  const execucao = await comTransacaoSistemaNoBanco(db, alvo.espacoId, async (tx) => {
    const txPg = tx as unknown as TransacaoNodePg
    const reservadas = await txPg
      .update(tarefas)
      .set({
        situacao: 'rodando',
        iniciadaEm: agora,
      })
      .where(
        and(
          eq(tarefas.espacoId, alvo.espacoId),
          eq(tarefas.id, alvo.id),
          inArray(tarefas.situacao, ['pendente', 'falhou']),
          lte(tarefas.proximaTentativaEm, agora),
        ),
      )
      .returning()

    const tarefa = reservadas[0]
    if (!tarefa) return null

    return executarTarefaNaTransacao(
      txPg,
      tarefa,
      agora,
      executores,
      undefined,
      undefined,
      opcoes?.origemUrl,
    )
  })

  if (!execucao) return { processada: false }
  const situacao = typeof execucao === 'string' ? execucao : await concluirAposChamada(db, execucao, agora)
  return { processada: true, situacao }
}

export async function processarTarefaAgora(
  env: (AmbienteBanco & Pick<Bindings, 'APP_URL'>) | undefined,
  alvo: { id: string; espacoId: string },
  opcoes?: {
    agora?: Date
    executores?: Readonly<Record<string, ExecutorTarefa>>
    origemUrl?: string
    criarCliente?: FabricaClienteBanco
  },
): Promise<ResultadoProcessarTarefaAgora> {
  return comBanco(
    env,
    (db: NodePgDatabase) =>
      processarTarefaAgoraNoBanco(db, alvo, { ...opcoes, origemUrl: opcoes?.origemUrl ?? env?.APP_URL }),
    opcoes?.criarCliente,
  )
}

export function resolverGatilhoDoCron(cron: string): GatilhoAgendador {
  return cron.trim() === CRON_DIARIO ? 'diaria' : 'hora'
}

// Abre uma conexão dedicada apenas a este disparo do agendador; cada transação aplica SET LOCAL ROLE próprio.
export async function executarDisparoAgendado(
  env: Bindings | undefined,
  opcoes: OpcoesRodadaAgendador & { criarCliente?: FabricaClienteBanco },
): Promise<ResumoRodadaAgendador> {
  return comBanco(
    env,
    (db: NodePgDatabase) => executarRodadaAgendadorNoBanco(db, { ...opcoes, env: opcoes.env ?? env }),
    opcoes.criarCliente,
  )
}
