import { describe, it, expect } from 'vitest'
import { ESLint } from 'eslint'

const eslint = new ESLint()
async function mensagens(codigo, caminho = 'src/blocos/pessoas/prova.ts') {
  const [resultado] = await eslint.lintText(codigo, { filePath: caminho })
  return resultado.messages.filter((m) => m.ruleId === 'blocos/entrada-publica')
}

describe('fronteira entre blocos', () => {
  it.each([
    "import '../nucleo/servico'",
    "import '@/blocos/nucleo/servico'",
    "export * from '../nucleo/esquema'",
    "void import('../nucleo/servico')",
    "import '@/blocos/nucleo/interno/index'",
    "export type T = import('../nucleo/servico').T",
    "import type { T } from '../nucleo/servico'; export type { T }",
  ])('recusa acesso interno de outro bloco: %s', async (codigo) => {
    expect(await mensagens(codigo)).toHaveLength(1)
  })
  it.each([
    "import '../nucleo'",
    "import '../nucleo/index'",
    "import '@/blocos/nucleo/index.ts'",
    "import './servico'",
    "import '@/blocos/pessoas/servico'",
  ])('permite entrada pública ou interior do próprio bloco: %s', async (codigo) => {
    expect(await mensagens(codigo)).toHaveLength(0)
  })
})
