import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { gerarId } from '../../src/blocos/nucleo'
import { prepararBanco, type BancoTeste } from '../banco/preparar'
import { CENARIO_DEMO, verificarIsolamento } from './motor'

describe('vazamento proposital (prova do teste genérico de isolamento)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('fica vermelho quando uma tabela no public com espaco_id tem política using (true)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await banco.db.execute(sql`
      create table public.teste_vazamento (
        id uuid primary key,
        espaco_id uuid not null,
        texto text not null
      )
    `)
    await banco.db.execute(sql`alter table public.teste_vazamento enable row level security`)
    await banco.db.execute(sql`grant select on table public.teste_vazamento to app_usuario`)
    await banco.db.execute(sql`
      create policy vazamento_aberto on public.teste_vazamento
        for select to app_usuario
        using (true)
    `)
    await banco.db.execute(sql`
      insert into public.teste_vazamento (id, espaco_id, texto)
      values
        (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'dado do espaço A'),
        (${gerarId()}::uuid, ${DEMO_IDS.espacoB}::uuid, 'dado do espaço B')
    `)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)

    expect(resultado.tabelasTestadas).toContain('teste_vazamento')
    expect(resultado.aprovado).toBe(false)
    expect(resultado.violacoes.some((v) => v.includes('teste_vazamento') && v.includes('dono do espaço A'))).toBe(true)
    expect(resultado.violacoes.some((v) => v.includes('teste_vazamento') && v.includes('membro dos dois com B ativo'))).toBe(true)
    expect(resultado.violacoes.some((v) => v.includes('teste_vazamento') && v.includes('sem sessão'))).toBe(true)
  })

  it('fica vermelho quando uma tabela gravável isola SELECT mas tem política INSERT com with check (true)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await banco.db.execute(sql`
      create table public.teste_vazamento_gravacao (
        id uuid primary key,
        espaco_id uuid not null,
        texto text not null
      )
    `)
    await banco.db.execute(sql`alter table public.teste_vazamento_gravacao enable row level security`)
    await banco.db.execute(sql`grant select, insert, update on table public.teste_vazamento_gravacao to app_usuario`)
    await banco.db.execute(sql`
      create policy vazamento_select_ok on public.teste_vazamento_gravacao
        for select to app_usuario
        using (
          espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
          and privado.e_membro(espaco_id)
        )
    `)
    await banco.db.execute(sql`
      create policy vazamento_insert_aberto on public.teste_vazamento_gravacao
        for insert to app_usuario
        with check (true)
    `)
    await banco.db.execute(sql`
      create policy vazamento_update_ok on public.teste_vazamento_gravacao
        for update to app_usuario
        using (
          espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
          and privado.e_membro(espaco_id)
        )
        with check (
          espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
          and privado.e_membro(espaco_id)
        )
    `)
    await banco.db.execute(sql`
      insert into public.teste_vazamento_gravacao (id, espaco_id, texto)
      values
        (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'dado A'),
        (${gerarId()}::uuid, ${DEMO_IDS.espacoB}::uuid, 'dado B')
    `)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)

    expect(resultado.tabelasGravaveisTestadas).toContain('teste_vazamento_gravacao')
    expect(resultado.aprovado).toBe(false)
    expect(
      resultado.violacoes.some(
        (v) => v.includes('teste_vazamento_gravacao') && v.includes('INSERT no espaço B'),
      ),
    ).toBe(true)
  })

  it('fica vermelho e informa erro inesperado quando INSERT cruzado falha por 23505 em vez de 42501', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await banco.db.execute(sql`
      create table public.teste_erro_mascarado (
        id uuid primary key,
        espaco_id uuid not null,
        codigo text not null unique
      )
    `)
    await banco.db.execute(sql`alter table public.teste_erro_mascarado enable row level security`)
    await banco.db.execute(sql`grant select, insert on table public.teste_erro_mascarado to app_usuario`)
    await banco.db.execute(sql`
      create policy mascarado_select_ok on public.teste_erro_mascarado
        for select to app_usuario
        using (
          espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
          and privado.e_membro(espaco_id)
        )
    `)
    await banco.db.execute(sql`
      create policy mascarado_insert_aberto on public.teste_erro_mascarado
        for insert to app_usuario
        with check (true)
    `)
    await banco.db.execute(sql`
      insert into public.teste_erro_mascarado (id, espaco_id, codigo)
      values
        (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'COD-A'),
        (${gerarId()}::uuid, ${DEMO_IDS.espacoB}::uuid, 'COD-B')
    `)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)

    expect(resultado.aprovado).toBe(false)
    expect(
      resultado.violacoes.some(
        (v) => v.includes('teste_erro_mascarado') && v.includes('23505'),
      ),
    ).toBe(true)
  })

  it('fica vermelho quando uma tabela acessível por app_sistema tem política using (true) with check (true)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await banco.db.execute(sql`
      create table public.teste_vazamento_sistema (
        id uuid primary key,
        espaco_id uuid not null,
        texto text not null
      )
    `)
    await banco.db.execute(sql`alter table public.teste_vazamento_sistema enable row level security`)
    await banco.db.execute(sql`grant select on table public.teste_vazamento_sistema to app_usuario`)
    await banco.db.execute(sql`grant select, insert, update on table public.teste_vazamento_sistema to app_sistema`)
    await banco.db.execute(sql`
      create policy vazamento_sys_usuario_ok on public.teste_vazamento_sistema
        for select to app_usuario
        using (
          espaco_id = nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
          and privado.e_membro(espaco_id)
        )
    `)
    await banco.db.execute(sql`
      create policy vazamento_sys_aberto on public.teste_vazamento_sistema
        for all to app_sistema
        using (true)
        with check (true)
    `)
    await banco.db.execute(sql`
      insert into public.teste_vazamento_sistema (id, espaco_id, texto)
      values
        (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'sys A'),
        (${gerarId()}::uuid, ${DEMO_IDS.espacoB}::uuid, 'sys B')
    `)

    const resultado = await verificarIsolamento(banco, CENARIO_DEMO)

    expect(resultado.tabelasSistemaTestadas).toContain('teste_vazamento_sistema')
    expect(resultado.tabelasSistemaGravaveisTestadas).toContain('teste_vazamento_sistema')
    expect(resultado.aprovado).toBe(false)
    expect(
      resultado.violacoes.some(
        (v) => v.includes('teste_vazamento_sistema') && v.includes('app_sistema com espaço A'),
      ),
    ).toBe(true)
    expect(
      resultado.violacoes.some(
        (v) => v.includes('teste_vazamento_sistema') && v.includes('app_sistema') && v.includes('INSERT no espaço B'),
      ),
    ).toBe(true)
  })
})
