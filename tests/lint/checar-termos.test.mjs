import { describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'

const eslint = new ESLint()

async function errosTermos(codigo, caminho = 'src/blocos/pessoas/prova.ts') {
  const [resultado] = await eslint.lintText(codigo, { filePath: caminho })
  return resultado.messages.filter((m) => m.ruleId === 'termos/sem-vocabulario-de-nicho')
}

describe('checar:termos (NUC.4, CA4)', () => {
  it.each([
    ['string literal "turma"', "export const titulo = 'turma'"],
    ['string literal plural e maiúscula "Turmas"', "export const titulo = 'Lista de Turmas'"],
    ['string com acento "matrícula"', "export const label = 'Nova matrícula'"],
    ['template literal com "aluno"', 'export const msg = `Total de alunos: ${1}`'],
    ['identificador camelCase com "Turma"', 'export function buscarTurmas() { return [] }'],
    ['identificador com "faixa"', 'export const faixaAtual = 1'],
    ['identificador com "professor"', 'export const professorResponsavel = "ok"'],
    ['string com "chamada"', "export const rota = '/demo/chamada'"],
  ])('reprova vocabulário de nicho em src/blocos/: %s', async (_caso, codigo) => {
    const erros = await errosTermos(codigo, 'src/blocos/pessoas/prova.ts')
    expect(erros.length).toBeGreaterThanOrEqual(1)
  })

  it('reprova também em src/encaixes/ e em nome de arquivo com termo de nicho', async () => {
    expect(await errosTermos("export const x = 'turma'", 'src/encaixes/agenda.ts')).toHaveLength(1)
    expect(await errosTermos('export const x = 1', 'src/blocos/pessoas/aluno.ts')).toHaveLength(1)
  })

  it('permite código genérico em src/blocos/ e libera testes e pacotes', async () => {
    expect(
      await errosTermos(
        "export const titulo = 'cliente e grupo'; export function buscarGrupos() { return [] }",
        'src/blocos/pessoas/prova.ts',
      ),
    ).toEqual([])
    expect(
      await errosTermos("export const titulo = 'turma'", 'src/blocos/pessoas/prova.test.ts'),
    ).toEqual([])
    expect(
      await errosTermos("export const titulo = 'turma'", 'src/pacotes/artes-marciais/index.ts'),
    ).toEqual([])
  })
})
