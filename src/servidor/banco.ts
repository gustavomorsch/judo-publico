import { sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Client } from 'pg'
import type { Bindings } from './bindings'

export type AmbienteBanco = Pick<Bindings, 'HYPERDRIVE' | 'DATABASE_URL'>
export type ClienteBanco = Pick<Client, 'connect' | 'end' | 'query'>
export type FabricaClienteBanco = (connectionString: string) => ClienteBanco

export class ErroConexaoBanco extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ErroConexaoBanco'
    this.code = code
  }
}

export function resolverStringConexao(env?: AmbienteBanco): string | undefined {
  const hyperdrive = env?.HYPERDRIVE?.connectionString?.trim()
  if (hyperdrive) return hyperdrive
  const desenvolvimento = env?.DATABASE_URL?.trim()
  if (desenvolvimento) return desenvolvimento
  return undefined
}

export function extrairCodigoErroBanco(erro: unknown, profundidade = 0): string {
  if (profundidade > 3 || typeof erro !== 'object' || erro === null) {
    return 'DESCONHECIDO'
  }
  if ('code' in erro) {
    const codigo = (erro as { code?: unknown }).code
    if (typeof codigo === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(codigo)) {
      return codigo
    }
  }
  if ('cause' in erro) {
    return extrairCodigoErroBanco((erro as { cause?: unknown }).cause, profundidade + 1)
  }
  return 'DESCONHECIDO'
}

function criarClientePadrao(connectionString: string): Client {
  return new Client({ connectionString })
}

export async function comBanco<T>(
  env: AmbienteBanco | undefined,
  fn: (db: NodePgDatabase) => Promise<T>,
  criarCliente: FabricaClienteBanco = criarClientePadrao,
): Promise<T> {
  const connectionString = resolverStringConexao(env)
  if (!connectionString) {
    throw new ErroConexaoBanco('CONEXAO_AUSENTE', 'Conexão com o banco não configurada.')
  }

  const cliente = criarCliente(connectionString)
  try {
    await cliente.connect()
    const db = drizzle(cliente as Client)
    return await fn(db)
  } finally {
    await cliente.end().catch(() => undefined)
  }
}

export async function consultarHoraBanco(
  env: AmbienteBanco | undefined,
  criarCliente?: FabricaClienteBanco,
): Promise<string> {
  return comBanco(
    env,
    async (db) => {
      const resultado = await db.execute<{ hora: Date | string }>(sql`select now() as hora`)
      const valor = resultado.rows[0]?.hora
      const data = valor instanceof Date ? valor : new Date(String(valor ?? ''))
      if (Number.isNaN(data.getTime())) {
        throw new ErroConexaoBanco('RESPOSTA_INVALIDA', 'Hora inválida recebida do banco.')
      }
      return data.toISOString()
    },
    criarCliente,
  )
}
