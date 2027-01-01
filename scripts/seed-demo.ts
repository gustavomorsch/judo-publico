import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Client } from 'pg'
import {
  conferirAmbienteSeed,
  DEMO_EMAILS,
  DEMO_IDS,
  MENSAGEM_SEED_BLOQUEADO,
  SEEDS_BLOCOS,
  semearEspacosDemo,
  type ContextoSeedDemo,
  type DbInsercao,
  type OpcoesSeedDemo,
  type SeedBloco,
} from './seed/index.ts'

export {
  conferirAmbienteSeed,
  DEMO_EMAILS,
  DEMO_IDS,
  MENSAGEM_SEED_BLOQUEADO,
  SEEDS_BLOCOS,
  semearEspacosDemo,
  type ContextoSeedDemo,
  type DbInsercao,
  type OpcoesSeedDemo,
  type SeedBloco,
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.AMBIENTE === 'producao' ||
    process.env.AMBIENTE !== 'teste'
  ) {
    process.stderr.write(`${MENSAGEM_SEED_BLOQUEADO}\n`)
    process.exitCode = 1
  } else if (!process.env.SEED_EMAIL_OPERADOR?.trim()) {
    process.stderr.write('Defina o operador autorizado da demonstração no ambiente.\n')
    process.exitCode = 1
  } else if (!process.env.DATABASE_URL?.trim()) {
    process.stderr.write('Defina DATABASE_URL no ambiente para rodar o seed de demonstração.\n')
    process.exitCode = 1
  } else {
    const cliente = new Client({ connectionString: process.env.DATABASE_URL.trim() })
    try {
      await cliente.connect()
      await semearEspacosDemo(drizzle(cliente), {
        emailOperador: process.env.SEED_EMAIL_OPERADOR,
        falhasAutomacoes: true,
      })
      process.stdout.write('Usuários, espaços, membros, organizações e pessoas de demonstração aplicados.\n')
    } catch {
      process.stderr.write('Carga de demonstração recusada ou indisponível; nenhum detalhe pessoal foi registrado.\n')
      process.exitCode = 1
    } finally {
      await cliente.end().catch(() => undefined)
    }
  }
}
