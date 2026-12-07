import { Hono } from 'hono'
import { afterEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarRotasPessoas, type VariaveisRotasPessoas } from './rotas.ts'
import { criarRotasObservacoes } from './observacoes-rotas.ts'

let banco: BancoTeste | undefined
afterEach(async () => { await banco?.fechar(); banco = undefined })
it('rotas exigem ao menos equipe antes de consultar ou gravar no banco', async () => {
  const app = criarRotasObservacoes(async () => { throw new Error('Não deveria consultar o banco') })
  const url = `/${DEMO_IDS.filhoA1}/observacoes`
  for (const [metodo, caminho] of [['GET', url], ['POST', url], ['PATCH', `${url}/${DEMO_IDS.observacaoA}`], ['PUT', `${url}/${DEMO_IDS.observacaoA}`], ['DELETE', `${url}/${DEMO_IDS.observacaoA}`]]) {
    const resposta = await app.request(caminho!, { method: metodo })
    expect(resposta.status).toBe(403)
    expect(await resposta.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  }
})
it('API cria e lista observações sem cache, mas recusa editar e apagar', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const ctx: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
  const app = new Hono<{ Variables: VariaveisRotasPessoas }>()
  app.use('*', async (c, next) => { c.set('contexto', ctx); await next() })
  app.route('/api/pessoas', criarRotasPessoas({ executarTransacao: (_env, contexto, fn) => comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)) }))
  const url = `/api/pessoas/${DEMO_IDS.filhoA1}/observacoes`
  const resposta = await app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto: 'Participou com atenção.', saude: false }) })
  expect(resposta.status).toBe(201)
  const criada = await resposta.json() as { id: string }
  const lista = await app.request(url)
  expect(lista.status).toBe(200)
  expect(lista.headers.get('Cache-Control')).toBe('no-store')
  expect(await lista.json()).toMatchObject({ observacoes: [expect.objectContaining({ id: criada.id, autorNome: 'Rodolfo' })] })
  for (const method of ['PATCH', 'PUT', 'DELETE']) {
    const recusada = await app.request(`${url}/${criada.id}`, { method })
    expect(recusada.status).toBe(405)
    expect(await recusada.json()).toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } })
  }
  for (const texto of ['', ' '.repeat(3), 'a'.repeat(1001)]) {
    const invalida = await app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto, saude: false }) })
    expect(invalida.status).toBe(400)
    expect(await invalida.json()).toMatchObject({ error: { details: { texto: expect.any(Array) } } })
  }
})
