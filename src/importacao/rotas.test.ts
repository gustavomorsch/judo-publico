import { Hono } from 'hono'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../servidor/transacao.ts'
import { criarRotasImportacao } from './rotas.ts'

let banco: BancoTeste
beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 30_000)
afterAll(async () => { await banco?.fechar() })
function appPara(contexto: ContextoSessao) {
  const app = new Hono()
  app.use('*', async (c, next) => { (c as { set: (k: string, v: unknown) => void }).set('contexto', contexto); await next() })
  return app.route('/api/importacoes', criarRotasImportacao({ executarTransacao: (_env, ctx, fn) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
}
const dono = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' as const }
it('recusa equipe antes de consultar dados pessoais', async () => {
  const app = appPara({ ...dono, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' })
  expect((await app.request('/api/importacoes/referencias')).status).toBe(403)
  expect((await app.request('/api/importacoes/previa', { method: 'POST' })).status).toBe(403)
})
it('consulta somente os contatos dos telefones enviados no espaço ativo e não grava pessoas', async () => {
  await banco.pglite.query(`update public.pessoas set telefone = '+5521998765432', nome = 'Carla Souza' where id = $1`, [DEMO_IDS.pessoaA1])
  await banco.pglite.query(`update public.pessoas set telefone = '+5521998765432', nome = 'Outra escola' where id = $1`, [DEMO_IDS.pessoaB1])
  const antes = await banco.pglite.query('select count(*) from public.pessoas')
  const app = appPara(dono)
  const resposta = await app.request('/api/importacoes/previa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linhas: [{ id: '1', nome: 'Ana', dataNascimento: '', grupo: 'errado', nivel: '', responsavel: 'Carla', telefone: '(21) 99876-5432', email: '', relacao: '', veioDe: '' }] }) })
  expect(resposta.status).toBe(200)
  const corpo = await resposta.json()
  expect(corpo.existentes).toEqual([{ id: DEMO_IDS.pessoaA1, nome: 'Carla Souza', telefone: '+5521998765432' }])
  expect(Object.keys(corpo)).toEqual(['existentes'])
  expect(await banco.pglite.query('select count(*) from public.pessoas')).toEqual(antes)
  const refs = await (await app.request('/api/importacoes/referencias')).json()
  expect(refs.grupos.length).toBeGreaterThan(0)
  expect(refs.grupos.every((g: { id: string }) => g.id !== DEMO_IDS.grupoB)).toBe(true)
})
it('rejeita corpo adulterado e corpo acima do limite sem refletir dados pessoais', async () => {
  const app = appPara(dono)
  const resposta = await app.request('/api/importacoes/previa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linhas: [], espacoId: DEMO_IDS.espacoB, nome: 'sentinela-pessoal' }) })
  expect(resposta.status).toBe(400)
  expect(await resposta.text()).not.toContain('sentinela-pessoal')
  expect((await app.request('/api/importacoes/previa', { method: 'POST', body: 'x'.repeat(128 * 1024 + 1) })).status).toBe(413)
})
