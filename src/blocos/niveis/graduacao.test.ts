import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId } from '../nucleo/index.ts'
import { criarRotasNiveis } from './rotas.ts'
import { concederNivelDaAvaliacaoNoBanco, corrigirProgressaoNoBanco } from './avaliacao.ts'
import { desfazerGraduacao, historicoGraduacao, prepararGraduacao, registrarGraduacaoLote } from './graduacao.ts'
import { nivelAtual, registrarProgressao, type ExecutorTransacaoNiveis } from './servico.ts'
import { Hono } from 'hono'

const DONO: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE: ContextoSessao = { ...DONO, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
const OUTRO: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AGORA = new Date('2026-11-30T15:00:00Z')
let banco: BancoTeste
let executar: ExecutorTransacaoNiveis
beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  executar = (ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  const dados = await preparar()
  await registrarProgressao(executar, DONO, { pessoaId: DEMO_IDS.filhoA1, nivelId: dados.niveis[0]!.id, concedidaEm: '2026-08-01', origem: 'manual' }, { agora: new Date('2026-08-01T15:00:00Z') })
})
afterEach(async () => { await banco?.fechar() })
async function preparar(pessoaId: string = DEMO_IDS.filhoA1) {
  const r = await prepararGraduacao(executar, DONO, { pessoaId, pagina: 0 }, AGORA)
  if (!r.ok) throw new Error(r.message)
  return r.dados
}
async function entrada(pessoaId: string = DEMO_IDS.filhoA1) {
  const p = await preparar(pessoaId)
  const c = p.candidatos[0]!
  return { concedidaEm: p.hoje, itens: [{ pessoaId, nivelId: c.proximoNivelId!, progressaoAtualId: c.progressaoAtualId }] }
}
async function registrarHoje() {
  const r = await registrarGraduacaoLote(executar, DONO, await entrada(), AGORA)
  expect(r.ok).toBe(true)
  if (!r.ok || !('ids' in r.dados)) throw new Error('Falha ao registrar')
  const id = r.dados.ids[0]!
  // Relógio do registro fixo, sem depender da data do computador do teste.
  await banco.db.execute(sql`update public.progressoes set criado_em = ${AGORA.toISOString()}::timestamptz where id = ${id}::uuid`)
  return id
}

