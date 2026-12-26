import { sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { PAPEIS_MEMBRO, type PapelMembro } from '../blocos/nucleo/index.ts'
import type { FinalidadeLink } from '../lib/links.ts'
import { comBanco, type AmbienteBanco, type FabricaClienteBanco } from './banco.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ContextoSessao {
  usuarioId: string
  espacoId: string
  papel: PapelMembro
}

export interface ContextoLinkPublico {
  espacoId: string
  pessoaId: string
  finalidade?: FinalidadeLink
}

export interface ExecutorSql {
  execute(query: ReturnType<typeof sql>): Promise<unknown>
}

export interface BancoTransacionavel<Tx extends ExecutorSql = ExecutorSql> {
  transaction<R>(callback: (tx: Tx) => Promise<R>): Promise<R>
}

type ExtrairTx<B> = B extends {
  transaction<R>(callback: (tx: infer Tx) => Promise<R>): Promise<R>
}
  ? Tx
  : never

export type TransacaoNodePg = ExtrairTx<NodePgDatabase>

export class ErroContextoTransacao extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ErroContextoTransacao'
    this.code = code
  }
}

export function validarUsuarioSessao(usuarioId: string): void {
  if (!PADRAO_UUID.test(usuarioId)) {
    throw new ErroContextoTransacao('CONTEXTO_INVALIDO', 'Identificador de usuário inválido.')
  }
}

export function validarEspacoSessao(espacoId: string): void {
  if (!PADRAO_UUID.test(espacoId)) {
    throw new ErroContextoTransacao('CONTEXTO_INVALIDO', 'Identificador de espaço inválido.')
  }
}

export function validarPessoaLink(pessoaId: string): void {
  if (!PADRAO_UUID.test(pessoaId)) {
    throw new ErroContextoTransacao('CONTEXTO_INVALIDO', 'Identificador de pessoa inválido.')
  }
}

export function validarContextoLinkPublico(contexto: ContextoLinkPublico): void {
  validarEspacoSessao(contexto.espacoId)
  validarPessoaLink(contexto.pessoaId)
}

export function validarContextoSessao(contexto: ContextoSessao): void {
  validarUsuarioSessao(contexto.usuarioId)
  validarEspacoSessao(contexto.espacoId)
  if (!PAPEIS_MEMBRO.includes(contexto.papel)) {
    throw new ErroContextoTransacao('CONTEXTO_INVALIDO', 'Papel de sessão inválido.')
  }
}

async function aplicarContextoUsuario(tx: ExecutorSql, usuarioId: string): Promise<void> {
  await tx.execute(sql`set local role app_usuario`)
  await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', ${usuarioId}, true)`)
}

async function aplicarContextoSessao(tx: ExecutorSql, contexto: ContextoSessao): Promise<void> {
  await aplicarContextoUsuario(tx, contexto.usuarioId)
  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${contexto.espacoId}, true)`)
}

async function aplicarContextoSistemaSemEspaco(tx: ExecutorSql): Promise<void> {
  await tx.execute(sql`set local role app_sistema`)
  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', '', true)`)
}

async function aplicarContextoSistema(tx: ExecutorSql, espacoId: string): Promise<void> {
  await tx.execute(sql`set local role app_sistema`)
  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${espacoId}, true)`)
}

async function aplicarContextoPublicoSemLink(tx: ExecutorSql): Promise<void> {
  await tx.execute(sql`set local role app_publico`)
  await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', '', true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', '', true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_pessoa_id', '', true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_finalidade', '', true)`)
}

