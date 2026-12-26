import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { checarTabelas, lerConfigBancoProjeto } from '../../scripts/checar-tabelas.ts'
import { tabelasGlobais } from '../../scripts/tabelas-globais.ts'
import { prepararBanco, type BancoTeste } from './preparar'

describe('checar:tabelas', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('lê tabela_espaco e coluna_espaco do fabrica.toml sem fixar nomes no código', () => {
    expect(lerConfigBancoProjeto()).toEqual({
      tabelaEspaco: 'espacos',
      colunaEspaco: 'espaco_id',
    })
  })

  it('aprova as tabelas reais criadas pelas migrations (aceites, acessos_suporte, compromissos, contratos_equipe, demo_marcacoes, espacos, eventos, grupos, links_acesso, locais, membros, niveis, organizacoes, pessoas, presencas, progressoes, relacoes, tarefas, termo_versoes, termos e vinculos com RLS)', async () => {
    banco = await prepararBanco()
    const resultado = await checarTabelas(banco.pglite)

    expect(resultado).toEqual({
      aprovado: true,
      tabelasVerificadas: 53,
      violacoes: [],
    })
  })

  it('reprova a tabela raiz de espaços se a RLS for desligada', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`alter table public.espacos disable row level security`)

    const resultado = await checarTabelas(banco.pglite)

    expect(resultado.aprovado).toBe(false)
    expect(resultado.violacoes).toEqual([
      { tabela: 'espacos', motivo: 'sem RLS habilitada' },
    ])
  })

  it('recusa tabela nova no public sem espaco_id e informa o nome dela', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`create table public.teste_sem_espaco (id uuid primary key)`)
    await banco.db.execute(sql`alter table public.teste_sem_espaco enable row level security`)

    const resultado = await checarTabelas(banco.pglite)

    expect(resultado.aprovado).toBe(false)
    expect(resultado.violacoes).toEqual([
      { tabela: 'teste_sem_espaco', motivo: 'sem coluna espaco_id' },
    ])
  })

  it('recusa tabela no public com espaco_id mas sem RLS habilitada', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`create table public.teste_sem_rls (id uuid primary key, espaco_id uuid not null)`)

    const resultado = await checarTabelas(banco.pglite)

    expect(resultado.aprovado).toBe(false)
    expect(resultado.violacoes).toEqual([
      { tabela: 'teste_sem_rls', motivo: 'sem RLS habilitada' },
    ])
  })

  it('aprova tabela no public com espaco_id e RLS habilitada', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`create table public.teste_valida (id uuid primary key, espaco_id uuid not null)`)
    await banco.db.execute(sql`alter table public.teste_valida enable row level security`)

    const resultado = await checarTabelas(banco.pglite)

    expect(resultado).toEqual({
      aprovado: true,
      tabelasVerificadas: 54,
      violacoes: [],
    })
  })

  it('mantém as tabelas de login no schema auth fora do public e checar:tabelas verde', async () => {
    banco = await prepararBanco()

    const tabelasAuth = await banco.pglite.query<{ tablename: string }>(
      `select tablename from pg_catalog.pg_tables where schemaname = 'auth' order by tablename`,
    )
    expect(tabelasAuth.rows.map((r) => r.tablename)).toEqual([
      'account',
      'limites_login',
      'session',
      'two_factor',
      'user',
      'verification',
    ])

    const resultado = await checarTabelas(banco.pglite)
    expect(resultado).toEqual({
      aprovado: true,
      tabelasVerificadas: 53,
      violacoes: [],
    })
  })

  it('ignora tabelas do schema privado e tabelas declaradas como globais', async () => {
    banco = await prepararBanco()
    await banco.db.execute(sql`create table privado.tecnica (id uuid primary key)`)
    await banco.db.execute(sql`create table public.catalogo_teste (id uuid primary key)`)

    const resultado = await checarTabelas(banco.pglite, [
      ...tabelasGlobais,
      { nome: 'catalogo_teste', motivo: 'catálogo só leitura' },
    ])

    expect(resultado).toEqual({
      aprovado: true,
      tabelasVerificadas: 53,
      violacoes: [],
    })
  })
})
