import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { prepararBanco, type BancoTeste } from './preparar'

describe('banco em memória com PGlite e migrations do Drizzle', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('aplica todas as migrations do zero, cria o schema privado e responde select now()', async () => {
    banco = await prepararBanco()

    const schemas = await banco.db.execute<{ schema_name: string }>(
      sql`select schema_name from information_schema.schemata where schema_name = 'privado'`,
    )
    expect(schemas.rows).toEqual([{ schema_name: 'privado' }])

    const agora = await banco.db.execute<{ hora: Date | string }>(sql`select now() as hora`)
    const valor = agora.rows[0]?.hora
    const data = valor instanceof Date ? valor : new Date(String(valor ?? ''))
    expect(Number.isNaN(data.getTime())).toBe(false)
  })
})
