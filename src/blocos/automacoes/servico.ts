import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  resolverNomeRotina,
  type EspacoRotinasOperadorDto,
  type FrequenciaRotinaDto,
  type RespostaReenfileirarTarefaDto,
  type RespostaRotinasEspacoDto,
  type RespostaRotinasOperadorDto,
  type RotinaEspacoDto,
  type RotinaOperadorDto,
  type SituacaoTarefaDto,
  type TarefaFalhaRahzDto,
} from '../../lib/automacoes.ts'
import type { BlocoId, TrocasDicionarioEspaco } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  criarTradutorDoEspaco,
  espacos,
  gerarId,
  SITUACOES_TAREFA,
  tarefas,
  type ExecutorSqlNucleo,
  type ExecutorTransacaoOperadorNucleo,
  type RotinaAgendada,
} from '../nucleo/index.ts'

export type ExecutorTransacaoAutomacoes = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoAutomacoes<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
    }

export interface TarefaDesistidaResumo {
  id: string
  espacoId: string
  espacoNome: string
  espacoFuso: string
  tipo: string
  rotinaNome: string
  tentativas: number
  ultimoErro: string
  momentoEm: string
}

const esquemaUuidTarefa = z.uuid('Identificador de tarefa inválido.')

const SITUACOES_VALIDAS = new Set<string>(SITUACOES_TAREFA)

function normalizarSituacao(valor: string | null): SituacaoTarefaDto | null {
  if (!valor || !SITUACOES_VALIDAS.has(valor)) return null
  return valor as SituacaoTarefaDto
}

function rotinaAtivaNoEspaco(
  rotina: RotinaAgendada,
  blocosLigados: readonly string[],
): boolean {
  return !rotina.bloco || rotina.bloco === 'nucleo' || blocosLigados.includes(rotina.bloco)
}

function normalizarDicionario(valor: unknown): TrocasDicionarioEspaco {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) {
    return {}
  }
  return valor as TrocasDicionarioEspaco
}

