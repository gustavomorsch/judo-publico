import { sql } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarObservacao, gravarObservacaoFila, listarObservacoes } from './observacoes.ts'
import { gerarId } from '../nucleo/index.ts'
import { observacoes } from './observacoes-esquema.ts'

const dono: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const equipe: ContextoSessao = { ...dono, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
let banco: BancoTeste | undefined
afterEach(async () => { await banco?.fechar(); banco = undefined })
async function preparar() {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  return <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
}

it('equipe escreve observação comum e a lista mostra a mais nova primeiro, com autoria, hora e evento sem texto', async () => {
  const executar = await preparar()
  const primeira = await criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'Participou das atividades com atenção.', saude: false })
  const segunda = await criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'Correção: participou de todas as atividades.', saude: false })
  expect(primeira.ok).toBe(true)
  expect(segunda.ok).toBe(true)
  const lista = await listarObservacoes(executar, equipe, DEMO_IDS.filhoA1, 0)
  expect(lista.ok).toBe(true)
  if (!lista.ok || !primeira.ok || !segunda.ok) throw new Error('Falha na observação')
  expect(lista.dados.observacoes.slice(0, 2).map((o) => o.id)).toEqual([segunda.dados.id, primeira.dados.id])
  expect(lista.dados.observacoes[0]).toMatchObject({ autorNome: expect.any(String), criadoEm: expect.stringMatching(/^\d{4}-/), texto: 'Correção: participou de todas as atividades.' })
  const eventos = await banco!.db.execute<{ dados: unknown }>(sql`select dados from public.eventos where tipo = 'pessoas.observacao_criada' and alvo_id = ${segunda.dados.id}::uuid`)
  expect(eventos.rows).toEqual([{ dados: { observacaoId: segunda.dados.id } }])
  expect(JSON.stringify(eventos.rows)).not.toContain('Correção')
})

it('saúde fica restrita inclusive para o autor de equipe e cada abertura pelo dono audita quem leu e quando', async () => {
  const executar = await preparar()
  const criada = await criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'Relatou desconforto e pediu uma pausa.', saude: true })
  expect(criada.ok).toBe(true)
  const restrita = await listarObservacoes(executar, equipe, DEMO_IDS.filhoA1, 0)
  expect(restrita).toMatchObject({ ok: true, dados: { observacoes: [], restritas: 1, total: 0 } })
  for (let abertura = 0; abertura < 2; abertura++) {
    const lida = await listarObservacoes(executar, dono, DEMO_IDS.filhoA1, 0)
    expect(lida).toMatchObject({ ok: true, dados: { restritas: 0, total: 1, fuso: 'America/Sao_Paulo', observacoes: [{ texto: 'Relatou desconforto e pediu uma pausa.', saude: true }] } })
  }
  const auditoria = await banco!.db.execute<{ leitor_id: string; observacao_id: string; lido_em: unknown }>(sql`select leitor_id, observacao_id, lido_em from public.leituras_saude where observacao_id = ${criada.ok ? criada.dados.id : dono.usuarioId}::uuid`)
  expect(auditoria.rows).toHaveLength(2)
  for (const leitura of auditoria.rows) {
    expect(leitura).toMatchObject({ leitor_id: dono.usuarioId, observacao_id: criada.ok ? criada.dados.id : '' })
    expect(new Date(String(leitura.lido_em)).getTime()).not.toBeNaN()
  }
})

it('pagina 1.000 observações no servidor e nunca audita uma leitura comum', async () => {
  const executar = await preparar()
  await banco!.db.insert(observacoes).values(Array.from({ length: 1000 }, (_, i) => ({
    id: gerarId(), espacoId: dono.espacoId, pessoaId: DEMO_IDS.filhoA2, autorId: dono.usuarioId,
    texto: `Registro sintético de acompanhamento ${i + 1}.`, saude: false,
  })))
  const antes = await banco!.db.execute(sql`select count(*)::integer as total from public.leituras_saude`)
  const primeira = await listarObservacoes(executar, dono, DEMO_IDS.filhoA2, 0)
  const ultima = await listarObservacoes(executar, dono, DEMO_IDS.filhoA2, 49)
  expect(primeira).toMatchObject({ ok: true, dados: { total: 1000, proximaPagina: 1 } })
  expect(ultima).toMatchObject({ ok: true, dados: { total: 1000, proximaPagina: null } })
  if (!primeira.ok || !ultima.ok) throw new Error('Listagem recusada')
  expect(primeira.dados.observacoes).toHaveLength(20)
  expect(ultima.dados.observacoes).toHaveLength(20)
  expect(new Set([...primeira.dados.observacoes, ...ultima.dados.observacoes].map((o) => o.id)).size).toBe(40)
  expect((await banco!.db.execute(sql`select count(*)::integer as total from public.leituras_saude`)).rows).toEqual(antes.rows)
})

