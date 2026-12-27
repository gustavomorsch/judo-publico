import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, expect, it, vi } from 'vitest'
import { DEMO_IDS as D, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararDia, obterListaPresencaCompromisso } from '../../src/blocos/presenca/index.ts'
import { authUsers, membros, gerarId } from '../../src/blocos/nucleo/index.ts'
import { pessoas as cadastros } from '../../src/blocos/pessoas/index.ts'
import { alocacoes, contratosEquipe } from '../../src/blocos/equipe/index.ts'
import { criarEvento, listarPresencasDoDiaNoBanco } from '../../src/blocos/eventos/index.ts'
import { criarRotasPresenca, type ExecutorTransacaoPresencaComEnv } from '../../src/blocos/presenca/index.ts'
import { comTransacaoLeituraNoBanco, comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
let banco: BancoTeste
const agora = new Date()
afterEach(async () => { await banco?.fechar() })
async function preparar() { banco = await prepararBanco(); await semearEspacosDemo(banco.db, { agora }) }
async function ler(usuarioId: string, espacoId: string = D.espacoA, papel: ContextoSessao['papel'] = 'dono') {
  return prepararDia((ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)), { usuarioId, espacoId, papel }, agora)
}
it('uma consulta, projeção mínima e isolamento nos quatro usuários, titular e auxiliar da mesma turma', async () => {
  await preparar()
  await banco.db.execute(sql`insert into public.observacoes (id, espaco_id, pessoa_id, texto, saude, autor_id)
    values ('019a0000-0000-7000-8000-000000009901', ${D.espacoA}::uuid, ${D.filhoA1}::uuid, 'Conteúdo restrito de teste', true, ${D.donoA}::uuid)`)
  const dono = await ler(D.donoA)
  expect(dono.listas.length).toBeGreaterThan(1)
  const pessoas = dono.listas.flatMap(l => l.pessoas)
  expect(pessoas.some(p => p.temAlerta)).toBe(true)
  expect(Object.keys(pessoas[0]!).sort()).toEqual(['nivel','nome','pessoaId','temAlerta'])
  expect(JSON.stringify(dono)).not.toMatch(/Conteúdo restrito|telefone|nascimento|email|texto/)
  const auxiliar = await ler(D.equipeA, D.espacoA, 'equipe')
  expect(auxiliar.listas.length).toBeGreaterThan(0)
  expect(auxiliar.listas.every(l => l.compromisso.grupoId === D.grupoA)).toBe(true)
  expect(auxiliar.listas.flatMap(l => l.pessoas).every(p => !p.temAlerta)).toBe(true)
  const usuarioTitular = gerarId()
  const pessoaTitular = gerarId()
  await banco.db.insert(authUsers).values({ id: usuarioTitular, name: 'Titular de teste', email: 'titular-pre3@teste.local', emailVerified: true })
  await banco.db.insert(membros).values({ espacoId: D.espacoA, usuarioId: usuarioTitular, nome: 'Titular de teste', papel: 'equipe' })
  await banco.db.insert(cadastros).values({ id: pessoaTitular, espacoId: D.espacoA, nome: 'Titular de teste', origem: 'equipe' })
  await banco.db.insert(contratosEquipe).values({ id: gerarId(), espacoId: D.espacoA, pessoaId: pessoaTitular, usuarioId: usuarioTitular, funcao: 'principal', forma: 'clt', inicioEm: '2026-01-01' })
  await banco.db.insert(alocacoes).values({ id: gerarId(), espacoId: D.espacoA, pessoaId: pessoaTitular, grupoId: D.grupoA, papel: 'titular', inicioEm: '2026-01-01' })
  const titular = await ler(usuarioTitular, D.espacoA, 'equipe')
  expect(titular.listas.flatMap(l => l.pessoas).some(p => p.temAlerta)).toBe(true)
  expect(JSON.stringify(titular)).not.toContain('Conteúdo restrito')
  for (const [usuarioId, papel, esperado] of [[D.donoA, 'dono', true], [D.equipeA, 'equipe', false], [usuarioTitular, 'equipe', true]] as const) {
    const lista = await obterListaPresencaCompromisso((ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)), { usuarioId, espacoId: D.espacoA, papel }, titular.listas[0]!.compromisso.id, { agora: () => agora })
    expect(lista.ok).toBe(true)
    if (lista.ok) expect(lista.dados.pessoas.find(p => p.pessoaId === D.filhoA1)?.temAlerta).toBe(esperado)
  }

  expect(await ler(D.membroAmbos, D.espacoA, 'rahz')).toEqual({ ...dono, usuarioId: D.membroAmbos })
  for (const u of [D.donoB, D.membroAmbos]) {
    const outro = await ler(u, D.espacoB, u === D.donoB ? 'dono' : 'rahz')
    expect(outro.listas.flatMap(l => l.pessoas).some(p => p.pessoaId === D.filhoA1)).toBe(false)
    expect(outro.listas.some(l => l.compromisso.grupoId === D.grupoA)).toBe(false)
  }
  let consultas = 0
  await prepararDia((ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn({ execute: (...args: Parameters<TransacaoNodePg['execute']>) => { consultas++; return (tx as unknown as TransacaoNodePg).execute(...args) } } as TransacaoNodePg)), { usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' }, agora)
  expect(consultas).toBe(1)
})
it('rota exige equipe, nega papel abaixo do mínimo antes de consultar e responde no-store', async () => {
  await preparar()
  const consultou = vi.fn()
  const executar: ExecutorTransacaoPresencaComEnv = async (_env, ctx, fn) => { consultou(); return comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)) }
  const rotas = criarRotasPresenca({ executarTransacaoLeitura: executar, agora: () => agora })
  const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
  app.use('*', async (c, next) => {
    c.set('contexto', { usuarioId: D.equipeA, espacoId: D.espacoA, papel: c.req.header('x-papel') as ContextoSessao['papel'] })
    await next()
  })
  app.route('/', rotas)
  expect((await app.request('/preparo-dia', { headers: { 'x-papel': 'visitante' } })).status).toBe(403)
  expect(consultou).not.toHaveBeenCalled()
  const res = await app.request('/preparo-dia', { headers: { 'x-papel': 'equipe' } })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect((await res.json()).listas.length).toBeGreaterThan(0)
})
it('EVT.4: os eventos do dia vão só para dono e operador do espaço, e a equipe não recebe nem o campo', async () => {
  await preparar()
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora)
  const criado = await criarEvento((ctx, fn) => comTransacaoNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)), { usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' },
    { tipo: 'exame_faixa', nome: 'Exame de hoje', localId: D.localA, data: hoje }, agora)
  expect(criado.ok).toBe(true)
  const eventosPara = async (contexto: ContextoSessao) => {
    const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    app.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    app.route('/', criarRotasPresenca({ executarTransacaoLeitura: async (_env, ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)), agora: () => agora, listarEventosDoDia: listarPresencasDoDiaNoBanco }))
    const res = await app.request('/preparo-dia')
    expect(res.status).toBe(200)
    return (await res.json()).eventos as Array<{ nome: string }> | undefined
  }
  const nomes = async (contexto: ContextoSessao) => (await eventosPara(contexto))?.map(e => e.nome)
  expect(await nomes({ usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' })).toContain('Exame de hoje')
  expect(await nomes({ usuarioId: D.membroAmbos, espacoId: D.espacoA, papel: 'rahz' })).toContain('Exame de hoje')
  expect(await nomes({ usuarioId: D.equipeA, espacoId: D.espacoA, papel: 'equipe' })).toBeUndefined()
  expect(await nomes({ usuarioId: D.donoB, espacoId: D.espacoB, papel: 'dono' })).not.toContain('Exame de hoje')
  expect(await nomes({ usuarioId: D.membroAmbos, espacoId: D.espacoB, papel: 'rahz' })).not.toContain('Exame de hoje')
})
it('EVT.4: se a leitura dos eventos falhar, o dono ainda recebe as listas, com o aviso e sem dado pessoal no log', async () => {
  await preparar()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const app = new Hono<{ Variables: { contexto: ContextoSessao } }>()
  app.use('*', async (c, next) => { c.set('contexto', { usuarioId: D.donoA, espacoId: D.espacoA, papel: 'dono' }); await next() })
  app.route('/', criarRotasPresenca({ executarTransacaoLeitura: async (_env, ctx, fn) => comTransacaoLeituraNoBanco(banco.db, ctx, tx => fn(tx as unknown as TransacaoNodePg)), agora: () => agora, listarEventosDoDia: async () => { throw new Error('Falha com Maria de Teste') } }))
  try {
    const res = await app.request('/preparo-dia')
    expect(res.status).toBe(200)
    const corpo = await res.json()
    expect(corpo.listas.length).toBeGreaterThan(1)
    expect(corpo.eventosIndisponiveis).toBe(true)
    expect(corpo).not.toHaveProperty('eventos')
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0])).not.toContain('Maria')
  } finally { log.mockRestore() }
})