export async function listarRotinasEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    rotinas: ReadonlyArray<RotinaAgendada>
    agora?: Date
  },
): Promise<RespostaRotinasEspacoDto> {
  const agora = opcoes.agora ?? new Date()

  const [espaco] = await tx
    .select({
      fuso: espacos.fuso,
      pacoteId: espacos.pacoteId,
      blocosLigados: espacos.blocosLigados,
      dicionario: espacos.dicionario,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)

  const fuso = espaco?.fuso ?? 'America/Sao_Paulo'
  const pacoteId = espaco?.pacoteId ?? 'artes-marciais'
  const blocosLigados: readonly BlocoId[] = espaco?.blocosLigados ?? ['nucleo']
  const t = criarTradutorDoEspaco({
    pacoteId,
    dicionario: normalizarDicionario(espaco?.dicionario),
  })

  const linhasUltima = await tx
    .select({
      tipo: tarefas.tipo,
      ultimaExecucaoEm: sql<string | null>`to_char(max(coalesce(${tarefas.concluidaEm}, ${tarefas.atualizadoEm})) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(tarefas)
    .where(and(eq(tarefas.espacoId, espacoId), eq(tarefas.situacao, 'feita')))
    .groupBy(tarefas.tipo)

  const porTipo = new Map<string, string | null>()
  for (const linha of linhasUltima) {
    porTipo.set(linha.tipo, linha.ultimaExecucaoEm)
  }

  const rotinasAtivas = opcoes.rotinas.filter((r) => rotinaAtivaNoEspaco(r, blocosLigados))
  const rotinasResultado: RotinaEspacoDto[] = rotinasAtivas.map((rotina) => ({
    tipo: rotina.nome,
    nome: resolverNomeRotina(rotina.nome, t),
    frequencia: rotina.frequenciaNaTela ?? rotina.quando,
    ultimaExecucaoEm: porTipo.get(rotina.nome) ?? null,
  }))

  return {
    fuso,
    referenciaEm: agora.toISOString(),
    rotinas: rotinasResultado,
  }
}

export async function listarRotinasEspaco(
  executar: ExecutorTransacaoAutomacoes,
  contexto: ContextoSessao,
  opcoes: {
    rotinas: ReadonlyArray<RotinaAgendada>
    agora?: Date
  },
): Promise<RespostaRotinasEspacoDto> {
  return executar(contexto, (tx) => listarRotinasEspacoNoBanco(tx, contexto.espacoId, opcoes))
}

interface LinhaEspacoOperadorSql {
  id: string
  nome: string
  fuso: string
  pacote_id: string
  blocos_ligados: string[] | null
  dicionario: unknown
}

interface LinhaResumoTarefaOperadorSql {
  espaco_id: string
  tipo: string
  ultima_feita_em: string | null
  ultima_tarefa_em: string | null
  ultima_situacao: string | null
  falhas_semana: number
}

interface LinhaTarefaFalhaOperadorSql {
  id: string
  espaco_id: string
  tipo: string
  chave_idempotencia: string
  situacao: string
  tentativas: number
  ultimo_erro: string | null
  atualizado_em: string
  concluida_em: string | null
}

export async function listarRotinasOperadorNoBanco(
  tx: ExecutorSqlNucleo,
  opcoes: {
    rotinas: ReadonlyArray<RotinaAgendada>
    agora?: Date
    limiteFalhas?: number
  },
): Promise<RespostaRotinasOperadorDto> {
  const agora = opcoes.agora ?? new Date()
  const limiteFalhas = Math.min(Math.max(Math.trunc(opcoes.limiteFalhas ?? 200), 1), 200)

  const [resEspacos, resResumo, resFalhas] = await Promise.all([
    tx.execute(sql`
      select
        id::text as id,
        nome,
        fuso,
        pacote_id,
        blocos_ligados,
        dicionario
      from privado.listar_espacos_rotinas_operador()
    `) as Promise<{ rows: LinhaEspacoOperadorSql[] }>,
    tx.execute(sql`
      select
        espaco_id::text as espaco_id,
        tipo,
        to_char(ultima_feita_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultima_feita_em,
        to_char(ultima_tarefa_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ultima_tarefa_em,
        ultima_situacao,
        falhas_semana
      from privado.resumo_tarefas_operador(${agora.toISOString()}::timestamptz)
    `) as Promise<{ rows: LinhaResumoTarefaOperadorSql[] }>,
    tx.execute(sql`
      select
        id::text as id,
        espaco_id::text as espaco_id,
        tipo,
        chave_idempotencia,
        situacao,
        tentativas,
        ultimo_erro,
        to_char(atualizado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as atualizado_em,
        to_char(concluida_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as concluida_em
      from privado.listar_tarefas_falhas_operador(${limiteFalhas}::integer)
    `) as Promise<{ rows: LinhaTarefaFalhaOperadorSql[] }>,
  ])

  const resumoPorChave = new Map<string, LinhaResumoTarefaOperadorSql>()
  const tiposExtrasPorEspaco = new Map<string, Set<string>>()

  for (const linha of resResumo.rows) {
    resumoPorChave.set(`${linha.espaco_id}:${linha.tipo}`, linha)
    const conjunto = tiposExtrasPorEspaco.get(linha.espaco_id) ?? new Set<string>()
    conjunto.add(linha.tipo)
    tiposExtrasPorEspaco.set(linha.espaco_id, conjunto)
  }

  const falhasPorChave = new Map<string, TarefaFalhaRahzDto[]>()
  for (const linha of resFalhas.rows) {
    if (linha.situacao !== 'desistiu' && linha.situacao !== 'falhou') continue
    const chave = `${linha.espaco_id}:${linha.tipo}`
    const lista = falhasPorChave.get(chave) ?? []
    lista.push({
      id: linha.id,
      situacao: linha.situacao,
      tentativas: Number(linha.tentativas),
      ultimoErro: linha.ultimo_erro,
      chaveIdempotencia: linha.chave_idempotencia,
      atualizadoEm: linha.atualizado_em,
      concluidaEm: linha.concluida_em,
    })
    falhasPorChave.set(chave, lista)

    const conjunto = tiposExtrasPorEspaco.get(linha.espaco_id) ?? new Set<string>()
    conjunto.add(linha.tipo)
    tiposExtrasPorEspaco.set(linha.espaco_id, conjunto)
  }

  const frequenciaPorTipo = new Map<string, FrequenciaRotinaDto>()
  for (const rotina of opcoes.rotinas) {
    frequenciaPorTipo.set(rotina.nome, rotina.frequenciaNaTela ?? rotina.quando)
  }

  const espacosDto: EspacoRotinasOperadorDto[] = resEspacos.rows.map((espaco) => {
    const blocosLigados = espaco.blocos_ligados ?? ['nucleo']
    const t = criarTradutorDoEspaco({
      pacoteId: espaco.pacote_id,
      dicionario: normalizarDicionario(espaco.dicionario),
    })

    const tiposOrdenados: string[] = []
    const vistos = new Set<string>()

    for (const rotina of opcoes.rotinas) {
      if (rotinaAtivaNoEspaco(rotina, blocosLigados) && !vistos.has(rotina.nome)) {
        vistos.add(rotina.nome)
        tiposOrdenados.push(rotina.nome)
      }
    }

    const extras = [...(tiposExtrasPorEspaco.get(espaco.id) ?? [])].sort()
    for (const extra of extras) {
      if (!vistos.has(extra)) {
        vistos.add(extra)
        tiposOrdenados.push(extra)
      }
    }

    const rotinasDto: RotinaOperadorDto[] = tiposOrdenados.map((tipo) => {
      const chave = `${espaco.id}:${tipo}`
      const resumo = resumoPorChave.get(chave)
      return {
        tipo,
        nome: resolverNomeRotina(tipo, t),
        frequencia: frequenciaPorTipo.get(tipo) ?? null,
        ultimaExecucaoEm: resumo?.ultima_tarefa_em ?? null,
        ultimaSituacao: normalizarSituacao(resumo?.ultima_situacao ?? null),
        falhasSemana: Number(resumo?.falhas_semana ?? 0),
        tarefasParaTentarNovamente: falhasPorChave.get(chave) ?? [],
      }
    })

    return {
      id: espaco.id,
      nome: espaco.nome,
      fuso: espaco.fuso,
      pacoteId: espaco.pacote_id,
      rotinas: rotinasDto,
    }
  })

  return {
    referenciaEm: agora.toISOString(),
    espacos: espacosDto,
  }
}

export async function listarRotinasOperador(
  executarComoUsuario: ExecutorTransacaoOperadorNucleo,
  operadorId: string,
  opcoes: {
    rotinas: ReadonlyArray<RotinaAgendada>
    agora?: Date
  },
): Promise<ResultadoServicoAutomacoes<RespostaRotinasOperadorDto>> {
  try {
    const dados = await executarComoUsuario(operadorId, (tx) =>
      listarRotinasOperadorNoBanco(tx, opcoes),
    )
    return { ok: true, dados }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Acesso restrito a operadores da Rahz.',
      }
    }
    throw erro
  }
}

export async function reenfileirarTarefaComoOperador(
  executarComoUsuario: ExecutorTransacaoOperadorNucleo,
  operadorId: string,
  tarefaId: string,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoAutomacoes<RespostaReenfileirarTarefaDto>> {
  const validado = esquemaUuidTarefa.safeParse(tarefaId)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de tarefa inválido.',
    }
  }

  const agora = opcoes.agora ?? new Date()
  const eventoId = gerarId()

  try {
    const atualizada = await executarComoUsuario(operadorId, async (tx) => {
      const res = await tx.execute<{
        id: string
        espaco_id: string
        tipo: string
        chave_idempotencia: string
        situacao: string
        tentativas: number
        proxima_tentativa_em: string
      }>(sql`
        select
          id::text as id,
          espaco_id::text as espaco_id,
          tipo,
          chave_idempotencia,
          situacao,
          tentativas,
          to_char(proxima_tentativa_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as proxima_tentativa_em
        from privado.reenfileirar_tarefa_operador(
          ${validado.data}::uuid,
          ${eventoId}::uuid,
          ${agora.toISOString()}::timestamptz
        )
      `)
      return res.rows[0]
    })

    if (!atualizada) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Tarefa não encontrada.',
      }
    }

    return {
      ok: true,
      dados: {
        tarefa: {
          id: atualizada.id,
          espacoId: atualizada.espaco_id,
          tipo: atualizada.tipo,
          chaveIdempotencia: atualizada.chave_idempotencia,
          situacao: 'pendente',
          tentativas: Number(atualizada.tentativas),
          proximaTentativaEm: atualizada.proxima_tentativa_em,
        },
      },
    }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Acesso restrito a operadores da Rahz.',
      }
    }
    if (codigo === 'P0002') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Tarefa não encontrada.',
      }
    }
    if (codigo === '55000') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Somente tarefas com falha podem ser tentadas novamente.',
      }
    }
    if (codigo === '22023') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Identificador de tarefa inválido.',
      }
    }
    throw erro
  }
}

interface LinhaTarefaDesistidaSistemaSql {
  id: string
  espaco_id: string
  espaco_nome: string
  espaco_fuso: string
  espaco_pacote_id: string
  espaco_dicionario: unknown
  tipo: string
  tentativas: number
  ultimo_erro: string | null
  concluida_em: string | null
  atualizado_em: string
}

export async function listarFalhasResumoNoBanco(tx: ExecutorSqlNucleo): Promise<TarefaDesistidaResumo[]> {
  const tarefasAbertas = await listarTarefasDesistiramSistemaNoBanco(tx)
  const api = await tx.execute(sql`select id,espaco_id,fuso,codigo,momento,tarefa_id,execucao_tarefa_id from privado.falhas_envio_sistema()`) as {
    rows: { id: string; espaco_id: string; fuso: string; codigo: string | null; momento: string; tarefa_id: string | null; execucao_tarefa_id: string | null }[]
  }
  // A mesma execução pode ter desistido no canal e no motor: a linha do envio já traz a falha mais recente.
  const ids = new Set(api.rows.flatMap((item) => [item.tarefa_id, item.execucao_tarefa_id]))
  const falhas = tarefasAbertas.filter((item) => !ids.has(item.id))
  for (const item of api.rows) falhas.push({
    id: item.id, espacoId: item.espaco_id, espacoNome: 'Automação', espacoFuso: item.fuso,
    tipo: 'automacoes.envio', rotinaNome: 'Envio pela API', tentativas: 1,
    ultimoErro: item.codigo ?? 'ERRO_DESCONHECIDO', momentoEm: new Date(item.momento).toISOString(),
  })
  return falhas
}

export async function listarTarefasDesistiramSistemaNoBanco(
  tx: ExecutorSqlNucleo,
  limite = 200,
): Promise<TarefaDesistidaResumo[]> {
  const limiteSeguro = Math.min(Math.max(Math.trunc(limite), 1), 200)
  const res = (await tx.execute(sql`
    select
      id::text as id,
      espaco_id::text as espaco_id,
      espaco_nome,
      espaco_fuso,
      espaco_pacote_id,
      espaco_dicionario,
      tipo,
      tentativas,
      ultimo_erro,
      to_char(concluida_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as concluida_em,
      to_char(atualizado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as atualizado_em
    from privado.listar_tarefas_desistiram_sistema(${limiteSeguro}::integer)
  `)) as { rows: LinhaTarefaDesistidaSistemaSql[] }

  return res.rows.map((linha) => {
    const t = criarTradutorDoEspaco({
      pacoteId: linha.espaco_pacote_id,
      dicionario: normalizarDicionario(linha.espaco_dicionario),
    })
    return {
      id: linha.id,
      espacoId: linha.espaco_id,
      espacoNome: linha.espaco_nome,
      espacoFuso: linha.espaco_fuso,
      tipo: linha.tipo,
      rotinaNome: resolverNomeRotina(linha.tipo, t),
      tentativas: Number(linha.tentativas),
      ultimoErro: linha.ultimo_erro ?? 'ERRO_DESCONHECIDO',
      momentoEm: linha.concluida_em ?? linha.atualizado_em,
    }
  })
}