async function aplicarContextoPublico(tx: ExecutorSql, contexto: ContextoLinkPublico): Promise<void> {
  await aplicarContextoPublicoSemLink(tx)
  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${contexto.espacoId}, true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_pessoa_id', ${contexto.pessoaId}, true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_finalidade', ${contexto.finalidade ?? ''}, true)`)
}

// Variante sem espaço ativo: usada apenas para consultar privado.meus_espacos() sob app_usuario.
export async function comTransacaoUsuarioNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  usuarioId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  validarUsuarioSessao(usuarioId)
  return db.transaction(async (tx) => {
    await aplicarContextoUsuario(tx, usuarioId)
    return fn(tx)
  })
}

export async function comTransacaoUsuario<T>(
  env: AmbienteBanco | undefined,
  usuarioId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  validarUsuarioSessao(usuarioId)
  return comBanco(
    env,
    (db) => comTransacaoUsuarioNoBanco(db, usuarioId, fn),
    criarCliente,
  )
}

export async function comTransacaoNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  contexto: ContextoSessao,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  validarContextoSessao(contexto)
  return db.transaction(async (tx) => {
    await aplicarContextoSessao(tx, contexto)
    return fn(tx)
  })
}

export async function comTransacaoLeituraNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  contexto: ContextoSessao,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  validarContextoSessao(contexto)
  return db.transaction(async (tx) => {
    await aplicarContextoSessao(tx, contexto)
    await tx.execute(sql`set local transaction_read_only = on`)
    return fn(tx)
  })
}

export async function comTransacao<T>(
  env: AmbienteBanco | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  validarContextoSessao(contexto)
  return comBanco(
    env,
    (db) => comTransacaoNoBanco(db, contexto, fn),
    criarCliente,
  )
}

export async function comTransacaoLeitura<T>(
  env: AmbienteBanco | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  validarContextoSessao(contexto)
  return comBanco(
    env,
    (db) => comTransacaoLeituraNoBanco(db, contexto, fn),
    criarCliente,
  )
}

// Variante de sistema sem espaço ativo: usada apenas para funções estreitas privado.* do agendador.
export async function comTransacaoSistemaSemEspacoNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await aplicarContextoSistemaSemEspaco(tx)
    return fn(tx)
  })
}

export async function comTransacaoSistemaSemEspaco<T>(
  env: AmbienteBanco | undefined,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  return comBanco(
    env,
    (db) => comTransacaoSistemaSemEspacoNoBanco(db, fn),
    criarCliente,
  )
}

// Variante de sistema sob RLS: roda como app_sistema com app.espaco_id da tarefa gravado localmente.
export async function comTransacaoSistemaNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  espacoId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  validarEspacoSessao(espacoId)
  return db.transaction(async (tx) => {
    await aplicarContextoSistema(tx, espacoId)
    return fn(tx)
  })
}

export async function comTransacaoSistema<T>(
  env: AmbienteBanco | undefined,
  espacoId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  validarEspacoSessao(espacoId)
  return comBanco(
    env,
    (db) => comTransacaoSistemaNoBanco(db, espacoId, fn),
    criarCliente,
  )
}

// Variante pública sem link resolvido ainda: usada para chamar privado.resolver_link(token_hash) sob app_publico.
export async function comTransacaoPublicaSemLinkNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await aplicarContextoPublicoSemLink(tx)
    return fn(tx)
  })
}

export async function comTransacaoPublicaSemLink<T>(
  env: AmbienteBanco | undefined,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  return comBanco(
    env,
    (db) => comTransacaoPublicaSemLinkNoBanco(db, fn),
    criarCliente,
  )
}

// Variante pública sob RLS: roda como app_publico com app.espaco_id e app.link_pessoa_id gravados localmente.
export async function comTransacaoPublicaNoBanco<Tx extends ExecutorSql, T>(
  db: BancoTransacionavel<Tx>,
  contexto: ContextoLinkPublico,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  validarContextoLinkPublico(contexto)
  return db.transaction(async (tx) => {
    await aplicarContextoPublico(tx, contexto)
    return fn(tx)
  })
}

export async function comTransacaoPublica<T>(
  env: AmbienteBanco | undefined,
  contexto: ContextoLinkPublico,
  fn: (tx: TransacaoNodePg) => Promise<T>,
  criarCliente?: FabricaClienteBanco,
): Promise<T> {
  validarContextoLinkPublico(contexto)
  return comBanco(
    env,
    (db) => comTransacaoPublicaNoBanco(db, contexto, fn),
    criarCliente,
  )
}
