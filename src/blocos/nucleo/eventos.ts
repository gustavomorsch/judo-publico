import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { eventos, type Evento } from './esquema.ts'

const CHAVES_PROIBIDAS = new Set(['nome', 'telefone', 'email', 'texto'])

function dadosPermitidos(valor: unknown, profundidade = 0): boolean {
  if (profundidade > 6) return false
  if (valor === null || typeof valor === 'string' || typeof valor === 'boolean') return true
  if (typeof valor === 'number') return Number.isFinite(valor)
  if (Array.isArray(valor)) return valor.every((item) => dadosPermitidos(item, profundidade + 1))
  if (typeof valor !== 'object') return false
  if (Object.getPrototypeOf(valor) !== Object.prototype && Object.getPrototypeOf(valor) !== null) return false
  return Object.entries(valor).every(([chave, filho]) =>
    !CHAVES_PROIBIDAS.has(chave.toLowerCase().replace(/[^a-z]/g, '')) && dadosPermitidos(filho, profundidade + 1),
  )
}

const esquemaEvento = z.object({
  tipo: z.string().max(120).regex(/^[a-z][a-z0-9_.]*$/),
  pessoaId: z.uuid().nullable().optional(),
  alvoTipo: z.string().max(60).regex(/^[a-z][a-z0-9_]*$/),
  alvoId: z.uuid(),
  dados: z.record(z.string(), z.unknown()).default({}).refine((dados) =>
    dadosPermitidos(dados) && new TextEncoder().encode(JSON.stringify(dados)).length <= 8_192,
  ),
}).strict()

export type EntradaEvento = z.input<typeof esquemaEvento>

// Usa a transação da mudança. Autor e momento são fixados pelo banco.
export async function registrarEvento(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  entrada: EntradaEvento,
): Promise<Evento> {
  const validado = esquemaEvento.safeParse(entrada)
  if (!validado.success) throw new Error('Dados do evento inválidos.')
  const [evento] = await tx
    .insert(eventos)
    .values({
      ...validado.data,
      pessoaId: validado.data.pessoaId ?? null,
      espacoId: contexto.espacoId,
    })
    .returning()
  return evento!
}

// Importações mantêm a mesma validação e autoria, com uma ida ao banco por lote.
export async function registrarEventosEmLote(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  entradas: EntradaEvento[],
): Promise<void> {
  if (!entradas.length) return
  const dados = entradas.map((entrada) => {
    const validado = esquemaEvento.safeParse(entrada)
    if (!validado.success) throw new Error('Dados do evento inválidos.')
    return { ...validado.data, pessoaId: validado.data.pessoaId ?? null, espacoId: contexto.espacoId }
  })
  await tx.insert(eventos).values(dados)
}

// Versão idempotente para eventos com índice único parcial (ex.: app_instalado e implantacao_concluida).
export async function registrarEventoIdempotente(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  entrada: EntradaEvento,
): Promise<{ evento: Evento | null; inserido: boolean }> {
  const validado = esquemaEvento.safeParse(entrada)
  if (!validado.success) throw new Error('Dados do evento inválidos.')
  const inseridos = await tx
    .insert(eventos)
    .values({
      ...validado.data,
      pessoaId: validado.data.pessoaId ?? null,
      espacoId: contexto.espacoId,
    })
    .onConflictDoNothing()
    .returning()
  const evento = inseridos[0] ?? null
  return { evento, inserido: evento !== null }
}

