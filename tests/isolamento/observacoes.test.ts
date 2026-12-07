import { sql } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { gravarObservacaoFila, listarObservacoes } from '../../src/blocos/pessoas/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'

let banco: BancoTeste | undefined
afterEach(async () => { await banco?.fechar(); banco = undefined })

it('cria observações e auditoria de saúde com RLS e sem UPDATE ou DELETE para app_usuario', async () => {
  banco = await prepararBanco()
  const resultado = await banco.db.execute<{ nome: string; rls: boolean; atualizar: boolean; apagar: boolean }>(sql`
    select c.relname as nome, c.relrowsecurity as rls,
      pg_catalog.has_table_privilege('app_usuario', c.oid, 'UPDATE') as atualizar,
      pg_catalog.has_table_privilege('app_usuario', c.oid, 'DELETE') as apagar
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('observacoes', 'leituras_saude') order by c.relname
  `)
  expect(resultado.rows).toEqual([
    { nome: 'leituras_saude', rls: true, atualizar: false, apagar: false },
    { nome: 'observacoes', rls: true, atualizar: false, apagar: false },
  ])
})

it('RLS isola comuns e saúde com os quatro usuários, sem permitir autoria, leitura ou auditoria forjada', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const dono: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
  const equipe: ContextoSessao = { ...dono, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
  const comum = gerarId(), saude = gerarId()
  await comTransacaoNoBanco(banco.db, equipe, async (tx) => {
    for (const [id, marcada] of [[comum, false], [saude, true]] as const) {
      await tx.execute(sql`insert into public.observacoes (id, espaco_id, pessoa_id, texto, saude, autor_id)
        values (${id}::uuid, ${dono.espacoId}::uuid, ${DEMO_IDS.filhoA1}::uuid, 'Registro sintético para isolamento.', ${marcada}, ${equipe.usuarioId}::uuid)`)
    }
  })
  const perfis = [
    { contexto: dono, ids: [comum, saude], restritas: 0 },
    { contexto: equipe, ids: [comum], restritas: 1 },
    { contexto: { ...dono, espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.donoB }, ids: [], restritas: 0 },
    { contexto: { ...dono, usuarioId: DEMO_IDS.membroAmbos, papel: 'rahz' as const }, ids: [comum, saude], restritas: 0 },
    { contexto: { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.membroAmbos, papel: 'rahz' as const }, ids: [], restritas: 0 },
  ]
  for (const perfil of perfis) {
    await comTransacaoNoBanco(banco.db, perfil.contexto, async (tx) => {
      const linhas = await tx.execute<{ id: string }>(sql`select id from public.observacoes where pessoa_id = ${DEMO_IDS.filhoA1}::uuid`)
      expect(linhas.rows.map((r) => r.id).sort()).toEqual(perfil.ids.sort())
      const contagem = await tx.execute(sql`select privado.contar_saude_restrita(${DEMO_IDS.filhoA1}::uuid) as total`)
      expect(contagem.rows).toEqual([{ total: perfil.restritas }])
    })
  }
  await banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    expect((await tx.execute(sql`select id from public.observacoes`)).rows).toEqual([])
    expect((await tx.execute(sql`select privado.contar_saude_restrita(${DEMO_IDS.filhoA1}::uuid) as total`)).rows).toEqual([{ total: 0 }])
  })
  const negar = async (contexto: ContextoSessao, consulta: ReturnType<typeof sql>, codigo: string) => {
    let erro: unknown
    try { await comTransacaoNoBanco(banco!.db, contexto, (tx) => tx.execute(consulta)) } catch (e) { erro = e }
    expect(extrairCodigoErroBanco(erro)).toBe(codigo)
  }
  for (const comando of [sql`update public.observacoes set texto = 'Alteração' where id = ${comum}::uuid`, sql`delete from public.observacoes where id = ${comum}::uuid`]) await negar(dono, comando, '42501')
  await negar(equipe, sql`insert into public.observacoes(id, espaco_id, pessoa_id, texto, autor_id) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, ${DEMO_IDS.filhoA1}::uuid, 'Forjada', ${dono.usuarioId}::uuid)`, '42501')
  await negar(dono, sql`insert into public.observacoes(id, espaco_id, pessoa_id, texto, autor_id) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, ${DEMO_IDS.filhoB1}::uuid, 'Cruzada', ${dono.usuarioId}::uuid)`, '23503')
  await negar(equipe, sql`insert into public.leituras_saude(id, espaco_id, observacao_id, leitor_id) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, ${saude}::uuid, ${equipe.usuarioId}::uuid)`, '42501')
  await negar(dono, sql`insert into public.leituras_saude(id, espaco_id, observacao_id, leitor_id) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, ${saude}::uuid, ${equipe.usuarioId}::uuid)`, '42501')
  await negar(dono, sql`insert into public.leituras_saude(id, espaco_id, observacao_id, leitor_id) values (${gerarId()}::uuid, ${dono.espacoId}::uuid, ${comum}::uuid, ${dono.usuarioId}::uuid)`, '42501')
  expect((await banco.db.execute(sql`select texto from public.observacoes where id = ${comum}::uuid`)).rows).toEqual([{ texto: 'Registro sintético para isolamento.' }])
})

