import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'

export interface BancoTeste {
  pglite: PGlite
  db: PgliteDatabase
  fechar: () => Promise<void>
}

export async function prepararBanco(
  pastaMigrations = resolve(process.cwd(), 'drizzle'),
): Promise<BancoTeste> {
  const pglite = new PGlite()
  const db = drizzle(pglite)
  await migrate(db, { migrationsFolder: pastaMigrations })
  return {
    pglite,
    db,
    fechar: () => pglite.close(),
  }
}
