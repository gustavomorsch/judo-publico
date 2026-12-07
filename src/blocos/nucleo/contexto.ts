import { and, asc, desc, eq, sql } from 'drizzle-orm'
import {
  DURACAO_COOKIE_ESPACO_SEGUNDOS,
  NOME_COOKIE_ESPACO_ATIVO,
  PADRAO_UUID_ESPACO,
} from '../../lib/validacao-espaco.ts'
import type { BlocoId, TrocasDicionarioEspaco } from '../../pacotes/tipos.ts'
import { sanitizarTrocasDicionario } from './dicionario.ts'
import { acessosSuporte, espacos, membros, PAPEIS_MEMBRO, type PapelMembro } from './esquema.ts'

export interface EspacoDoUsuario {
  id: string
  nome: string
  papel: PapelMembro
  pacoteId?: string
  pacoteVersao?: string
  blocosLigados?: readonly BlocoId[]
  dicionario?: TrocasDicionarioEspaco
  modoSuporte?: boolean
  suporteFimEm?: string | null
}

export interface MembroResumoEspaco {
  nome: string
  papel: PapelMembro
}

export interface ContextoAtivoNucleo {
  usuarioId: string
  espacoId: string
  papel: PapelMembro
}

export type ResultadoObterContexto =
  | {
      ok: true
      contexto: ContextoAtivoNucleo
      espaco: EspacoDoUsuario
      definirCookie: boolean
    }
  | {
      ok: false
      tipo: 'FORBIDDEN' | 'ESPACO_NAO_SELECIONADO'
      limparCookie: boolean
    }

export type ResultadoSelecionarEspaco =
  | { ok: true; espaco: EspacoDoUsuario }
  | { ok: false; tipo: 'FORBIDDEN'; limparCookie: boolean }

export interface ExecutorSqlNucleo {
  execute(query: ReturnType<typeof sql>): Promise<unknown>
}

export type ExecutorTransacaoUsuarioNucleo = <T>(
  usuarioId: string,
  fn: (tx: ExecutorSqlNucleo) => Promise<T>,
) => Promise<T>

function ehPapelValido(valor: unknown): valor is PapelMembro {
  return typeof valor === 'string' && (PAPEIS_MEMBRO as readonly string[]).includes(valor)
}

export function lerCookieEspacoAtivo(headers: Headers): string | undefined {
  const bruto = headers.get('cookie')
  if (!bruto) return undefined

  for (const parte of bruto.split(';')) {
    const idx = parte.indexOf('=')
    if (idx === -1) continue
    const nome = parte.slice(0, idx).trim()
    if (nome !== NOME_COOKIE_ESPACO_ATIVO) continue
    const valorBruto = parte.slice(idx + 1).trim()
    try {
      return decodeURIComponent(valorBruto).trim()
    } catch {
      return valorBruto
    }
  }
  return undefined
}