it('gatilhos impedem mudar o espaço mesmo com privilégio administrativo, e auditoria não pode ser editada nem apagada pelo app', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  for (const [tabela, id] of [['observacoes', DEMO_IDS.observacaoA], ['leituras_saude', DEMO_IDS.leituraSaudeA]]) {
    let erro: unknown
    try { await banco.db.execute(sql`update public.${sql.identifier(tabela!)} set espaco_id = ${DEMO_IDS.espacoB}::uuid where id = ${id}::uuid`) } catch (e) { erro = e }
    expect(extrairCodigoErroBanco(erro)).toBe('42501')
    expect((await banco.db.execute(sql`select espaco_id from public.${sql.identifier(tabela!)} where id = ${id}::uuid`)).rows).toEqual([{ espaco_id: DEMO_IDS.espacoA }])
  }
  for (const consulta of [sql`update public.leituras_saude set lido_em = now()`, sql`delete from public.leituras_saude`]) {
    let erro: unknown
    try { await comTransacaoNoBanco(banco.db, { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }, (tx) => tx.execute(consulta)) } catch (e) { erro = e }
    expect(extrairCodigoErroBanco(erro)).toBe('42501')
  }
})

it('PRE.5: RLS bloqueia inserção com compromisso de grupo fora da alocação, isola saúde criada pela fila entre os quatro usuários e restringe observacao_ja_existe_no_espaco', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

  const donoA: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
  const equipeA: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
  const donoB: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
  const ambosA: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
  const ambosB: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }

  const aulaA = gerarId()
  const outroGrupoA = gerarId()
  const aulaOutroGrupoA = gerarId()
  await banco.db.execute(sql`
    insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    values (${aulaA}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, date '2026-11-19', time '17:00', 60, 'extra')
  `)
  await banco.db.execute(sql`
    insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
    values (${outroGrupoA}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Outro Grupo Isolamento', ARRAY[3], time '19:00', 60, date '2026-01-01')
  `)
  await banco.db.execute(sql`
    insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    values (${aulaOutroGrupoA}::uuid, ${DEMO_IDS.espacoA}::uuid, ${outroGrupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, date '2026-11-19', time '19:00', 60, 'extra')
  `)

  // SQL direto como equipeA tentando inserir observação para filhoA1 ligada a compromisso de outroGrupoA -> 42501 na RLS (migration 0080).
  let erroRls: unknown
  try {
    await executar(equipeA, (tx) =>
      tx.execute(sql`
        insert into public.observacoes (id, espaco_id, pessoa_id, compromisso_id, texto, saude, autor_id)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.filhoA1}::uuid, ${aulaOutroGrupoA}::uuid, 'Tentativa fora da turma', false, ${DEMO_IDS.equipeA}::uuid)
      `),
    )
  } catch (e) {
    erroRls = e
  }
  expect(extrairCodigoErroBanco(erroRls)).toBe('42501')

  // Equipe auxiliar cria observação de saúde pela fila ligada à aulaA.
  const obsSaudeId = gerarId()
  expect(
    await executar(equipeA, (tx) =>
      gravarObservacaoFila(
        tx,
        equipeA,
        { id: obsSaudeId },
        { pessoaId: DEMO_IDS.filhoA1, compromissoId: aulaA, texto: 'Informação restrita da chamada.', saude: true },
      ),
    ),
  ).toBe('aceito')

  // Quatro usuários: donoA e ambosA leem; equipeA auxiliar vê só contagem restrita; donoB e ambosB não veem nada.
  expect(await listarObservacoes(executar, donoA, DEMO_IDS.filhoA1, 0)).toMatchObject({
    ok: true,
    dados: {
      restritas: 0,
      observacoes: [expect.objectContaining({ id: obsSaudeId, saude: true, compromisso: { id: aulaA, dia: '2026-11-19', horaInicio: '17:00' } })],
    },
  })
  expect(await listarObservacoes(executar, ambosA, DEMO_IDS.filhoA1, 0)).toMatchObject({
    ok: true,
    dados: { restritas: 0, observacoes: [expect.objectContaining({ id: obsSaudeId, saude: true })] },
  })
  expect(await listarObservacoes(executar, equipeA, DEMO_IDS.filhoA1, 0)).toMatchObject({
    ok: true,
    dados: { observacoes: [], restritas: 1, total: 0 },
  })
  expect(await listarObservacoes(executar, donoB, DEMO_IDS.filhoA1, 0)).toMatchObject({ ok: false, status: 404 })
  expect(await listarObservacoes(executar, ambosB, DEMO_IDS.filhoA1, 0)).toMatchObject({ ok: false, status: 404 })

  // Promovendo equipeA para titular do grupoA, passa a ler a observação de saúde ligada à aula.
  await banco.db.execute(sql`update public.alocacoes set papel = 'titular' where espaco_id = ${DEMO_IDS.espacoA}::uuid and grupo_id = ${DEMO_IDS.grupoA}::uuid`)
  expect(await listarObservacoes(executar, equipeA, DEMO_IDS.filhoA1, 0)).toMatchObject({
    ok: true,
    dados: { restritas: 0, observacoes: [expect.objectContaining({ id: obsSaudeId, saude: true })] },
  })

  // Privilégios da função privado.observacao_ja_existe_no_espaco e comportamento sem contexto.
  const privs = await banco.db.execute<{ papel: string; pode: boolean }>(sql`
    select papel,
      pg_catalog.has_function_privilege(papel, 'privado.observacao_ja_existe_no_espaco(uuid, uuid)', 'EXECUTE') as pode
    from unnest(ARRAY['app_usuario', 'app_auth', 'app_sistema', 'app_publico']) as papel
  `)
  expect(privs.rows).toEqual([
    { papel: 'app_usuario', pode: true },
    { papel: 'app_auth', pode: false },
    { papel: 'app_sistema', pode: false },
    { papel: 'app_publico', pode: false },
  ])

  await banco.db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_usuario`)
    expect(
      (await tx.execute(sql`select privado.observacao_ja_existe_no_espaco(${obsSaudeId}::uuid, ${DEMO_IDS.filhoA1}::uuid) as existe`)).rows,
    ).toEqual([{ existe: false }])
  })
})
