import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { exigirPapel, papelAtendeMinimo, type PapelMembro } from './index.ts'

const matriz = {
  equipe: { equipe: true, dono: false, rahz: false },
  dono: { equipe: true, dono: true, rahz: false },
  rahz: { equipe: true, dono: true, rahz: true },
} as const

describe('matriz explícita de papéis', () => {
  for (const papel of ['equipe', 'dono', 'rahz'] as const) {
    for (const minimo of ['equipe', 'dono', 'rahz'] as const) {
      it(`${papel} ${matriz[papel][minimo] ? 'acessa' : 'não acessa'} ${minimo} sem consultar o banco`, async () => {
        expect(papelAtendeMinimo(papel, minimo)).toBe(matriz[papel][minimo])
        const executar = vi.fn((c) => c.json({ ok: true }))
        const app = new Hono<{ Variables: { contexto: { usuarioId: string; espacoId: string; papel: PapelMembro } } }>()
        app.use('*', async (c, next) => {
          c.set('contexto', { usuarioId: 'usuario-validado', espacoId: 'espaco-validado', papel })
          return next()
        })
        app.get('/', exigirPapel(minimo), executar)
        const resposta = await app.request('/')
        expect(resposta.status).toBe(matriz[papel][minimo] ? 200 : 403)
        expect(executar).toHaveBeenCalledTimes(matriz[papel][minimo] ? 1 : 0)
      })
    }
  }

  it('nega papel desconhecido, inclusive nomes herdados de Object.prototype', () => {
    for (const papel of [undefined, null, '', 'admin', 'constructor', 'toString', '__proto__']) {
      expect(papelAtendeMinimo(papel, 'equipe')).toBe(false)
      expect(papelAtendeMinimo('rahz', papel)).toBe(false)
    }
  })

  it('nega contexto ausente antes de executar o conteúdo protegido', async () => {
    const app = new Hono()
    const executar = vi.fn((c) => c.text('protegido'))
    app.get('/', exigirPapel('equipe'), executar)
    expect((await app.request('/')).status).toBe(403)
    expect(executar).not.toHaveBeenCalled()
  })
})
