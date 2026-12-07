import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BLOCOS } from '../../src/pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { prepararBanco, type BancoTeste } from './preparar.ts'

describe('configuração de pacote em espacos', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco() }, 30_000)
  afterAll(async () => { await banco?.fechar() })
  beforeEach(async () => {
    await banco.db.execute(sql`delete from public.espacos where id = '019a0000-0000-7000-8000-000000009001'`)
  })

  const inserirLegado = () => banco.db.execute(sql`
    insert into public.espacos (id, nome) values ('019a0000-0000-7000-8000-000000009001', 'Espaço legado')
    returning nome, fuso, pacote_id, pacote_versao, blocos_ligados, marca
  `)

  it('mantém inserts antigos e preenche os defaults de pacote sem afetar nome e fuso', async () => {
    const resultado = await inserirLegado()
    expect(resultado.rows).toEqual([{
      nome: 'Espaço legado', fuso: 'America/Sao_Paulo', pacote_id: 'artes-marciais',
      pacote_versao: '1.0.0', blocos_ligados: BLOCOS, marca: {},
    }])
  })

  it.each([
    ['desconhecido', ['nucleo', 'financeiro']],
    ['sem núcleo', ['agenda']],
    ['duplicado', ['nucleo', 'agenda', 'agenda']],
    ['núcleo duplicado', ['nucleo', 'nucleo']],
    ['elemento nulo', ['nucleo', null]],
    ['lista vazia', []],
    ['multidimensional', [['nucleo', 'agenda']]],
  ])('rejeita configuração inválida: %s', async (_nome, blocos) => {
    await inserirLegado()
    let erro: unknown
    try {
      await banco.pglite.query('update public.espacos set blocos_ligados = $1::text[] where id = $2', [
        blocos, '019a0000-0000-7000-8000-000000009001',
      ])
    } catch (capturado) { erro = capturado }
    expect(extrairCodigoErroBanco(erro)).toBe('23514')
  })

  it('rejeita lista nula e aceita somente núcleo com marca tipada como objeto', async () => {
    await inserirLegado()
    let erro: unknown
    try {
      await banco.db.execute(sql`update public.espacos set blocos_ligados = null`)
    } catch (capturado) { erro = capturado }
    expect(extrairCodigoErroBanco(erro)).toBe('23502')
    const atualizado = await banco.db.execute(sql`
      update public.espacos set blocos_ligados = array['nucleo'], marca = '{"corPrincipal":"#123456"}'::jsonb
      returning blocos_ligados, marca
    `)
    expect(atualizado.rows).toEqual([{ blocos_ligados: ['nucleo'], marca: { corPrincipal: '#123456' } }])
  })
})

it('acrescenta o pacote aos espaços já existentes sem alterar seus registros', async () => {
  const pglite = new PGlite()
  try {
    const migrations = readMigrationFiles({ migrationsFolder: 'drizzle' })
    for (const migration of migrations.slice(0, 20)) {
      for (const comando of migration.sql) await pglite.exec(comando)
    }
    await pglite.exec(`
      insert into public.espacos (id, nome, fuso, criado_em)
      values ('019a0000-0000-7000-8000-000000009001', 'Espaço anterior', 'America/Manaus', '2026-01-01T12:00:00Z');
      insert into public.membros (espaco_id, usuario_id, nome, papel)
      values ('019a0000-0000-7000-8000-000000009001', '019a0000-0000-7000-8000-000000009011', 'Operador sintético', 'rahz');
      insert into public.demo_marcacoes (id, espaco_id, item_codigo, marcado, marcado_em)
      values ('019a0000-0000-7000-8000-000000009401', '019a0000-0000-7000-8000-000000009001', 'demo-legada', true, '2026-01-01T12:00:00Z');
    `)
    const membrosAntes = await pglite.query('select * from public.membros')
    const marcacoesAntes = await pglite.query('select * from public.demo_marcacoes')
    for (const migration of migrations.slice(20)) {
      for (const comando of migration.sql) await pglite.exec(comando)
    }
    expect((await pglite.query(`select nome, fuso, criado_em::text, pacote_id, pacote_versao, blocos_ligados, marca from public.espacos`)).rows)
      .toEqual([{
        nome: 'Espaço anterior', fuso: 'America/Manaus', criado_em: '2026-01-01 12:00:00+00',
        pacote_id: 'artes-marciais', pacote_versao: '1.0.0', blocos_ligados: BLOCOS, marca: {},
      }])
    expect(
      (await pglite.query('select espaco_id, usuario_id, nome, papel, criado_em from public.membros')).rows,
    ).toEqual(membrosAntes.rows)
    expect(
      (await pglite.query('select somente_suporte from public.membros')).rows,
    ).toEqual([{ somente_suporte: false }])
    expect((await pglite.query('select * from public.demo_marcacoes')).rows).toEqual(marcacoesAntes.rows)
  } finally { await pglite.close() }
}, 30_000)