it('não grava observação para pessoa de outro espaço e valida o limite de texto', async () => {
  const executar = await preparar()
  expect(await criarObservacao(executar, equipe, DEMO_IDS.filhoB1, { texto: 'Tentativa em outro espaço.', saude: false })).toMatchObject({ ok: false, status: 404 })
  expect(await listarObservacoes(executar, equipe, DEMO_IDS.filhoB1, 0)).toMatchObject({ ok: false, status: 404 })
  expect(await criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'a'.repeat(1001), saude: false })).toMatchObject({ ok: false, status: 400 })
  expect(await criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'a'.repeat(1000), saude: false })).toMatchObject({ ok: true })
})

it('saúde não é devolvida quando a auditoria falha e observação não fica gravada quando o evento falha', async () => {
  const executar = await preparar()
  await banco!.db.execute(sql`revoke insert on public.leituras_saude from app_usuario`)
  await expect(listarObservacoes(executar, dono, DEMO_IDS.pessoaA1, 0)).rejects.toThrow()
  expect((await banco!.db.execute(sql`select count(*)::integer as total from public.leituras_saude`)).rows).toEqual([{ total: 2 }])
  await banco!.db.execute(sql`revoke insert on public.eventos from app_usuario`)
  await expect(criarObservacao(executar, equipe, DEMO_IDS.filhoA1, { texto: 'A transação precisa ser desfeita.', saude: false })).rejects.toThrow()
  expect((await banco!.db.execute(sql`select id from public.observacoes where pessoa_id = ${DEMO_IDS.filhoA1}::uuid`)).rows).toEqual([])
})

it('PRE.5: fila grava observação ligada ao compromisso, reenvio é idempotente inclusive para saúde por equipe auxiliar e lista mostra a aula de origem', async () => {
  const executar = await preparar()
  const aulaId = gerarId()
  await banco!.db.execute(sql`
    insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    values (${aulaId}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, date '2026-11-19', time '17:00', 60, 'extra')
  `)

  const idComum = gerarId()
  const idSaude = gerarId()
  const dadosComum = {
    pessoaId: DEMO_IDS.filhoA1,
    compromissoId: aulaId,
    texto: 'Teve ótimo equilíbrio na queda.',
    saude: false,
  }
  const dadosSaude = {
    pessoaId: DEMO_IDS.filhoA1,
    compromissoId: aulaId,
    texto: 'Relatou dor leve no joelho durante o aquecimento.',
    saude: true,
  }

  expect(await executar(equipe, (tx) => gravarObservacaoFila(tx, equipe, { id: idComum }, dadosComum))).toBe('aceito')
  expect(await executar(equipe, (tx) => gravarObservacaoFila(tx, equipe, { id: idComum }, dadosComum))).toBe('repetido')
  // Equipe auxiliar grava saúde sem poder reler e o reenvio do mesmo UUID v7 também vira "repetido".
  expect(await executar(equipe, (tx) => gravarObservacaoFila(tx, equipe, { id: idSaude }, dadosSaude))).toBe('aceito')
  expect(await executar(equipe, (tx) => gravarObservacaoFila(tx, equipe, { id: idSaude }, dadosSaude))).toBe('repetido')

  const gravadas = await banco!.db.execute<{ id: string; compromisso_id: string | null }>(sql`
    select id::text as id, compromisso_id::text as compromisso_id
    from public.observacoes
    where id in (${idComum}::uuid, ${idSaude}::uuid)
    order by id
  `)
  expect(gravadas.rows).toHaveLength(2)
  expect(gravadas.rows.every((r) => r.compromisso_id === aulaId)).toBe(true)

  // Um único evento por observação, levando só observacaoId (nunca texto ou saúde).
  const eventos = await banco!.db.execute<{ alvo_id: string; dados: unknown }>(sql`
    select alvo_id::text as alvo_id, dados
    from public.eventos
    where tipo = 'pessoas.observacao_criada'
      and alvo_id in (${idComum}::uuid, ${idSaude}::uuid)
  `)
  expect(eventos.rows).toHaveLength(2)
  expect(JSON.stringify(eventos.rows)).not.toContain('joelho')
  expect(JSON.stringify(eventos.rows)).not.toContain('saude')

  // Ficha retorna a aula de origem; auxiliar vê só a comum + contagem restrita; dono vê ambas com compromisso.
  const listaEquipe = await listarObservacoes(executar, equipe, DEMO_IDS.filhoA1, 0)
  expect(listaEquipe).toMatchObject({
    ok: true,
    dados: {
      total: 1,
      restritas: 1,
      observacoes: [
        {
          id: idComum,
          compromisso: { id: aulaId, dia: '2026-11-19', horaInicio: '17:00' },
        },
      ],
    },
  })

  const listaDono = await listarObservacoes(executar, dono, DEMO_IDS.filhoA1, 0)
  expect(listaDono).toMatchObject({
    ok: true,
    dados: {
      total: 2,
      restritas: 0,
      observacoes: expect.arrayContaining([
        expect.objectContaining({
          id: idSaude,
          saude: true,
          compromisso: { id: aulaId, dia: '2026-11-19', horaInicio: '17:00' },
        }),
        expect.objectContaining({
          id: idComum,
          saude: false,
          compromisso: { id: aulaId, dia: '2026-11-19', horaInicio: '17:00' },
        }),
      ]),
    },
  })
})

