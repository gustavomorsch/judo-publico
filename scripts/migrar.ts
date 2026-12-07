// Aplica as migrations de drizzle/ no banco de DATABASE_URL (FUN.7).
// Usado pelo workflow das versões de teste (branch pr-<n> da Neon) e pelo
// publicar-producao.mjs. É o mesmo migrador que os testes usam no PGlite.
// Nunca imprime a conexão; em erro, mostra só o código do Postgres.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Client } from 'pg'
import { extrairCodigoErroBanco } from '../src/servidor/banco.ts'

const TENTATIVAS_CONEXAO_PADRAO = 6
const ESPERA_ENTRE_TENTATIVAS_PADRAO_MS = 5000

export function normalizarUrlConexaoDireta(urlBruta: string): string {
  const url = new URL(urlBruta.trim())
  url.hostname = url.hostname.replace('-pooler.', '.')
  url.searchParams.delete('channel_binding')
  return url.toString()
}

async function conectarComRetentativa(
  connectionString: string,
  tentativasMaximas: number,
  esperaMs: number,
): Promise<Client> {
  for (let tentativa = 1; ; tentativa++) {
    const cliente = new Client({ connectionString })
    try {
      await cliente.connect()
      return cliente
    } catch (erro) {
      await cliente.end().catch(() => undefined)
      if (tentativa >= tentativasMaximas) throw erro
      process.stdout.write(`Banco ainda indisponível (${extrairCodigoErroBanco(erro)}), tentando de novo...\n`)
      await new Promise((r) => setTimeout(r, esperaMs))
    }
  }
}

export async function aplicarMigrations(opcoes: {
  databaseUrl: string
  pastaMigrations?: string
  tentativas?: number
  esperaMs?: number
}): Promise<void> {
  const connectionString = normalizarUrlConexaoDireta(opcoes.databaseUrl)
  const tentativas = Math.max(1, opcoes.tentativas ?? TENTATIVAS_CONEXAO_PADRAO)
  const esperaMs = Math.max(0, opcoes.esperaMs ?? ESPERA_ENTRE_TENTATIVAS_PADRAO_MS)
  const pasta = opcoes.pastaMigrations ?? resolve(process.cwd(), 'drizzle')

  let cliente: Client | undefined
  try {
    cliente = await conectarComRetentativa(connectionString, tentativas, esperaMs)
    await migrate(drizzle(cliente), { migrationsFolder: pasta })
  } finally {
    await cliente?.end().catch(() => undefined)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const url = process.env.DATABASE_URL?.trim()
  if (!url) {
    process.stderr.write('Defina DATABASE_URL no ambiente para aplicar as migrations.\n')
    process.exit(1)
  }

  const tentativas = Number(process.env.MIGRAR_TENTATIVAS || TENTATIVAS_CONEXAO_PADRAO)
  const esperaMs = Number(process.env.MIGRAR_ESPERA_MS || ESPERA_ENTRE_TENTATIVAS_PADRAO_MS)

  try {
    await aplicarMigrations({ databaseUrl: url, tentativas, esperaMs })
    process.stdout.write('Migrations aplicadas.\n')
  } catch (erro) {
    process.stderr.write(`Migrations falharam (código ${extrairCodigoErroBanco(erro)}). Nada foi publicado.\n`)
    process.exitCode = 1
  }
}
