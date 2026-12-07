import { Hono } from 'hono'
import { expect, it } from 'vitest'
import { DEMO_IDS } from '../../../scripts/seed-demo.ts'
import { criarRotasObservacoes } from './observacoes-rotas.ts'
import type { VariaveisRotasPessoas } from './rotas.ts'

it('parâmetros e paginação inválidos usam o erro padronizado em português antes de consultar o banco', async () => {
  const app = new Hono<{ Variables: VariaveisRotasPessoas }>()
  app.use('*', async (c, next) => {
    c.set('contexto', { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' })
    await next()
  })
  app.route('/', criarRotasObservacoes(async () => { throw new Error('Não deveria consultar o banco') }))
  for (const caminho of ['/id-invalido/observacoes', `/${DEMO_IDS.filhoA1}/observacoes?pagina=-1`, `/${DEMO_IDS.filhoA1}/observacoes?pagina=texto`]) {
    const resposta = await app.request(caminho)
    expect(resposta.status).toBe(400)
    expect(await resposta.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED', message: 'Verifique os dados informados.', details: expect.any(Object) } })
    expect(resposta.headers.get('Cache-Control')).toBe('no-store')
  }
})
