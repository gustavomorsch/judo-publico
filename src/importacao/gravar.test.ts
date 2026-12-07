import { Hono } from 'hono'
import { beforeAll, afterAll, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../servidor/transacao.ts'
import { gerarId } from '../blocos/nucleo/index.ts'
import { criarRotasImportacao } from './rotas.ts'
import type { EntradaGravarImportacao } from '../lib/importacao.ts'
let banco: BancoTeste
const dono: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
let grupo: string, nivel: string
beforeAll(async () => {
  banco = await prepararBanco(); await semearEspacosDemo(banco.db)
  grupo = (await banco.pglite.query<{ id: string }>('select id from grupos where espaco_id=$1 and fim_em is null limit 1', [dono.espacoId])).rows[0]!.id
  nivel = (await banco.pglite.query<{ id: string }>('select id from niveis where espaco_id=$1 limit 1', [dono.espacoId])).rows[0]!.id
}, 30_000)
afterAll(async () => banco?.fechar())
function app(ctx = dono) {
  const a = new Hono()
  a.use('*', async (c, next) => { (c as { set: (k: string, v: unknown) => void }).set('contexto', ctx); await next() })
  return a.route('/api/importacoes', criarRotasImportacao({ executarTransacao: (_env, contexto, fn) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
}
const enviar = (entrada: EntradaGravarImportacao, ctx = dono) => app(ctx).request('/api/importacoes/gravar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entrada) })
function lote(total = 50): EntradaGravarImportacao {
  return { id: gerarId(), espacoId: dono.espacoId, arquivo: 'demonstracao.xlsx', total, inicio: 0, linhas: Array.from({ length: Math.min(total, 50) }, (_, i) => ({ linha: { id: String(i + 1), nome: `Pessoa importada ${i + 1}`, responsavel: `Responsável ${i + 1}`, telefone: `+55219988${String(10000 + i).slice(-5)}`, email: '', dataNascimento: '15/03/2018', grupo: '', nivel: '', relacao: 'mae', veioDe: 'Escola de origem' }, decisao: { grupoId: grupo, nivelId: nivel, cadastro: 'novo', mesmoResponsavel: 'separado' } })) }
}
it('grava 50 clientes, 38 responsáveis, relações, matrículas, veio de e nível inicial; apaga linhas e repete sem duplicar', async () => {
  const entrada = lote()
  entrada.inicioEm = '2026-11-01'
  for (let i = 38; i < 50; i++) { entrada.linhas[i]!.linha.telefone = entrada.linhas[i - 38]!.linha.telefone; entrada.linhas[i]!.decisao.mesmoResponsavel = String(i - 37) }
  const resposta = await enviar(entrada)
  expect(resposta.status).toBe(200)
  expect(await resposta.json()).toMatchObject({ concluida: true, resumo: { clientes: 50, responsaveis: 38, matriculas: 50, processadas: 50 } })
  const registro = (await banco.pglite.query<{ linhas: unknown[]; resumo: object }>('select linhas,resumo from importacoes where id=$1', [entrada.id])).rows[0]!
  expect(registro.linhas).toEqual([])
  const antes = await banco.pglite.query('select count(*) from pessoas')
  expect((await enviar(entrada)).status).toBe(200)
  expect(await banco.pglite.query('select count(*) from pessoas')).toEqual(antes)
  const dados = await banco.pglite.query<{ origem: string; veio_de: string; inicio_em: string; concedida_em: string; hoje: string; responsavel: string; nome: string }>(`select p.nome,p.origem,p.veio_de,v.inicio_em::text,pg.concedida_em::text,(now() at time zone e.fuso)::date::text hoje,r.relacionada_id::text responsavel from pessoas p join vinculos v on v.pessoa_id=p.id join progressoes pg on pg.pessoa_id=p.id join relacoes r on r.pessoa_id=p.id join espacos e on e.id=p.espaco_id where p.origem='importacao'`)
  expect(dados.rows).toHaveLength(50)
  expect(dados.rows.every((r) => r.origem === 'importacao' && r.veio_de === 'Escola de origem' && r.inicio_em === '2026-11-01' && r.concedida_em === r.hoje)).toBe(true)
  expect(dados.rows.find((r) => r.nome === 'Pessoa importada 1')!.responsavel).toBe(dados.rows.find((r) => r.nome === 'Pessoa importada 39')!.responsavel)
})
it('reverte o lote inteiro em falha real após inserts, conserva os anteriores e retoma sem duplicar', async () => {
  const entrada = lote(51)
  expect((await enviar(entrada)).status).toBe(200)
  const antes = await banco.pglite.query('select count(*) from pessoas')
  const segundo = { ...entrada, inicio: 50, linhas: [{ ...lote(1).linhas[0]!, linha: { ...lote(1).linhas[0]!.linha, id: '51' }, decisao: { grupoId: grupo, nivelId: nivel, mesmoResponsavel: '1' } }] }
  await banco.pglite.exec(`create function privado.falhar_importacao_teste() returns trigger language plpgsql as $$ begin raise exception 'falha sintetica'; end $$; create trigger falhar_importacao_teste before insert on progressoes for each row execute function privado.falhar_importacao_teste()`)
  try { expect((await enviar(segundo)).status).toBe(500) } finally { await banco.pglite.exec('drop trigger falhar_importacao_teste on progressoes; drop function privado.falhar_importacao_teste()') }
  expect(await banco.pglite.query('select count(*) from pessoas')).toEqual(antes)
  expect((await banco.pglite.query<{ resumo: { processadas: number }; linhas: unknown[] }>('select resumo,linhas from importacoes where id=$1', [entrada.id])).rows[0]).toMatchObject({ resumo: { processadas: 50 } })
  expect((await enviar(entrada)).status).toBe(200)
  expect(await banco.pglite.query('select count(*) from pessoas')).toEqual(antes)
  const fim = await enviar(segundo)
  expect(fim.status).toBe(200)
  expect(await fim.json()).toMatchObject({ concluida: true, resumo: { clientes: 51, responsaveis: 50, matriculas: 51 } })
})
it('nega equipe, outro espaço, IDs repetidos, lote maior que 50 e referência de outro espaço', async () => {
  const entrada = lote(1)
  expect((await enviar(entrada, { ...dono, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' })).status).toBe(403)
  const outro = { ...dono, usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB }
  expect((await enviar(entrada, outro)).status).toBe(409)
  const dupla = lote(2); dupla.linhas[1]!.linha.id = dupla.linhas[0]!.linha.id
  expect((await enviar(dupla)).status).toBe(409)
  const grande = lote(); grande.linhas.push(grande.linhas[0]!)
  expect((await enviar(grande)).status).toBe(400)
  expect((await enviar(entrada)).status).toBe(200)
  expect((await enviar({ ...entrada, espacoId: outro.espacoId }, outro)).status).toBe(404)
})

it('liga ao cadastro escolhido, sem criar responsável, e recusa cadastro de outro espaço', async () => {
  const entrada = lote(1)
  await banco.pglite.query('update pessoas set telefone=$1 where id=$2', [entrada.linhas[0]!.linha.telefone, DEMO_IDS.maeA])
  entrada.linhas[0]!.decisao.cadastro = DEMO_IDS.maeA
  const resposta = await enviar(entrada)
  expect(resposta.status).toBe(200)
  expect(await resposta.json()).toMatchObject({ resumo: { clientes: 1, responsaveis: 0, matriculas: 1 } })
  const outra = lote(1); outra.linhas[0]!.decisao.cadastro = DEMO_IDS.pessoaB1
  expect((await enviar(outra)).status).toBe(409)
  const membro = { ...dono, usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB }
  expect((await enviar({ ...entrada, espacoId: membro.espacoId }, membro)).status).toBe(404)
})
it('não duplica com dois pedidos concorrentes nem reflete dado pessoal em falha', async () => {
  const entrada = lote(1)
  const antes = (await banco.pglite.query<{ total: number }>('select count(*)::int total from pessoas')).rows[0]!.total
  const respostas = await Promise.all([enviar(entrada), enviar(entrada)])
  expect(respostas.map((r) => r.status)).toEqual([200, 200])
  expect((await banco.pglite.query<{ total: number }>('select count(*)::int total from pessoas')).rows[0]!.total).toBe(antes + 2)
  const adulterada = lote(1); adulterada.linhas[0]!.linha.nome = 'sentinela-pessoal'; adulterada.linhas[0]!.linha.telefone = ''
  const resposta = await enviar(adulterada)
  expect(resposta.status).toBe(409)
  expect(await resposta.text()).not.toContain('sentinela-pessoal')
  expect((await banco.pglite.query('select id from importacoes where id=$1', [adulterada.id])).rows).toEqual([])
})

it.each(['novo', DEMO_IDS.maeA])('recusa conflito entre lotes com escolha inicial %s e conserva progresso até corrigir', async (cadastroInicial) => {
  const entrada = lote(51)
  await banco.pglite.query('update pessoas set telefone=$1 where id=$2', [entrada.linhas[0]!.linha.telefone, DEMO_IDS.maeA])
  entrada.linhas[0]!.decisao.cadastro = cadastroInicial
  expect((await enviar(entrada)).status).toBe(200)
  const anterior = await banco.pglite.query('select linhas,resumo,situacao from importacoes where id=$1', [entrada.id])
  const antes = await banco.pglite.query('select count(*) from pessoas')
  const segunda = { ...entrada, inicio: 50, linhas: [{ linha: { ...entrada.linhas[0]!.linha, id: '51', nome: 'Outra criança importada' }, decisao: { grupoId: grupo, nivelId: nivel, mesmoResponsavel: '1', cadastro: cadastroInicial === 'novo' ? DEMO_IDS.maeA : 'novo' } }] }
  const recusada = await enviar(segunda)
  expect(recusada.status).toBe(409)
  expect(await recusada.text()).toContain('Escolhas de cadastro conflitantes')
  expect(await banco.pglite.query('select linhas,resumo,situacao from importacoes where id=$1', [entrada.id])).toEqual(anterior)
  expect(await banco.pglite.query('select count(*) from pessoas')).toEqual(antes)
  segunda.linhas[0]!.decisao.cadastro = cadastroInicial
  const corrigida = await enviar(segunda)
  expect(corrigida.status).toBe(200)
  expect(await corrigida.json()).toMatchObject({ concluida: true, resumo: { clientes: 51, responsaveis: cadastroInicial === 'novo' ? 50 : 49, matriculas: 51 } })
})
it('recusa dois cadastros existentes diferentes no mesmo grupo sem gravar o lote', async () => {
  const entrada = lote(2)
  entrada.linhas[0]!.decisao.cadastro = DEMO_IDS.maeA
  entrada.linhas[1]!.linha.telefone = entrada.linhas[0]!.linha.telefone
  entrada.linhas[1]!.decisao = { ...entrada.linhas[1]!.decisao, mesmoResponsavel: '1', cadastro: DEMO_IDS.pessoaA1 }
  const antes = await banco.pglite.query('select count(*) from pessoas')
  expect((await enviar(entrada)).status).toBe(409)
  expect(await banco.pglite.query('select count(*) from pessoas')).toEqual(antes)
  expect((await banco.pglite.query('select id from importacoes where id=$1', [entrada.id])).rows).toEqual([])
})
