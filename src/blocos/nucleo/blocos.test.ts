import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { blocoLigado, exigirBloco } from './blocos.ts'

describe('blocos do espaço já carregado', () => {
  it('consulta somente a lista em memória e falha fechado sem configuração ou bloco conhecido', () => {
    expect(blocoLigado({ blocosLigados: ['nucleo', 'presenca'] }, 'presenca')).toBe(true)
    expect(blocoLigado({ blocosLigados: ['nucleo'] }, 'presenca')).toBe(false)
    expect(blocoLigado({}, 'presenca')).toBe(false)
    expect(blocoLigado(undefined, 'presenca')).toBe(false)
    expect(blocoLigado({ blocosLigados: ['nucleo'] }, 'constructor' as 'presenca')).toBe(false)
  })

  it('devolve 404 antes do handler com bloco desligado, sem abrir conexão ou consultar banco', async () => {
    for (const ligado of [false, true]) {
      let executou = false
      const app = new Hono<{ Variables: { espacoAtivo: { blocosLigados: string[] } } }>()
      app.use('*', async (c, next) => {
        c.set('espacoAtivo', { blocosLigados: ligado ? ['nucleo', 'presenca'] : ['nucleo'] })
        return next()
      })
      app.get('/chamada', exigirBloco('presenca'), (c) => { executou = true; return c.json({ ok: true }) })
      const resposta = await app.request('/chamada')
      expect(resposta.status).toBe(ligado ? 200 : 404)
      expect(executou).toBe(ligado)
      if (!ligado) expect(await resposta.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } })
    }
  })
})