describe('NIV.2 graduação e correção', () => {
  it('CA1 e CA3: seis pessoas recebem o próximo nível de cada uma e um evento por pessoa', async () => {
    const ids = Array.from({ length: 6 }, () => gerarId())
    const p = await preparar()
    const primeira = p.niveis[0]!, segunda = p.niveis[1]!, terceira = p.niveis[2]!
    for (const [i, pessoaId] of ids.entries()) {
      await banco.db.execute(sql`insert into public.pessoas(id, espaco_id, nome) values (${pessoaId}::uuid, ${DONO.espacoId}::uuid, ${`Pessoa sintética ${i}`})`)
      expect((await registrarProgressao(executar, DONO, { pessoaId, nivelId: i % 2 ? segunda.id : primeira.id, concedidaEm: '2026-08-01', origem: 'manual' }, { agora: AGORA })).ok).toBe(true)
    }
    const itens = []
    for (const pessoaId of ids) itens.push((await entrada(pessoaId)).itens[0]!)
    const r = await registrarGraduacaoLote(executar, DONO, { concedidaEm: '2026-11-30', itens }, AGORA)
    expect(r.ok).toBe(true)
    for (const [i, pessoaId] of ids.entries()) expect((await nivelAtual(executar, DONO, pessoaId, { agora: AGORA }))?.nivel.id).toBe(i % 2 ? terceira.id : segunda.id)
    const eventos = await banco.db.execute<{ dados: Record<string, unknown> }>(sql`select dados from public.eventos where tipo = 'niveis.progressao_registrada' and pessoa_id = any(${`{${ids.join(',')}}`}::uuid[]) and dados->>'origem' = 'exame'`)
    expect(eventos.rows).toHaveLength(6)
    expect(eventos.rows.every((e) => Object.keys(e.dados).sort().join(',') === 'nivelId,origem')).toBe(true)
    expect((await registrarGraduacaoLote(executar, DONO, { concedidaEm: '2026-11-30', itens }, AGORA)).ok).toBe(false)
  })
  it('CA2: atual mostra meses completos, histórico e paginação sem misturar pessoas', async () => {
    const r = await historicoGraduacao(executar, DONO, DEMO_IDS.filhoA1, 0, AGORA)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.dados.atual).not.toBeNull()
    expect(r.dados.atual?.meses).toBe(3)
    expect(r.dados.historico[0]?.nivel).toEqual(r.dados.atual?.nivel)
    expect(r.dados.proximaPagina).toBeNull()
  })
  it('CA4: desfazer acrescenta correção, preserva o original e impede repetição', async () => {
    const anterior = await nivelAtual(executar, DONO, DEMO_IDS.filhoA1, { agora: AGORA })
    const entradaAntiga = await entrada()
    const id = await registrarHoje()
    const antes = await historicoGraduacao(executar, DONO, DEMO_IDS.filhoA1, 0, AGORA)
    expect(antes.ok && antes.dados.historico[0]?.podeDesfazer).toBe(true)
    const r = await desfazerGraduacao(executar, DONO, id, AGORA)
    expect(r.ok).toBe(true)
    expect(await nivelAtual(executar, DONO, DEMO_IDS.filhoA1, { agora: AGORA })).toEqual(anterior)
    const preparacao = await preparar()
    expect(preparacao.candidatos[0]?.atual).toEqual(anterior)
    if (!r.ok) return
    expect(preparacao.candidatos[0]?.progressaoAtualId).toBe(r.dados.id)
    const historico = await historicoGraduacao(executar, DONO, DEMO_IDS.filhoA1, 0, AGORA)
    expect(historico).toMatchObject({ ok: true, dados: { atual: anterior, historico: [
      expect.objectContaining({ origem: 'correcao', concedidaEm: '2026-11-30' }),
      expect.objectContaining({ id, origem: 'exame', concedidaEm: '2026-11-30' }),
      expect.objectContaining({ origem: 'manual', concedidaEm: '2026-08-01' }),
    ] } })
    const res = await banco.db.execute<{ origem: string; corrige_id: string | null }>(sql`select origem, corrige_id from public.progressoes where id = ${id}::uuid or corrige_id = ${id}::uuid`)
    expect(res.rows).toHaveLength(2)
    expect(res.rows).toContainEqual({ origem: 'correcao', corrige_id: id })
    expect((await desfazerGraduacao(executar, DONO, id, AGORA)).ok).toBe(false)
    expect(await registrarGraduacaoLote(executar, DONO, entradaAntiga, AGORA)).toMatchObject({ ok: false, status: 409 })
    const segunda = await registrarGraduacaoLote(executar, DONO, await entrada(), new Date('2026-11-30T15:01:00Z'))
    expect(segunda.ok).toBe(true)
    if (!segunda.ok) return
    expect((await desfazerGraduacao(executar, DONO, segunda.dados.ids[0]!, new Date('2026-11-30T15:02:00Z'))).ok).toBe(true)
    expect(await nivelAtual(executar, DONO, DEMO_IDS.filhoA1, { agora: AGORA })).toEqual(anterior)
    expect((await preparar()).candidatos[0]?.atual).toEqual(anterior)
  })
  it('EVT.4: depois de corrigir a aprovação de quem não tinha nível, o primeiro nível pode ser registrado', async () => {
    const pessoaId = gerarId()
    await banco.db.execute(sql`insert into public.pessoas(id, espaco_id, nome) values (${pessoaId}::uuid, ${DONO.espacoId}::uuid, 'Pessoa sintética')`)
    const primeiro = (await preparar()).niveis[0]!.id
    const aprovada = await executar(DONO, (tx) => concederNivelDaAvaliacaoNoBanco(tx, DONO, pessoaId, { data: '2026-11-30', dataLista: '2026-11-30' }, AGORA))
    if (!aprovada.ok || !aprovada.dados) throw new Error('A aprovação deveria registrar o nível.')
    const { id } = aprovada.dados
    expect((await nivelAtual(executar, DONO, pessoaId, { agora: AGORA }))?.nivel.id).toBe(primeiro)
    expect(await executar(DONO, (tx) => corrigirProgressaoNoBanco(tx, DONO, id, new Date('2026-11-30T15:01:00Z')))).not.toBeNull()

    const depois = new Date('2026-11-30T15:02:00Z')
    expect((await preparar(pessoaId)).candidatos[0]).toMatchObject({ atual: null, proximoNivelId: primeiro })
    expect(await registrarGraduacaoLote(executar, DONO, await entrada(pessoaId), depois)).toMatchObject({ ok: true })
    expect((await nivelAtual(executar, DONO, pessoaId, { agora: AGORA }))?.nivel.id).toBe(primeiro)
    // O nível que já é o vigente continua recusado.
    const repetida = await entrada(pessoaId)
    repetida.itens[0]!.nivelId = primeiro
    expect(await registrarGraduacaoLote(executar, DONO, repetida, depois)).toMatchObject({ ok: false, status: 409, message: 'Escolha um nível diferente do atual.' })
  })
  it('CA4: prazo termina na meia-noite da escola, não na meia-noite UTC', async () => {
    const id = await registrarHoje()
    expect((await historicoGraduacao(executar, DONO, DEMO_IDS.filhoA1, 0, new Date('2026-12-01T02:59:00Z')))).toMatchObject({ ok: true, dados: { historico: expect.arrayContaining([expect.objectContaining({ id, podeDesfazer: true })]) } })
    expect(await desfazerGraduacao(executar, DONO, id, new Date('2026-12-01T03:00:00Z'))).toMatchObject({ ok: false, status: 409 })
  })
  it('lote inválido reverte as progressões e eventos anteriores da mesma transação', async () => {
    const e = await entrada()
    const pessoaInvalida = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const antes = await banco.db.execute<{ total: number }>(sql`select count(*)::integer as total from public.eventos`)
    const r = await registrarGraduacaoLote(executar, DONO, { ...e, itens: [...e.itens, { pessoaId: pessoaInvalida, nivelId: e.itens[0]!.nivelId, progressaoAtualId: null }] }, AGORA)
    expect(r).toMatchObject({ ok: false, status: 404 })
    expect((await banco.db.execute(sql`select count(*)::integer as total from public.eventos`)).rows).toEqual(antes.rows)
    expect((await preparar()).candidatos[0]?.progressaoAtualId).toBe(e.itens[0]?.progressaoAtualId)
  })
  it('recusa duplicatas, datas futuras, grupo incorreto e nível desativado', async () => {
    const e = await entrada()
    expect(await registrarGraduacaoLote(executar, DONO, { ...e, itens: [...e.itens, ...e.itens] }, AGORA)).toMatchObject({ ok: false, status: 400 })
    expect(await registrarGraduacaoLote(executar, DONO, { ...e, concedidaEm: '2026-12-01' }, AGORA)).toMatchObject({ ok: false, status: 400 })
    expect(await registrarGraduacaoLote(executar, DONO, { ...e, grupoId: DEMO_IDS.grupoB }, AGORA)).toMatchObject({ ok: false, status: 404 })
    await banco.db.execute(sql`update public.niveis set ativo = false where id = ${e.itens[0]!.nivelId}::uuid`)
    expect(await registrarGraduacaoLote(executar, DONO, e, AGORA)).toMatchObject({ ok: false, status: 409 })
  })
  it('equipe recebe 403 e os quatro contextos respeitam o espaço ativo', async () => {
    const e = await entrada()
    expect(await registrarGraduacaoLote(executar, EQUIPE, e, AGORA)).toMatchObject({ ok: false, status: 403 })
    for (const ctx of [OUTRO, AMBOS]) {
      expect(await historicoGraduacao(executar, ctx, DEMO_IDS.filhoA1, 0, AGORA)).toMatchObject({ ok: false, status: 404 })
      expect(await registrarGraduacaoLote(executar, ctx, e, AGORA)).toMatchObject({ ok: false, status: 404 })
    }
    expect(await historicoGraduacao(executar, EQUIPE, DEMO_IDS.filhoA1, 0, AGORA)).toMatchObject({ ok: true })
    const id = await registrarHoje()
    expect(await desfazerGraduacao(executar, OUTRO, id, AGORA)).toMatchObject({ ok: false, status: 404 })
    const app = new Hono().use('*', async (c, next) => { c.set('contexto' as never, EQUIPE as never); await next() }).route('/api/niveis', criarRotasNiveis({ executarTransacao: (_env, ctx, fn) => executar(ctx, fn), agora: () => AGORA }))
    expect((await app.request('/api/niveis/graduacoes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(e) })).status).toBe(403)
    expect((await app.request(`/api/niveis/progressoes/${id}/desfazer`, { method: 'POST' })).status).toBe(403)
  })
})