const esquemaCursor = z.object({ ocorridoEm: z.iso.datetime({ offset: true }), id: z.uuid() }).strict()
export type CursorLinhaDoTempo = z.infer<typeof esquemaCursor>
export type ExecutorTransacaoEventos = <T>(
  contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>
export interface PaginaLinhaDoTempo {
  eventos: Evento[]
  proximoCursor: CursorLinhaDoTempo | null
}

export async function linhaDoTempo(
  pessoaId: string,
  executar: ExecutorTransacaoEventos,
  contexto: ContextoSessao,
  cursor?: CursorLinhaDoTempo,
): Promise<PaginaLinhaDoTempo> {
  const pessoaValidada = z.uuid().safeParse(pessoaId)
  const cursorValidado = esquemaCursor.optional().safeParse(cursor)
  if (!pessoaValidada.success || !cursorValidado.success) throw new Error('Consulta de eventos inválida.')
  const depois = cursorValidado.data
  return executar(contexto, async (tx) => {
    const linhas = await tx.select({
      ...getTableColumns(eventos),
      ocorridoEm: sql<string>`to_char(${eventos.ocorridoEm} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    }).from(eventos).where(and(
      eq(eventos.espacoId, contexto.espacoId),
      eq(eventos.pessoaId, pessoaValidada.data),
      depois ? or(
        lt(eventos.ocorridoEm, depois.ocorridoEm),
        and(eq(eventos.ocorridoEm, depois.ocorridoEm), lt(eventos.id, depois.id)),
      ) : undefined,
    )).orderBy(desc(eventos.ocorridoEm), desc(eventos.id)).limit(51)
    const pagina = linhas.slice(0, 50)
    const ultimo = pagina.at(-1)
    return {
      eventos: pagina,
      proximoCursor: linhas.length > 50 && ultimo ? { ocorridoEm: ultimo.ocorridoEm, id: ultimo.id } : null,
    }
  })
}

export const LIMITE_EVENTOS_POR_TIPOS = 500

// Consulta somente leitura de eventos por tipo em ordem cronológica para rotinas entre blocos (DIN.4).
export async function listarEventosPorTiposNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  tipos: readonly string[],
  opcoes: {
    desde?: Date
    depois?: CursorLinhaDoTempo
    limite?: number
    // Condição extra de quem consulta, sem expor a tabela a outros blocos (AUT.2).
    filtro?: (colunas: Pick<typeof eventos, 'id' | 'ocorridoEm' | 'alvoTipo'>) => SQL | undefined
  } = {},
): Promise<{ eventos: Evento[]; proximoCursor: CursorLinhaDoTempo | null }> {
  if (tipos.length === 0) {
    return { eventos: [], proximoCursor: null }
  }
  const limiteBruto = Math.trunc(opcoes.limite ?? LIMITE_EVENTOS_POR_TIPOS)
  const limite = Math.min(Math.max(limiteBruto, 1), LIMITE_EVENTOS_POR_TIPOS)
  const depois = opcoes.depois
  const desdeIso = opcoes.desde?.toISOString()

  const linhas = await tx
    .select({
      ...getTableColumns(eventos),
      ocorridoEm: sql<string>`to_char(${eventos.ocorridoEm} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(eventos)
    .where(
      and(
        eq(eventos.espacoId, espacoId),
        inArray(eventos.tipo, [...tipos]),
        opcoes.filtro?.(eventos),
        desdeIso ? gte(eventos.ocorridoEm, desdeIso) : undefined,
        depois
          ? or(
              gt(eventos.ocorridoEm, depois.ocorridoEm),
              and(eq(eventos.ocorridoEm, depois.ocorridoEm), gt(eventos.id, depois.id)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(eventos.ocorridoEm), asc(eventos.id))
    .limit(limite + 1)

  const pagina = linhas.slice(0, limite)
  const ultimo = pagina.at(-1)
  return {
    eventos: pagina,
    proximoCursor: linhas.length > limite && ultimo ? { ocorridoEm: ultimo.ocorridoEm, id: ultimo.id } : null,
  }
}

// Histórico de alguns alvos, só com os tipos pedidos e sem ordem definida (EVT.4).
export async function listarEventosDoAlvoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  filtros: { alvoTipo: string; alvoIds: readonly string[]; tipos: readonly string[] },
): Promise<Pick<Evento, 'alvoId' | 'tipo' | 'dados'>[]> {
  if (filtros.alvoIds.length === 0) return []
  return tx
    .select({ alvoId: eventos.alvoId, tipo: eventos.tipo, dados: eventos.dados })
    .from(eventos)
    .where(
      and(
        eq(eventos.espacoId, espacoId),
        inArray(eventos.tipo, [...filtros.tipos]),
        eq(eventos.alvoTipo, filtros.alvoTipo),
        inArray(eventos.alvoId, [...filtros.alvoIds]),
      ),
    )
}

export async function obterEventoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  eventoId: string,
): Promise<Evento | null> {
  const [evento] = await tx.select().from(eventos)
    .where(and(eq(eventos.espacoId, espacoId), eq(eventos.id, eventoId))).limit(1)
  return evento ?? null
}