it('PRE.5: fila recusa UUID não v7, pessoa ou compromisso fora do acesso e colisão de UUID entre espaços sem revelar existência', async () => {
  const executar = await preparar()
  const outroGrupo = gerarId()
  const aulaOutroGrupo = gerarId()
  await banco!.db.execute(sql`
    insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
    values (${outroGrupo}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Turma Sem Acesso', ARRAY[2], time '18:00', 60, date '2026-01-01')
  `)
  await banco!.db.execute(sql`
    insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    values (${aulaOutroGrupo}::uuid, ${DEMO_IDS.espacoA}::uuid, ${outroGrupo}::uuid, ${DEMO_IDS.localColegioX}::uuid, date '2026-11-19', time '18:00', 60, 'extra')
  `)

  // UUID v4 (não v7) -> recusado
  await expect(
    executar(equipe, (tx) =>
      gravarObservacaoFila(
        tx,
        equipe,
        { id: '550e8400-e29b-41d4-a716-446655440000' },
        { pessoaId: DEMO_IDS.filhoA1, compromissoId: aulaOutroGrupo, texto: 'Teste', saude: false },
      ),
    ),
  ).rejects.toMatchObject({ codigo: 'ID_INVALIDO' })

  // Equipe tem acesso à pessoa filhoA1, mas NÃO tem acesso ao compromisso de outroGrupo -> recusado sem revelar
  await expect(
    executar(equipe, (tx) =>
      gravarObservacaoFila(
        tx,
        equipe,
        { id: gerarId() },
        { pessoaId: DEMO_IDS.filhoA1, compromissoId: aulaOutroGrupo, texto: 'Sem acesso à aula', saude: false },
      ),
    ),
  ).rejects.toMatchObject({ codigo: 'ITEM_RECUSADO' })

  // Pessoa de outro espaço -> recusado sem revelar
  await expect(
    executar(dono, (tx) =>
      gravarObservacaoFila(
        tx,
        dono,
        { id: gerarId() },
        { pessoaId: DEMO_IDS.filhoB1, compromissoId: aulaOutroGrupo, texto: 'Outro espaço', saude: false },
      ),
    ),
  ).rejects.toMatchObject({ codigo: 'ITEM_RECUSADO' })

  // Colisão de UUID com observação de outro espaço -> recusado (não vira repetido)
  const donoB: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
  const aulaB = gerarId()
  await banco!.db.execute(sql`
    insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
    values (${aulaB}::uuid, ${DEMO_IDS.espacoB}::uuid, ${DEMO_IDS.grupoB}::uuid, ${DEMO_IDS.localB}::uuid, date '2026-11-19', time '17:00', 60, 'extra')
  `)
  await expect(
    executar(donoB, (tx) =>
      gravarObservacaoFila(
        tx,
        donoB,
        { id: DEMO_IDS.observacaoA },
        { pessoaId: DEMO_IDS.pessoaB1, compromissoId: aulaB, texto: 'Colisão cruzada', saude: false },
      ),
    ),
  ).rejects.toMatchObject({ codigo: 'ITEM_RECUSADO' })
})
