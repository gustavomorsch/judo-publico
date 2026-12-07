import { describe, expect, it } from 'vitest'
import { gerarId } from './index'

const PADRAO_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('gerarId (UUID v7)', () => {
  it('gera identificadores válidos no formato UUID v7 e únicos entre chamadas', () => {
    const primeiro = gerarId()
    const segundo = gerarId()

    expect(primeiro).toMatch(PADRAO_UUID_V7)
    expect(segundo).toMatch(PADRAO_UUID_V7)
    expect(primeiro).not.toBe(segundo)
  })
})