export function montarCookieEspacoAtivo(espacoId: string, cookieSeguro: boolean): string {
  const partes = [
    `${NOME_COOKIE_ESPACO_ATIVO}=${espacoId}`,
    `Max-Age=${DURACAO_COOKIE_ESPACO_SEGUNDOS}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (cookieSeguro) partes.push('Secure')
  return partes.join('; ')
}

export function montarCookieLimparEspacoAtivo(cookieSeguro: boolean): string {
  const partes = [
    `${NOME_COOKIE_ESPACO_ATIVO}=`,
    'Max-Age=0',
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (cookieSeguro) partes.push('Secure')
  return partes.join('; ')
}

export async function listarMeusEspacosNoBanco(tx: ExecutorSqlNucleo): Promise<EspacoDoUsuario[]> {
  const resultado = (await tx.execute(
    sql`select id, nome, papel from privado.meus_espacos()`,
  )) as { rows: Array<{ id: string; nome: string; papel: string }> }

  const lista: EspacoDoUsuario[] = []
  for (const linha of resultado.rows) {
    if (ehPapelValido(linha.papel)) {
      lista.push({ id: linha.id, nome: linha.nome, papel: linha.papel })
    }
  }
  return lista
}

export async function listarMeusEspacosComPacoteNoBanco(tx: ExecutorSqlNucleo): Promise<EspacoDoUsuario[]> {
  const resultado = (await tx.execute(sql`
    select id, nome, papel, pacote_id, pacote_versao, blocos_ligados from privado.meus_espacos_com_pacote()
  `)) as { rows: Array<{
    id: string; nome: string; papel: string; pacote_id: string; pacote_versao: string; blocos_ligados: BlocoId[]
  }> }

  const lista: EspacoDoUsuario[] = []
  for (const linha of resultado.rows) {
    if (ehPapelValido(linha.papel)) {
      lista.push({
        id: linha.id,
        nome: linha.nome,
        papel: linha.papel,
        pacoteId: linha.pacote_id,
        pacoteVersao: linha.pacote_versao,
        blocosLigados: linha.blocos_ligados,
      })
    }
  }
  return lista
}

export async function listarMeusEspacosComContextoNoBanco(tx: ExecutorSqlNucleo): Promise<EspacoDoUsuario[]> {
  const resultado = (await tx.execute(sql`
    select id, nome, papel, pacote_id, pacote_versao, blocos_ligados, dicionario from privado.meus_espacos_com_contexto()
  `)) as { rows: Array<{
    id: string
    nome: string
    papel: string
    pacote_id: string
    pacote_versao: string
    blocos_ligados: BlocoId[]
    dicionario: unknown
  }> }

  const lista: EspacoDoUsuario[] = []
  for (const linha of resultado.rows) {
    if (ehPapelValido(linha.papel)) {
      lista.push({
        id: linha.id,
        nome: linha.nome,
        papel: linha.papel,
        pacoteId: linha.pacote_id,
        pacoteVersao: linha.pacote_versao,
        blocosLigados: linha.blocos_ligados,
        dicionario: sanitizarTrocasDicionario(linha.dicionario),
      })
    }
  }
  return lista
}

export async function obterContexto(opcoes: {
  usuarioId: string
  headers: Headers
  executarComoUsuario: ExecutorTransacaoUsuarioNucleo
}): Promise<ResultadoObterContexto> {
  const cookieEspaco = lerCookieEspacoAtivo(opcoes.headers)

  // Valida o formato UUID do cookie antes de ir ao banco: valor malformado recebe 403 e limpa cookie.
  if (cookieEspaco !== undefined && !PADRAO_UUID_ESPACO.test(cookieEspaco)) {
    return { ok: false, tipo: 'FORBIDDEN', limparCookie: true }
  }

  const lista = await opcoes.executarComoUsuario(opcoes.usuarioId, listarMeusEspacosComContextoNoBanco)

  if (cookieEspaco !== undefined) {
    const encontrado = lista.find((item) => item.id.toLowerCase() === cookieEspaco.toLowerCase())
    if (!encontrado) {
      return { ok: false, tipo: 'FORBIDDEN', limparCookie: true }
    }
    return {
      ok: true,
      contexto: {
        usuarioId: opcoes.usuarioId,
        espacoId: encontrado.id,
        papel: encontrado.papel,
      },
      espaco: encontrado,
      definirCookie: false,
    }
  }

  if (lista.length === 1) {
    const unico = lista[0]!
    return {
      ok: true,
      contexto: {
        usuarioId: opcoes.usuarioId,
        espacoId: unico.id,
        papel: unico.papel,
      },
      espaco: unico,
      definirCookie: true,
    }
  }

  if (lista.length > 1) {
    return { ok: false, tipo: 'ESPACO_NAO_SELECIONADO', limparCookie: false }
  }

  return { ok: false, tipo: 'FORBIDDEN', limparCookie: false }
}

export async function selecionarEspacoAtivo(opcoes: {
  usuarioId: string
  espacoId: string
  executarComoUsuario: ExecutorTransacaoUsuarioNucleo
}): Promise<ResultadoSelecionarEspaco> {
  if (!PADRAO_UUID_ESPACO.test(opcoes.espacoId)) {
    return { ok: false, tipo: 'FORBIDDEN', limparCookie: true }
  }

  const lista = await opcoes.executarComoUsuario(opcoes.usuarioId, listarMeusEspacosComContextoNoBanco)
  const encontrado = lista.find((item) => item.id.toLowerCase() === opcoes.espacoId.toLowerCase())
  if (!encontrado) {
    return { ok: false, tipo: 'FORBIDDEN', limparCookie: true }
  }

  return { ok: true, espaco: encontrado }
}

interface QueryResumoEspaco {
  select: <T extends Record<string, unknown>>(campos: T) => {
    from: (tabela: unknown) => {
      where: (condicao: unknown) => {
        limit: (n: number) => Promise<unknown[]>
        orderBy: (ordem: unknown) => {
          limit: (n: number) => Promise<unknown[]>
        }
      }
    }
  }
}

// Deve rodar dentro de comTransacao(contexto, fn), com RLS e filtro explícito pelo espaço ativo.
export async function lerResumoEspacoAtivoNoBanco(
  tx: unknown,
  espacoId: string,
  usuarioId?: string,
): Promise<{
  espaco: { id: string; nome: string }
  membros: MembroResumoEspaco[]
  modoSuporte: boolean
  suporteFimEm: string | null
} | null> {
  const db = tx as QueryResumoEspaco
  const encontrados = (await db
    .select({ id: espacos.id, nome: espacos.nome })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)) as Array<{ id: string; nome: string }>

  const espaco = encontrados[0]
  if (!espaco) return null

  const listaMembros = (await db
    .select({
      usuarioId: membros.usuarioId,
      nome: membros.nome,
      papel: membros.papel,
      somenteSuporte: membros.somenteSuporte,
      encerradoEm: membros.encerradoEm,
    })
    .from(membros)
    .where(eq(membros.espacoId, espacoId))
    .orderBy(asc(membros.nome))
    .limit(200)) as Array<{
    usuarioId: string
    nome: string
    papel: PapelMembro
    somenteSuporte: boolean
    encerradoEm: Date | null
  }>

  const membrosPermanentes = listaMembros.filter((m) => !m.somenteSuporte && m.encerradoEm === null)
  const ehMembroPermanente = Boolean(
    usuarioId && membrosPermanentes.some((m) => m.usuarioId === usuarioId),
  )

  let modoSuporte = false
  let suporteFimEm: string | null = null
  if (usuarioId && !ehMembroPermanente) {
    const vigentes = (await db
      .select({
        fimEm: sql<string>`to_char(${acessosSuporte.fimEm} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(acessosSuporte)
      .where(
        and(
          eq(acessosSuporte.espacoId, espacoId),
          eq(acessosSuporte.operadorId, usuarioId),
          sql`pg_catalog.now() >= ${acessosSuporte.inicioEm}`,
          sql`pg_catalog.now() < ${acessosSuporte.fimEm}`,
        ),
      )
      .orderBy(desc(acessosSuporte.fimEm))
      .limit(1)) as Array<{ fimEm: string }>

    if (vigentes[0]) {
      modoSuporte = true
      suporteFimEm = vigentes[0].fimEm
    }
  }

  return {
    espaco,
    membros: membrosPermanentes.map((m) => ({ nome: m.nome, papel: m.papel })),
    modoSuporte,
    suporteFimEm,
  }
}
