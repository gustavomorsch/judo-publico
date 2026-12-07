import { describe, expect, it, vi } from 'vitest'
import { CRON_DIARIO, CRON_HORARIO, resolverGatilhoDoCron } from './agendador.ts'
import worker from './worker.ts'

describe('entrypoint do Worker com handler scheduled (FUN.8)', () => {
  it('mapeia corretamente o cron diário e o cron horário', () => {
    expect(resolverGatilhoDoCron(CRON_DIARIO)).toBe('diaria')
    expect(resolverGatilhoDoCron(CRON_HORARIO)).toBe('hora')
  })

  it('expõe fetch e scheduled e registra a execução em waitUntil sem derrubar o Worker em caso de falha', async () => {
    expect(typeof worker.fetch).toBe('function')
    expect(typeof worker.scheduled).toBe('function')

    const promessas: Promise<unknown>[] = []
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      worker.scheduled(
        { cron: CRON_HORARIO, scheduledTime: Date.parse('2026-11-20T13:00:00.000Z') },
        {},
        { waitUntil: (p) => promessas.push(p) },
      )
      expect(promessas).toHaveLength(1)
      await Promise.all(promessas)
      expect(erroConsole).toHaveBeenCalledWith(
        JSON.stringify({ rota: 'agendador', codigo: 'FALHA_DISPARO' }),
      )
    } finally {
      erroConsole.mockRestore()
    }
  })
})
